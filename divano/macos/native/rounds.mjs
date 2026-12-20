import { uuid, need } from "./store.mjs";
import {
  proposeRound,
  prepareDelivery,
  recheckBatch,
  recordBatch,
  sendPacket,
} from "./proposal.mjs";
import { finished, packets, responseCommand, sameThread } from "./timeline.mjs";
import { startCheck, installationIntent } from "./checks.mjs";

export async function begin(c, a) {
  need(
    a.nonce &&
      a.id === c.selected &&
      typeof a.text === "string" &&
      a.text.length <= 24000 &&
      !a.text.includes("\0"),
    "请核对当前对话，消息最多 24,000 字。",
  );
  need(!c.preparing && !c.batch, "上一条消息仍在核对。");
  c.preparing = true;
  try {
    const r = a.id ? c.store.room(a.id) : undefined;
    const project = c.projects.get(r?.projectId ?? (a.project || c.scratch));
    need(project, "请选择已连接的工作目录。");
    if (r) need(!r.archived && !r.imported && !r.historyOnly);
    const intent = a.mode === "direct" && !a.preview ? installationIntent(a.text) : null;
    if (a.mode === "check" || intent) {
      startCheck(c, { ...a, target: intent ?? a.target }, project);
      return;
    }
    if (r) await c.refreshRoom(r);
    need(a.id === c.selected && !c.closed);
    const { batch, preview } = proposeRound(c, a, project);
    c.batch = batch;
    if (preview.manual) c.emit("preview", preview);
    else c.emit("prepared", prepareDelivery(c, batch));
  } catch (e) {
    c.batch = null;
    throw e;
  } finally {
    c.preparing = false;
  }
}
export function confirm(c, a) {
  const b = c.batch;
  need(
    b && b.nonce === a.nonce && b.origin === c.selected && a.token === b.token && !b.delivery,
    "本轮核对已经过期。",
  );
  try {
    c.emit("prepared", prepareDelivery(c, b, a.picks));
  } catch (e) {
    c.batch = null;
    throw e;
  }
}
function update(c, id, message, fields) {
  if (c.closed) return;
  const r = c.store.room(id);
  const p = packets(r).find((x) => x.messageId === message);
  need(p && c.active.has(message));
  // The projection may have acknowledged a send before the command response.
  if (p.state !== "sent" || fields.state === "sent") {
    Object.assign(p, fields);
    c.store.save(r);
  }
  c.active.delete(message);
  c.publish();
}
async function deliver(c, b, j) {
  const p = j.packet;
  try {
    await sendPacket(c, b, j);
    update(c, b.room.id, p.messageId, { state: "sent" });
  } catch {
    if (c.active.has(p.messageId)) update(c, b.room.id, p.messageId, { state: "unknown" });
  } finally {
    c.dirty(p.threadId);
    c.later("settle:" + p.messageId, 2000, () => c.dirty(p.threadId));
  }
}
export function dispatch(c, a) {
  const b = c.batch;
  need(
    b && a.nonce === b.nonce && a.token && b.delivery === a.token && b.origin === c.selected,
    "本次发送已经结束。",
  );
  c.batch = null;
  recheckBatch(c, b);
  recordBatch(c, b);
  c.select(b.room.id);
  c.emit("sent", { id: b.room.id, origin: b.origin, nonce: a.nonce, text: b.userText });
  for (const j of b.jobs) {
    if (j.packet.to === "api")
      c.emit("api", {
        id: b.room.id,
        message: j.packet.messageId,
        nonce: a.nonce,
        thread: j.packet.threadId,
      });
    else
      void deliver(c, b, j).catch(() => c.emit("issue", { text: "本机回执未更新，请刷新对话。" }));
  }
}
export function recordAPI(c, a) {
  const room = c.store.room(a.id);
  const packet =
    room &&
    packets(room).find(
      (p) => p.messageId === a.message && p.threadId === a.thread && p.to === "api",
    );
  need(packet?.state === "pending" && c.active.has(a.message), "这条回复已经处理。");
  const valid =
    typeof a.text === "string" &&
    a.text.trim() &&
    a.text.length <= 200000 &&
    !a.text.includes("\0");
  update(c, a.id, a.message, {
    completedAt: Date.now(),
    ...(a.ok && valid
      ? { state: "sent", apiReply: a.text }
      : {
          state: "failed",
          error: a.ok
            ? "API 回复超出可用长度或为空。"
            : String(a.text || "API 请求失败。").slice(0, 1200),
        }),
  });
}
export async function actOnRequest(c, a) {
  const room = c.store.room(a.id);
  need(room && a.id === c.selected && !room.archived && !room.historyOnly && !room.imported);
  c.checkProject(room);
  const p = packets(room).find((p) => p.messageId === a.message);
  need(p);
  if (a.op === "stop" && p.to === "api") {
    need(c.active.has(p.messageId));
    c.emit("cancelAPI", { message: p.messageId });
    return;
  }
  const ticket = a.op === "stop" ? p.messageId : a.token;
  need(ticket && !c.handled.has(ticket), "本次操作已经处理。");
  c.handled.add(ticket);
  let command;
  try {
    const pr = await c.fetchThread(p.threadId, true);
    need(sameThread(room, p, pr) && !c.closed && a.id === c.selected);
    if (a.op === "stop") {
      const run = pr.runs.find(
        (r) => r.id === a.runId && r.userMessageId === p.messageId && r.providerInstanceId === p.to,
      );
      need(run && !finished.has(run.status), "这一轮已结束。");
      command = { type: "run.interrupt", threadId: p.threadId, runId: run.id, holdQueue: true };
    } else command = responseCommand(pr, room, p, a);
    await c.rpc.request("orchestration.dispatchCommand", { ...command, commandId: uuid() });
  } catch (error) {
    if (!command) c.handled.delete(ticket);
    else throw new Error("未收到审批回执，请刷新核实。没有自动重复提交。", { cause: error });
    throw error;
  } finally {
    c.dirty(p.threadId);
    c.publish();
  }
}
