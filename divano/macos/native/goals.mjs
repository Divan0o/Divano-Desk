import { digest, need } from "./store.mjs";
import { previousPacket } from "./context.mjs";
import { accountStamp, connectionStamp, providerOf } from "./catalog.mjs";
import { finished, packets, personOf, runFor, sameThread } from "./timeline.mjs";

const labels = {
  set: "设置持续目标",
  pause: "暂停目标",
  resume: "继续目标",
  clear: "清除目标",
};
export function objective(a) {
  need(Object.hasOwn(labels, a.goalAction), "请从持续目标面板选择操作。");
  if (a.goalAction !== "set") return labels[a.goalAction];
  need(a.text.trim() && a.text.length <= 3400, "请将目标控制在 3400 字内。");
  need(
    typeof a.acceptance === "string" &&
      a.acceptance.trim() &&
      a.acceptance.length <= 1000 &&
      !a.acceptance.includes("\0"),
    "请填写验收标准，最多 1000 字。",
  );
  need(
    !a.budget || (Number.isSafeInteger(a.budget) && a.budget > 0 && a.budget <= 100000000),
    "请填写有效的用量提醒。",
  );
  return a.text.trim() + "\n\n验收标准\n" + a.acceptance.trim();
}

function current(pr) {
  return pr?.providerThreads?.find(
    (t) =>
      t.id === pr.thread.activeProviderThreadId &&
      t.providerInstanceId === pr.thread.providerInstanceId &&
      (!t.appThreadId || t.appThreadId === pr.thread.id),
  )?.goal;
}
function busy(pr) {
  return pr.runs.some((run) => !finished.has(run.status));
}
function key(goal, pr) {
  return digest(JSON.stringify([pr?.thread.activeProviderThreadId, goal?.objective, goal?.status]));
}
function currentKey(goal, pr, original) {
  // A second goal with the same wording has a different owner-approved set operation.
  return digest(JSON.stringify([key(goal, pr), original.messageId]));
}

export function prepareGoal(c, room, j, a, brief) {
  const p = j.packet;
  const type = a.goalAction;
  need(j.model.picked.goals, "这条连接没有报告持续目标能力。未发送任何消息。");
  need(type === "set" || p.to === "codex", "这条连接只支持设置目标，可在执行时停止本轮。");
  need(j.stamp, "无法核实当前账号，请重新连接。");
  const pr = c.projected.get(p.threadId);
  const g = current(pr);
  j.goalAccount = accountStamp(providerOf(c.cfg, p.to));
  if (type === "set") {
    need(!g || g.status === "complete", "原目标尚未结束，请先核对或清除。");
    const value = p.body + "\n\n" + brief;
    need([...value].length <= 4000, "目标、验收标准和职责合计过长，请缩短。");
    p.control = {
      type,
      acceptance: a.acceptance.trim(),
      budget: a.budget || 0,
      identity: j.stamp,
      account: j.goalAccount || undefined,
      objective: digest(value),
    };
    j.controlText = "/goal " + value;
  } else {
    const existing = packets(room).findLast(
      (x) => x.threadId === p.threadId && x.control?.type === "set",
    );
    need(
      existing &&
        g &&
        existing.control.identity === j.stamp &&
        (!existing.control.account || existing.control.account === j.goalAccount) &&
        existing.control.objective === digest(g.objective) &&
        a.goalKey === currentKey(g, pr, existing) &&
        a.thread === p.threadId,
      "当前目标、账号或模型已经变化，请刷新后核对。",
    );
    need(
      type === "clear" ||
        (type === "pause" && g.status === "active") ||
        (type === "resume" &&
          ["paused", "blocked", "budget_limited", "usage_limited"].includes(g.status)),
      "当前目标已变化，不能执行这项操作。",
    );
    p.control = { type, ...(busy(pr) ? { stops: j.prior.messageId } : {}) };
    j.controlText = "/goal " + type;
    p.body = labels[type];
  }
  j.controlKey = key(g, pr);
  validateGoal(c, room, j);
}

export function validateGoal(c, room, j) {
  const p = j.packet;
  const pr = c.projected.get(p.threadId);
  const provider = providerOf(c.cfg, p.to);
  need(
    j.stamp &&
      connectionStamp(c.home, provider) === j.stamp &&
      accountStamp(provider) === j.goalAccount,
    "账号已更新，请先重新核对。",
  );
  need(
    !c.stale.has(p.threadId) && key(current(pr), pr) === j.controlKey,
    "目标状态有变化，请先刷新。",
  );
  if (!j.prior) return;
  const prior = runFor(j.prior, pr);
  need(
    sameThread(room, p, pr) &&
      prior &&
      !pr.thread.archivedAt &&
      !pr.thread.deletedAt &&
      pr.thread.runtimeMode === "approval-required" &&
      pr.thread.modelSelection.model === p.model &&
      !pr.runtimeRequests.some((req) => req.status === "pending") &&
      !pr.runs.some((r) => !finished.has(r.status) && (r.id !== prior.id || j.prior.stop)) &&
      (!busy(pr) ||
        (prior.status === "running" &&
          ["pause", "clear"].includes(p.control.type) &&
          current(pr)?.status === "active")),
    "目标正在变化或有待审批，请先核对原任务。",
  );
}

