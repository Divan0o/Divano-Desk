import {
  isChair,
  isChairAction,
  maxBody,
  members,
  channels,
  targetId,
  type Entry,
  type Packet,
  type Room,
} from "./team.ts";
import { templateCopy, isPlaybook, validChecks } from "./playbooks.ts";
import { migrateRoom, recordId } from "./migration.ts";
import { copyThinking } from "./effort.ts";
import { retryIndex } from "./progress.ts";
import { copyAssistants, validModelId } from "./profiles.ts";

export const transferLimit = 4 * 1024 * 1024;
const format = "divano-desk/room/2";
const directFormat = "sine/direct/1";
const timelineFormat = "sine/timeline/1";
const kinds: readonly Entry["kind"][] = [
  "plan",
  "ask",
  "follow",
  "answer",
  "review",
  "retry",
  "outline",
  "digest",
];
const text = (v: unknown, limit: number) =>
  typeof v === "string" && !!v.trim() && v.length <= limit && !v.includes("\0");
const date = (v: number) => Number.isSafeInteger(v) && v > 0;
const invalid = () => new Error("这份群聊记录不完整，请在原窗口重新导出。");

function cleanPacket(
  p: Packet,
  kind: Entry["kind"],
  local: boolean,
  roster: ReadonlyMap<string, string>,
  direct: boolean,
  priorSpeakers?: ReadonlySet<string>,
): Packet {
  const chair = isChairAction(kind);
  if (
    !p ||
    !channels.includes(p.to) ||
    (p.to === "api" && !chair && !p.agentId) ||
    (p.from === "api" && !p.fromAgentId) ||
    (p.apiReply !== undefined &&
      (p.to !== "api" || p.state !== "sent" || !text(p.apiReply, 200000))) ||
    (p.from !== "me" && !channels.includes(p.from)) ||
    (direct
      ? !p.agentId ||
        !roster.has(p.agentId) ||
        !validModelId(p.chatModel) ||
        (p.to === "api" && !recordId(p.chatModel.split("/")[0])) ||
        p.from !== "me" ||
        p.fromAgentId !== undefined ||
        p.historical !== undefined
      : p.chatModel !== undefined || (p.agentId !== undefined && roster.get(p.agentId) !== p.to)) ||
    (p.fromAgentId !== undefined &&
      roster.get(p.fromAgentId) !== p.from &&
      !priorSpeakers?.has(JSON.stringify([p.fromAgentId, p.from]))) ||
    (p.fromAgentId ?? p.from) === targetId(p) ||
    (kind !== "retry" && (chair || kind === "plan" || kind === "follow") !== (p.from === "me")) ||
    (chair
      ? !validModelId(p.chairModel) || p.historical || p.agentId !== undefined
      : p.chairModel !== undefined) ||
    (p.historical !== undefined && p.historical !== true) ||
    !recordId(p.messageId) ||
    (p.retryOf !== undefined && !recordId(p.retryOf)) ||
    !recordId(p.threadId) ||
    !text(p.body, maxBody)
  )
    throw invalid();
  if (p.state !== "sent" && p.state !== "failed") {
    if (p.state !== "pending" && p.state !== "unknown") throw invalid();
    if (!local) throw new Error("还有消息未确认送达，请先在原群聊核实，避免重复派单。");
  }
  return {
    from: p.from,
    to: p.to,
    ...(p.agentId === undefined ? {} : { agentId: p.agentId }),
    ...(p.fromAgentId === undefined ? {} : { fromAgentId: p.fromAgentId }),
    ...(p.chatModel ? { chatModel: p.chatModel } : {}),
    messageId: p.messageId,
    ...copyThinking(p),
    ...(local && p.to === "api" && p.apiReply ? { apiReply: p.apiReply } : {}),
    ...(p.retryOf === undefined ? {} : { retryOf: p.retryOf }),
    ...(p.chairModel === undefined ? {} : { chairModel: p.chairModel }),
    ...(p.historical ? { historical: true } : {}),
    threadId: p.threadId,
    state: p.state,
    body: p.body,
    ...(local && !p.historical && typeof p.error === "string" ? { error: p.error } : {}),
  };
}

