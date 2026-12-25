import rules from "./rules.json" with { type: "json" };
import { roomBase, rememberVisit, resolveRequestProject } from "./contacts.mjs";
import { cardBrief, requestsCard } from "./cards.mjs";
import { objective, prepareGoal, validateGoal, goalActors, goalsFor } from "./goals.mjs";
import {
  bindNotes,
  checkMemoryAccount,
  contextDetails,
  identity,
  isUnboundIdentity,
  memoryBindings,
  previousPacket,
  memberRouteSnapshots,
  applyContext,
  prepareContext,
  recheckContext,
  commitContext,
  verifyPacketIdentity,
} from "./context.mjs";
import { mergeSensitiveReason, sensitiveReason } from "./archive.mjs";
import { protocolUUID as isUUID } from "../../../packages/client-runtime/src/divano/migration.ts";
import { directProposal, primaryBot } from "../../../packages/client-runtime/src/divano/direct.ts";
import {
  primaryBotId,
  copyAssistants,
} from "../../../packages/client-runtime/src/divano/profiles.ts";
import { proposalFor, people } from "../../../packages/client-runtime/src/divano/compose.ts";
import {
  relay,
  responseFor,
  targetId,
  maxBody,
  isChair,
  isChairAction,
} from "../../../packages/client-runtime/src/divano/team.ts";
import { outlineFor, digestFor } from "../../../packages/client-runtime/src/divano/chair.ts";
import { apiHistory } from "../../../packages/client-runtime/src/divano/apiHistory.ts";
import {
  memoryOwner,
  memoryKey,
  memoryRoute,
  readMemory,
  previewMemory,
  attachMemory,
  rememberChoice,
  writeMemory,
} from "../../../packages/client-runtime/src/divano/memory.ts";
import { graphemePrefix } from "../../../packages/shared/src/graphemePrefix.ts";
import { need, localError, uuid, digest } from "./store.mjs";
import {
  catalog,
  preferred,
  selection,
  resolvedModel,
  providerOf,
  connectionStamp,
} from "./catalog.mjs";
import {
  personOf,
  packets,
  sameThread,
  checkResumption,
  isReadOnlyRoom,
  titleOf,
  runFor,
  canContinue,
} from "./timeline.mjs";

export { isUUID };
export function normalizeRoute(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = {
    member: value.member,
    model: value.model,
    ...(value.effort === undefined || value.effort === null || value.effort === ""
      ? {}
      : { effort: value.effort }),
  };
  return isChair(candidate) ? candidate : null;
}
export function sameRoute(a, b) {
  return (
    !!a &&
    !!b &&
    a.member === b.member &&
    a.model === b.model &&
    (a.effort ?? "") === (b.effort ?? "")
  );
}
export function isGoalCommandWithArgs(text) {
  if (typeof text !== "string") return false;
  return /^\/goal\s+(.*\S.*)$/isu.test(text.trimStart());
}
const knownPathRoots = new Set(rules.pathRoots);
const builtInSkillNames = new Set(rules.skills);
const asciiLower = (value) =>
  value.replace(/[A-Z]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 32));
