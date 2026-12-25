import { apiHistory } from "../../../packages/client-runtime/src/divano/apiHistory.ts";
import { conversationPackets, targetId } from "../../../packages/client-runtime/src/divano/team.ts";
import {
  sameThread,
  runFor,
  finished,
  acknowledgedUnverified,
  isReadOnlyRoom,
} from "./timeline.mjs";
import { accountStamp, apiSlug, connectionStamp, providerOf, peers } from "./catalog.mjs";
import { materials, selectMaterials, quotes } from "./materials.mjs";
import { sensitive } from "./archive.mjs";
import { need, digest, uuid } from "./store.mjs";

const hash = (values) => digest(JSON.stringify(values));
const asTime = (value) => Date.parse(value?.toJSON?.() ?? value ?? "") || undefined;

// A connection file can rotate independently of a model. Use stable account
// metadata only while the underlying connection check succeeds.
export function identity(c, route, profile) {
  if (route.member === "api")
    return profile ? hash([profile.id, profile.protocol, profile.base, profile.model]) : "";
  const provider = providerOf(c.cfg, route.member);
  const stamp = connectionStamp(c.home, provider);
  if (!stamp) return "";
  return accountStamp(provider) || stamp;
}

// Memory opt-in is per note, not a blanket authorization for other users
// who later sign in to the same model. No credentials are stored here.
export const memoryBindings = (key) => "context:memory:" + key;

export function bindNotes(c, key, ids, route, profile) {
  const k = memoryBindings(key);
  const bindings = c.store.get(k, {});
  const owner = route ? identity(c, route, profile) : "";
  for (const id of ids) {
    if (owner) bindings[id] = owner;
    else delete bindings[id];
  }
  if (Object.keys(bindings).length) c.store.set(k, bindings);
  else c.store.removeItem(k);
}

export function checkMemoryAccount(c, notes, route, profile) {
  if (!notes) return;
  const bindingKey = memoryBindings(notes.shelf.key);
  notes.bindingsSnapshot = c.store.getItem(bindingKey);
  if (!notes.selected.length) return;
  const bindings = c.store.get(bindingKey, {});
  const owner = identity(c, route, profile);
  notes.otherAccount = notes.selected.filter(
    (id) => !owner || !bindings[id] || bindings[id] !== owner,
  );
  if (notes.otherAccount.length) {
    notes.selected = notes.selected.filter((id) => !notes.otherAccount.includes(id));
    notes.confirmed = false;
  }
}

// Treat explicitly unbound records and legacy Antigravity packets lacking both
// contextOwner and connection as unverified so a later account cannot attach.
export function isUnboundIdentity(prior) {
  if (!prior) return false;
  if (prior.identityUnbound) return true;
  return prior.to === "antigravity" && !prior.contextOwner && !prior.connection;
}

export function verifyPacketIdentity(prior, owner, stamp, { requireConnection = false } = {}) {
  if (!prior) return "ok";
  if (isUnboundIdentity(prior)) return "unbound";
  if (requireConnection && (!stamp || stamp !== prior.connection)) return "changed";
  if (prior.contextOwner && (!owner || prior.contextOwner !== owner)) return "changed";
  if (prior.connection && (!stamp || prior.connection !== stamp)) return "changed";
  return "ok";
}

function differentAccount(prior, owner, stamp) {
  if (!prior) return false;
  if (isUnboundIdentity(prior)) return true;
  if (prior.contextOwner) return !owner || prior.contextOwner !== owner;
  if (prior.connection) return !stamp || prior.connection !== stamp;
  return !owner;
}

// A missing delivery can fall back only within the same thread. An explicit
// branch remains a history boundary even when its first request failed.
function historyStep(c, p, thread) {
  if (thread && p.threadId !== thread) return "new";
  if (p.state === "failed") return p.branch ? "new" : "skip";
  if (acknowledgedUnverified(p) && !runFor(p, c.projected.get(p.threadId)))
    return p.branch || p.to === "api" ? "new" : "earlier";
  return "use";
}

export function previousPacket(c, room, m) {
  if (m.chairModel) return;
  let thread;
  for (const p of conversationPackets(room, m)) {
    const step = historyStep(c, p, thread);
    if (step === "use") return p;
    if (step === "new") return;
    if (step === "earlier") thread = p.threadId;
  }
}

