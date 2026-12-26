import { need, safeIssue, localError, uuid } from "./store.mjs";
import { isUUID } from "./proposal.mjs";
import { isReadOnlyRoom } from "./timeline.mjs";
import {
  deviceLifetime,
  deviceLimit,
  issuedCode,
  pairLifetime,
  privateOrigin,
} from "./remotePolicy.mjs";
import { botIssues } from "./botShared.mjs";
const messages = {
  ...botIssues,
  unavailable: "无法连接任务库，请核对本机服务。",
};
const failed = "操作未确认，请刷新核对。没有自动重发。";
const connections = new WeakMap();
function roomThreads(room) {
  return [
    room.id,
    room.threadId,
    ...(room.entries ?? []).flatMap((entry) =>
      (entry.packets ?? []).map((packet) => packet.threadId),
    ),
  ].filter(isUUID);
}
function existingRoom(c, job) {
  if (!c.store || !c.rooms) return;
  const keys = new Set([job.threadId, job.providerThreadId].filter(isUUID));
  const matching = c
    .rooms()
    .filter(
      (room) =>
        !room.archived &&
        !isReadOnlyRoom(room, c.store.environment) &&
        roomThreads(room).some((id) => keys.has(id)),
    );
  // An ambiguous match must not navigate to an unrelated room.
  return matching.length === 1 ? matching[0].id : undefined;
}
// Reports are read-only. Never forward the raw RPC object to the Swift pipe.
function displayTrial(t) {
  need(
    isUUID(t?.id) &&
      isUUID(t.botId) &&
      isUUID(t.rootJobId) &&
      isUUID(t.refJobId) &&
      Array.isArray(t.candidateIds) &&
      t.candidateIds.length === 2 &&
      t.candidateIds.every(isUUID),
    messages[0],
  );
  const {
    id,
    botId,
    rootJobId,
    refJobId,
    candidateIds,
    mode,
    k,
    status,
    adopted,
    createdAt,
    updatedAt,
  } = t;
  return {
    id,
    botId,
    rootJobId,
    refJobId,
    candidateIds,
    mode,
    k,
    status,
    adopted,
    createdAt,
    updatedAt,
  };
}
const blockedReasons = new Map([
  ["routine_prompt", botIssues[5]],
  ["experience_capacity", botIssues[6]],
  ["library_capacity", botIssues[7]],
]);
function displayJob({ providerThreadId: _thread, statusNote: _note, ...job }) {
  const issue = job.status === "blocked" && blockedReasons.get(job.issue);
  return issue ? { ...job, statusNote: safeIssue(localError(issue)) } : job;
}

