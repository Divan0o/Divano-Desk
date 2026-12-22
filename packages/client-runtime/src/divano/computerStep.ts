import type { OrchestrationV2ThreadProjection, RuntimeRequestId } from "@t3tools/contracts";
import type { Packet } from "./team.ts";

const actions = {
  inspect: "读取窗口控件",
  apps: "列出应用",
  open: "打开应用",
  screenshot: "截取单个窗口",
  press: "按下控件",
  click: "单击",
  double_click: "双击",
  right_click: "右键单击",
  move: "移动指针",
  drag: "拖动",
  scroll: "滚动",
  type: "输入文字",
  key: "按键",
};
const codexPrompt = 'Allow the t3-code MCP server to run tool "computer_use"?';
const acpPrompt = "Run mcp_t3-code_computer_use";
const safeApp = /^[\p{L}\p{M}\p{N}][- ._+\p{L}\p{M}\p{N}]{0,99}$/u;
const inputKeys = [
  "action",
  "app",
  "observation",
  "element",
  "x",
  "y",
  "toX",
  "toY",
  "delta",
  "text",
  "key",
  "toolSummary",
];
function observedToken(output: unknown) {
  const first: unknown = Array.isArray(output) ? output[0] : output;
  const value = typeof first === "object" && first && "text" in first ? first.text : first;
  return typeof value === "string"
    ? /^observation: ([\da-f-]{36})(?:\s|$)/u.exec(value)?.[1]
    : undefined;
}

function describe(
  input: unknown,
  previous?: OrchestrationV2ThreadProjection["turnItems"][number],
): { label: string; target: string; detail?: string; typed?: string } | undefined {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((k) => !inputKeys.includes(k))
  )
    return;
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(input);
  } catch {
    return;
  }
  if (typeof serialized !== "string" || serialized.length > 6000) return;
  const obj = input as Record<string, unknown>;
  if (Object.hasOwn(obj, "toolSummary") && typeof obj.toolSummary !== "string") return;
  if (typeof obj.action !== "string" || !Object.hasOwn(actions, obj.action)) return;
  const action = obj.action as keyof typeof actions;
  if (action === "apps") return { label: actions[action], target: "可操作的普通应用" };
  if (action === "open" || action === "inspect" || action === "screenshot") {
    if (typeof obj.app !== "string" || !safeApp.test(obj.app)) return;
    return { label: actions[action], target: obj.app };
  }
  if (
    typeof obj.observation !== "string" ||
    !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(obj.observation)
  )
    return;
  if (
    previous?.type !== "dynamic_tool" ||
    previous.status !== "completed" ||
    observedToken(previous.output) !== obj.observation
  )
    return;
  const observed = previous.input as Record<string, unknown> | null;
  if (
    !observed ||
    !["inspect", "screenshot"].includes(String(observed.action)) ||
    typeof observed.app !== "string" ||
    !safeApp.test(observed.app)
  )
    return;
  const step = { label: actions[action], target: observed.app };
  const within = (v: unknown, max: number) =>
    typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max;
  switch (action) {
    case "press":
      return within(obj.element, 199) ? { ...step, detail: "控件 " + obj.element } : undefined;
    case "type":
      return typeof obj.text === "string" &&
        obj.text.length > 0 &&
        obj.text.length <= 2000 &&
        !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(obj.text)
        ? { ...step, typed: obj.text }
        : undefined;
    case "key":
      return typeof obj.key === "string" && /^[a-z+]{1,20}$/u.test(obj.key)
        ? { ...step, detail: "按键 " + obj.key }
        : undefined;
    default: {
      if (!within(obj.x, 1000) || !within(obj.y, 1000)) return;
      let detail = "窗口位置 " + obj.x + "‰ × " + obj.y + "‰";
      if (action === "drag") {
        if (!within(obj.toX, 1000) || !within(obj.toY, 1000)) return;
        detail += " → " + obj.toX + "‰ × " + obj.toY + "‰";
      } else if (action === "scroll") {
        if (
          typeof obj.delta !== "number" ||
          !Number.isInteger(obj.delta) ||
          Math.abs(obj.delta) > 30 ||
          !obj.delta
        )
          return;
        detail += " · " + (obj.delta > 0 ? "向下" : "向上") + Math.abs(obj.delta) + " 行";
      }
      return { ...step, detail };
    }
  }
}

