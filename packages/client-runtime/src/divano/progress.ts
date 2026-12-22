import { isChairAction, channels, targetId, type Entry, type Packet } from "./team.ts";
import { validModelId } from "./profiles.ts";

export type Receipt = "done" | "approval" | "check" | "pending";

export function receiptFor(
  packet: Packet,
  status: string | undefined,
  hasReply: boolean,
  waiting: boolean,
  sending: boolean,
): Receipt {
  if (waiting) return "approval";
  if (status === "completed") return hasReply ? "done" : "check";
  if (
    packet.state === "failed" ||
    (!status && (packet.state === "unknown" || (packet.state === "pending" && !sending))) ||
    (status && ["failed", "interrupted", "cancelled", "rolled_back"].includes(status))
  )
    return "check";
  return "pending";
}

// Link exactly one failed attempt to a retry. A failed first message can lack
// a server thread, so the replacement may legitimately use a new thread ID.
export function retryIndex(entries: readonly Entry[]) {
  const available = new Map<string, Packet>();
  const replacements = new Map<string, Packet>();
  const seen = new Set<string>();
  let invalid = false;
  for (const entry of entries) {
    const chair = isChairAction(entry.kind);
    if ((chair || entry.kind === "retry") && entry.packets.length !== 1) invalid = true;
    for (const packet of entry.packets) {
      if (
        !channels.includes(packet.to) ||
        (packet.from !== "me" && !channels.includes(packet.from)) ||
        (packet.fromAgentId ?? packet.from) === targetId(packet) ||
        (packet.from === "me" && packet.fromAgentId !== undefined) ||
        (chair
          ? packet.from !== "me" ||
            packet.historical ||
            packet.agentId !== undefined ||
            !validModelId(packet.chairModel)
          : packet.chairModel !== undefined) ||
        !packet.messageId ||
        seen.has(packet.messageId) ||
        (entry.kind === "retry") !== (packet.retryOf !== undefined)
      ) {
        invalid = true;
        continue;
      }
      seen.add(packet.messageId);
      if (packet.retryOf !== undefined) {
        const source = available.get(packet.retryOf);
        if (
          !source ||
          source.to !== packet.to ||
          source.from !== packet.from ||
          source.agentId !== packet.agentId ||
          source.chatModel !== packet.chatModel ||
          (source.chatModel !== undefined && source.effort !== packet.effort) ||
          source.fromAgentId !== packet.fromAgentId ||
          source.historical !== packet.historical ||
          source.body !== packet.body
        ) {
          invalid = true;
          continue;
        }
        replacements.set(source.messageId, packet);
        available.delete(source.messageId);
      }
      if (!chair && packet.state === "failed") available.set(packet.messageId, packet);
    }
  }
  for (const [id, packet] of available) {
    if (packet.historical) available.delete(id);
  }
  if (invalid) available.clear();
  return { available, replacements, invalid };
}

export function progressFor(
  entries: readonly Entry[],
  read: (packet: Packet) => Receipt,
  archived = false,
  retries = retryIndex(entries),
) {
  const current = entries.findLast((e) => e.kind !== "retry" && !isChairAction(e.kind));
  const receipts =
    current?.packets.map((first) => {
      let packet = first;
      const seen = new Set<string>();
      while (retries.replacements.has(packet.messageId)) {
        if (seen.has(packet.messageId)) return "check";
        seen.add(packet.messageId);
        packet = retries.replacements.get(packet.messageId)!;
      }
      return read(packet);
    }) ?? [];
  const complete = receipts.filter((s) => s === "done").length;
  const expected = receipts.length;
  const state = (stage: string) => ({ stage, complete, expected });
  if (archived) return state("archive");
  if (entries.some((e) => !isChairAction(e.kind) && e.packets.some((p) => read(p) === "approval")))
    return state("approval");
  if (retries.invalid || receipts.includes("check")) return state("check");
  if (!current) return state("brief");
  if (!expected) return state("check");
  if (current.kind === "review") {
    if (complete !== expected) return state("reviewing");
    return state(expected === 1 ? "reviewed" : "summary");
  }
  if (complete !== expected) return state("working");
  return state(expected === 1 ? "summary" : "review");
}