// A member may last have spoken before the visible page or in a direct chat's group round.
export function memberRouteSnapshots(c, room) {
  const routes = {};
  if (!room) return routes;
  for (const member of peers) {
    if (room.groupMembers && !room.groupMembers.includes(member)) continue;
    const prior = previousPacket(c, room, { to: member });
    if (!prior) continue;
    const model = prior.model ?? c.projected.get(prior.threadId)?.thread.modelSelection.model;
    if (model) routes[member] = { member, model, effort: prior.effort ?? "" };
  }
  return routes;
}

// Older direct sends only persisted chatModel.
const packetModel = (p) => p.chatModel ?? p.model;

function badgeKey(p) {
  const model = packetModel(p);
  return model ? targetId(p) + ":" + p.to + ":" + model + (p.chatModel ? "" : ":team") : "";
}

export function contextUsage(c, room, prior, limit = 12, time) {
  if (!prior) return { kind: "new" };
  const pr = c.projected.get(prior.threadId);
  const last =
    prior.completedAt ??
    time ??
    room.entries.findLast((e) => e.packets.some((p) => p.messageId === prior.messageId))?.time;
  if (prior.to === "api") {
    const { history, omitted, units } = apiHistory(room, prior.threadId, {
      includeCounts: true,
      limit,
    });
    return { kind: "api", included: history.length, omitted, units, last };
  }
  const unknown = { kind: "unknown", last };
  const model = packetModel(prior);
  if (
    !sameThread(room, prior, pr) ||
    c.stale.has(prior.threadId) ||
    c.hydrating.has(prior.threadId) ||
    pr.thread.deletedAt ||
    pr.thread.archivedAt ||
    (model && pr.thread.modelSelection.model !== model)
  )
    return unknown;
  const run = runFor(prior, pr);
  if (!run?.providerThreadId || run.providerThreadId !== pr.thread.activeProviderThreadId)
    return unknown;
  const matches = pr.providerThreads?.filter(
    (t) =>
      t.id === run.providerThreadId &&
      t.providerInstanceId === prior.to &&
      (!t.appThreadId || t.appThreadId === prior.threadId),
  );
  if (matches?.length !== 1) return unknown;
  const [thread] = matches;
  const timeOfUsage = asTime(thread.updatedAt);
  // A pre-compaction report describes context the provider already discarded.
  const compacted = pr.turnItems.findLast(
    (item) =>
      item.type === "compaction" &&
      item.status === "completed" &&
      (!item.providerThreadId || item.providerThreadId === thread.id),
  );
  if (
    compacted &&
    (!timeOfUsage ||
      (asTime(compacted.completedAt ?? compacted.updatedAt) ?? Infinity) > timeOfUsage)
  )
    return unknown;
  const u = thread.contextUsage;
  if (!Number.isSafeInteger(u?.usedTokens) || u.usedTokens < 0) return unknown;
  const used = u.usedTokens;
  const max = Number.isSafeInteger(u.maxTokens) && u.maxTokens > 0 ? u.maxTokens : undefined;
  return {
    kind: "service",
    last,
    used,
    max,
    time: timeOfUsage,
    percent: max ? Math.min(100, Math.round((used / max) * 100)) : undefined,
    threshold: u.autoCompactThreshold,
  };
}

// Compact status only. Material selection and log extraction run on demand.
export function contextBadges(c, room) {
  if (!room || room.archived || isReadOnlyRoom(room, c.store.environment)) return [];
  const prefix = "context:v1:" + room.id + ":";
  const badges = new Map(
    c.store.list(prefix).map(({ id, pins }) => [id, { id, count: pins.length }]),
  );
  // Resolve all badge keys in one reverse pass, including long conversations.
  const seen = new Set();
  const earlier = new Map();
  for (let i = room.entries.length - 1; i >= 0; i--) {
    const entry = room.entries[i];
    for (let j = entry.packets.length - 1; j >= 0; j--) {
      const p = entry.packets[j];
      if (p.chairModel || p.historical) continue;
      const key = badgeKey(p);
      if (!key || seen.has(key)) continue;
      const step = historyStep(c, p, earlier.get(key));
      if (step === "skip") continue;
      if (step === "earlier") earlier.set(key, p.threadId);
      else seen.add(key);
      if (step !== "use") {
        // If there is no valid predecessor, the next turn starts fresh.
        badges.set(key, { ...badges.get(key), id: key, usage: { kind: "new" } });
        continue;
      }
      const profile =
        p.to === "api" ? c.profiles.find((x) => apiSlug(x) === packetModel(p)) : undefined;
      const member = p.to;
      const sameAccount =
        member === "api" && !profile
          ? false
          : !differentAccount(
              p,
              identity(c, { member }, profile),
              member === "api" ? "" : connectionStamp(c.home, providerOf(c.cfg, member)),
            );
      badges.set(key, {
        ...badges.get(key),
        id: key,
        usage: sameAccount ? contextUsage(c, room, p, 12, entry.time) : { kind: "unknown" },
      });
    }
  }
  return [...badges.values()];
}

