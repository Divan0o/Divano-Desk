import { useSyncExternalStore } from "react";
import { randomUUID } from "../lib/utils";
import { recordId, roomRecords } from "@t3tools/client-runtime/divano/migration";
import type { Entry, Room } from "@t3tools/client-runtime/divano/team";
import { storedRoom } from "@t3tools/client-runtime/divano/transfer";

const changed = "divano:room-change";

function loadRoom(id: string) {
  const item = roomRecords.read(localStorage, id);
  if (!item) return undefined;
  const room = storedRoom(item.value, item.legacy);
  if (room.id !== id) throw new Error("群聊编号不匹配，已停止保存。");
  return room;
}

export function readRoom(id: string): Room | undefined {
  if (!recordId(id)) return undefined;
  try {
    return loadRoom(id);
  } catch {
    return undefined;
  }
}

function readRooms() {
  return roomRecords
    .ids(localStorage)
    .flatMap((id) => readRoom(id) ?? [])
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
  if (e.key === null || roomRecords.matches(e.key)) notify();
});
function subscribe(cb: () => void) {
  window.addEventListener(changed, cb);
  return () => window.removeEventListener(changed, cb);
}
export function useRooms() {
  return useSyncExternalStore(subscribe, snapshot);
}
export function saveRoom(room: Room) {
  if (!recordId(room.id)) throw new Error("这份协作记录不完整，已停止保存。");
  const previous = loadRoom(room.id);
  if ((previous?.revision ?? "") !== room.revision) {
    notify();
    throw new Error("另一个窗口更新了群聊。请核对最新一轮，再决定是否发送。");
  }
  // An old provider thread can contain context that is absent from its local
  // receipts. Only the archive flag can change on these records.
  if (
    previous?.historyOnly &&
    (!room.historyOnly || previous.entries.length !== room.entries.length)
  )
    throw new Error("这份记录仅供查看。请新建对话。");
  const value = previous?.historyOnly ? { ...previous, archived: room.archived } : room;
  const next = storedRoom({ ...value, revision: randomUUID() });
  try {
    roomRecords.save(localStorage, room.id, next);
  } catch {
    throw new Error("浏览器本地空间不足，无法保存。请先保留当前内容。");
  }
  notify();
  return next;
}
export function addEntry(room: Room, entry: Entry) {
  if (room.historyOnly || room.archived || entry.packets.some((p) => p.historical))
    throw new Error("无法在历史记录中添加消息。");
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
