import { trialLimits } from "../../../../packages/contracts/src/sineHarness.ts";
import { need, invalid } from "./guards.ts";
import { harnessText } from "./harnessInput.ts";

// Bind the verifier to the immutable authorization, independently of the DB schema.
export const evidenceProtocol = 2;
export const checklistCheck = "清单结构";
// A checklist mentioned in passing does not establish a formatting request.
export function requestsChecklist(goal: string, checks: readonly string[]) {
  if (checks.some((check) => check !== checklistCheck)) return false;
  const request = goal.normalize("NFKC").trim();
  return (
    (/^按清单整理[\p{L}\p{N}]{1,32},逐项核查[。.]?$/u.test(request) && !excludesContent(request)) ||
    /^(?:请)?(?:(?:把|将)(?:原文|这两行|这些内容|内容|文字))?(?:逐条|逐行)?(?:改成|改为|整理成|整理为|转成|转换为)(?:一份|一个)?(?:清单|列表)[。.]?$/u.test(
      request,
    ) ||
    /^(?:please )?(?:turn|convert|format|organize) (?:the original text|these (?:two )?lines|this text|it) (?:into|as) a (?:checklist|list)\.?$/iu.test(
      request,
    )
  );
}

function excludesContent(value: string) {
  const normalized = value.normalize("NFKC").toLowerCase();
  const compact = normalized.replace(/[\s\p{P}]/gu, "");
  return (
    /[?？]/u.test(value) ||
    /不|禁|勿|排除|剔除|去掉|删除|删去|去除|省略|避免|忽略|跳过|略过|缺省|拒绝|无[须需]|仅|只[要需写许能保限核列留收]|除去|除了|别[把将加写放列]|原样|维持现状/u.test(
      compact,
    ) ||
    /\b(?:not|never|without|except|exclud\w*|omit\w*|avoid\w*|remov\w*|no|only|skip\w*|leav(?:e|ing) out|keep unchanged|cannot|don['’]?t|mustn['’]?t)\b/u.test(
      normalized,
    )
  );
}

// Only credit an explicit direction to check or organize content. Keywords
// alone cannot turn an exclusion, a question or an observation into a goal.
export function permitsCoverage(goal: string, checks: readonly string[]) {
  if (
    !checks.length ||
    checks.includes(checklistCheck) ||
    excludesContent(goal) ||
    checks.some(excludesContent)
  )
    return false;
  const request = goal.normalize("NFKC").trim();
  return (
    /^(?:请|请帮我|帮我)?(?:继续|逐项|逐条|按清单|按原文|按材料|根据材料|对照材料)*(?:核对|核验|核实|核查|复核|检查|确认|整理|列出|补充|补齐|覆盖|对照|汇总|审查|校验|校对|总结|归纳)/u.test(
      request,
    ) ||
    /^(?:please )?(?:verify|check|cross-check|review|include|organize|summarize|list|complete|add|cover)\b/iu.test(
      request,
    )
  );
}

type Choice = { target: string; quote: string; strategy: string; lesson: string };
export function evidenceLesson(check: string) {
  return check === checklistCheck
    ? "核对原文与清单结构，逐条对照原始材料确认条目清晰且无遗漏或改写。"
    : harnessText("对照原始材料逐项复核“" + check + "”，确认内容与原文一致。", trialLimits.lesson);
}

// Return only a locally derived instruction. A valid citation cannot endorse
// arbitrary advice, an invented measurement, or a different strategy's lesson.
export function selectReflection(choices: readonly Choice[], response: Choice) {
  const match = choices.find(
    (c) =>
      c.target === response.target &&
      c.quote === response.quote &&
      c.strategy === response.strategy &&
      c.lesson === response.lesson,
  );
  need(match, invalid);
  return match;
}
