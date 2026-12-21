import type { Room } from "./team.ts";

// One selector for preview and delivery. Keep the newest contiguous suffix
// of complete pairs. Counts describe local history, never a model token limit.
function apiWindow(room: Room, threadId: string, limit = 12) {
  const history: { user: string; assistant: string }[] = [];
  let remaining = 56000;
  let eligible = 0;
  let full = false;
  for (let i = room.entries.length - 1; i >= 0; i--) {
    const packets = room.entries[i]!.packets;
    for (let k = packets.length - 1; k >= 0; k--) {
      const item = packets[k]!;
      if (
        item.to !== "api" ||
        item.threadId !== threadId ||
        item.state !== "sent" ||
        !item.apiReply ||
        item.chairModel ||
        item.historical
      )
        continue;
      eligible++;
      const size = item.body.length + item.apiReply.length;
      if (size > remaining || history.length >= Math.min(12, limit)) full = true;
      if (full) continue;
      remaining -= size;
      history.unshift({ user: item.body, assistant: item.apiReply });
    }
  }
  return { history, units: 56000 - remaining, omitted: eligible - history.length };
}

type HistoryWindow = ReturnType<typeof apiWindow>;
type Preview = { includeCounts: true; limit?: number };

export function apiHistory(room: Room, threadId: string): HistoryWindow["history"];
export function apiHistory(room: Room, threadId: string, preview: Preview): HistoryWindow;
export function apiHistory(room: Room, threadId: string, preview?: Preview) {
  const window = apiWindow(room, threadId, preview?.limit);
  return preview?.includeCounts ? window : window.history;
}
