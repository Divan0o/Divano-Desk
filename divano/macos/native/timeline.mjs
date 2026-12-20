import {
  responseFor,
  targetId,
  names,
  matchesWorkspace,
} from "../../../apps/web/src/divano/team.ts";
import { computerStep } from "../../../apps/web/src/divano/computerStep.ts";
import { look, primaryBotId } from "../../../apps/web/src/divano/profiles.ts";
import { digest, need } from "./store.mjs";

export const finished = new Set(["completed", "interrupted", "failed", "cancelled", "rolled_back"]);
export const titleOf = (room) => (room.title || room.goal).split("\n")[0].slice(0, 64);
export const packets = (room) => room.entries.flatMap((e) => e.packets);
export const threads = (room) => [
  ...new Set(
    packets(room)
      .filter((p) => p.to !== "api")
      .map((p) => p.threadId),
  ),
];
export const portrait = (person) =>
  person.id === primaryBotId ? { face: "fern", wave: "sine" } : look(person);
export function personOf(room, packet) {
  const found = room.agents?.find((p) => p.id === targetId(packet));
  if (found) return { ...found, ...portrait(found) };
  return {
    id: targetId(packet),
    name: (packet.chairModel ? "主持 · " : "") + names[packet.to],
    member: packet.to,
    face: packet.to === "codex" ? "tide" : "ember",
    wave: packet.to === "codex" ? "triangle" : "pulse",
  };
}
export function sameThread(room, p, pr) {
  const t = pr?.thread;
  return (
    !!t &&
    t.id === p.threadId &&
    t.projectId === room.projectId &&
    t.providerInstanceId === p.to &&
    !!t.modelSelection &&
    t.modelSelection.instanceId === p.to &&
    matchesWorkspace(room, t.worktreePath)
  );
}
export function checkResumption(room, p, projection, model) {
  need(sameThread(room, p, projection), "模型会话或项目已变化，请新建对话。");
  const t = projection.thread;
  need(
    !t.deletedAt &&
      !t.archivedAt &&
      t.runtimeMode === "approval-required" &&
      t.modelSelection.model === model,
    "模型、授权或原会话已变化，请新建对话。",
  );
  need(
    !projection.runs.some((r) => !finished.has(r.status)) &&
      !projection.runtimeRequests.some((req) => req.status === "pending"),
    "这位助手仍在工作或等待你的答复。",
  );
  need(
    projection.runs.some((r) => r.userMessageId === p.messageId && r.providerInstanceId === p.to),
    "上一条尚未确认送达，请先核实。",
  );
}
const decisions = {
  accept: "允许一次",
  decline: "拒绝",
  cancel: "取消",
  acceptForSession: "本次会话允许",
  acceptAlways: "始终允许",
};
function approvalChoice(item, provider) {
  const defaults = [{ decision: "accept" }, { decision: "decline" }, { decision: "cancel" }];
  return (item.options ?? defaults)
    .filter((opt) => Object.hasOwn(decisions, opt.decision))
    .map((opt) => {
      const remember = opt.decision === "acceptAlways" || opt.decision === "acceptForSession";
      let label = decisions[opt.decision];
      if (opt.scope === "project") label = "本项目始终允许";
      else if (remember && provider === "antigravity") label = "记住此选择";
      return {
        id: opt.decision,
        label,
        scope: remember ? opt.label || label : "",
        warning: opt.warning ?? "",
      };
    });
}
function requestFor(projection, p, run, item, r) {
  if (
    item.runId !== run.id ||
    item.threadId !== p.threadId ||
    item.requestId !== r.id ||
    item.nodeId !== r.nodeId ||
    r.providerTurnId !== item.providerTurnId ||
    item.status !== "waiting"
  )
    return;
  const input = item.type === "user_input_request";
  if (!input && item.type !== "approval_request") return;
  const capable =
    r.responseCapability?.type === "live" || (input && r.responseCapability?.type === "message");
  const computer = computerStep(projection, p);
  const command = projection.turnItems.findLast(
    (x) =>
      x.runId === run.id &&
      x.type === "command_execution" &&
      x.status !== "completed" &&
      x.providerTurnId === item.providerTurnId,
  );
  const full = [
    item.prompt,
    item.reason,
    command?.command,
    item.pushHooks ? JSON.stringify(item.pushHooks) : null,
  ]
    .filter((v, i, list) => typeof v === "string" && v.trim() && list.indexOf(v) === i)
    .join("\n");
  const questions = input
    ? item.questions.map((q) => ({
        id: q.id,
        text: q.question,
        header: q.header,
        multiple: q.multiSelect === true,
        required: q.required !== false,
        minimum: q.minSelections ?? 1,
        custom: q.allowCustomAnswer !== false || !q.options.length,
        options: q.options.map((o) => ({
          id: o.value ?? o.label,
          label: o.label,
          detail: o.description ?? "",
        })),
      }))
    : [];
  const options = input ? [] : approvalChoice(item, p.to);
  return {
    id: r.id,
    token: digest(
      JSON.stringify([p.threadId, p.messageId, run.id, r.id, r.responseCapability, item]),
    ),
    available: capable,
    title: input
      ? "需要你答复"
      : computer
        ? "电脑操作审批"
        : item.requestKind === "command"
          ? "命令审批"
          : item.requestKind === "file-change"
            ? "文件变更审批"
            : "工具审批",
    text: computer
      ? [computer.label, computer.target, computer.detail, computer.typed, full]
          .filter(Boolean)
          .join("\n")
      : full,
    options,
    questions,
  };
}
export function requests(pr, p, run) {
  if (!run || finished.has(run.status)) return [];
  return pr.runtimeRequests
    .filter((r) => r.status === "pending")
    .flatMap((r) => {
      const card = pr.turnItems.find(
        (x) =>
          x.requestId === r.id &&
          (x.type === "approval_request" || x.type === "user_input_request"),
      );
      if (!card) return [];
      const result = requestFor(pr, p, run, card, r);
      return result ? [result] : [];
    });
}
export function responseCommand(projection, room, packet, action) {
  need(
    sameThread(room, packet, projection) && projection.thread.runtimeMode === "approval-required",
  );
  const run = projection.runs.find(
    (r) => r.userMessageId === packet.messageId && r.providerInstanceId === packet.to,
  );
  const req = requests(projection, packet, run).find(
    (r) => r.id === action.request && r.token === action.token,
  );
  need(req?.available, "审批已经失效或处理过，请检查最新状态。");
  const command = { type: "runtime-request.respond", threadId: packet.threadId, requestId: req.id };
  if (req.questions.length) {
    const answers = Object.create(null);
    for (const q of req.questions) {
      const values = action.answers?.[q.id] ?? [];
      need(
        Array.isArray(values) &&
          values.every((v) => typeof v === "string" && v.trim() && v.length <= 12000),
      );
      need(!q.required || values.length >= q.minimum, "请先填写所需的答复。");
      if (values.length === 0) continue;
      need(q.multiple || values.length === 1);
      need(
        q.custom || values.every((v) => q.options.some((o) => o.id === v)),
        "请选择列出的选项。",
      );
      answers[q.id] = q.multiple ? values : values[0];
    }
    return { ...command, answers };
  }
  need(
    req.options.some((o) => o.id === action.decision),
    "已经无法使用这项审批，请重新查看。",
  );
  return { ...command, decision: action.decision };
}
function traceInfo(pr, run) {
  if (!run) return {};
  const actions = [];
  let progress = "",
    error = "";
  for (const item of pr.turnItems) {
    if (item.runId !== run.id) continue;
    if (item.type === "command_execution" && item.command) actions.push("命令\n" + item.command);
    else if (item.type === "file_change")
      actions.push([item.fileName, item.diffStr?.slice(0, 12000)].filter(Boolean).join("\n"));
    else if (item.type === "mcp_tool_call" && item.tool) actions.push("工具 · " + item.tool);
    else if (item.type === "assistant_message" && item.phase === "commentary" && !item.parentItemId)
      progress = item.text ?? "";
    else if (item.type === "error") error = item.message ?? item.text ?? "";
  }
  return {
    detail: actions.slice(-20).join("\n\n").slice(-48000),
    progress: progress.slice(-1600),
    error: error || run.error?.message || "",
  };
}
export function viewOf(room, projected, { active = new Set(), loaded = false } = {}) {
  const rows = [];
  let time = room.created,
    activeCount = 0,
    pending = 0,
    uncertain = false;
  const owners = [];
  for (const entry of room.entries) {
    time = Math.max(time, entry.time);
    rows.push({ id: entry.id, role: "user", body: entry.text, time: entry.time, kind: entry.kind });
    for (const p of entry.packets) {
      const person = personOf(room, p);
      const api = p.to === "api";
      const raw = projected.get(p.threadId);
      const pr = sameThread(room, p, raw) ? raw : null;
      const run = pr?.runs.find(
        (r) => r.userMessageId === p.messageId && r.providerInstanceId === p.to,
      );
      const resp = responseFor(p, pr);
      const cards = requests(pr, p, run);
      const trace = traceInfo(pr, run);
      let state =
        resp?.status ??
        (p.state === "failed"
          ? "failed"
          : active.has(p.messageId)
            ? "sending"
            : !loaded && !api
              ? "loading"
              : "unverified");
      if (cards.length) state = "waiting";
      if (state === "unverified" || state === "loading") uncertain = true;
      const isBusy = !finished.has(state) && state !== "loading" && state !== "unverified";
      if (isBusy) activeCount++;
      if (cards.length || state === "waiting") pending++;
      if (isBusy) owners.push({ thread: p.threadId, product: p.to, alias: person.name });
      const completed =
        Date.parse(run?.completedAt?.toJSON?.() ?? run?.completedAt ?? "") ||
        p.completedAt ||
        entry.time;
      time = Math.max(time, completed);
      const failure =
        state === "failed"
          ? p.error || trace.error || "执行未完成，可核对后重新发送。"
          : state === "unverified"
            ? "送达状态待核实，未自动重发。"
            : state === "interrupted"
              ? "已停止本轮。"
              : state === "cancelled"
                ? "本轮已取消。"
                : "";
      rows.push({
        id: p.messageId,
        role: "assistant",
        kind: entry.kind,
        expanded: entry.expanded === true,
        owner: person.id,
        name: person.name,
        face: person.face,
        wave: person.wave,
        member: p.to,
        model:
          p.chatModel ??
          p.chairModel ??
          p.model ??
          pr?.thread.modelSelection.model ??
          person.model ??
          "",
        state,
        time: completed,
        body: resp?.text || (isBusy ? trace.progress : "") || "",
        error: failure,
        detail: trace.detail ?? "",
        task: p.chatModel ? "" : p.body,
        requests: cards,
        thread: p.threadId,
        canStop: isBusy && !!(api || run),
        runId: run?.id,
      });
    }
  }
  for (const row of room.local ?? []) {
    rows.push(row);
    if (row.localCheck) pending++;
    if (row.localToken) activeCount++;
    time = Math.max(time, row.time);
  }
  if (room.local?.length) rows.sort((a, b) => a.time - b.time);
  const state = pending
    ? "waiting"
    : activeCount
      ? "running"
      : uncertain
        ? "unverified"
        : rows.at(-1)?.state === "failed"
          ? "failed"
          : "idle";
  return { rows, time, state, activeCount, pending, uncertain, owners };
}