// Use the same accepted member routes as the composer, not the last failed attempt.
export function goalActors(room, routes) {
  if (!room || room.direct) return [];
  const actors = [...(room.agents ?? [])];
  for (const route of Object.values(routes)) {
    const id = route.member;
    actors.push({ id, name: personOf(room, { to: id }).name, ...route });
  }
  return actors;
}
// Upgrade an existing goal only while the original, stricter binding is
// verifiable. Never infer a prior identity from a newly observed account.
export function rememberGoalAccount(c, p) {
  if (p.to !== "codex" || p.control?.type !== "set" || p.control.account) return false;
  const provider = providerOf(c.cfg, p.to);
  const account = accountStamp(provider);
  const stamp = connectionStamp(c.home, provider);
  if (!account || !stamp || stamp !== p.control.identity) return false;
  p.control.account = account;
  return true;
}

export async function rebindGoal(c, a) {
  const checked = () => {
    need(!c.closed && c.selected === a.id && a.token, "请在原对话核对目标。");
    const room = c.store.room(a.id);
    need(room && !room.imported && !room.archived && !room.historyOnly);
    c.checkProject(room);
    const goal = goalsFor(c, room).find((g) => g.id === a.thread);
    need(goal?.rebindToken === a.token, "账号或目标有变化，未恢复控制。");
    return room;
  };
  checked();
  const before = connectionStamp(c.home, providerOf(c.cfg, "codex"));
  await c.refreshModels("codex");
  await c.fetchThread(a.thread, true);
  const room = checked();
  const original = packets(room).findLast(
    (p) => p.threadId === a.thread && p.control?.type === "set",
  );
  const provider = providerOf(c.cfg, "codex");
  const identity = connectionStamp(c.home, provider);
  need(
    original &&
      identity &&
      identity === before &&
      original.control.account === accountStamp(provider),
  );
  original.control.identity = identity;
  c.store.save(room);
  c.emit("notice", { text: "已恢复原目标的控制，任务状态未改变。" });
  c.publish();
}

export function goalsFor(c, room) {
  if (!room) return [];
  const result = [];
  const seen = new Set();
  for (const p of packets(room).reverse()) {
    if (p.control?.type !== "set" || seen.has(p.threadId)) continue;
    const pr = c.projected.get(p.threadId);
    if (!sameThread(room, p, pr) || !runFor(p, pr)) continue;
    const g = current(pr);
    if (!g) continue;
    seen.add(p.threadId);
    const person = personOf(room, p);
    if (digest(g.objective) !== p.control.objective) {
      // Keep the conversation out of automatic archiving. A foreign objective
      // must not be shown or attributed to an earlier command in the same thread.
      if (g.status !== "complete")
        result.push({
          id: p.threadId,
          member: p.to,
          name: person.name,
          model: p.model,
          status: "changed",
          canControl: false,
          verified: false,
        });
      continue;
    }
    const provider = providerOf(c.cfg, p.to);
    const stamp = connectionStamp(c.home, provider);
    const ready =
      !!stamp &&
      pr.thread.runtimeMode === "approval-required" &&
      !pr.thread.archivedAt &&
      !pr.thread.deletedAt &&
      pr.thread.modelSelection.model === p.model &&
      provider?.slashCommands?.some((x) => x.name === "goal") === true &&
      !c.stale.has(p.threadId) &&
      !pr.runtimeRequests.some((r) => r.status === "pending") &&
      !packets(room).some(
        (other) =>
          other.threadId === p.threadId &&
          (c.active.has(other.messageId) ||
            (other.stop && !finished.has(runFor(other, pr)?.status))),
      );
    const sameOwner = !!p.control.account && p.control.account === accountStamp(provider);
    const verified = ready && stamp === p.control.identity && (!p.control.account || sameOwner);
    const goalKey = currentKey(g, pr, p);
    // The goal owns its thread and objective, not a stale thinking preference.
    // A user can change the same thread's effort while this goal is paused.
    const latest = previousPacket(c, room, p);
    const sameTarget = latest?.threadId === p.threadId && latest.to === p.to;
    const canRebind =
      ready &&
      !verified &&
      p.to === "codex" &&
      sameOwner &&
      runFor(p, pr)?.providerThreadId === pr.thread.activeProviderThreadId;
    result.push({
      id: p.threadId,
      key: goalKey,
      rebindToken: canRebind
        ? digest(JSON.stringify([room.id, room.workspace, goalKey, p.control.identity, stamp]))
        : undefined,
      member: p.to,
      model: p.model,
      effort: sameTarget ? latest.effort : p.effort,
      owner: person.id,
      name: person.name,
      text: p.body,
      acceptance: p.control.acceptance,
      status: g.status,
      used: g.tokensUsed,
      budget: p.control.budget,
      limit: g.tokenBudget,
      seconds: g.timeUsedSeconds,
      checks: g.checks,
      canControl: verified && sameTarget && p.to === "codex",
      working: busy(pr),
      verified,
    });
  }
  return result;
}
