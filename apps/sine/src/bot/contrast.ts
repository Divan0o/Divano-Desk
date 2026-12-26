import type { trialVariants } from "../../../../packages/contracts/src/sineHarness.ts";
export type Variant = (typeof trialVariants)[number];
export const variantLabels: Record<Variant, string> = {
  reference: "Ref",
  general: "通用",
  domain: "领域",
  combined: "组合",
};
export type Recipe = "dedupe" | "coverage";
export type ProbeInput = {
  draft: string;
  material: string;
  checks: readonly string[];
  prior: readonly Recipe[];
};
export type Metrics = {
  hits: readonly string[];
  covered: number;
  total: number;
  duplicates: number;
  preserved: boolean;
  patchLines: number;
  patchTotal: number;
  chars: number;
  lines: number;
};

type LineKind = "empty" | "fence" | "diffCtrl" | "diffBody" | "list" | "text";
type LineInfo = { raw: string; trimmed: string; kind: LineKind; repeat?: boolean };

const OBS_FENCE = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/;
const OBS_LIST =
  /^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+(?:\[([ xX])\][ \t]+)?|•[ \t]*|\d+、[ \t]*)(.+)$/;
const OBS_DIFF_CTRL =
  /^(?:diff --git |diff -[a-zA-Z]|index [0-9a-f]+\.\.[0-9a-f]+|(?:old|new|deleted file|new file) mode \d+|(?:similarity|dissimilarity) index \d+%|(?:rename|copy) (?:from|to) |Binary files |GIT binary patch$)/;
const OBS_DIFF_FILE = /^(?:---|\+\+\+)\s+\S/;
const OBS_HUNK = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/;
const OBS_RULE = /^[-+= ]+$/;

function parseDoc(text: string): LineInfo[] {
  const body = text.endsWith("\n") ? text.slice(0, -1) : text;
  const parts = body.length === 0 ? [] : body.split("\n");
  const info: LineInfo[] = [];
  let fenceChar = "";
  let fenceLen = 0;
  let diffMode = 0;
  for (let i = 0; i < parts.length; i += 1) {
    const p = parts[i] ?? "";
    const raw = p.endsWith("\r") ? p.slice(0, -1) : p;
    const trimmed = raw.trim();
    const fm = OBS_FENCE.exec(raw);
    if (fenceLen > 0) {
      const mk = fm?.[1] ?? "";
      const rs = fm?.[2] ?? "";
      if (mk.length >= fenceLen && mk.charAt(0) === fenceChar && rs.trim().length === 0) {
        fenceChar = "";
        fenceLen = 0;
      }
      info.push({ raw, trimmed, kind: "fence" });
      continue;
    }
    if (fm !== null) {
      const mk = fm[1] ?? "";
      const rs = fm[2] ?? "";
      if (mk.charAt(0) !== "`" || !rs.includes("`")) {
        fenceChar = mk.charAt(0);
        fenceLen = mk.length;
        info.push({ raw, trimmed, kind: "fence" });
        continue;
      }
    }
    if (trimmed.length === 0 && !(diffMode === 2 && raw.startsWith(" "))) {
      diffMode = 0;
      info.push({ raw, trimmed, kind: "empty" });
      continue;
    }
    if (OBS_HUNK.test(raw)) {
      diffMode = 2;
      info.push({ raw, trimmed, kind: "diffCtrl" });
      continue;
    }
    if (OBS_DIFF_CTRL.test(raw) || (OBS_DIFF_FILE.test(raw) && !OBS_RULE.test(trimmed))) {
      diffMode = 1;
      info.push({ raw, trimmed, kind: "diffCtrl" });
      continue;
    }
    if (trimmed === "\\ No newline at end of file") {
      info.push({ raw, trimmed, kind: "diffCtrl" });
      continue;
    }
    if (diffMode === 2 && (raw.startsWith("+") || raw.startsWith("-") || raw.startsWith(" "))) {
      info.push({ raw, trimmed, kind: "diffBody" });
      continue;
    }
    diffMode = 0;
    info.push({ raw, trimmed, kind: OBS_LIST.test(raw) ? "list" : "text" });
  }
  return info;
}

