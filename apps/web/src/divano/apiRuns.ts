/* oxlint-disable t3code/no-untranslated-copy -- Local Chinese Mac workspace. */
import { useSyncExternalStore } from "react";
import { nativeRequest } from "./connections";
import { readRoom, saveRoom } from "./rooms";
import type { Packet, Room } from "./team";

const ongoing = new Map<string, { room: string; thread: string; at: number }>();
let snapshot: ReadonlyArray<{ room: string; thread: string; at: number; id: string }> = [];
const callbacks = new Set<() => void>();
function notify() {
  snapshot = [...ongoing].map(([id, run]) => ({ ...run, id }));
  for (const cb of callbacks) cb();
}
const subscribe = (cb: () => void) => {
  callbacks.add(cb);
  return () => {
    callbacks.delete(cb);
  };
};
const revision = () => snapshot;
export function useActiveApi() {
  return useSyncExternalStore(subscribe, revision);
}
export function apiHistory(room: Room, threadId: string) {
  const history: { user: string; assistant: string }[] = [];
  let budget = 56000;
  for (const item of room.entries.flatMap((entry) => entry.packets).reverse()) {
    if (
      item.to !== "api" ||
      item.threadId !== threadId ||
      item.state !== "sent" ||
      !item.apiReply ||
      item.chairModel ||
      item.historical
    )
      continue;
    budget -= item.body.length + item.apiReply.length;
    if (budget < 0 || history.length >= 12) break;
    history.unshift({ user: item.body, assistant: item.apiReply });
  }
  return history;
}

export function finishApi(
  roomId: string,
  id: string,
  result: Pick<Packet, "state" | "apiReply" | "error">,
) {
  const room = readRoom(roomId);
  if (!room) return;
  const entries = room.entries.map((entry) => ({
    ...entry,
    packets: entry.packets.map((packet) =>
      packet.messageId === id && packet.to === "api" && packet.state === "pending"
        ? { ...packet, ...result }
        : packet,
    ),
  }));
  saveRoom({ ...room, entries });
}

export async function runApi(roomId: string, packet: Packet, ticket: string) {
  const id = packet.messageId;
  if (ongoing.has(id)) return;
  ongoing.set(id, { room: roomId, thread: packet.threadId, at: Date.now() });
  notify();
  try {
    const result = await nativeRequest("run", { id, ticket });
    if (!result.reply?.trim()) throw new Error("接口没有返回可显示的文字。");
    finishApi(roomId, id, { state: "sent", apiReply: result.reply.trim() });
  } catch (e) {
    try {
      finishApi(roomId, id, {
        state: "failed",
        error: e instanceof Error ? e.message : "连接中断，请核对服务商记录。",
      });
    } catch {
      window.alert("无法在本机保存 API 回执。请检查存储空间和服务商记录，避免重复发送。");
    }
  } finally {
    ongoing.delete(id);
    notify();
  }
}