// Resolve only actual desktop conversation keys, including those older than
// the track window. No daemon access to the desktop database.
export async function checkRunlog(c, rooms) {
  if (!c.rpc?.supportsBots || !rooms.length) return;
  const ids = [
    ...new Set(rooms.filter((r) => !isReadOnlyRoom(r, c.store.environment)).flatMap(roomThreads)),
  ];
  if (!ids.length) return;
  const inbox = connections.get(c);
  need(inbox && !c.closed, messages.unavailable);
  await inbox.queue(async () => {
    const matches = new Set();
    for (let i = 0; i < ids.length; i += 128) {
      const threadIds = ids.slice(i, i + 128);
      const page = await c.rpc.request("jobs.list", { threadIds }).catch(() => null);
      need(
        Array.isArray(page?.loggedThreads) &&
          page.loggedThreads.every((id) => threadIds.includes(id)),
        messages.unavailable,
      );
      for (const id of page.loggedThreads) matches.add(id);
    }
    for (const id of ids) {
      if (matches.has(id)) inbox.linked.add(id);
      else inbox.linked.delete(id);
    }
    c.loggedThreads = new Set([...inbox.linked, ...inbox.recent]);
  }, false);
}
class Inbox {
  tickets = new Map();
  linked = new Set();
  recent = [];
  tail = Promise.resolve();
  constructor(c) {
    this.c = c;
  }
  queue(operation, refresh = true) {
    const task = this.tail.then(() => (this.c.closed ? undefined : operation()));
    this.tail = task.catch((error) => {
      if (refresh) this.lost(error);
    });
    return task;
  }
  async snapshot(reset = false) {
    const result = await this.c.rpc.request("jobs.getTrackSnapshot");
    if (this.c.closed) return;
    need(
      result?.data && isUUID(result.daemon_epoch) && Number.isSafeInteger(result.cursor_seq),
      messages.unavailable,
    );
    const snapshot = result.data;
    const replace = reset || result.daemon_epoch !== this.cursor?.daemon_epoch;
    const next = new Map();
    const tickets = snapshot.tickets.map(({ token, ...ticket }) => {
      need(isUUID(ticket.id) && isUUID(token));
      const old = replace ? null : this.tickets.get(ticket.id);
      const ref = old?.token === token ? old.ref : uuid();
      next.set(ticket.id, { ref, token });
      return { ...ticket, ref };
    });
    const cursor = { daemon_epoch: result.daemon_epoch, after_seq: result.cursor_seq };
    const subscribe = !this.stop || replace;
    if (replace) this.linked.clear();
    this.cursor = cursor;
    this.recent = snapshot.loggedThreads ?? [];
    this.c.loggedThreads = new Set([...this.linked, ...this.recent]);
    this.tickets = next;
    this.c.emit("botInbox", {
      ...snapshot,
      reset: replace,
      jobs: snapshot.jobs?.map(displayJob),
      trials: snapshot.trials?.map(displayTrial) ?? [],
      tickets,
      resident: this.c.resident === true,
      residentRepair: this.c.residentRepair === true,
    });
    if (subscribe) {
      this.stop?.();
      const source = {};
      this.source = source;
      this.stop = this.c.rpc.subscribe(
        "jobs.subscribeDelta",
        cursor,
        (batch) => this.queue(() => (source === this.source ? this.delta(batch) : undefined)),
        () =>
          this.queue(() => {
            if (source === this.source) this.lost(localError(messages.unavailable));
          }),
      );
    }
  }
  async delta(batch) {
    const cursor = this.cursor;
    if (batch.resync_required || batch.daemon_epoch !== cursor.daemon_epoch)
      return this.snapshot(true);
    if (batch.cursor_seq <= cursor.after_seq) return;
    // Events only invalidate a projection. Do not publish a partial job/ticket pair.
    let seq = cursor.after_seq;
    for (const frame of batch.events) {
      if (frame.seq <= seq) continue;
      if (frame.seq !== seq + 1) {
        const fill = await this.c.rpc.request("jobs.listEventsSince", cursor);
        if (!fill || fill.resync_required || fill.daemon_epoch !== cursor.daemon_epoch)
          return this.snapshot(true);
        for (const event of fill.events) {
          if (event.seq <= seq) continue;
          if (event.seq !== seq + 1) return this.snapshot(true);
          seq = event.seq;
        }
        if (seq < frame.seq) return this.snapshot(true);
      } else seq = frame.seq;
    }
    return this.snapshot(seq < batch.cursor_seq);
  }
  lost(error) {
    this.stop?.();
    this.stop = undefined;
    this.source = undefined;
    this.tickets.clear();
    this.linked.clear();
    this.recent = [];
    this.c.loggedThreads = new Set();
    if (!this.c.closed) this.c.emit("botInbox", { issue: safeIssue(error) });
  }
  async act(a) {
    let payload;
    switch (a.method) {
      case "bots.create":
      case "bots.update":
        payload = {
          name: a.name,
          slug: a.slug,
          provider: a.provider,
          model: a.model,
          files: a.files,
          sandbox: a.sandbox,
          controlled: a.controlled,
          thinking_level: a.thinking_level,
          fanout: a.fanout,
        };
        if (a.method === "bots.update")
          Object.assign(payload, { id: a.botId, generation: a.generation });
        break;
      case "bots.updateUiSynth": {
        const { op: _op, method: _method, requestId: _request, botId, ...appearance } = a;
        const keys = Object.keys(appearance);
        need(
          isUUID(botId) &&
            keys.length > 0 &&
            keys.every((k) => ["waveform", "track_order", "color"].includes(k)),
          messages[0],
        );
        payload = { botId, ...appearance };
        break;
      }
      case "bots.setEvoEnabled":
      case "harness.startTrial": {
        const { op: _op, method: _method, requestId: _request, ...fields } = a;
        need(isUUID(fields.botId), messages[0]);
        // Keep extra keys intact for the daemon's strict rejection.
        payload = fields;
        break;
      }
      case "harness.cancelTrial":
        need(isUUID(a.trialId), messages[0]);
        payload = { trialId: a.trialId };
        break;
      case "harness.listTrials": {
        need(isUUID(a.botId) && (a.beforeId === undefined || isUUID(a.beforeId)), messages[0]);
        const list = await this.c.rpc.request(a.method, {
          botId: a.botId,
          beforeId: a.beforeId,
          limit: 32,
        });
        need(Array.isArray(list) && list.every((t) => t.botId === a.botId), messages[0]);
        return { trialHistory: list.map(displayTrial) };
      }
      case "harness.getTrial": {
        need(isUUID(a.trialId), messages[0]);
        const report = await this.c.rpc.request(a.method, { trialId: a.trialId });
        need(report?.id === a.trialId && Array.isArray(report.variants), messages[0]);
        return {
          trial: {
            ...displayTrial(report),
            summary: report.summary,
            variants: report.variants.map(({ id, output }) => ({ id, output })),
          },
        };
      }
      case "bots.setStatus":
        need(isUUID(a.botId) && ["active", "paused", "archived"].includes(a.status), messages[0]);
        payload = { botId: a.botId, generation: a.generation, status: a.status };
        break;
      case "bots.setAutoTrigger":
        payload = {
          botId: a.botId,
          generation: a.generation,
          enabled: a.enabled,
          queued_job_policy: a.queued_job_policy,
        };
        break;
      case "routines.upsert":
        payload = {
          botId: a.botId,
          generation: a.generation,
          name: a.name,
          enabled: a.enabled,
          trigger_type: a.trigger_type,
          expression: a.expression,
          timezone: a.timezone,
          missed_run_policy: a.missed_run_policy,
          prompt: a.prompt,
          skillId: a.skillId,
          supersedes: a.supersedes,
          id: a.id,
        };
        break;
      case "routines.setEnabled":
        payload = { id: a.id, enabled: a.enabled };
        break;
      case "routines.triggerNow":
        payload = { id: a.id, key: a.key };
        break;
      case "memory.propose":
        payload = { jobId: a.jobId, addition: a.addition };
        break;
      case "skills.extractFromJob": {
        const draft = await this.c.rpc.request(a.method, { jobId: a.jobId });
        need(draft, messages[0]);
        return { draft };
      }
      case "skills.save":
        payload = {
          jobId: a.jobId,
          title: a.title,
          steps: a.steps,
          required_tools: a.required_tools,
        };
        break;
      case "daemon.setResident":
        need(typeof a.enabled === "boolean" && this.c.setResident, messages.unavailable);
        await this.c.setResident(a.enabled);
        return;
      case "jobs.get": {
        need(isUUID(a.jobId), messages[0]);
        const detail = await this.c.rpc.request(a.method, { jobId: a.jobId });
        need(detail?.job?.id === a.jobId && Array.isArray(detail.actions), messages[0]);
        return {
          detail: {
            job: displayJob(detail.job),
            actions: detail.actions,
            roomId: existingRoom(this.c, detail.job),
          },
        };
      }
      case "jobs.list": {
        need(a.beforeId === undefined || isUUID(a.beforeId), messages[0]);
        const page = await this.c.rpc.request(a.method, {
          beforeId: a.beforeId,
          blocked: a.blocked === true,
          limit: 32,
        });
        need(Array.isArray(page?.jobs), messages[0]);
        return { page: { jobs: page.jobs.map(displayJob), beforeId: page.beforeId } };
      }
      case "jobs.dispatchCode":
        payload = { botId: a.botId, repo: a.repo, key: a.key, check: a.check };
        break;
      case "jobs.handoff":
        payload = {
          botId: a.botId,
          parentId: a.parentId,
          prompt: a.prompt,
          key: a.key,
          requested: a.requested,
        };
        break;
      case "jobs.grantCli":
        payload = { jobId: a.jobId };
        break;
      case "jobs.dispatch":
        need(isUUID(a.key) && isUUID(a.botId));
        payload = { botId: a.botId, prompt: a.prompt, key: a.key, depth: 0 };
        break;
      case "jobs.cancel":
        payload = { jobId: a.jobId };
        break;
      case "jobs.verifyUnknownAction":
        payload = { jobId: a.jobId, actionId: a.actionId, attempt: a.attempt, choice: a.choice };
        break;
      case "approvals.decide": {
        const ticket = this.tickets.get(a.ticketId);
        need(ticket && ticket.ref === a.ref, messages[1]);
        payload = { ticketId: a.ticketId, token: ticket.token, decision: a.decision };
        break;
      }
      case "refresh":
        return;
      default:
        throw localError(messages[0]);
    }
    const result = await this.c.rpc.request(a.method, payload);
    need(
      result?.ok === true,
      Object.hasOwn(messages, result?.issue) ? messages[result.issue] : failed,
    );
    return result.id;
  }
}
export function openBots(c) {
  if (!c.rpc.supportsBots || connections.has(c)) return;
  const inbox = new Inbox(c);
  connections.set(c, inbox);
  c.extra.add(() => inbox.stop?.());
  return inbox.queue(() => inbox.snapshot(true));
}
const remoteMethods = new Set([
  "remote.getStatus",
  "remote.createPairSession",
  "remote.listDevices",
  "remote.revokeDevice",
]);
const remoteIssues = {
  policy: "本机管理策略不允许远程审批。",
  network: "当前无法核实 Tailscale 私网。请检查 Mac 客户端和网络。",
  bind: "无法锁定私网接口，请核对 Tailscale 或端口占用。",
  certificate: "无法取得私网证书，请检查 MagicDNS、HTTPS 和证书权限。",
  request: "远程审批状态已变化，请刷新后再试。",
  pair: "配对已失效或设备已满，请刷新设备列表。",
  unavailable: messages.unavailable,
};
async function manageRemote(c, a) {
  const { op: _op, method, requestId: _id, ...payload } = a;
  const keys = Object.keys(payload);
  need(
    method === "remote.revokeDevice"
      ? keys.length === 1 && (payload.all === true || isUUID(payload.deviceId))
      : keys.length === 0 ||
          (method === "remote.createPairSession" && keys.length === 1 && payload.enable === true),
    messages[0],
  );
  const result = await c.rpc.request(method, payload);
  need(
    result?.ok === true && typeof result.enabled === "boolean",
    Object.hasOwn(remoteIssues, result?.issue) ? remoteIssues[result.issue] : failed,
  );
  const { enabled, origin, pairExpiresAt, devices, pair, problem } = result;
  if (!enabled)
    return {
      enabled,
      devices: [],
      notice: Object.hasOwn(remoteIssues, problem) ? remoteIssues[problem] : "",
    };
  need(privateOrigin(origin), failed);
  const now = Date.now();
  const display = { enabled, origin };
  if (pairExpiresAt !== undefined) {
    need(Number.isSafeInteger(pairExpiresAt) && pairExpiresAt <= now + pairLifetime, failed);
    display.pairExpiresAt = pairExpiresAt;
  }
  if (method === "remote.createPairSession") {
    need(
      issuedCode(pair?.code) &&
        pairExpiresAt > now &&
        Number.isSafeInteger(pairExpiresAt) &&
        pair.expiresAt === pairExpiresAt,
      remoteIssues.pair,
    );
    display.code = pair.code;
  }
  if (method !== "remote.getStatus") {
    need(Array.isArray(devices) && devices.length <= deviceLimit, failed);
    display.devices = devices.map(({ id, name, createdAt, expiresAt }) => {
      need(
        isUUID(id) &&
          ["iPhone", "iPad", "Android", "移动设备"].includes(name) &&
          Number.isSafeInteger(createdAt) &&
          Number.isSafeInteger(expiresAt) &&
          expiresAt > createdAt &&
          expiresAt - createdAt <= deviceLifetime,
        failed,
      );
      return { id, name, createdAt, expiresAt };
    });
  }
  return display;
}
export async function handleBot(c, a) {
  const inbox = connections.get(c);
  if (!isUUID(a.requestId)) return;
  // Certificate acquisition must never stall approval deltas or a local stop.
  if (remoteMethods.has(a.method)) {
    let remote, issue;
    try {
      need(inbox && !c.closed && !c.waitingForHello, messages.unavailable);
      remote = await manageRemote(c, a);
    } catch (error) {
      issue = safeIssue(error);
    }
    if (!c.closed) c.emit("botResult", { requestId: a.requestId, remote, issue });
    return;
  }
  let id, issue;
  try {
    need(inbox && !c.waitingForHello, messages.unavailable);
    id = await inbox.queue(() => inbox.act(a), false);
  } catch (error) {
    issue = safeIssue(error);
  }
  // Historical reads do not mutate or refresh the live approval projection.
  if (
    ![
      "jobs.get",
      "jobs.list",
      "skills.extractFromJob",
      "harness.listTrials",
      "harness.getTrial",
    ].includes(a.method)
  ) {
    try {
      await inbox?.queue(() => inbox.snapshot());
    } catch (error) {
      issue ??= safeIssue(error);
    }
  }
  c.emit("botResult", {
    requestId: a.requestId,
    ...(id?.draft || id?.detail || id?.page || id?.trial || id?.trialHistory ? id : { id }),
    issue,
  });
}