// Never infer a parent from indentation. Only a single, flat unordered
// block with an explicit end is eligible, and order-sensitive repeats stay.
function plainLeaf(raw: string) {
  return (
    /^[-*+•] \S/u.test(raw) &&
    !/^(?:\d+[.)、．]|[一二三四五六七八九十]+、|第.+步|step\s*\d|[-*+•]\s|[[\]#☐☑☒①-⑳])/iu.test(
      raw.slice(2),
    ) &&
    !/[:：\\]\s*$|\s{2}$|^\s*[-*+•_ ]+$/u.test(raw)
  );
}
function flatRepeats(lines: readonly LineInfo[]) {
  const removed = new Set<number>();
  for (let start = 0; start < lines.length;) {
    const first = lines[start];
    if (first?.kind !== "list") {
      start++;
      continue;
    }
    let end = start;
    let flat = true;
    while (lines[end]?.kind === "list") {
      const raw = lines[end]?.raw ?? "";
      if (raw[0] !== first.raw[0] || !plainLeaf(raw)) flat = false;
      end++;
    }
    let following = end;
    while (lines[following]?.kind === "empty") following++;
    const next = lines[following];
    if (lines[end]?.kind === "text" || (next && /^\s/u.test(next.raw))) flat = false;
    if (flat) {
      for (let i = start + 1; i < end; i++) if (lines[i]?.raw === lines[i - 1]?.raw) removed.add(i);
    }
    start = end;
  }
  return removed;
}

// Independently consume the original, in order, without using the worker's
// deletion flags. A missing repeat must have its identical predecessor and
// belong to a fully flat section. Fences, patches and blank lines count.
function conserves(draft: readonly LineInfo[], result: readonly LineInfo[]) {
  let pos = 0;
  for (let i = 0; i < draft.length;) {
    const first = draft[i];
    if (!first) return false;
    let end = i + 1;
    if (first.kind === "list") while (draft[end]?.kind === "list") end++;
    let skipped = false;
    for (let k = i; k < end; k++) {
      const raw = draft[k]?.raw;
      if (raw === result[pos]?.raw) {
        pos++;
        continue;
      }
      if (k === i || raw !== draft[k - 1]?.raw || raw !== result[pos - 1]?.raw) return false;
      skipped = true;
    }
    if (skipped) {
      if (
        !draft
          .slice(i, end)
          .every((line) => line.raw.startsWith(first.raw.slice(0, 2)) && plainLeaf(line.raw))
      )
        return false;
      if (draft[end]?.kind === "text") return false;
      let after = end;
      while (draft[after]?.kind === "empty") after++;
      if ((draft[after]?.raw ?? "").trimStart() !== (draft[after]?.raw ?? "")) return false;
    }
    i = end;
  }
  return true;
}

export function prepareProbe(input: ProbeInput, variant: Variant, k: 1 | 2) {
  const draft = parseDoc(input.draft);
  for (const index of flatRepeats(draft)) {
    const item = draft[index];
    if (item) item.repeat = true;
  }
  return {
    variant,
    k,
    prior: input.prior,
    checks: input.checks,
    draft,
    material: parseDoc(input.material).filter(
      (item) => item.kind === "list" || item.kind === "text",
    ),
    newline: input.draft.endsWith("\n"),
  };
}
export type ProbePlan = ReturnType<typeof prepareProbe>;

