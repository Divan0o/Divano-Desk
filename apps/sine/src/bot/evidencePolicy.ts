import { trialLimits } from "../../../../packages/contracts/src/sineHarness.ts";
import { need, invalid } from "./guards.ts";
import { harnessText } from "./harnessInput.ts";

// A format change needs an affirmative, single-purpose request. A checklist
// mentioned in passing (or in a prohibition) does not establish that intent.
// Bind the verifier to the immutable authorization, independently of the DB schema.
export const evidenceProtocol = 2;
export const checklistCheck = "清单结构";
export function requestsChecklist(goal: string, checks: readonly string[]) {
  if (checks.some((check) => check !== checklistCheck)) return false;
  const request = goal.normalize("NFKC").trim();
  return (
    (/^按清单整理[\p{L}\p{N}]{1,32},逐项核查[。.]?$/u.test(request) &&
      permitsCoverage(request, [checklistCheck])) ||
    /^(?:请)?(?:(?:把|将)(?:原文|这两行|这些内容|内容|文字))?(?:逐条|逐行)?(?:改成|改为|整理成|整理为|转成|转换为)(?:一份|一个)?(?:清单|列表)[。.]?$/u.test(
      request,
    ) ||
    /^(?:please )?(?:turn|convert|format|organize) (?:the original text|these (?:two )?lines|this text|it) (?:into|as) a (?:checklist|list)\.?$/iu.test(
      request,
    )
  );
}

export function permitsCoverage(goal: string, checks: readonly string[]) {
  // A check cannot override an exclusion. Ambiguous requests get a read-only comparison.
  return (
    checks.length > 0 &&
    !/禁止|切勿|不要|不[可得要需必]|别[把将加]|排除|剔除|去掉|勿|删除|省略|避免|忽略|拒绝|无须|不含|不包括|仅限|只写|\b(?:not|never|without|except|exclude|omit|avoid|remove|no|only|don['’]t)\b/iu.test(
      goal.normalize("NFKC"),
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
