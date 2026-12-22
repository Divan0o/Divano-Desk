import type { Presence } from "@t3tools/client-runtime/divano/presence";
let pending: Pick<Presence, "roomId" | "messageId"> | undefined;
export function requestReveal(item: Pick<Presence, "roomId" | "messageId">) {
  pending = { roomId: item.roomId, messageId: item.messageId };
  window.dispatchEvent(new Event("sine:reveal"));
}

export function revealPacket(roomId: string) {
  if (!pending || pending.roomId !== roomId) return;
  const target = document.getElementById("sine-reply-" + pending.messageId);
  if (!target) return;
  pending = undefined;
  target.scrollIntoView({ block: "center" });
  target.focus({ preventScroll: true });
}