// A pin is private to a room and a particular destination. Keeping it out
// of the room record prevents exports and old versions from relaying it.
function scopeFor(c, room, j, origin) {
  const { packet: p, route, model, person } = j;
  const prior = j.fork ?? j.prior;
  const memoryKey = j.notes?.shelf.key ?? j.forkMemory;
  const owner = identity(c, route, model.profile);
  const slot = hash([targetId(p), !!p.chatModel, route.member, route.model]);
  const key = "context:v1:" + room.id + ":" + slot;
  const saved = origin ? c.store.get(key) : null;
  const binding = hash([
    room.environmentId,
    room.projectId,
    room.workspace,
    room.scratch,
    slot,
    owner,
    person.name,
    person.duty,
    room.playbook?.name,
  ]);
  const pr = c.projected.get(prior?.threadId);
  const token = hash([
    origin,
    room.revision,
    binding,
    saved,
    route.effort,
    prior?.threadId,
    prior?.messageId,
    pr?.thread.activeProviderThreadId,
    pr?.thread.branch,
    pr?.thread.worktreePath,
    j.stamp,
    memoryKey && c.store.getItem(memoryKey),
    room.private,
    room.excluded,
    room.restricted,
  ]);
  return {
    key,
    id: badgeKey(p),
    token,
    owner,
    saved,
    binding,
    pins: saved?.pins ?? [],
    rebind: !!saved && saved.binding !== binding,
  };
}

function validPins(pins) {
  need(Array.isArray(pins) && pins.length <= 8, "一位助手在这项任务中最多固定八条。");
  const texts = new Set();
  return pins.map((p) => {
    const text = typeof p?.text === "string" ? p.text.trim() : "";
    need(text && text.length <= 2000 && !text.includes("\0"), "每条固定内容请填写一至两千字。");
    need(!sensitive(text), "请先从固定内容中移除可能含隐私的部分。");
    need(!texts.has(text), "已有相同的固定内容。");
    texts.add(text);
    return { text };
  });
}

function storePins(c, scope, pins) {
  if (!pins.length) c.store.removeItem(scope.key);
  else
    c.store.set(scope.key, {
      id: scope.id,
      binding: scope.binding,
      pins,
      revision: uuid(),
      time: Date.now(),
    });
}

const changed = "接收人、连接、固定内容或会话有变化，请重新核对上下文。";

function checkChoice(c, room, j, choice) {
  need(["continue", "fresh", "empty"].includes(choice.mode));
  need(
    choice.limit == null ||
      (j.packet.to === "api" &&
        Number.isInteger(choice.limit) &&
        choice.limit >= 1 &&
        choice.limit <= 12 &&
        choice.mode === "continue"),
    "请核对 API 历史轮数。",
  );
  const items = selectMaterials(c, room, choice.items);
  if (choice.mode === "empty") need(!items.length, "不带历史新开不能附带交接材料。");
  if (choice.mode === "fresh") need(items.length, "请先选择交接材料，或选择不带历史新开。");
  return items;
}

export function applyContext(c, room, j, a) {
  let scope = scopeFor(c, room, j, a.id);
  const choice = a.choice;
  need(choice && choice.token === scope.token, changed);
  const pins = validPins(choice.pins);
  need(scope.owner || !pins.length, "暂时无法核实接收账号，请检查模型连接。");
  need(!scope.rebind || !pins.length || choice.rebind === true, "请先核对新连接的固定内容。");
  const selected = checkChoice(c, room, j, choice);
  need(scope.owner || !selected.length, "暂时无法核实接收账号，请检查模型连接。");
  const items = selected.map(({ id, anchor, version, text, label, kind, time, excerpted }) => ({
    id,
    anchor,
    version,
    text,
    label,
    kind,
    time,
    excerpted,
  }));
  if (a.id && (scope.rebind || hash(pins) !== hash(scope.pins))) {
    storePins(c, scope, pins);
    scope = scopeFor(c, room, j, a.id);
  }
  return {
    nonce: a.nonce,
    id: a.id,
    choice: {
      token: scope.token,
      mode: choice.mode,
      items,
      limit: choice.limit,
      count: pins.length,
      ...(!a.id ? { pins } : {}),
    },
  };
}

