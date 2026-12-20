import { directProposal, primaryBot } from "../../../apps/web/src/divano/direct.ts";
import { primaryBotId, copyAssistants } from "../../../apps/web/src/divano/profiles.ts";
import { proposalFor, people } from "../../../apps/web/src/divano/compose.ts";
import {
  relay,
  conversationFor,
  responseFor,
  targetId,
  maxBody,
  isChairAction,
} from "../../../apps/web/src/divano/team.ts";
import { outlineFor, digestFor } from "../../../apps/web/src/divano/chair.ts";
import { apiHistory } from "../../../apps/web/src/divano/apiHistory.ts";
import {
  memoryOwner,
  memoryKey,
  memoryRoute,
  readMemory,
  previewMemory,
  attachMemory,
  rememberChoice,
  writeMemory,
} from "../../../apps/web/src/divano/memory.ts";
import { need, uuid, digest } from "./store.mjs";
import {
  catalog,
  preferred,
  selection,
  resolvedModel,
  providerOf,
  connectionStamp,
} from "./catalog.mjs";
import { personOf, packets, sameThread, checkResumption, titleOf } from "./timeline.mjs";

export const brief =
  "Sine 沟通规则：先用一句话说结论，通常最多补充三点，尽量在 120 字内。只问最必要的问题，不连发长文。用户要详述、代码或完整成果时按需展开。保留风险和未完成事项。不得自行派单、转发或代为审批。安装状态优先用 Sine 的内置安装检查，未明确要求时不要另跑脚本。";
export const wantsDetail = (t) =>
  /详[述情解细]|完整|全文|展开|原文|逐[行条]|全部|长文|代码|full (text|report)|in detail/iu.test(t);