export type ComputerStep = {
  label: string;
  target: string;
  detail?: string;
  typed?: string;
  count: number;
  prompt: string;
  requestId: RuntimeRequestId;
  allowSession: boolean;
};

// Never turn an arbitrary command, user-input card or past receipt into a trusted desktop action.
// Both adapters emit adjacent tool and approval items with distinct nodes in the same provider turn.
export function computerStep(
  projection: OrchestrationV2ThreadProjection | null,
  packet: Packet,
): ComputerStep | undefined {
  if (
    !projection ||
    packet.to === "api" ||
    packet.chairModel ||
    packet.historical ||
    packet.state === "failed" ||
    projection.thread.id !== packet.threadId ||
    projection.thread.providerInstanceId !== packet.to
  )
    return;
  const run = projection.runs.find(
    (r) => r.userMessageId === packet.messageId && r.providerInstanceId === packet.to,
  );
  if (!run || !run.providerThreadId || !["running", "waiting"].includes(run.status)) return;
  const pending = projection.runtimeRequests.filter((r) => r.status === "pending");
  const request = pending[0];
  if (
    pending.length !== 1 ||
    !request ||
    request.responseCapability.type !== "live" ||
    !request.providerTurnId
  )
    return;
  const isCodex = packet.to === "codex";
  const kind = isCodex ? "mcp-elicitation" : "command";
  const prompt = isCodex ? codexPrompt : acpPrompt;
  if (request.kind !== kind) return;
  const items = projection.turnItems.filter(
    (i) =>
      i.runId === run.id &&
      i.threadId === packet.threadId &&
      i.providerThreadId === run.providerThreadId,
  );
  const card = items.find((i) => i.type === "approval_request" && i.requestId === request.id);
  if (
    card?.type !== "approval_request" ||
    card.status !== "waiting" ||
    card.nodeId !== request.nodeId ||
    card.providerTurnId !== request.providerTurnId ||
    card.requestKind !== kind ||
    card.prompt !== prompt ||
    card.fullAccessOverride ||
    card.pushHooks ||
    card.reason ||
    card.options?.some((o) => o.scope || o.warning) ||
    !card.options?.some((o) => o.decision === "accept") ||
    !card.options.some((o) => o.decision === "decline")
  )
    return;
  const active = items.filter(
    (i) => i.type === "dynamic_tool" && ["pending", "running", "waiting"].includes(i.status),
  );
  const tool = active[0];
  const name = isCodex ? "t3-code.computer_use" : acpPrompt;
  if (
    active.length !== 1 ||
    tool?.type !== "dynamic_tool" ||
    tool.toolName !== name ||
    tool.ordinal + 1 !== card.ordinal ||
    tool.providerTurnId !== request.providerTurnId ||
    tool.parentItemId !== null ||
    (card.parentItemId !== null && card.parentItemId !== tool.id)
  )
    return;
  const previous = items.findLast(
    (i) => i.type === "dynamic_tool" && i.toolName === name && i.ordinal < tool.ordinal,
  );
  const step = describe(tool.input, previous);
  if (
    !step ||
    (card.appName &&
      ![step.target, "t3-code", "t3-code.computer_use", "computer_use"].includes(card.appName))
  )
    return;
  const count = items.filter(
    (i) => i.type === "dynamic_tool" && i.toolName === name && i.ordinal <= tool.ordinal,
  ).length;
  return {
    ...step,
    count,
    prompt,
    requestId: request.id,
    allowSession:
      isCodex &&
      card.options.some(
        (o) => o.decision === "acceptForSession" && o.label === "Always allow this session",
      ),
  };
}
