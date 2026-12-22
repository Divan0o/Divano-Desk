/* oxlint-disable t3code/no-untranslated-copy -- Sine desktop task statuses. */
import { roomTitle, type Room, type Packet } from "./team.ts";
import { retryIndex } from "./progress.ts";

export type Mood = "idle" | "running" | "waiting" | "error" | "done" | "stopped";
export const presenceLabel: Record<Mood, string> = {
  idle: "空闲",
  running: "工作中",
  waiting: "待你处理",
  error: "需核对",
  done: "已回复",
  stopped: "已停止",
};

export type Presence = {
  roomId: string;
  title: string;
  messageId: string;
  threadId: string;
  assistant: string | undefined;
  status: Mood;
  updated: number;
  detail: string;
};
type Task = {
  readonly kind: "codex" | "agy";
  readonly status: Mood;
  readonly reason?: string | undefined;
  readonly updated: number;
};
export function packetMood(
  packet: Packet,
  task: Task | undefined,
  apiActive: boolean,
  connected: boolean,
): Mood {
  if (packet.state === "failed") return "error";
  if (packet.to === "api") {
    if (packet.state === "pending" && apiActive) return "running";
    return packet.state === "sent" && packet.apiReply ? "done" : "error";
  }
  if (!task || task.kind !== (packet.to === "antigravity" ? "agy" : "codex")) return "error";
  if (!connected && (task.status === "waiting" || task.status === "running")) return "error";
  if (task.status === "waiting" || task.status === "running") return task.status;
  if (packet.state === "unknown" || packet.state === "pending") return "error";
  return task.status;
}

// Use the last packet on each distinct thread. A room may contain several
// assistants on one account, or several models for a single direct assistant.
export function roomActivity(
  room: Room,
  tasks: ReadonlyMap<string, Task>,
  api: ReadonlySet<string>,
  connected: boolean,
) {
  if (room.historyOnly) return [];
  const { replacements } = retryIndex(room.entries);
  const latest = new Map<string, Presence>();
  const title = roomTitle(room);
  for (const entry of room.entries)
    for (const packet of entry.packets) {
      if (packet.historical || replacements.has(packet.messageId)) continue;
      const task = packet.to === "api" ? undefined : tasks.get("t:" + packet.threadId);
      const status = packetMood(packet, task, api.has(packet.messageId), connected);
      const action =
        entry.kind === "review"
          ? "交叉评审"
          : entry.kind === "ask"
            ? "转问"
            : entry.kind === "answer"
              ? "转交答复"
              : entry.kind === "plan"
                ? "执行分工"
                : "处理消息";
      const detail =
        status === "running"
          ? task?.reason || action
          : status === "waiting"
            ? task?.reason || "等待确认"
            : status === "error" && !connected && packet.to !== "api"
              ? "连接中断，请核对进度"
              : presenceLabel[status];
      if (room.archived && status !== "running" && status !== "waiting") continue;
      latest.set(packet.threadId, {
        roomId: room.id,
        assistant: packet.agentId,
        messageId: packet.messageId,
        threadId: packet.threadId,
        title,
        status,
        updated: Math.max(entry.time, task?.updated ?? 0),
        detail,
      });
    }
  return [...latest.values()];
}

export function summarizeActivity(events: readonly Presence[]) {
  const priority = (s: Mood) => (s === "waiting" ? 3 : s === "running" ? 2 : s === "idle" ? 0 : 1);
  let top: Presence | undefined;
  let live = 0;
  let running = 0;
  for (const next of events) {
    if (next.status === "running") running++;
    if (next.status === "waiting" || next.status === "running") live++;
    if (
      !top ||
      priority(next.status) > priority(top.status) ||
      (priority(next.status) === priority(top.status) && next.updated >= top.updated)
    )
      top = next;
  }
  return { top, live, running };
}

// Display hints only. Never include a task title, request body, model, API
// address, file name or memory. The native controller still verifies the run.
export function operatorHints(rooms: readonly Room[], env: string) {
  const result = new Map<string, { thread: string; product: string; alias: string } | null>();
  for (const room of rooms) {
    if (room.historyOnly || room.imported || room.environmentId !== env) continue;
    const members = new Map(room.agents?.map((person) => [person.id, person.name]));
    for (const entry of [...room.entries].reverse())
      for (const packet of entry.packets) {
        if (packet.historical || packet.state === "failed") continue;
        const alias = packet.chairModel
          ? "主持"
          : packet.agentId
            ? members.get(packet.agentId)
            : undefined;
        if (!alias) continue;
        const thread = packet.threadId;
        const product = packet.to;
        const current = result.get(thread);
        result.set(
          thread,
          current === undefined || (current?.product === product && current.alias === alias)
            ? { thread, product, alias }
            : null,
        );
      }
  }
  return [...result.values()].filter((item) => item !== null).slice(0, 1024);
}
