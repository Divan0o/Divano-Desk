import type { Entry, Packet } from "./team.ts";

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

// Only an earlier, explicitly failed delivery is eligible. Unknown delivery is
// never a retry authorization. Old rooms with no receipt link stay unmerged.
export function retryIndex(entries: readonly Entry[]) {
  const available = new Map<string, Packet>();
  const replacements = new Map<string, Packet>();
  let invalid = false;
  for (const entry of entries) {
    for (const packet of entry.packets) {
      if (packet.retryOf !== undefined) {
        const source = available.get(packet.retryOf);
        if (
          entry.kind !== "retry" ||
          entry.packets.length !== 1 ||
          !source ||
          source.to !== packet.to ||
          source.from !== packet.from ||
          source.messageId === packet.messageId
        ) {
          invalid = true;
          continue;
        }
        replacements.set(source.messageId, packet);
        available.delete(source.messageId);
      }
      if (packet.state === "failed") available.set(packet.messageId, packet);
    }
  }
  return { available, replacements, invalid };
}

export function progressFor(
  entries: readonly Entry[],
  read: (packet: Packet) => Receipt,
  archived = false,
  retries = retryIndex(entries),
) {
  const handoff = entries.findLastIndex(
    (e) =>
      e.kind === "plan" || e.kind === "review" || (e.kind === "follow" && e.packets.length === 2),
  );
  const current = entries[handoff];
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
  if (entries.some((e) => e.packets.some((p) => read(p) === "approval"))) return state("approval");
  if (retries.invalid || receipts.includes("check")) return state("check");
  if (entries.findLastIndex((e) => e.kind === "host") > handoff) return state("plan");
  if (!current) return state(entries.some((e) => e.kind === "copied") ? "import" : "brief");
  if (!expected) return state("check");
  if (current.kind === "review") {
    if (complete !== expected) return state("reviewing");
    return state(expected === 1 ? "reviewed" : "summary");
  }
  return state(complete === expected ? "review" : "working");
}
