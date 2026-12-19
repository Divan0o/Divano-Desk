import { maxBody, members, type Entry, type Packet, type Room } from "./team.ts";
import { templateCopy, isPlaybook, validChecks } from "./playbooks.ts";
import { retryIndex } from "./progress.ts";

export const transferLimit = 4 * 1024 * 1024;
const format = "divano-desk/room/1";
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u;
const kinds: readonly Entry["kind"][] = [
  "plan",
  "ask",
  "follow",
  "answer",
  "review",
  "retry",
  "host",
  "copied",
];
const id = (v: unknown) => typeof v === "string" && uuid.test(v);
const text = (v: unknown, limit: number) =>
  typeof v === "string" && !!v.trim() && v.length <= limit;
const date = (v: number) => Number.isSafeInteger(v) && v > 0;
const invalid = () => new Error("这份群聊记录不完整，请在原窗口重新导出。");

function cleanPacket(p: Packet): Packet {
  if (
    !p ||
    !members.includes(p.to) ||
    !["antigravity", "codex", "me", "gemini"].includes(p.from) ||
    !id(p.messageId) ||
    (p.retryOf !== undefined && !id(p.retryOf)) ||
    !id(p.threadId) ||
    !text(p.body, maxBody)
  )
    throw invalid();
  if (p.state !== "sent" && p.state !== "failed")
    throw new Error("还有消息未确认送达，请先在原群聊核实，避免重复派单。");
  return {
    from: p.from,
    to: p.to,
    messageId: p.messageId,
    ...(p.retryOf === undefined ? {} : { retryOf: p.retryOf }),
    threadId: p.threadId,
    state: p.state,
    body: p.body,
  };
}

// Personal handoffs contain only one room and its public Gemini address.
// Never move pairing links, login data, drafts, grants or browser storage wholesale.
function cleanRoom(r: Room): Room {
  if (
    !r ||
    !id(r.id) ||
    !id(r.hostId) ||
    !id(r.revision) ||
    !text(r.goal, 4000) ||
    !text(r.environmentId, 512) ||
    !text(r.projectName, 1024) ||
    !text(r.workspace, 4096) ||
    !text(r.projectId, 512) ||
    !date(r.created) ||
    typeof r.scratch !== "boolean" ||
    typeof r.archived !== "boolean" ||
    (r.playbook !== undefined && !isPlaybook(r.playbook)) ||
    !validChecks(r.playbook, r.checked) ||
    !Array.isArray(r.entries)
  )
    throw invalid();
  const ids = new Set<string>();
  const owners = new Map<string, string>();
  const entries = r.entries.map((e): Entry => {
    if (
      !e ||
      !id(e.id) ||
      ids.has(e.id) ||
      !kinds.includes(e.kind) ||
      !date(e.time) ||
      !text(e.text, transferLimit) ||
      !Array.isArray(e.packets) ||
      e.packets.length > 2 ||
      (e.kind === "copied" || e.kind === "host") !== (e.packets.length === 0)
    )
      throw invalid();
    ids.add(e.id);
    const packets = e.packets.map(cleanPacket);
    if (new Set(packets.map((p) => p.to)).size !== packets.length) throw invalid();
    for (const p of packets) {
      const previous = owners.get(p.threadId);
      if (ids.has(p.messageId) || (previous && previous !== p.to)) throw invalid();
      owners.set(p.threadId, p.to);
      ids.add(p.messageId);
    }
    return { id: e.id, kind: e.kind, time: e.time, text: e.text, packets };
  });
  if (retryIndex(entries).invalid) throw invalid();
  const {
    id: roomId,
    revision,
    goal,
    environmentId,
    projectId,
    projectName,
    workspace,
    scratch,
    hostId,
    created,
    archived,
  } = r;
  return {
    id: roomId,
    revision,
    goal,
    environmentId,
    projectId,
    projectName,
    workspace,
    scratch,
    hostId,
    created,
    archived,
    entries,
    ...(r.playbook ? { playbook: templateCopy(r.playbook), checked: [...(r.checked ?? [])] } : {}),
  };
}

export const validGeminiURL = (url: unknown): url is string =>
  typeof url === "string" &&
  /^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?(?:app|gem)(?:\/[\w-]+){0,3}\/?$/.test(url);

export function exportRoom(room: Room, url?: string) {
  const file = JSON.stringify({
    format,
    room: cleanRoom(room),
    url: validGeminiURL(url) ? url : null,
  });
  if (new TextEncoder().encode(file).length > transferLimit)
    throw new Error("这个群聊超过 4 MB，请留在原窗口查看。");
  return file;
}

export function importRoom(file: string, environmentId: string, existing: readonly Room[]) {
  if (!file || new TextEncoder().encode(file).length > transferLimit) throw invalid();
  let obj: { format: string; room: Room; url?: string | null };
  try {
    obj = JSON.parse(file);
  } catch {
    throw invalid();
  }
  if (obj?.format !== format || (obj.url != null && !validGeminiURL(obj.url))) throw invalid();
  const room = cleanRoom(obj.room);
  if (room.environmentId !== environmentId)
    throw new Error("此群聊来自另一个工作台，请连接原来的本机服务。");
  if (existing.some((item) => item.id === room.id || item.hostId === room.hostId))
    throw new Error("这个群聊已在本机，未覆盖任何内容。请从最近的群聊打开。");
  const threads = new Set(room.entries.flatMap((e) => e.packets.map((p) => p.threadId)));
  if (
    existing.some((item) =>
      item.entries.some((e) => e.packets.some((p) => threads.has(p.threadId))),
    )
  )
    throw new Error("开发会话已绑定到其他群聊，未导入。");
  return { room: { ...room, revision: "" }, url: obj.url };
}