// This closed, deterministic transform also runs in a read-only child. It
// receives data via stdin, never interpolated in its program or arguments.
// Keep all operations inline. The release bundler injects external name
// helpers into nested function declarations, which a worker cannot import.
export function probeText(plan: ProbePlan): string {
  const ops: Recipe[] = [];
  if (plan.prior.includes("dedupe")) ops.push("dedupe");
  if (plan.prior.includes("coverage")) ops.push("coverage");
  if (plan.variant === "general") {
    ops.push("dedupe");
    if (plan.k === 2) ops.push("coverage");
  } else if (plan.variant === "domain") {
    ops.push("coverage");
    if (plan.k === 2) ops.push("dedupe");
  } else if (plan.variant === "combined") ops.push("dedupe", "coverage");
  let lines = plan.draft.slice();
  for (const op of ops) {
    if (op === "dedupe") {
      lines = lines.filter((line) => !line.repeat);
      continue;
    }
    // At most 16 checks. Greedily use the shortest complete supporting
    // line with the largest gain. Never synthesize a fact from a check.
    let missing = plan.checks.filter(
      (c) =>
        !lines.some(
          (row) => row.kind !== "diffCtrl" && row.kind !== "fence" && row.raw.includes(c),
        ),
    );
    if (!missing.length) continue;
    const ending = plan.newline ? 1 : 0;
    let length = lines.reduce((n, row) => n + row.raw.length + 1, 0);
    const material = plan.material.filter((line) => {
      const bare = line.trimmed.replace(
        /^(?:(?:[-*+]|\d+[.)])\s+|(?:•|\d+、)\s*)?(?:\[[ xX]\]\s+)?/u,
        "",
      );
      return !plan.checks.includes(line.trimmed) && !plan.checks.includes(bare);
    });
    while (missing.length) {
      const separate = lines.at(-1)?.kind === "diffBody" || lines.at(-1)?.kind === "diffCtrl";
      let best: LineInfo | undefined;
      let gain = 0;
      for (const item of material) {
        if (length + item.raw.length + ending + Number(separate) > 8192) continue;
        const matches = missing.filter((c) => item.raw.includes(c)).length;
        if (matches > gain || (matches === gain && best && item.raw.length < best.raw.length)) {
          best = item;
          gain = matches;
        }
      }
      if (!best) break;
      const selected = best;
      if (separate) {
        lines.push({ kind: "empty", raw: "", trimmed: "" });
        length++;
      }
      lines.push(selected);
      length += selected.raw.length + 1;
      missing = missing.filter((c) => !selected.raw.includes(c));
    }
  }
  return lines.map((line) => line.raw).join("\n") + (plan.newline ? "\n" : "");
}

export function observe(input: ProbeInput, output: string): Metrics {
  const src = parseDoc(input.draft),
    dst = parseDoc(output);
  const patch = (lines: LineInfo[]) =>
    lines.filter((l) => l.kind === "diffCtrl" || l.kind === "diffBody").map((l) => l.raw);
  const before = patch(src),
    after = patch(dst);
  const patchLines = before.filter((raw, i) => raw === after[i]).length;
  const duplicates = flatRepeats(dst).size;
  const hits = input.checks.filter((check) =>
    dst.some(
      (item) => item.kind !== "fence" && item.kind !== "diffCtrl" && item.raw.includes(check),
    ),
  );
  const preserved =
    conserves(src, dst) && patchLines === before.length && before.length === after.length;
  return {
    hits,
    covered: hits.length,
    total: input.checks.length,
    duplicates,
    preserved,
    patchLines,
    patchTotal: before.length,
    chars: output.length,
    lines: dst.filter((l) => l.kind !== "empty").length,
  };
}

export function improves(base: Metrics, candidate: Metrics): boolean {
  if (
    !base.preserved ||
    !candidate.preserved ||
    candidate.total !== base.total ||
    !base.hits.every((h) => candidate.hits.includes(h))
  )
    return false;
  if (candidate.patchLines < base.patchLines || candidate.patchLines < candidate.patchTotal)
    return false;
  if (candidate.covered < base.covered || candidate.duplicates > base.duplicates) return false;
  return candidate.duplicates < base.duplicates || candidate.covered > base.covered;
}
