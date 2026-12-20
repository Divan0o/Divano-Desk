import type { Room } from "./team.ts";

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