// The local store and portable files use the same allow-list. Only local
// state can contain unconfirmed deliveries or diagnostic messages.
function cleanRoom(value: unknown, { local = false, legacy = false, timeline = false } = {}): Room {
  const r = legacy ? migrateRoom(value) : (value as Room);
  if (
    !r ||
    !recordId(r.id) ||
    !recordId(r.revision) ||
    !text(r.goal, 4000) ||
    !text(r.environmentId, 512) ||
    !text(r.projectName, 1024) ||
    !text(r.workspace, 4096) ||
    !text(r.projectId, 512) ||
    !date(r.created) ||
    typeof r.scratch !== "boolean" ||
    typeof r.archived !== "boolean" ||
    (r.historyOnly !== undefined && r.historyOnly !== true) ||
    (r.playbook !== undefined && !isPlaybook(r.playbook, legacy)) ||
    !validChecks(r.playbook, r.checked) ||
    !Array.isArray(r.entries)
  )
    throw invalid();
  const agents = !legacy && r.agents !== undefined ? copyAssistants(r.agents) : undefined;
  const direct = r.direct === true;
  if (
    r.direct !== undefined &&
    (!direct ||
      legacy ||
      r.historyOnly ||
      r.playbook ||
      (timeline ? !agents?.length : !!r.chair || agents?.length !== 1))
  )
    throw invalid();
  const roster = new Map(agents?.map((a) => [a.id, a.member]));
  const ids = new Set<string>();
  const owners = new Map<string, string>();
  if (timeline && !direct) throw invalid();
  const speakers = timeline ? new Set<string>() : undefined;
  const entries = r.entries.map((e): Entry => {
    if (
      !e ||
      !recordId(e.id) ||
      ids.has(e.id) ||
      !kinds.includes(e.kind) ||
      !date(e.time) ||
      !text(e.text, transferLimit) ||
      !Array.isArray(e.packets) ||
      e.packets.length === 0 ||
      (direct &&
        !timeline &&
        (e.packets.length !== 1 || (e.kind !== "follow" && e.kind !== "retry"))) ||
      e.packets.length > members.length + roster.size ||
      ((isChairAction(e.kind) || e.kind === "retry") && e.packets.length !== 1)
    )
      throw invalid();
    ids.add(e.id);
    // Native conversations may contain direct, host and explicitly delegated turns.
    // Retain the strict single-owner rule for every direct turn and legacy file.
    const chat = direct && (!timeline || e.packets[0]?.chatModel !== undefined);
    if (
      timeline &&
      chat &&
      (e.packets.length !== 1 ||
        (e.kind !== "follow" && e.kind !== "retry") ||
        e.packets[0]?.agentId !== agents?.[0]?.id)
    )
      throw invalid();
    const packets = e.packets.map((packet) =>
      cleanPacket(packet, e.kind, local, roster, chat, speakers),
    );
    if (new Set(packets.map(targetId)).size !== packets.length) throw invalid();
    for (const p of packets) {
      if (p.agentId) speakers?.add(JSON.stringify([p.agentId, p.to]));
      const previous = owners.get(p.threadId);
      const owner = direct ? JSON.stringify([targetId(p), p.to, p.chatModel]) : targetId(p);
      // Each chair request has a dedicated thread, even when that same
      // provider also handles tasks or another chair request in this room.
      if (ids.has(p.messageId) || (previous && (p.chairModel !== undefined || previous !== owner)))
        throw invalid();
      owners.set(p.threadId, p.chairModel === undefined ? owner : "chair");
      ids.add(p.messageId);
    }
    return { id: e.id, kind: e.kind, time: e.time, text: e.text, packets };
  });
  if (retryIndex(entries).invalid) throw invalid();
  const historyOnly = r.historyOnly || entries.some((e) => e.packets.some((p) => p.historical));
  if (historyOnly && entries.some((e) => isChairAction(e.kind))) throw invalid();
  const chair = local && !historyOnly && !r.archived ? r.chair : undefined;
  if (chair !== undefined && !isChair(chair)) throw invalid();
  const {
    id,
    revision,
    goal,
    environmentId,
    projectId,
    projectName,
    workspace,
    scratch,
    created,
    archived,
  } = r;
  return {
    id,
    revision,
    goal,
    environmentId,
    projectId,
    projectName,
    workspace,
    scratch,
    created,
    archived,
    entries,
    ...(historyOnly ? { historyOnly: true } : {}),
    ...(local && r.imported === true ? { imported: true as const } : {}),
    ...(direct ? { direct: true } : {}),
    ...(agents ? { agents } : {}),
    ...(chair
      ? { chair: { member: chair.member, model: chair.model, ...copyThinking(chair) } }
      : {}),
    ...(r.playbook
      ? { playbook: templateCopy(r.playbook, legacy), checked: [...(r.checked ?? [])] }
      : {}),
  };
}

export function storedRoom(value: unknown, legacy = false) {
  return cleanRoom(value, { local: true, legacy });
}

export function exportRoom(room: Room, native = false) {
  const timeline = Boolean(
    native &&
    room.direct &&
    (room.chair ||
      (room.agents?.length ?? 0) > 1 ||
      room.entries.some((e) => e.packets.some((p) => !p.chatModel))),
  );
  const file = JSON.stringify({
    format: timeline ? timelineFormat : room.direct ? directFormat : format,
    room: cleanRoom(room, { timeline }),
  });
  if (new TextEncoder().encode(file).length > transferLimit)
    throw new Error("这个群聊超过 4 MB，请留在原窗口查看。");
  return file;
}

export function importRoom(
  file: string,
  environmentId: string,
  existing: readonly Room[],
  native = false,
) {
  if (!file || new TextEncoder().encode(file).length > transferLimit) throw invalid();
  let obj: { format: string; room: Room };
  try {
    obj = JSON.parse(file);
  } catch {
    throw invalid();
  }
  const legacy = obj?.format === "divano-desk/room/1";
  const timeline = native && obj?.format === timelineFormat;
  if (!legacy && !timeline && obj?.format !== format && obj?.format !== directFormat)
    throw invalid();
  if ((timeline || obj.format === directFormat) !== (obj?.room?.direct === true)) throw invalid();
  const room = cleanRoom(obj.room, { legacy, timeline });
  if (room.environmentId !== environmentId)
    throw new Error("此群聊来自另一个工作台，请连接原来的本机服务。");
  if (existing.some((item) => item.id === room.id))
    throw new Error("这个群聊已在本机，未覆盖任何内容。请从最近的群聊打开。");
  const threads = new Set(room.entries.flatMap((e) => e.packets.map((p) => p.threadId)));
  if (
    existing.some((item) =>
      item.entries.some((e) => e.packets.some((p) => threads.has(p.threadId))),
    )
  )
    throw new Error("开发会话已绑定到其他群聊，未导入。");
  return {
    room: { ...room, revision: "", ...(!room.historyOnly ? { imported: true as const } : {}) },
  };
}
