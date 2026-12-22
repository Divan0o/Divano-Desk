import { useSyncExternalStore } from "react";
import { currentAssistants } from "./assistantStore";
import { readProfiles } from "./connections";
import {
  memoryKey,
  memoryOwner,
  memoryRoute,
  readMemory,
  writeMemory,
  previewMemory,
  attachMemory,
  rememberChoice,
  type Note,
  type Shelf,
  type MemoryPlan,
} from "@t3tools/client-runtime/divano/memory";
import type { Member, Room } from "@t3tools/client-runtime/divano/team";
import type { Message } from "./useRound";

const updated = "sine:memory-change";
function subscribe(notify: () => void) {
  window.addEventListener(updated, notify);
  window.addEventListener("storage", notify);
  return () => {
    window.removeEventListener(updated, notify);
    window.removeEventListener("storage", notify);
  };
}
export function useShelf(key: string) {
  const snapshot = useSyncExternalStore(subscribe, () => {
    try {
      return localStorage.getItem(key);
    } catch {
      return "";
    }
  });
  try {
    return readMemory({ getItem: () => snapshot }, key);
  } catch {
    return undefined;
  }
}
export function storeNotes(shelf: Shelf, notes: readonly Note[]) {
  writeMemory(localStorage, shelf, notes);
  window.dispatchEvent(new Event(updated));
}
export function deleteNotes(env: string, owner: string) {
  const key = memoryKey(env, owner);
  localStorage.removeItem(key);
  window.dispatchEvent(new Event(updated));
}
export function destination(to: Member, model: string) {
  const api = to === "api" ? readProfiles().find((p) => p.id + "/" + p.model === model) : undefined;
  return memoryRoute(to, model, api);
}
function ownerKey(room: Room, item: Message) {
  const owner = memoryOwner(room, item, currentAssistants());
  return owner ? memoryKey(room.environmentId, owner) : undefined;
}
export function planFor(room: Room, item: Message, model: string | undefined | null) {
  const key = ownerKey(room, item);
  if (!key || !model) return undefined;
  const shelf = readMemory(localStorage, key);
  return shelf.notes.length ? previewMemory(shelf, destination(item.to, model)) : undefined;
}
export function deliveryText(room: Room, item: Message, model: string, plan?: MemoryPlan) {
  if (!plan) return item.body.trim();
  const key = ownerKey(room, item);
  if (!key) throw new Error("助手记录已更新，请重新预览。");
  return attachMemory(
    plan,
    item.body,
    key,
    destination(item.to, model),
    readMemory(localStorage, key),
  );
}
export function commitChoices(plans: readonly (MemoryPlan | undefined)[]) {
  for (const plan of plans) {
    if (!plan) continue;
    const fresh = readMemory(localStorage, plan.shelf.key);
    const next = rememberChoice(plan, fresh);
    if (next.some((n, i) => n.route !== fresh.notes[i]?.route)) storeNotes(fresh, next);
  }
}
