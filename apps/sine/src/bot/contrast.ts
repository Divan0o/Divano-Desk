export type Variant = "reference" | "general" | "domain" | "combined";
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
type LineInfo = { raw: string; trimmed: string; kind: LineKind; key: string };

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
  let section = 0;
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
      info.push({ raw, trimmed, kind: "fence", key: raw });
      continue;
    }
    if (fm !== null) {
      const mk = fm[1] ?? "";
      const rs = fm[2] ?? "";
      if (mk.charAt(0) !== "`" || !rs.includes("`")) {
        fenceChar = mk.charAt(0);
        fenceLen = mk.length;
        info.push({ raw, trimmed, kind: "fence", key: raw });
        continue;
      }
    }
    if (trimmed.length === 0 && !(diffMode === 2 && raw.startsWith(" "))) {
      diffMode = 0;
      info.push({ raw, trimmed, kind: "empty", key: "" });
      continue;
    }
    if (OBS_HUNK.test(raw)) {
      diffMode = 2;
      info.push({ raw, trimmed, kind: "diffCtrl", key: raw });
      continue;
    }
    if (OBS_DIFF_CTRL.test(raw) || (OBS_DIFF_FILE.test(raw) && !OBS_RULE.test(trimmed))) {
      diffMode = 1;
      info.push({ raw, trimmed, kind: "diffCtrl", key: raw });
      continue;
    }
    if (trimmed === "\\ No newline at end of file") {
      info.push({ raw, trimmed, kind: "diffCtrl", key: raw });
      continue;
    }
    if (diffMode === 2 && (raw.startsWith("+") || raw.startsWith("-") || raw.startsWith(" "))) {
      info.push({ raw, trimmed, kind: "diffBody", key: raw });
      continue;
    }
    diffMode = 0;
    const lm = OBS_LIST.exec(raw);
    if (lm !== null) {
      if (info.at(-1)?.kind !== "list") section++;
      const box = lm[1] ? "[" + lm[1].toLowerCase() + "] " : "";
      info.push({
        raw,
        trimmed,
        kind: "list",
        key:
          section +
          "|" +
          raw.slice(0, raw.length - raw.trimStart().length) +
          box +
          (lm[2] ?? "").replace(/\s+/g, " ").trim(),
      });
    } else {
      info.push({ raw, trimmed, kind: "text", key: trimmed });
    }
  }
  return info;
}

export function prepareProbe(input: ProbeInput, variant: Variant, k: 1 | 2) {
  return {
    variant,
    k,
    prior: input.prior,
    checks: input.checks,
    draft: parseDoc(input.draft),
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
      const seen = new Set<string>();
      const next: LineInfo[] = [];
      for (const line of lines) {
        if (line.kind === "list") {
          if (seen.has(line.key)) continue;
          seen.add(line.key);
        }
        next.push(line);
      }
      lines = next;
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
        lines.push({ kind: "empty", raw: "", key: "", trimmed: "" });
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
  const required = new Set<string>(),
    seen = new Set<string>();
  let pos = 0,
    duplicates = 0;
  for (const item of src) {
    if (item.kind === "empty") continue;
    if (item.kind === "list") {
      if (required.has(item.key)) continue;
      required.add(item.key);
    }
    while (pos < dst.length && dst[pos]?.raw !== item.raw) pos++;
    pos++;
  }
  for (const item of dst)
    if (item.kind === "list") {
      if (seen.has(item.key)) duplicates++;
      seen.add(item.key);
    }
  const hits = input.checks.filter((check) =>
    dst.some(
      (item) => item.kind !== "fence" && item.kind !== "diffCtrl" && item.raw.includes(check),
    ),
  );
  const preserved =
    pos <= dst.length && patchLines === before.length && before.length === after.length;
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
