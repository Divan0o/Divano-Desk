import { businessError } from "./businessIssue.ts";
import { recordId } from "./migration.ts";
import { look, primaryBotId, validModelId, type Assistant } from "./profiles.ts";
import { maxBody, type Member, type Packet, type Room } from "./team.ts";

export type Source = { room: string; message: string };
export type Note = {
  id: string;
  text: string;
  time: number;
  route: string | null;
  source?: Source | undefined;
};
export type Shelf = { key: string; snapshot: string | null; notes: readonly Note[] };
export type MemoryPlan = { shelf: Shelf; route: string; selected: string[]; confirmed: boolean };
const memoryPrefix = "sine:memory:v1:";
export const noteLimit = 2000;
export const maxNotes = 32;
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function memoryKey(environment: string, owner: string) {
  if (!environment || !(recordId(owner) || owner === "codex" || owner === "antigravity"))
    throw businessError("INVALID_MEMORY_OWNER");
  return memoryPrefix + JSON.stringify([environment, owner]);
}
export function memoryOwner(
  room: Pick<Room, "historyOnly" | "direct" | "agents" | "imported">,
  message: Pick<Packet, "agentId" | "to" | "chairModel">,
  local: readonly Assistant[],
) {
  if (room.historyOnly || room.imported || message.chairModel !== undefined) return;
  const id = message.agentId;
  if (!id) return !room.direct && message.to !== "api" ? message.to : undefined;
  const person = room.agents?.find((a) => a.id === id);
  if (!person) return;
  if (id === primaryBotId) return room.direct && person.name === "小弦" ? id : undefined;
  // A deleted or unrelated role in a team snapshot cannot impersonate a saved assistant.
  const saved = local.find((a) => a.id === id);
  if (
    !saved ||
    saved.name !== person.name ||
    saved.duty !== person.duty ||
    look(person).face !== look(saved).face ||
    look(person).wave !== look(saved).wave
  )
    return;
  return id;
}
export function memoryRoute(
  to: Member,
  model: string,
  profile?: { id: string; model: string; protocol: string; base: string },
) {
  if (!validModelId(model)) throw businessError("MEMORY_MODEL_REQUIRED");
  if (to !== "api") return JSON.stringify([to, model]);
  if (!profile || model !== profile.id + "/" + profile.model || !recordId(profile.id))
    throw businessError("MEMORY_CONNECTION_CHANGED");
  return JSON.stringify([to, model, profile.protocol, profile.base]);
}
function verified(raw: unknown): Note[] {
  if (!Array.isArray(raw) || raw.length > maxNotes) throw businessError("TOO_MANY_MEMORIES");
  const ids = new Set<string>();
  return raw.map((note: Note) => {
    if (
      !note ||
      !recordId(note.id) ||
      ids.has(note.id) ||
      !Number.isSafeInteger(note.time) ||
      note.time <= 0 ||
      (note.route !== null &&
        (typeof note.route !== "string" || !note.route || note.route.length > 8192)) ||
      (note.source !== undefined &&
        (!note.source || !recordId(note.source.room) || !recordId(note.source.message)))
    )
      throw businessError("INCOMPLETE_MEMORY");
    if (
      typeof note.text !== "string" ||
      !note.text.trim() ||
      note.text.length > noteLimit ||
      note.text.includes("\0")
    )
      throw businessError("INVALID_MEMORY_TEXT");
    ids.add(note.id);
    return {
      id: note.id,
      time: note.time,
      route: note.route,
      text: note.text.trim(),
      ...(note.source ? { source: { room: note.source.room, message: note.source.message } } : {}),
    };
  });
}
export function readMemory(store: Pick<Store, "getItem">, key: string): Shelf {
  try {
    const snapshot = store.getItem(key);
    if (snapshot === null) return { key, snapshot, notes: [] };
    const data = JSON.parse(snapshot) as { key: string; notes: unknown };
    if (data.key !== key) throw new Error();
    return { key, snapshot, notes: verified(data.notes) };
  } catch {
    throw businessError("MEMORY_UNREADABLE");
  }
}
export function writeMemory(store: Store, previous: Shelf, value: readonly Note[]) {
  const { key, snapshot } = previous;
  const notes = verified(value);
  if (!key.startsWith(memoryPrefix) || store.getItem(key) !== snapshot)
    throw businessError("STALE_MEMORY");
  try {
    if (notes.length) store.setItem(key, JSON.stringify({ key, notes }));
    else store.removeItem(key);
  } catch {
    throw businessError("MEMORY_WRITE_FAILED");
  }
}
export function previewMemory(shelf: Shelf, route: string): MemoryPlan {
  const selected = shelf.notes.filter((n) => n.route === route).map((n) => n.id);
  return { shelf, route, selected, confirmed: selected.length > 0 || shelf.notes.length === 0 };
}
function selectedNotes(plan: MemoryPlan, shelf: Shelf) {
  if (!plan.confirmed || plan.shelf.key !== shelf.key || plan.shelf.snapshot !== shelf.snapshot)
    throw businessError("STALE_MEMORY_PLAN");
  const selected = shelf.notes.filter((n) => plan.selected.includes(n.id));
  if (selected.length !== plan.selected.length) throw businessError("INVALID_MEMORY_SELECTION");
  return selected;
}
export function attachMemory(
  plan: MemoryPlan,
  body: string,
  key: string,
  route: string,
  shelf: Shelf,
) {
  if (shelf.key !== key || plan.route !== route) throw businessError("STALE_MEMORY_RECIPIENT");
  const selected = selectedNotes(plan, shelf);
  const text =
    body.trim() +
    (selected.length ? "\n\n已选助手记忆\n" + selected.map((n) => n.text).join("\n\n") : "");
  if (text.length > maxBody) throw businessError("MEMORY_MESSAGE_TOO_LONG");
  return text;
}
// An opt-out for this turn does not revoke same-model defaults. A change of
// destination, even without a hand-off, invalidates consent for the prior one.
export function rememberChoice(plan: MemoryPlan, shelf: Shelf) {
  selectedNotes(plan, shelf);
  return shelf.notes.map((note) => ({
    ...note,
    route: plan.selected.includes(note.id) || note.route === plan.route ? plan.route : null,
  }));
}