function canFork(c, room, prior) {
  if (!prior) return;
  need(!c.active.has(prior.messageId) && !c.stale.has(prior.threadId), "请核对仍在执行的原任务。");
  if (prior.to === "api") {
    need(prior.state === "sent" && prior.apiReply, "上一条尚未核实，请先核对原任务。");
    return;
  }
  const pr = c.projected.get(prior.threadId);
  need(
    sameThread(room, prior, pr) &&
      finished.has(runFor(prior, pr)?.status) &&
      !pr.runs.some((r) => !finished.has(r.status)) &&
      !pr.runtimeRequests.some((r) => r.status === "pending"),
    "请核对仍在执行或待答复的原任务。",
  );
  need(
    !pr.providerThreads?.some((t) => t.goal && t.goal.status !== "complete"),
    "请先在原服务核对并结束持续目标，新会话不会接管目标。",
  );
}

export function prepareContext(c, room, j, origin, choice) {
  const scope = scopeFor(c, room, j, origin);
  if (choice) need(choice.token === scope.token, changed);
  need(!scope.rebind, changed);
  const pins = validPins(origin ? scope.pins : (choice?.pins ?? []));
  if (scope.owner) j.packet.contextOwner = scope.owner;
  const mode = choice?.mode ?? "continue";
  const fresh = mode !== "continue";
  need(
    fresh || !differentAccount(j.prior, scope.owner, j.stamp),
    isUnboundIdentity(j.prior)
      ? "原账号未确认，请核对上下文并选择不带历史新开。"
      : "接收账号有变化，请核对上下文并选择新开。",
  );
  const items = choice ? checkChoice(c, room, j, choice) : [];
  need(scope.owner || (!pins.length && !items.length), "暂时无法核实接收账号，请检查模型连接。");
  if (fresh) {
    canFork(c, room, j.prior);
    j.fork = j.prior;
    j.forkMemory = j.notes?.shelf.key;
    j.prior = undefined;
    j.notes = undefined;
    j.packet.threadId = uuid();
    j.packet.branch = mode;
  }
  // Freeze the effective window for both the confirmation card and delivery.
  if (choice?.limit) j.historyLimit = choice.limit;
  if (j.packet.to === "api" || pins.length || choice) {
    j.usage = fresh ? { kind: "new" } : contextUsage(c, room, j.prior, j.historyLimit);
  }
  if (!pins.length && !choice) return;
  j.context = { scope, choice, pins, manual: fresh || !!items.length || !!choice?.limit };
  j.attachment =
    (pins.length ? "\n\n本任务固定边界（我已确认）\n" + pins.map((p) => p.text).join("\n\n") : "") +
    quotes(items);
  if (items.length) j.packet.references = items.map(({ kind, anchor }) => ({ kind, anchor }));
}
export function recheckContext(c, room, j, origin) {
  const currentOwner = identity(c, j.route, j.model.profile);
  need(currentOwner === j.identity, changed);
  if (j.packet.contextOwner) need(currentOwner && currentOwner === j.packet.contextOwner, changed);
  if (!j.context) return;
  need(scopeFor(c, room, j, origin).token === j.context.scope.token, changed);
  if (j.fork) canFork(c, room, j.fork);
  if (j.context.choice) checkChoice(c, room, j, j.context.choice);
}
export function commitContext(c, batch, j) {
  if (!batch.origin && j.context?.pins.length) storePins(c, j.context.scope, j.context.pins);
}

export function contextDetails(c, room, j, a) {
  const { packet: p, route, model, prior, person } = j;
  const owner = identity(c, route, model.profile);
  const accountChanged = differentAccount(prior, owner, j.stamp);
  const usage = accountChanged ? { kind: "unknown" } : contextUsage(c, room, prior);
  const scope = scopeFor(c, room, j, a.id);
  return {
    nonce: a.nonce,
    id: a.id,
    owner: targetId(p),
    name: person.name,
    service: model.picked.service,
    ...materials(c, room, { anchor: a.anchor, offset: a.offset }),
    token: scope.token,
    pins: scope.pins,
    rebind: scope.rebind,
    pinnedAt: scope.saved?.time,
    model: model.picked.name,
    project: room.projectName,
    workspace: room.workspace,
    endpoint: model.profile?.base,
    accountChanged,
    local: !!room.scratch,
    branch: c.projected.get(prior?.threadId)?.thread.branch,
    noteChange: !!j.notes && !j.notes.confirmed,
    usage,
    notes:
      j.notes?.shelf.notes.filter((n) => j.notes.selected.includes(n.id)).map((n) => n.text) ?? [],
  };
}