const commandPrefix = /^\/((?:[\p{L}\p{N}]\p{M}*|[_-])*)(.*)$/u;
const validFirstSegment = /^(?:[\p{L}\p{N}]\p{M}*|[._-])+$/u;
export function isAllowedSlashPath(head) {
  if (typeof head !== "string" || !head.startsWith("/")) return false;
  const normalized = head.normalize("NFC");
  if (normalized.startsWith("//")) return true;
  const afterSlash = normalized.slice(1);
  if (!afterSlash) return false;
  const match = commandPrefix.exec(normalized);
  if (!match) return false;
  const core = asciiLower(match[1]);
  const suffix = match[2];
  const slash = afterSlash.indexOf("/");
  if (slash !== -1) {
    const firstSeg = afterSlash.slice(0, slash);
    if (
      firstSeg &&
      validFirstSegment.test(firstSeg) &&
      !/^\.+$/u.test(firstSeg) &&
      !(builtInSkillNames.has(core) && suffix.startsWith("."))
    ) {
      return true;
    }
  }
  return core.length > 0 && knownPathRoots.has(core);
}
export function isBlockedSlashCommand(text) {
  if (typeof text !== "string") return false;
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return false;
  const head = /^\S+/u.exec(trimmed)?.[0] ?? "";
  return !isAllowedSlashPath(head);
}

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
  const direct = ["direct", "goal", "check"].includes(a.mode);
  const book = !direct && a.team ? c.store.get("team:" + a.team)?.book : undefined;
  if (!direct && a.team) need(book, "团队已经变更，请重新选择。");
  const saved = c.assistants();
  const others =
    book?.agents ?? saved.filter((x) => a.roster?.includes(x.id) || a.selected?.includes(x.id));
  const agents = direct ? [person] : others;
  return {
    ...roomBase(c, project, graphemePrefix(a.text.trim(), 4000) || book?.name || "协作分工"),
    ...(book ? { playbook: book, checked: [] } : {}),
    ...(direct ? { direct: true } : {}),
    agents: copyAssistants(agents),
  };
}
function propose(c, room, a) {
  const goal = a.text.trim();
  need(!room.archived && !isReadOnlyRoom(room, c.store.environment), "这段对话仅供查阅。");
  if (a.mode === "goal") {
    const text = objective(a);
    if (!room.direct) {
      const actor = goalActors(room, memberRouteSnapshots(c, room)).find(
        (x) => x.id === a.assistant,
      );
      need(
        actor &&
          actor.member === a.route?.member &&
          actor.model === a.route.model &&
          (actor.effort || "") === (a.route.effort || ""),
        "请先核对目标助手。",
      );
      return proposalFor(
        { mode: "both", text, common: text, selected: [actor.id], assignments: {} },
        room.playbook,
        room.agents,
      );
    }
    need(room.agents[0]?.id === a.assistant, "请选择本次目标助手。");
    return directProposal(text, room.agents[0], resolvedModel(a.route));
  }
  const requests = [goal];
  if (a.mode === "split")
    for (const id of a.selected ?? []) requests.push(a.assignments?.[id] ?? "");
  need(
    requests.every((x) => typeof x === "string" && !isBlockedSlashCommand(x)),
    "请在输入框选择内置技能或持续目标。引用指令时请用反引号包裹。",
  );
  if (a.mode === "direct") {
    need(room.direct && room.agents?.[0] && (!a.assistant || a.assistant === room.agents[0].id));
    return directProposal(goal, room.agents[0], resolvedModel(a.route));
  }
  if (a.mode === "outline") return outlineFor(goal, resolvedModel(a.route), room.playbook);
  if (a.mode === "digest") {
    need(!packets(room).some((p) => c.stale.has(p.threadId)), "请先核对目标对话。");
    const sources = packets(room).filter((p) => sameThread(room, p, c.projected.get(p.threadId)));
    return digestFor(
      room,
      Object.fromEntries(sources.map((p) => [p.threadId, c.projected.get(p.threadId)])),
      resolvedModel(a.route),
    );
  }
  need(a.selected?.length && new Set(a.selected).size === a.selected.length, "请指定本轮收件人。");
  if (room.groupMembers) {
    need(
      a.selected.every((id) => room.groupMembers.includes(id)),
      "请只选择本群成员。",
    );
  }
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
      need(!c.stale.has(source.threadId), "请先核对引用的回复。");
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
function job(c, room, a, m, reading = false) {
  const id = targetId(m),
    person = personOf(room, m);
  const prior = previousPacket(c, room, m);
  if (!reading && prior) need(!c.stale.has(prior.threadId), "该助手的连接待核实，请先核对进度。");
  const projection = prior ? c.projected.get(prior.threadId) : undefined;
  const fixed = prior?.model ?? projection?.thread.modelSelection.model;
  const custom = room.agents?.find((p) => p.id === id);
  const available = catalog(c.cfg, c.profiles);
  const pref = preferred(available, m.to, c.store.get("divano:setting:" + m.to));
  const requested = a.routes?.[id];
  // An omitted choice keeps the existing thread's effort. An explicit empty value resets it.
  const resolvedRequested =
    requested && !Object.hasOwn(requested, "effort") && requested.model === fixed && prior?.effort
      ? { ...requested, effort: prior.effort }
      : requested;
  const reworking = a.mode === "repair" || a.mode === "resume";
  if (reworking && custom && !m.chatModel) {
    need(custom.model === a.route.model, "助手或模型已变化，请返回重新选择。");
  }
  const source =
    m.chatModel || m.chairModel || a.mode === "goal" || reworking
      ? a.route
      : (custom ??
        resolvedRequested ??
        (fixed ? { member: m.to, model: fixed, effort: prior?.effort } : pref));
  need(source?.model && source.member === m.to, "请选择这位助手的可用模型。");
  const route = resolvedModel(source);
  // A retired level must not trap an active goal. Only stop controls can
  // omit it. Account, goal, model and thread checks still apply.
  if (
    a.mode === "goal" &&
    ["pause", "clear"].includes(a.goalAction) &&
    route.member === "codex" &&
    route.effort
  ) {
    const current = available.find((x) => x.member === route.member && x.model === route.model);
    if (current && !current.levels.some((level) => level.id === route.effort)) delete route.effort;
  }
  const model = selection(c.cfg, c.profiles, route, available);
  if (!reading && prior) {
    need(!c.active.has(prior.messageId), "这位助手还在执行上一轮。");
    if (m.to === "api")
      need(prior.state === "sent" && prior.apiReply, "上一条 API 消息尚未确认，请核对本轮模型。");
  }
  const stamp = connectionStamp(c.home, providerOf(c.cfg, m.to));
  const ownerIdentity = identity(c, route, model.profile);
  // A named group is a new audience. Personal memory may contain private
  // information and must not flow into assignments or change personal bindings.
  const key = room.groupId ? undefined : memoryOwner(room, m, c.assistants());
  const owner = key && memoryKey(room.environmentId, key);
  const notes =
    owner && a.mode !== "goal" && a.mode !== "resume"
      ? previewMemory(readMemory(c.store, owner), memoryRoute(m.to, route.model, model.profile))
      : undefined;
  checkMemoryAccount(c, notes, route, model.profile);
  // Declining a hand-off is a per-route decision too. Never reselect old
  // notes. A change to the destination or shelf invalidates that decision.
  if (
    notes &&
    !notes.confirmed &&
    !notes.otherAccount?.length &&
    ownerIdentity &&
    c.store.get("emptyChoice:" + owner) ===
      digest(JSON.stringify([notes.route, notes.shelf.snapshot]))
  )
    notes.confirmed = true;
  const packet = {
    ...m,
    ...(requestsCard(a, id) || (reworking && a.inheritCard === true) ? { replyCard: 1 } : {}),
    messageId: uuid(),
    commandId: uuid(),
    threadId: prior?.threadId ?? uuid(),
    state: "pending",
    model: route.model,
    ...(route.effort ? { effort: route.effort } : {}),
  };
  const j = { packet, route, model, notes, prior, stamp, identity: ownerIdentity, person };
  if (m.to === "api") {
    need(
      a.historyLimit === undefined || [3, 6, 12].includes(a.historyLimit),
      "请重新选择 API 默认历史轮数。",
    );
    j.historyLimit = a.historyLimit ?? 12;
  }
  if (stamp) packet.connection = stamp;
  else if (m.to !== "api") packet.identityUnbound = true;
  if (!reading && !m.chairModel && !["goal", "resume"].includes(a.mode))
    prepareContext(c, room, j, a.id, a.contexts?.[id]);
  if (!reading && j.prior) {
    if (m.to === "api")
      need(
        j.prior.state === "sent" &&
          j.prior.apiReply &&
          route.model === (j.prior.chatModel ?? j.prior.model ?? person.model),
        "上一条 API 消息尚未确认，请核对本轮模型。",
      );
    else if (a.mode !== "goal") checkResumption(room, j.prior, projection, route.model);
  }
  if (!reading && m.to === "antigravity" && j.prior?.effort && !route.effort) {
    need(model.wire.options, "无法确认原会话的默认强度，请手动选择思考强度或新开话题。");
  }
  if (a.mode === "repair" && prior) {
    const identityState = verifyPacketIdentity(prior, ownerIdentity, stamp);
    need(identityState !== "unbound", "原账号未确认。请核对后另行发起任务。");
    need(identityState === "ok", "原账号已变化。请核对后另行发起任务。");
  }
  if (a.mode === "resume") {
    const source = prior && runFor(prior, projection);
    need(!isUnboundIdentity(prior), "原账号未确认，本轮无法原生继续，请核对后准备新消息。");
    need(
      source &&
        prior.messageId === a.message &&
        canContinue(prior, projection, source) &&
        verifyPacketIdentity(prior, ownerIdentity, stamp, { requireConnection: true }) === "ok" &&
        !c.stale.has(prior.threadId),
      "本轮无法原生继续，请核对后准备新消息。",
    );
    packet.continuation = source.id;
  }
  if (a.mode === "goal") {
    need(!isUnboundIdentity(prior), "原账号未确认，请先新开对话后再设置持续目标。");
    prepareGoal(c, room, j, a, brief);
  }
  return j;
}
export function inspectContext(c, a) {
  need(a.id === c.selected && ["direct", "both"].includes(a.mode) && !c.batch && !c.preparing);
  const existing = a.id ? c.store.room(a.id) : undefined;
  if (a.id) need(existing);
  const project = resolveRequestProject(c, existing, a.project);
  const input = { ...a, text: "核对上下文" };
  const room = existing ?? freshRoom(c, input, project);
  need(room && room.projectId === project.id, "请选择已连接的工作目录。");
  c.checkProject(room);
  const { messages } = propose(c, room, input);
  need(messages.length === 1);
  const j = job(c, room, input, messages[0], true);
  if (a.op === "applyContext") {
    c.emit("contextApplied", applyContext(c, room, j, a));
    c.publish();
  } else c.emit("context", contextDetails(c, room, j, a));
}

export function cardReplyId(a, saved) {
  if (!["direct", "both"].includes(a.mode)) return undefined;
  if (a.replyToCard) return a.replyToCard;
  return saved?.replyToCard &&
    (saved.text === a.text || (isUUID(a.draftRevision) && saved.draftRevision === a.draftRevision))
    ? saved.replyToCard
    : undefined;
}

const secretPrefixSource = "(?:sk-|rk-|gh[pousr]_|github_pat_|AIza|AKIA|xox[baprs]-)";
const secretPrefixPattern = new RegExp(`${secretPrefixSource}[\\w-]{5,}`, "iu");
const secretHostPattern = new RegExp(`(?:^|[._-])${secretPrefixSource}`, "iu");
const embeddedUUIDPattern = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu;

export function sanitizeEndpointHost(raw) {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  let url;
  try {
    url = new URL(trimmed.includes("://") ? trimmed : "https://" + trimmed);
  } catch {
    return "";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "";
  const host = (url.hostname || "").toLowerCase();
  if (
    !host ||
    isUUID(host) ||
    embeddedUUIDPattern.test(host) ||
    host.includes("@") ||
    host.includes("/") ||
    host.includes("?") ||
    host.includes("#") ||
    secretHostPattern.test(host)
  ) {
    return "";
  }
  return url.port ? `${host}:${url.port}` : host;
}

function safeDisplayPart(value) {
  if (typeof value !== "string") return "";
  const text = value.trim();
  if (
    !text ||
    isUUID(text) ||
    embeddedUUIDPattern.test(text) ||
    text.includes("://") ||
    secretPrefixPattern.test(text)
  ) {
    return "";
  }
  return text;
}

function describeCardEndpoint(c, member, rawModel) {
  const raw = typeof rawModel === "string" ? rawModel : "";
  if (member !== "api") {
    return `${safeDisplayPart(member) || "助手"} / ${safeDisplayPart(raw) || "原模型"}`;
  }
  const slash = raw.indexOf("/");
  const hasProfilePrefix = slash > 0 && isUUID(raw.slice(0, slash));
  const profileId = hasProfilePrefix ? raw.slice(0, slash) : "";
  const modelPart = hasProfilePrefix ? raw.slice(slash + 1) : isUUID(raw) ? "" : raw;
  const safeModel = safeDisplayPart(modelPart) || "原模型";
  const available = catalog(c.cfg, c.profiles).find(
    (item) => item.member === "api" && item.model === raw,
  );
  const profile = profileId ? c.profiles.find((p) => p.id === profileId) : undefined;
  const matchesProfile = Boolean(available) || (profile && profile.model === modelPart);
  const configName = matchesProfile
    ? safeDisplayPart(available?.service) || safeDisplayPart(profile?.name)
    : "";
  const endpointHost = matchesProfile
    ? sanitizeEndpointHost(profile?.base) || sanitizeEndpointHost(available?.endpoint)
    : "";
  const modelDisplay = (matchesProfile && safeDisplayPart(available?.name)) || safeModel;
  const base = `api / ${modelDisplay}`;
  const extras = [configName, endpointHost].filter((part) => part && part !== modelDisplay);
  if (hasProfilePrefix && !profile && !available) extras.push("原连接已删除，无法核实");
  else if (hasProfilePrefix && profile && !matchesProfile) extras.push("原连接已变更，无法核实");
  return extras.length ? `${base}（${extras.join(" · ")}）` : base;
}

export function proposeRound(c, a, project, draftContext) {
  const room = a.id ? c.store.room(a.id) : freshRoom(c, a, project);
  need(room && room.environmentId === c.store.environment && room.projectId === project.id);
  need(!room.archived && !isReadOnlyRoom(room, c.store.environment), "这段对话仅供查阅。");
  c.checkProject(room);
  const rework = ["resume", "repair"].includes(a.mode);
  let input = a;
  if (a.mode === "goal" && a.goalAction !== "set") {
    // Derive control options from the current, verified goal. An older card
    // cannot change the member, account, objective, model or thread.
    const goal = goalsFor(c, room).find((g) => g.id === a.thread);
    need(
      goal?.canControl &&
        goal.owner === a.assistant &&
        goal.key === a.goalKey &&
        goal.member === a.route?.member &&
        goal.model === a.route.model,
      "当前目标、账号或模型已经变化，请刷新后核对。",
    );
    input = { ...a, route: resolvedModel(goal) };
  }
  const source = rework ? packets(room).find((p) => p.messageId === a.message) : undefined;
  if (rework) {
    const row = c.view(room).rows.find((r) => r.id === a.message);
    need(
      source && row?.canRepair && row.issueToken === a.issueToken && !c.active.has(a.message),
      "这项任务的状态有变化，请重新核对。",
    );
    const id = targetId(source);
    const addr = {
      member: source.to,
      model: row.model,
      effort: source.effort ?? "",
    };
    input = {
      ...a,
      // A direct window can also contain team and review messages.
      mode: source.chatModel ? "direct" : "both",
      inheritCard: source.replyCard === 1 && !source.historical,
      text: a.mode === "resume" ? "从本轮中断处继续" : a.text,
      route: addr,
      assistant: id,
      selected: [id],
      routes: { [id]: addr },
    };
  }
  // Persist provenance across reconnects, edits and app restarts. A card reply
  // never requests another card and always goes through the existing preview.
  const saved =
    draftContext && Object.hasOwn(draftContext, "savedDraft")
      ? draftContext.savedDraft
      : c.store.get("draft:" + (a.id || ""));
  const hasExplicitCard =
    a.replyToCard !== undefined && a.replyToCard !== null && a.replyToCard !== "";
  const isGoalControl = a.mode === "goal" && a.goalAction !== "set";
  const allowsCardReply = ["direct", "both"].includes(a.mode);
  const blocksSavedCardDraft = !rework && !isGoalControl && !allowsCardReply;
  const matchesSavedCardDraft =
    !!saved?.replyToCard &&
    (saved.text === a.text ||
      (a.mode === "goal" &&
        a.goalAction === "set" &&
        typeof a.goalCommandDraft === "string" &&
        saved.text === a.goalCommandDraft) ||
      (isUUID(a.draftRevision) && saved.draftRevision === a.draftRevision));
  if (!allowsCardReply) {
    need(
      !hasExplicitCard && !(blocksSavedCardDraft && matchesSavedCardDraft),
      "卡片答复只能直接发送或在群聊中按原正文发送，请先修改或清空草稿。",
    );
  }
  const replyID =
    draftContext && Object.hasOwn(draftContext, "replyID")
      ? draftContext.replyID
      : cardReplyId(a, saved);
  let replying;
  let replyingRow;
  const hasContexts =
    a.contexts !== undefined &&
    a.contexts !== null &&
    (typeof a.contexts !== "object" ||
      Array.isArray(a.contexts) ||
      Object.keys(a.contexts).length > 0);
  if (replyID) {
    need(!hasContexts, "卡片答复不能同时附带本轮上下文，请先取消交接或转为普通草稿。");
    const expectedMode = room.direct ? "direct" : "both";
    replying = packets(room).find((packet) => packet.messageId === replyID);
    replyingRow = c.view(room).rows.find((row) => row.id === replyID);
    need(
      a.mode === expectedMode &&
        isUUID(replyID) &&
        replying?.replyCard === 1 &&
        !replying.historical &&
        replyingRow?.replyCard === true &&
        saved?.replyToCard === replyID &&
        saved.text === a.text &&
        isUUID(saved.draftRevision) &&
        saved.draftRevision === a.draftRevision &&
        isUUID(saved.draftVersion),
      "卡片来源已变化，请重新核对草稿。",
    );
    input = { ...input, replyToCard: replyID };
  }
  const proposal = propose(c, room, input);
  need(proposal.messages.length > 0);
  if (a.mode === "goal") need(proposal.messages.length === 1);
  const jobs = proposal.messages.map((m) =>
    job(c, room, rework ? { ...input, mode: a.mode } : input, m),
  );
  if (a.contexts)
    need(
      ["direct", "both", "split"].includes(a.mode) &&
        Object.keys(a.contexts).every((id) =>
          jobs.some((j) => targetId(j.packet) === id && !!j.context),
        ),
      "上下文与接收人有变化，请重新核对。",
    );
  if (rework) {
    const [j] = jobs;
    need(
      jobs.length === 1 &&
        j.packet.model === input.route.model &&
        j.packet.to === input.route.member &&
        targetId(j.packet) === input.assistant &&
        j.packet.chatModel === source.chatModel,
      "助手或模型已变化，请返回重新选择。",
    );
    need(
      j.packet.threadId === source.threadId ||
        (!j.prior && source.state === "failed" && !source.receipt),
      "原任务的工作线程已变化，请核对后另行发送。",
    );
  }
  const entry = {
    id: uuid(),
    time: Date.now(),
    kind: proposal.kind,
    text: proposal.text,
    expanded: wantsDetail(a.text),
    packets: jobs.map((j) => j.packet),
  };
  if (isChairAction(entry.kind)) room.chair = resolvedModel(a.route);
  const origin = a.id || "";
  const draftKey = "draft:" + origin;
  const currentDraft = saved;
  let pendingDraft = null;
  if (a.mode === "goal" && a.goalAction === "set") {
    if (
      typeof a.goalCommandDraft === "string" &&
      isGoalCommandWithArgs(a.goalCommandDraft) &&
      isUUID(a.draftRevision) &&
      currentDraft &&
      !currentDraft.replyToCard &&
      currentDraft.text === a.goalCommandDraft &&
      isGoalCommandWithArgs(currentDraft.text) &&
      isUUID(currentDraft.draftRevision) &&
      currentDraft.draftRevision === a.draftRevision
    ) {
      pendingDraft = {
        key: draftKey,
        text: currentDraft.text,
        draftRevision: currentDraft.draftRevision,
        draftVersion: currentDraft.draftVersion,
        goalCommand: true,
      };
    }
  } else if (
    !rework &&
    !isGoalControl &&
    currentDraft &&
    (!currentDraft.replyToCard || !!replying) &&
    currentDraft.text === a.text
  ) {
    const hasRev =
      a.draftRevision !== undefined && a.draftRevision !== null && a.draftRevision !== "";
    const revMatches =
      !hasRev || (isUUID(a.draftRevision) && currentDraft.draftRevision === a.draftRevision);
    if (revMatches) {
      pendingDraft = {
        key: draftKey,
        text: currentDraft.text,
        draftRevision: currentDraft.draftRevision,
        draftVersion: currentDraft.draftVersion,
        goalCommand: false,
      };
    }
  }
  if (replying) {
    need(
      pendingDraft &&
        pendingDraft.key === draftKey &&
        pendingDraft.text === saved.text &&
        pendingDraft.draftRevision === saved.draftRevision &&
        pendingDraft.draftVersion === saved.draftVersion &&
        pendingDraft.goalCommand === false,
      "卡片来源已变化，请重新核对草稿。",
    );
  }
  const batch = {
    room,
    entry,
    jobs,
    nonce: a.nonce,
    origin,
    token: uuid(),
    expires: Date.now() + 180_000,
    userText: a.mode === "goal" || rework ? null : a.text,
    pendingDraft,
    cardDraft: replying
      ? {
          key: draftKey,
          replyToCard: replyID,
          draftRevision: saved.draftRevision,
          draftVersion: saved.draftVersion,
          text: saved.text,
          roomId: room.id,
          owner: replyingRow.owner,
          member: replyingRow.member,
          model: replyingRow.model,
          bodyDigest: digest(replyingRow.body),
          previousCard: replyingRow.previousCard === true,
        }
      : null,
    changing: jobs.some((j) => j.notes && !j.notes.confirmed),
    direct: a.mode === "direct" || (room.direct && a.mode === "goal"),
    personDigest: digest(JSON.stringify(c.assistants())),
  };
  const cards = jobs.map((j) => ({
    id: j.packet.messageId,
    name: j.person.name,
    body: j.packet.body + (j.attachment ?? ""),
    ...(j.packet.replyCard ? { replyCard: true } : {}),
    usage: j.usage,
    mode: j.packet.branch ?? "continue",
    service: j.model.picked.service,
    model: j.model.picked.name,
    effort: j.route.effort ?? "",
    effortLabel: j.route.effort
      ? (j.model.picked.levels?.find((l) => l.id === j.route.effort)?.name ?? j.route.effort)
      : j.model.picked.automatic,
    endpoint: sanitizeEndpointHost(j.model.profile?.base ?? ""),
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
      origin: batch.origin,
      token: batch.token,
      project: room.projectName,
      workspace: room.scratch ? "每位助手使用独立临时目录" : room.workspace,
      changing: batch.changing,
      recovery: rework,
      control: a.mode === "goal" ? a.goalAction : "",
      explain:
        a.mode === "resume"
          ? "仅向原服务发送继续请求，不重复原消息，不附加记忆。可能消耗额度。"
          : a.mode === "goal"
            ? a.goalAction === "set"
              ? brief + " 仅此目标生效，不附加助手记忆。授权后可能持续消耗额度。"
              : "只操作已核对的目标，不会作为聊天发送。继续目标可能消耗额度。"
            : brief +
              (replying
                ? (replyingRow.previousCard ? " 这是旧回合的卡片。" : "") +
                  " 卡片来自「" +
                  personOf(room, replying).name +
                  "」 · " +
                  describeCardEndpoint(c, replying.to, replying.chatModel || replying.model || "") +
                  "。请核对下方实际接收人和模型。"
                : "") +
              (jobs.some((j) => j.packet.replyCard) ? " 已请求交互卡片，只能填入草稿。" : ""),
      manual:
        jobs.some(
          (j) =>
            j.context?.manual ||
            (j.usage?.kind === "api" && j.usage.omitted > 0 && j.usage.included === 0),
        ) ||
        rework ||
        a.mode === "goal" ||
        !batch.direct ||
        !!replying ||
        batch.changing ||
        !!a.preview,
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
  need(!room.archived && !isReadOnlyRoom(room, c.store.environment), "这段对话仅供查阅。");
  if (batch.origin) {
    const currentRoom = c.store.room(room.id);
    need(
      currentRoom && !currentRoom.archived && !isReadOnlyRoom(currentRoom, c.store.environment),
      "这段对话仅供查阅。",
    );
  }
  need(batch.personDigest === digest(JSON.stringify(c.assistants())), "助手已更改，请重新核对。");
  if (!batch.origin || room.provisional) {
    resolveRequestProject(c, batch.origin ? room : undefined, room.projectId);
  }
  c.checkProject(room);
  if (batch.cardDraft) {
    const cd = batch.cardDraft;
    const pending = batch.pendingDraft;
    const currentDraft = c.store.get(cd.key);
    need(
      pending &&
        pending.key === cd.key &&
        pending.text === cd.text &&
        pending.draftRevision === cd.draftRevision &&
        pending.draftVersion === cd.draftVersion &&
        pending.goalCommand === false &&
        currentDraft &&
        currentDraft.replyToCard === cd.replyToCard &&
        isUUID(currentDraft.draftRevision) &&
        currentDraft.draftRevision === cd.draftRevision &&
        isUUID(currentDraft.draftVersion) &&
        currentDraft.draftVersion === cd.draftVersion &&
        currentDraft.text === cd.text,
      "卡片草稿已变化，请重新核对。",
    );
    const currentRoom = c.store.room(cd.roomId);
    const currentPacket =
      currentRoom && packets(currentRoom).find((p) => p.messageId === cd.replyToCard);
    const currentRow = currentRoom && c.view(currentRoom).rows.find((r) => r.id === cd.replyToCard);
    need(
      currentRoom &&
        currentRoom.id === room.id &&
        !currentRoom.archived &&
        !isReadOnlyRoom(currentRoom, c.store.environment) &&
        currentPacket?.replyCard === 1 &&
        !currentPacket.historical &&
        currentRow?.replyCard === true &&
        currentRow.owner === cd.owner &&
        currentRow.member === cd.member &&
        currentRow.model === cd.model &&
        digest(currentRow.body) === cd.bodyDigest &&
        (currentRow.previousCard === true) === cd.previousCard,
      "卡片来源已变化，请重新核对。",
    );
  }
  for (const j of batch.jobs) {
    const current = selection(c.cfg, c.profiles, j.route);
    need(
      JSON.stringify(current) === JSON.stringify(j.model) &&
        connectionStamp(c.home, providerOf(c.cfg, j.route.member)) === j.stamp &&
        identity(c, j.route, current.profile) === j.identity,
      "模型或账户发生变化，请重新核对。",
    );
    recheckContext(c, room, j, batch.origin);
    if (j.prior) need(!c.stale.has(j.packet.threadId), "该助手的连接待核实，请重新核对。");
    if (j.packet.continuation) {
      const pr = c.projected.get(j.packet.threadId);
      const source = runFor(j.prior, pr);
      need(
        j.stamp &&
          source &&
          source.id === j.packet.continuation &&
          !c.stale.has(j.packet.threadId) &&
          canContinue(j.prior, pr, source),
        "原任务已变化，无法继续。",
      );
    }
    if (j.packet.control) validateGoal(c, room, j);
    else if (j.prior && j.packet.to !== "api")
      checkResumption(room, j.prior, c.projected.get(j.packet.threadId), j.route.model);
    if (j.notes) {
      need(
        j.notes.shelf.snapshot === c.store.getItem(j.notes.shelf.key),
        "记忆已更新，请重新预览。",
      );
      need(
        (j.notes.bindingsSnapshot ?? null) === c.store.getItem(memoryBindings(j.notes.shelf.key)),
        "记忆绑定已更新，请重新预览。",
      );
    }
  }
}
function checkSize(text) {
  if (text.length > maxBody) {
    const over = text.length - maxBody;
    throw localError(
      Number.isSafeInteger(over) && over > 0
        ? `本轮超过本地上限 ${over} 个 UTF-16 单元。请缩短输入、固定内容或交接材料。`
        : "本轮超过本地上限。请缩短输入、固定内容或交接材料。",
    );
  }
  need(!text.includes("\0"), "消息含有无法发送的字符。");
}
export function prepareDelivery(c, batch, picks) {
  recheckBatch(c, batch);
  const turns = [];
  for (const j of batch.jobs) {
    const p = j.packet,
      plan = j.notes;
    let body = p.body + (j.attachment ?? "");
    const instructions = p.replyCard ? brief + "\n\n" + cardBrief : brief;
    if (!j.controlText && !p.continuation) checkSize(instructions + "\n\n" + body);
    if (plan) {
      const ownerIdentity = identity(c, j.route, j.model.profile);
      if (picks) {
        const ids = picks[p.messageId] ?? [];
        need(Array.isArray(ids) && ids.length === new Set(ids).size);
        need(ownerIdentity || !ids.length, "暂时无法核实接收账号，请检查模型连接。");
        plan.selected = ids;
        plan.confirmed = true;
      } else if (plan.selected.length) {
        need(ownerIdentity, "暂时无法核实接收账号，请检查模型连接。");
      }
      body = attachMemory(
        plan,
        body,
        plan.shelf.key,
        plan.route,
        readMemory(c.store, plan.shelf.key),
      );
    }
    j.text = p.continuation
      ? "Continue where you left off."
      : (j.controlText ?? instructions + "\n\n" + body);
    checkSize(j.text);
    if (p.to === "api")
      turns.push({
        id: p.messageId,
        threadId: p.threadId,
        profile: j.model.profile.id,
        effort: j.route.effort,
        body: j.text,
        history:
          p.chairModel || p.branch
            ? []
            : apiHistory(batch.room, p.threadId, {
                includeCounts: true,
                limit: j.historyLimit,
              }).history,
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
  let consumedText = null;
  c.store.transact(() => {
    for (const j of batch.jobs)
      if (j.notes) {
        const n = j.notes;
        const ownerIdentity = identity(c, j.route, j.model.profile);
        const next = rememberChoice(n, n.shelf).map((note) =>
          (!ownerIdentity && note.route === n.route) ||
          (n.otherAccount?.includes(note.id) && !n.selected.includes(note.id))
            ? { ...note, route: null }
            : note,
        );
        if (n.selected.length && ownerIdentity)
          bindNotes(c, n.shelf.key, n.selected, j.route, j.model.profile);
        writeMemory(c.store, n.shelf, next);
        if (n.selected.length)
          j.packet.memorySource = {
            key: n.shelf.key,
            snapshot: digest(c.store.getItem(n.shelf.key) ?? ""),
          };
        const key = "emptyChoice:" + n.shelf.key;
        if (
          ownerIdentity &&
          next.length &&
          !n.selected.length &&
          !next.some((x) => x.route === n.route)
        ) {
          c.store.set(key, digest(JSON.stringify([n.route, c.store.getItem(n.shelf.key)])));
        } else c.store.removeItem(key);
      }
    for (const j of batch.jobs) commitContext(c, batch, j);
    entry.time = Date.now();
    // Check the final private prompts, including attached memory, before any
    // send. Retain the exclusion and whitelisted short reason, never an extra copy of the prompt.
    let nextReason = "";
    for (const j of batch.jobs)
      nextReason = mergeSensitiveReason(nextReason, sensitiveReason(j.text));
    if (nextReason) {
      room.restricted = true;
      room.restrictedReason = mergeSensitiveReason(room.restrictedReason, nextReason);
    }
    if (room.provisional) {
      room.goal = graphemePrefix(entry.text.trim(), 4000) || room.playbook?.name || "协作分工";
      delete room.provisional;
    }
    room.entries.push(entry);
    room.archived = false;
    c.store.save(room);
    c.store.set("selected", room.id);
    rememberVisit(c, room);
    if (batch.direct && room.agents?.[0]?.id === primaryBotId)
      c.store.set("primaryChoice", batch.jobs[0].route);
    const draftKey = "draft:" + batch.origin;
    const draft = c.store.get(draftKey);
    const pending = batch.pendingDraft;
    const matchesPending =
      !!draft &&
      !!pending &&
      pending.key === draftKey &&
      draft.text === pending.text &&
      (!draft.replyToCard || batch.cardDraft?.replyToCard === draft.replyToCard) &&
      (pending.goalCommand
        ? isGoalCommandWithArgs(draft.text) &&
          isUUID(pending.draftRevision) &&
          isUUID(draft.draftRevision) &&
          draft.draftRevision === pending.draftRevision &&
          draft.draftVersion === pending.draftVersion
        : (draft.draftRevision ?? undefined) === (pending.draftRevision ?? undefined) &&
          draft.draftVersion === pending.draftVersion);
    if (matchesPending) {
      c.store.removeItem(draftKey);
      if (pending.goalCommand) consumedText = pending.text;
    } else if (draft && !batch.origin) {
      c.store.set("draft:" + room.id, draft);
      c.store.removeItem("draft:");
    }
    if (!batch.origin) {
      c.store.removeItem("projectChoice:");
      const originRoute = c.store.get("route:");
      if (originRoute) {
        if (draft && !matchesPending && !c.store.get("route:" + room.id))
          c.store.set("route:" + room.id, originRoute);
        c.store.removeItem("route:");
      }
    } else {
      c.store.removeItem("projectChoice:" + room.id);
    }
  });
  if (consumedText !== null) batch.consumedText = consumedText;
  for (const p of entry.packets) c.active.add(p.messageId);
}
export async function sendPacket(c, batch, j) {
  const p = j.packet,
    { room } = batch;
  const modelSelection = j.model.wire;
  const message = { messageId: p.messageId, text: j.text, attachments: [] };
  const first = { commandId: p.commandId, creationSource: "web", threadId: p.threadId };
  if (!j.prior) {
    const r = await c.rpc.request("orchestration.launchThread", {
      ...first,
      projectId: room.projectId,
      title: room.private ? "私密话题" : graphemePrefix(j.person.name + " · " + titleOf(room), 120),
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
      ...(p.continuation
        ? { manualContinuationOfRunId: p.continuation }
        : { deliveryIntent: "auto" }),
      dispatchMode: { type: "start_immediately" },
    });
  }
}
