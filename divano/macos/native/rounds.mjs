import { connectionStamp, providerOf } from "./catalog.mjs";
import { resolveRequestProject } from "./contacts.mjs";
import { identity, verifyPacketIdentity } from "./context.mjs";
import { uuid, need, localError } from "./store.mjs";
import {
  cardReplyId,
  proposeRound,
  prepareDelivery,
  recheckBatch,
  recordBatch,
  sendPacket,
} from "./proposal.mjs";
import {
  apiFailureMessage,
  controlStatus,
  finished,
  isReadOnlyRoom,
  normalizeAPIFailure,
  packets,
  responseCommand,
  sameThread,
  runFor,
} from "./timeline.mjs";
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
  if (c.batch && !c.batch.delivery && !c.batch.confirming && c.batch.expires <= Date.now()) {
    c.batch = null;
  }
  need(!c.preparing && !c.batch, "上一条消息仍在核对。");
  need(!c.unsavedDrafts?.has(c.selected), "当前草稿尚未保存，请先重试保存后再发送。");
  const token = { nonce: a.nonce, id: a.id, abandoned: false };
  c.preparing = token;
  try {
    const r = a.id ? c.store.room(a.id) : undefined;
    if (a.id) need(r);
    const project = resolveRequestProject(c, r, a.project);
    if (r) need(!r.archived && !isReadOnlyRoom(r, c.store.environment), "这段对话仅供查阅。");
    const savedDraft = c.store.get("draft:" + (a.id || ""));
    const replyID = cardReplyId(a, savedDraft);
    const intent =
      a.mode === "direct" && !a.preview && !replyID ? installationIntent(a.text) : null;
    if (a.mode === "check" || intent) {
      need(!a.contexts, "本地检查不会附带上下文。请先取消本轮交接或点预览消息与记忆。");
      startCheck(c, { ...a, target: intent ?? a.target }, project);
      return;
    }
    if (["goal", "resume", "repair"].includes(a.mode)) await c.refreshConfig();
    if (token.abandoned || c.preparing !== token) return;
    if (r) await c.refreshRoom(r, false);
    if (token.abandoned || c.preparing !== token) return;
    need(a.id === c.selected && !c.closed);
    need(!c.unsavedDrafts?.has(c.selected), "当前草稿尚未保存，请先重试保存后再发送。");
    const currentDraft = c.store.get("draft:" + (a.id || ""));
    const currentReplyID = cardReplyId(a, currentDraft);
    if (!["resume", "repair"].includes(a.mode) && !(a.mode === "goal" && a.goalAction !== "set")) {
      if (savedDraft?.replyToCard) {
        need(
          currentDraft &&
            currentDraft.replyToCard === savedDraft.replyToCard &&
            currentDraft.draftRevision === savedDraft.draftRevision &&
            currentDraft.draftVersion === savedDraft.draftVersion &&
            currentDraft.text === savedDraft.text &&
            currentReplyID === replyID,
          "卡片草稿已变化，请重新核对。",
        );
      } else if (currentDraft?.replyToCard) {
        need(false, "卡片草稿已变化，请重新核对。");
      }
    }
    const { batch, preview } = proposeRound(c, a, project, {
      savedDraft: currentDraft,
      replyID: currentReplyID,
    });
    c.batch = batch;
    if (preview.manual) c.emit("preview", preview);
    else c.emit("prepared", prepareDelivery(c, batch));
  } catch (e) {
    if (c.preparing === token) c.batch = null;
    if (token.abandoned) return;
    throw e;
  } finally {
    if (c.preparing === token) c.preparing = false;
  }
}
export async function confirm(c, a) {
  const b = c.batch;
  need(
    b &&
      b.nonce === a.nonce &&
      b.origin === c.selected &&
      a.token === b.token &&
      !b.delivery &&
      !b.confirming,
    "本轮核对已经过期。",
  );
  b.confirming = true;
  try {
    if (b.origin) {
      const current = c.store.room(b.room.id);
      need(
        current && !current.archived && !isReadOnlyRoom(current, c.store.environment),
        "这段对话仅供查阅。",
      );
    }
    // Completed source threads are not normally subscribed. Refresh just the
    // quoted receipts and card sources before accepting, never replay a provider turn.
    const refs = new Set(b.jobs.flatMap((j) => (j.packet.references ?? []).map((r) => r.anchor)));
    if (b.cardDraft) refs.add(b.cardDraft.replyToCard);
    if (refs.size) {
      const sources = new Set(
        packets(b.room)
          .filter((p) => p.to !== "api" && refs.has(p.messageId))
          .map((p) => p.threadId),
      );
      await Promise.all([...sources].map((id) => c.fetchThread(id, true)));
      need(c.batch === b && b.origin === c.selected, "本轮核对已过期。");
    }
    c.emit("prepared", prepareDelivery(c, b, a.picks));
  } catch (e) {
    if (c.batch === b) c.batch = null;
    throw e;
  }
}
function update(c, id, message, fields) {
  if (c.closed) return;
  const r = c.store.room(id);
  const p = packets(r).find((x) => x.messageId === message);
  need(p && c.active.has(message));
  // The projection may have acknowledged a send before the command response.
  try {
    if (p.state !== "sent" || fields.state === "sent") {
      Object.assign(p, fields);
      c.store.save(r);
    }
  } finally {
    // A lost write must not pin "sending" or trigger a second delivery.
    c.active.delete(message);
    c.publish();
  }
}
async function deliver(c, b, j) {
  const p = j.packet;
  let state = "sent";
  try {
    await sendPacket(c, b, j);
  } catch {
    state = "unknown";
  }
  try {
    if (c.active.has(p.messageId)) update(c, b.room.id, p.messageId, { state });
  } finally {
    c.recover([p.threadId]);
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
  const draftCleared =
    typeof b.consumedText === "string" ||
    (b.userText !== null && !!b.pendingDraft && !c.store.get("draft:" + b.room.id));
  c._lastDispatchReceipt = {
    id: b.room.id,
    origin: b.origin,
    nonce: a.nonce,
    draftCleared,
  };
  c.showSelected(b.room.id);
  c.emit("sent", {
    id: b.room.id,
    origin: b.origin,
    nonce: a.nonce,
    text: b.consumedText ?? b.userText,
  });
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
  const hasConflict = a.failure !== undefined || a.status !== undefined;
  const isSuccess = a.ok === true && !hasConflict;
  const valid =
    isSuccess &&
    typeof a.text === "string" &&
    a.text.trim() &&
    a.text.length <= 200000 &&
    !a.text.includes("\0");
  if (valid) {
    update(c, a.id, a.message, {
      completedAt: Date.now(),
      state: "sent",
      apiReply: a.text,
    });
    return;
  }
  const info = isSuccess
    ? normalizeAPIFailure("replyInvalid", undefined)
    : a.ok === false && a.failure !== "replyInvalid"
      ? normalizeAPIFailure(a.failure, a.status)
      : normalizeAPIFailure("unknown", undefined);
  update(c, a.id, a.message, {
    completedAt: Date.now(),
    state: info.state,
    apiFailure: info.kind,
    ...(info.status === undefined ? {} : { apiStatus: info.status }),
    error: apiFailureMessage(info.kind, info.status),
  });
}
export async function actOnRequest(c, a) {
  const room = c.store.room(a.id);
  need(
    room && a.id === c.selected && !room.archived && !isReadOnlyRoom(room, c.store.environment),
    "这段对话仅供查阅。",
  );
  c.checkProject(room);
  let p = packets(room).find((p) => p.messageId === a.message);
  need(p);
  const stop = a.op === "stop";
  const ticket = stop ? p.messageId : a.token;
  need(ticket && !c.handled.has(ticket) && !p.stop, "本次操作已经处理。");
  const previous = stop ? p.retryStop : p.answers?.[a.request];
  need(!previous || previous.retryToken, "已提交过这项答复，请核对状态。");
  const commandId = previous?.commandId ?? uuid();
  c.handled.add(ticket);
  c.submitting.add(commandId);
  let committed = false;
  try {
    if (stop && p.to === "api") {
      need(c.active.has(p.messageId));
      p.stop = { commandId };
      c.store.save(room);
      committed = true;
      c.emit("cancelAPI", { message: p.messageId });
      return;
    }
    if (stop) {
      const shown = c.projected.get(p.threadId);
      const target = runFor(p, shown);
      need(
        sameThread(room, p, shown) &&
          shown.thread.runtimeMode === "approval-required" &&
          target &&
          target.id === a.runId &&
          !finished.has(target.status) &&
          (a.stopToken ?? "") === (p.retryStop?.retryToken ?? ""),
        "这一轮已变化，请重新核对。",
      );
      // Persist the owner's choice before a slow/offline read. A crash in this
      // phase proves no interrupt was sent. Recovery can offer a manual retry.
      p.stop = { commandId, runId: target.id, checking: !previous?.commandId };
      delete p.retryStop;
      c.store.save(room);
      c.controlRooms.set(p.threadId, room.id);
      committed = true;
      c.publish();
    }
    const pr = await c.fetchThread(p.threadId, true);
    need(!c.closed && (stop || a.id === c.selected));
    const current = c.store.room(a.id);
    need(
      current && !current.archived && !isReadOnlyRoom(current, c.store.environment),
      "这段对话仅供查阅。",
    );
    c.checkProject(current);
    p = packets(current).find((x) => x.messageId === a.message);
    need(
      p &&
        (stop ? p.stop?.commandId === commandId : !p.stop) &&
        sameThread(current, p, pr) &&
        pr.thread.runtimeMode === "approval-required",
    );
    const run = runFor(p, pr);
    if (stop && run?.id === a.runId && finished.has(run.status)) return;
    need(run && !finished.has(run.status), "这一轮已结束。");
    // A missing receipt can arrive after the retry button was rendered.
    if (previous?.commandId)
      need(
        controlStatus(pr, commandId, stop ? "run.interrupt" : "runtime-request.respond") ===
          "missing",
        "原请求状态已变化，请重新核对。",
      );
    let command;
    if (stop) {
      need(run.id === a.runId, "这一轮已变化。");
      p.stop = { commandId, runId: run.id };
      command = { type: "run.interrupt", threadId: p.threadId, runId: run.id, holdQueue: true };
    } else {
      const currentOwner = p.contextOwner ? identity(c, { member: p.to }, undefined) : "";
      const currentStamp = p.connection ? connectionStamp(c.home, providerOf(c.cfg, p.to)) : "";
      const identityState = verifyPacketIdentity(p, currentOwner, currentStamp);
      need(identityState !== "unbound", "原账号未确认，请先核对授权。");
      need(identityState === "ok", "原账号已变化，请先核对授权。");
      need(
        p.answers?.[a.request]?.retryToken === previous?.retryToken &&
          (!previous || previous.runId === run.id),
        "审批状态已更新，请重新核对。",
      );
      command = responseCommand(pr, current, p, a);
      p.answers = { ...p.answers, [a.request]: { commandId, runId: run.id } };
    }
    // Commit intent before dispatch, including the crash gap before the first byte leaves.
    c.store.save(current);
    c.controlRooms.set(p.threadId, current.id);
    committed = true;
    c.publish();
    await c.rpc.request("orchestration.dispatchCommand", { ...command, commandId });
  } catch (error) {
    if (committed)
      throw localError(
        stop
          ? "停止待确认。将核对原任务，不会自动重发。"
          : "未收到审批回执，请刷新核实。没有自动重复提交。",
        { cause: error },
      );
    throw error;
  } finally {
    c.handled.delete(ticket);
    c.submitting.delete(commandId);
    if (p && p.to !== "api") {
      if (committed) c.recover([p.threadId]);
      else c.dirty(p.threadId);
    }
    c.publish();
  }
}
