import {
  improves,
  observe,
  prepareProbe,
  probeText,
  type Metrics,
  type ProbeInput,
  type Recipe,
  type Variant,
} from "./contrast.ts";
import { invalid, need, text } from "./guards.ts";
import { harnessText, type TrialInput } from "./harnessInput.ts";

const VARIANTS: readonly Variant[] = ["reference", "general", "domain", "combined"];
const LABEL: Record<Variant, string> = {
  reference: "Ref",
  general: "通用",
  domain: "领域",
  combined: "组合",
};
const RANK: Record<Variant, number> = { reference: 0, general: 1, domain: 2, combined: 3 };
const RECIPE_LABEL: Record<Recipe, string> = { dedupe: "去重", coverage: "补漏" };
// Group only measured counters. Raw drafts, material and outputs always
// pass the unchanged privacy checks, including the four-digit code rule.
const count = new Intl.NumberFormat("zh-CN", { useGrouping: true }).format;
const ACTION_LABEL: Record<TrialInput["actions"][number], string> = {
  "provider.send": "模型发送",
  "external.send": "外部发送",
  "worktree.merge": "工作树合并",
  "file.delete": "文件删除",
  "computer.use": "电脑操作",
};

export function behavioralContrast(
  p: TrialInput,
  input: ProbeInput,
  outputs: readonly string[],
): {
  adopted: Variant;
  summary: string;
  composed: string;
  recipes: Recipe[];
  evidence: string;
  instruction: string;
} {
  need(p.k === 1 || p.k === 2, invalid);
  const [refOut, genOut, domOut] = outputs;
  need(
    outputs.length === 3 && refOut !== undefined && genOut !== undefined && domOut !== undefined,
    invalid,
  );
  need(refOut === probeText(prepareProbe(input, "reference", p.k)), invalid);
  need(genOut === probeText(prepareProbe(input, "general", p.k)), invalid);
  need(domOut === probeText(prepareProbe(input, "domain", p.k)), invalid);

  const composed = harnessText(probeText(prepareProbe(input, "combined", p.k)));
  const metrics: Record<Variant, Metrics> = {
    reference: observe(input, refOut),
    general: observe(input, genOut),
    domain: observe(input, domOut),
    combined: observe(input, composed),
  };
  const base = metrics.reference;
  const realImproved = (["general", "domain"] as const).filter((v) => improves(base, metrics[v]));
  const bestRealCov = Math.max(base.covered, ...realImproved.map((v) => metrics[v].covered));
  const bestRealDup = Math.min(base.duplicates, ...realImproved.map((v) => metrics[v].duplicates));
  const combinedOk =
    realImproved.length > 0 &&
    improves(base, metrics.combined) &&
    metrics.combined.hits.every((hit) => realImproved.some((v) => metrics[v].hits.includes(hit))) &&
    metrics.combined.covered <= bestRealCov &&
    metrics.combined.duplicates >= bestRealDup;
  const candidates: Variant[] = [
    ...realImproved,
    ...(combinedOk ? (["combined"] as const) : []),
  ].sort(
    (a, b) =>
      metrics[b].covered - metrics[a].covered ||
      metrics[a].duplicates - metrics[b].duplicates ||
      RANK[a] - RANK[b],
  );

  const best = candidates[0];
  const adopted: Variant =
    p.adopt === "reference"
      ? "reference"
      : p.adopt === "auto"
        ? (best ?? "reference")
        : candidates.includes(p.adopt)
          ? p.adopt
          : "reference";

  const prior = new Set<Recipe>(input.prior);
  const recipes: Recipe[] = [];
  let evidence = "";
  let instruction = "";
  if (adopted !== "reference") {
    const win = metrics[adopted];
    if (win.duplicates < base.duplicates && !prior.has("dedupe")) recipes.push("dedupe");
    if (win.covered > base.covered && !prior.has("coverage")) recipes.push("coverage");
    evidence = text(
      `Ref → ${LABEL[adopted]} · 重复 ${count(base.duplicates)}→${count(win.duplicates)}，命中 ${base.covered}/${base.total}→${win.covered}/${win.total}，补丁 ${count(base.patchLines)}/${count(base.patchTotal)}→${count(win.patchLines)}/${count(win.patchTotal)}`,
      200,
      true,
    );
    const items: string[] = [];
    if (win.duplicates < base.duplicates)
      items.push("仅合并平面无序清单中连续且完全相同的单行条目，保留层级和顺序");
    if (win.covered > base.covered) items.push("仅用材料中的原句补齐遗漏的检查项");
    items.push("逐行核对原文与补丁，确保没有遗漏");
    instruction = text(`${items.join("。")}。`, 200, true);
  }

  const steps: Record<Variant, string> = {
    reference: "无额外步骤",
    general: p.k === 2 ? "去重→补漏" : "去重",
    domain: p.k === 2 ? "补漏→去重" : "补漏",
    combined: "本地组合修订",
  };
  const priorText = input.prior.length
    ? `是（${[...new Set(input.prior)].map((r) => RECIPE_LABEL[r]).join("+")}）`
    : "否";
  const reason =
    adopted !== "reference"
      ? `建议采用${LABEL[adopted]}结果`
      : p.adopt === "reference"
        ? "按选择保留基线"
        : realImproved.length === 0
          ? "两项候选均未改善，保留基线"
          : `所选方案未得到实测支持，保留基线`;
  // A previous provider receipt is evidence only. Its delivery can never
  // become part of a read-only worker plan.
  const dryRuns = new Set(p.actions);
  if (p.jobId) dryRuns.add("provider.send");
  const actionLabels = [...dryRuns].map((a) => ACTION_LABEL[a]);
  const lines = [
    `${p.mode === "parallel" ? "并行" : "串行"}，k=${p.k} · 复用已批准经验 ${priorText}`,
    ...VARIANTS.map((v) => {
      const m = metrics[v];
      return `${LABEL[v]}（${steps[v]}） · 字面命中 ${m.covered}/${m.total}，重复 ${count(m.duplicates)}，补丁 ${count(m.patchLines)}/${count(m.patchTotal)}，原文${m.preserved ? "保留" : "未保留"}，${count(m.lines)} 行`;
    }),
    reason,
    ...(actionLabels.length
      ? [`仅干跑（已拦截 ${actionLabels.length} 项） · ${actionLabels.join("、")}`]
      : []),
  ];
  return {
    adopted,
    summary: text(lines.join("\n"), 1000, true),
    composed,
    recipes,
    evidence,
    instruction,
  };
}
