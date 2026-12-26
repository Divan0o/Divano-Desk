// Identical scripted replies for in-process tests and the disposable signed-package peer.
import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

const check = "回退步骤";
const quote = "- 回退步骤须由值班同事复核";
const goal = "按清单整理发布说明，逐项核查。";
const reference = "- 记录发布范围";
const domain = reference + "\n" + quote;
const patches = {
  general: "先按主题分组并复查顺序",
  domain: "逐条核对发布范围和回退步骤",
};
const lesson = "交付发布清单前，按原文逐项核对回退责任。";
const modelRequest = (f, changes = {}) => ({
  botId: f.botId,
  generation: 1,
  key: NodeCrypto.randomUUID(),
  once: true,
  engine: "model",
  goal,
  material: quote,
  checks: [check],
  ...changes,
});
function response(input) {
  const { phase, target } = input;
  switch (phase) {
    case "propose":
      return {
        general: { target, patch: patches.general },
        domain: { target, patch: patches.domain },
      };
    case "reference":
      return reference;
    case "general":
      return reference + "\n- 分组核查";
    case "domain":
      return domain;
    case "compose":
      return {
        behavioral_contrast: [
          { variant: "domain", check, quote, observation: "领域版补全了回退责任的核对要求。" },
        ],
        adopted_variant: "domain",
        composed_md: domain,
      };
    case "reflect":
      return { target, strategy: patches.domain, quote, lesson };
    default:
      throw new Error("unexpected turn");
  }
}

export { check, quote, goal, reference, domain, patches, lesson, modelRequest, response };

if (import.meta.main) {
  const args = process.argv.slice(2);
  const pair = (flag, value) =>
    NodeAssert.ok(args.some((a, i) => a === flag && args[i + 1] === value));
  pair("--model", "gpt-test");
  pair("--sandbox", "read-only");
  for (const flag of ["--ignore-user-config", "--ignore-rules", "--ephemeral", "--no-subagents"])
    NodeAssert.ok(args.includes(flag));
  for (const config of [
    "mcp_servers={}",
    'web_search="disabled"',
    "sandbox_workspace_write.network_access=false",
  ])
    pair("-c", config);
  for (const tool of [
    "computer_use",
    "shell_tool",
    "browser_use",
    "unified_exec",
    "hooks",
    "multi_agent",
    "plugins",
  ])
    pair("--disable", tool);
  const raw = NodeFS.readFileSync(0, "utf8");
  let text;
  if (raw === "离线收件箱测试") text = "离线任务已完成";
  else if (raw.startsWith("复用已批准的经验\n\n")) {
    NodeAssert.ok(raw.includes(lesson));
    text = "仅复用了已审批条目";
  } else {
    const data = JSON.parse(raw);
    NodeFS.appendFileSync(new URL("./harness-turns.log", import.meta.url), data.phase + "\n");
    NodeAssert.equal(data.goal, goal);
    NodeAssert.ok(data.experience.some((line) => line.includes("Ref → 组合")));
    if (data.phase === "reference") NodeAssert.equal(data.patch, undefined);
    if (["general", "domain"].includes(data.phase))
      NodeAssert.equal(data.patch, patches[data.phase]);
    if (data.phase === "compose") NodeAssert.equal(data.answers.domain, domain);
    if (data.phase === "reflect") NodeAssert.equal(data.selected, domain);
    const result = response(data);
    text = typeof result === "string" ? result : JSON.stringify(result);
  }
  for (const frame of [
    { type: "thread.started", thread_id: NodeCrypto.randomUUID() },
    { type: "item.completed", item: { type: "agent_message", text } },
    { type: "turn.completed" },
  ])
    console.log(JSON.stringify(frame));
}
