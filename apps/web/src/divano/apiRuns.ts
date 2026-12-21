/* oxlint-disable t3code/no-untranslated-copy -- Local Chinese Mac workspace. */
import { useSyncExternalStore } from "react";
import { nativeRequest } from "./connections";
import { readRoom, saveRoom } from "./rooms";
import type { Packet } from "@t3tools/client-runtime/divano/team";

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
export { apiHistory } from "@t3tools/client-runtime/divano/apiHistory";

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

const API_REPLY_LIMIT = 200000;
const API_REPLY_INVALID_MESSAGE =
  "已收到服务商响应，但回复内容为空或格式异常，可能已产生费用，请核对服务商记录与计费，未自动重发。";
const API_UNKNOWN_MESSAGE =
  "无法核实 API 是否已完成请求或返回有效回复，可能已产生费用，请核对服务商记录与计费，未自动重发。";

export async function runApi(roomId: string, packet: Packet, ticket: string) {
  const id = packet.messageId;
  if (ongoing.has(id)) return;
  ongoing.set(id, { room: roomId, thread: packet.threadId, at: Date.now() });
  notify();
  try {
    const result = await nativeRequest("run", { id, ticket });
    const raw = result?.reply;
    const valid =
      typeof raw === "string" &&
      raw.length <= API_REPLY_LIMIT &&
      !raw.includes("\0") &&
      !!raw.trim();
    if (!valid) {
      try {
        finishApi(roomId, id, {
          state: "unknown",
          error: API_REPLY_INVALID_MESSAGE,
        });
      } catch {
        window.alert("无法在本机保存 API 回执。请检查存储空间和服务商记录，避免重复发送。");
      }
      return;
    }
    finishApi(roomId, id, { state: "sent", apiReply: raw.trim() });
  } catch {
    try {
      finishApi(roomId, id, {
        state: "unknown",
        error: API_UNKNOWN_MESSAGE,
      });
    } catch {
      window.alert("无法在本机保存 API 回执。请检查存储空间和服务商记录，避免重复发送。");
    }
  } finally {
    ongoing.delete(id);
    notify();
  }
}