export function freshRoom(c, a, project) {
  const person =
    a.assistant && a.assistant !== primaryBotId
      ? c.assistants().find((x) => x.id === a.assistant)
      : primaryBot(a.route);
  need(person, "请重新选择助手。");
  const direct = a.mode === "direct" || a.mode === "check";
  const book = !direct && a.team ? c.store.get("team:" + a.team)?.book : undefined;
  if (!direct && a.team) need(book, "团队已经变更，请重新选择。");
  const saved = c.assistants();
  const others =
    book?.agents ?? saved.filter((x) => a.roster?.includes(x.id) || a.selected?.includes(x.id));
  const agents = direct ? [person] : others;
  return {
    id: uuid(),
    revision: "",
    entries: [],
    goal: a.text.trim().slice(0, 4000) || book?.name || "协作分工",
    projectId: project.id,
    projectName: project.name,
    workspace: project.workspaceRoot,
    scratch: project.scratch,
    created: Date.now(),
    archived: false,
    environmentId: c.store.environment,
    ...(book ? { playbook: book, checked: [] } : {}),
    ...(direct ? { direct: true } : {}),
    agents: copyAssistants(agents),
  };
}
function propose(c, room, a) {
  const goal = a.text.trim();
  need(!room.archived && !room.historyOnly && !room.imported, "这段对话仅供查阅。");
  if (a.mode === "direct") {
    need(room.direct && room.agents?.[0] && (!a.assistant || a.assistant === room.agents[0].id));
    return directProposal(goal, room.agents[0], resolvedModel(a.route));
  }
  if (a.mode === "outline") return outlineFor(goal, resolvedModel(a.route), room.playbook);
  if (a.mode === "digest") {
    const sources = packets(room).filter((p) => sameThread(room, p, c.projected.get(p.threadId)));
    return digestFor(
      room,
      Object.fromEntries(sources.map((p) => [p.threadId, c.projected.get(p.threadId)])),
      resolvedModel(a.route),
    );
  }
  need(a.selected?.length && new Set(a.selected).size === a.selected.length, "请指定本轮收件人。");
  const all = new Map((room.agents ?? []).map((p) => [p.id, p]));
  for (const person of c.assistants())
    if (!all.has(person.id) && a.selected.includes(person.id)) all.set(person.id, person);
  room.agents = copyAssistants([...all.values()]);
  if (["ask", "review", "answer"].includes(a.mode)) {
    const roster = people(room.agents);
    const messages = a.selected.map((id) => {
      const dest = roster.find((p) => p.id === id);
      const source = packets(room).find((m) => m.messageId === (a.sources?.[id] ?? a.source));
      need(
        dest && source && targetId(source) !== id && !source.historical,
        "请为每位接收人选择另一位助手的完整回复。",
      );
      const projection = c.projected.get(source.threadId);
      need(source.to === "api" || sameThread(room, source, projection));
      const reply = responseFor(source, projection);
      need(reply?.text && reply.status === "completed", "可引用的完整回复尚未就绪。");
      const body = [
        goal,
        relay(a.mode, source.to, reply.text, room.playbook, personOf(room, source).name),
      ]
        .filter(Boolean)
        .join("\n\n");
      return {
        from: source.to,
        to: dest.member,
        body,
        ...(source.agentId ? { fromAgentId: source.agentId } : {}),
        ...(dest.id === dest.member ? {} : { agentId: dest.id }),
      };
    });
    return {
      kind: a.mode,
      text: goal || { ask: "请助手提问", review: "交叉评审", answer: "转达答复" }[a.mode],
      messages,
    };
  }
  need(a.mode === "split" || a.mode === "both", "请重新选择发送方式。");
  return proposalFor(
    {
      mode: a.mode,
      text: goal,
      common: goal,
      selected: a.selected,
      assignments: a.assignments ?? {},
      codex: a.assignments?.codex ?? "",
      antigravity: a.assignments?.antigravity ?? "",
    },
    room.playbook,
    room.agents,
  );
}
function job(c, room, a, m) {
  const id = targetId(m),
    person = personOf(room, m);
  const prior = m.chairModel ? undefined : conversationFor(room, m);
  const projection = prior ? c.projected.get(prior.threadId) : undefined;
  const fixed = prior?.model ?? projection?.thread.modelSelection.model;
  const custom = room.agents?.find((p) => p.id === id);
  const pref = preferred(catalog(c.cfg, c.profiles), m.to, c.store.get("divano:setting:" + m.to));
  const source =
    m.chatModel || m.chairModel
      ? a.route
      : (custom ??
        a.routes?.[id] ??
        (fixed ? { member: m.to, model: fixed, effort: prior?.effort } : pref));
  need(source?.model && source.member === m.to, "请选择 " + person.name + " 的可用模型。");
  const route = resolvedModel(source);
  const model = selection(c.cfg, c.profiles, route);
  if (prior) {
    need(!c.active.has(prior.messageId), "这位助手还在执行上一轮。");
    if (m.to === "api")
      need(
        prior.state === "sent" &&
          prior.apiReply &&
          route.model === (prior.chatModel ?? prior.model ?? person.model),
        "上一条 API 消息尚未确认，请核对本轮模型。",
      );
    else checkResumption(room, prior, projection, route.model);
  }
  const key = memoryOwner(room, m, c.assistants());
  const owner = key && memoryKey(room.environmentId, key);
  const notes = owner
    ? previewMemory(readMemory(c.store, owner), memoryRoute(m.to, route.model, model.profile))
    : undefined;
  // Declining a hand-off is a per-route decision too. Never reselect old
  // notes. A change to the destination or shelf invalidates that decision.
  if (
    notes &&
    !notes.confirmed &&
    c.store.get("emptyChoice:" + owner) ===
      digest(JSON.stringify([notes.route, notes.shelf.snapshot]))
  )
    notes.confirmed = true;
  const packet = {
    ...m,
    messageId: uuid(),
    threadId: prior?.threadId ?? uuid(),
    state: "pending",
    model: route.model,
    ...(route.effort ? { effort: route.effort } : {}),
  };
  const stamp = connectionStamp(c.home, providerOf(c.cfg, m.to));
  return { packet, route, model, notes, prior, stamp, person };
}
export function proposeRound(c, a, project) {
  const room = a.id ? c.store.room(a.id) : freshRoom(c, a, project);
  need(room && room.environmentId === c.store.environment && room.projectId === project.id);
  c.checkProject(room);
  const proposal = propose(c, room, a);
  need(proposal.messages.length > 0);
  const jobs = proposal.messages.map((m) => job(c, room, a, m));
  const entry = {
    id: uuid(),
    time: Date.now(),
    kind: proposal.kind,
    text: proposal.text,
    expanded: wantsDetail(a.text),
    packets: jobs.map((j) => j.packet),
  };
  if (isChairAction(entry.kind)) room.chair = resolvedModel(a.route);
  const batch = {
    room,
    entry,
    jobs,
    nonce: a.nonce,
    origin: a.id || "",
    token: uuid(),
    expires: Date.now() + 180_000,
    userText: a.text,
    changing: jobs.some((j) => j.notes && !j.notes.confirmed),
    direct: a.mode === "direct",
    personDigest: digest(JSON.stringify(c.assistants())),
  };
  const cards = jobs.map((j) => ({
    id: j.packet.messageId,
    name: j.person.name,
    body: j.packet.body,
    service: j.model.picked.service,
    model: j.model.picked.name,
    effort: j.route.effort ?? "",
    endpoint: j.model.profile?.base ?? "",
    notes: j.notes?.shelf.notes.map(({ id, text }) => ({ id, text })) ?? [],
    selected: j.notes?.selected ?? [],
    changing: j.notes && !j.notes.confirmed,
  }));
  return {
    batch,
    preview: {
      cards,
      nonce: a.nonce,
      id: a.id || "",
      token: batch.token,
      project: room.projectName,
      workspace: room.scratch ? "每位助手使用独立临时目录" : room.workspace,
      changing: batch.changing,
      explain: brief,
      manual: !batch.direct || batch.changing || !!a.preview,
    },
  };
}
export function recheckBatch(c, batch) {
  const { room } = batch;
  need(
    !c.closed &&
      batch.expires > Date.now() &&
      (c.store.room(room.id)?.revision ?? "") === room.revision,
    "本次发送已过期或对话有新内容，请重新核对。",
  );
  need(batch.personDigest === digest(JSON.stringify(c.assistants())), "助手已更改，请重新核对。");
  c.checkProject(room);
  for (const j of batch.jobs) {
    const current = selection(c.cfg, c.profiles, j.route);
    need(
      JSON.stringify(current) === JSON.stringify(j.model) &&
        connectionStamp(c.home, providerOf(c.cfg, j.route.member)) === j.stamp,
      "模型或账户发生变化，请重新核对。",
    );
    if (j.prior && j.packet.to !== "api")
      checkResumption(room, j.prior, c.projected.get(j.packet.threadId), j.route.model);
    if (j.notes)
      need(
        j.notes.shelf.snapshot === c.store.getItem(j.notes.shelf.key),
        "记忆已更新，请重新预览。",
      );
  }
}
export function prepareDelivery(c, batch, picks) {
  recheckBatch(c, batch);
  const turns = [];
  for (const j of batch.jobs) {
    const p = j.packet,
      plan = j.notes;
    let body = p.body;
    if (plan) {
      if (picks) {
        const ids = picks[p.messageId] ?? [];
        need(Array.isArray(ids) && ids.length === new Set(ids).size);
        plan.selected = ids;
        plan.confirmed = true;
      }
      body = attachMemory(
        plan,
        body,
        plan.shelf.key,
        plan.route,
        readMemory(c.store, plan.shelf.key),
      );
    }
    j.text = brief + "\n\n" + body;
    need(
      j.text.length <= maxBody && !j.text.includes("\0"),
      "消息和记忆合计过长，请缩短后再发送。",
    );
    if (p.to === "api")
      turns.push({
        id: p.messageId,
        threadId: p.threadId,
        profile: j.model.profile.id,
        effort: j.route.effort,
        body: j.text,
        history: p.chairModel ? [] : apiHistory(batch.room, p.threadId),
        chair: !!p.chairModel,
      });
  }
  batch.delivery = uuid();
  return { token: batch.delivery, nonce: batch.nonce, origin: batch.origin, turns };
}
// Durable IDs before any network call. Replay only projections on reconnect.
export function recordBatch(c, batch) {
  recheckBatch(c, batch);
  const { room, entry } = batch;
  c.store.transact(() => {
    for (const j of batch.jobs)
      if (j.notes) {
        const n = j.notes;
        const next = rememberChoice(n, n.shelf);
        writeMemory(c.store, n.shelf, next);
        const key = "emptyChoice:" + n.shelf.key;
        if (next.length && !n.selected.length && !next.some((x) => x.route === n.route)) {
          c.store.set(key, digest(JSON.stringify([n.route, c.store.getItem(n.shelf.key)])));
        } else c.store.removeItem(key);
      }
    entry.time = Date.now();
    room.entries.push(entry);
    room.archived = false;
    c.store.save(room);
    if (batch.direct) c.store.set("lastChoice", batch.jobs[0].route);
    const draft = c.store.get("draft:" + batch.origin);
    if (draft?.text === batch.userText) c.store.removeItem("draft:" + batch.origin);
  });
  for (const p of entry.packets) c.active.add(p.messageId);
}
export async function sendPacket(c, batch, j) {
  const p = j.packet,
    { room } = batch;
  const modelSelection = j.model.wire;
  const message = { messageId: p.messageId, text: j.text, attachments: [] };
  const first = { commandId: uuid(), creationSource: "web", threadId: p.threadId };
  if (!j.prior) {
    const r = await c.rpc.request("orchestration.launchThread", {
      ...first,
      projectId: room.projectId,
      title: (j.person.name + " · " + titleOf(room)).slice(0, 120),
      generateTitle: false,
      modelSelection,
      runtimeMode: "approval-required",
      interactionMode: "default",
      workspaceStrategy: { type: "root" },
      initialMessage: message,
    });
    need(r.threadId === p.threadId && sameThread(room, p, r.projection));
  } else {
    await c.rpc.request("orchestration.dispatchCommand", {
      ...first,
      type: "message.dispatch",
      createdBy: "user",
      ...message,
      modelSelection,
      deliveryIntent: "auto",
      dispatchMode: { type: "start_immediately" },
    });
  }
}
