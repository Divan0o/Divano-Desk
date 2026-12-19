import { useSyncExternalStore } from "react";
import { isPlaybook, validChecks } from "./playbooks";
import { randomUUID } from "../lib/utils";
import { type Entry, type Room, members } from "./team";

const prefix = "divano:rooms:v1:";
const changed = "divano:room-change";
const incoming = "divano:selected:";
const idPattern = /^[\da-f-]{36}$/u;
const canRead = (item: Room, id: string) =>
  item?.id === id &&
  idPattern.test(id) &&
  [
    item.goal,
    item.projectId,
    item.environmentId,
    item.workspace,
    item.projectName,
    item.revision,
    item.hostId,
  ].every((v) => typeof v === "string") &&
  idPattern.test(item.hostId) &&
  typeof item.scratch === "boolean" &&
  (item.playbook === undefined || isPlaybook(item.playbook)) &&
  validChecks(item.playbook, item.checked) &&
  Array.isArray(item.entries) &&
  item.entries.every(
    (e) =>
      typeof e?.text === "string" &&
      Array.isArray(e.packets) &&
      e.packets.every(
        (p) =>
          members.includes(p.to) &&
          typeof p.body === "string" &&
          idPattern.test(p.threadId) &&
          idPattern.test(p.messageId),
      ),
  );

export function readRoom(id: string): Room | undefined {
  if (!idPattern.test(id)) return undefined;
  try {
    const item: Room = JSON.parse(localStorage.getItem(prefix + id) ?? "null");
    return canRead(item, id) ? item : undefined;
  } catch {
    return undefined;
  }
}

function readRooms() {
  return Object.keys(localStorage)
    .filter((k) => k.startsWith(prefix))
    .flatMap((k) => readRoom(k.slice(prefix.length)) ?? [])
    .sort((a, b) => (b.entries.at(-1)?.time ?? b.created) - (a.entries.at(-1)?.time ?? a.created));
}

let memo: Room[] | undefined;
function snapshot() {
  return (memo ??= readRooms());
}
function notify() {
  memo = undefined;
  window.dispatchEvent(new Event(changed));
}
window.addEventListener("storage", (e) => {
  if (e.key === null || e.key.startsWith(prefix)) notify();
});
function subscribe(cb: () => void) {
  window.addEventListener(changed, cb);
  return () => window.removeEventListener(changed, cb);
}
export function useRooms() {
  return useSyncExternalStore(subscribe, snapshot);
}
export function saveRoom(room: Room) {
  const previous = readRoom(room.id);
  if ((previous?.revision ?? "") !== room.revision) {
    notify();
    throw new Error("另一个窗口更新了群聊。请核对最新一轮，再决定是否发送。");
  }
  const next = { ...room, revision: randomUUID() };
  if (!canRead(next, next.id)) throw new Error("这份协作记录不完整，已停止保存。");
  try {
    localStorage.setItem(prefix + room.id, JSON.stringify(next));
  } catch {
    throw new Error("浏览器本地空间不足，无法保存。请先保留当前内容。");
  }
  notify();
  return next;
}
export function addEntry(room: Room, entry: Entry) {
  return saveRoom({ ...room, entries: [...room.entries, entry] });
}
export function lastRoom() {
  const last = sessionStorage.getItem("divano:lastRoom");
  return (
    snapshot().find((r) => !r.archived && r.id === last) ?? snapshot().find((r) => !r.archived)
  );
}
export function visitRoom(id: string) {
  sessionStorage.setItem("divano:lastRoom", id);
}

export function roomForHost(hostId: string) {
  return readRooms().find((r) => r.hostId === hostId && !r.archived);
}
// Only a deliberate selection from the Gemini tab paired with this room may
// open the import preview. The import itself still needs a local button press.
export function stageSelection(hostId: string, text: string) {
  const room = roomForHost(hostId);
  if (!room || !text.trim() || text.length > 48000) return;
  const nonce = randomUUID();
  sessionStorage.setItem(incoming + room.id, JSON.stringify({ text, nonce }));
  notify();
  return room.id;
}
export function useSelection(id: string) {
  const encoded = useSyncExternalStore(subscribe, () => sessionStorage.getItem(incoming + id));
  try {
    const item: { text: string; nonce: string } | null = JSON.parse(encoded ?? "null");
    return typeof item?.text === "string" ? item : null;
  } catch {
    return null;
  }
}
export function clearSelection(id: string) {
  sessionStorage.removeItem(incoming + id);
  notify();
}
