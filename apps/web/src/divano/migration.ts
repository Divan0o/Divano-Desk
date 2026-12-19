import type { Playbook } from "./playbooks.ts";
import type { Entry, Packet, Room } from "./team.ts";

export const recordId = (value: unknown): value is string =>
  typeof value === "string" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u.test(value);

// A v2 record, including a deletion marker, always takes precedence. Reading
// or updating an old record must leave the v1 bytes available for rollback.
function collection(current: string, previous: string) {
  const matches = (key: string) => key.startsWith(current) || key.startsWith(previous);
  return {
    matches,
    ids(storage: Storage) {
      const ids = new Set<string>();
      for (const key of Object.keys(storage)) {
        if (!matches(key)) continue;
        const id = key.slice(key.startsWith(current) ? current.length : previous.length);
        if (recordId(id)) ids.add(id);
      }
      return [...ids];
    },
    read(storage: Storage, id: string) {
      const latest = storage.getItem(current + id);
      const raw = latest ?? storage.getItem(previous + id);
      return raw === null
        ? undefined
        : { legacy: latest === null, value: JSON.parse(raw) as unknown };
    },
    save(storage: Storage, id: string, value: unknown) {
      storage.setItem(current + id, JSON.stringify(value));
    },
    remove(storage: Storage, id: string) {
      if (storage.getItem(previous + id) !== null) storage.setItem(current + id, "null");
      else storage.removeItem(current + id);
    },
  };
}

export const roomRecords = collection("divano:rooms:v2:", "divano:rooms:v1:");
export const teamRecords = collection("divano:playbook:v2:", "divano:playbook:v1:");

function oldInstruction(text: string) {
  return /gemini|主持人|主持职责/iu.test(text);
}

function migrateDuty(text: string) {
  if (!oldInstruction(text)) return text;
  return (
    text
      .split(/\r?\n/u)
      .filter((line) => !oldInstruction(line))
      .join("\n")
      .trim() || "请先核对并更新这项旧版分工。"
  );
}

export function migratePlaybook(book: Playbook): Playbook {
  return {
    name: book.name,
    antigravity: migrateDuty(book.antigravity),
    codex: migrateDuty(book.codex),
    acceptance: migrateDuty(book.acceptance),
    review: book.review,
    steps: book.steps.map((step) => {
      if (step.trim() === "把结论和分歧带回 Gemini，决定是否继续或回退")
        return "整理结果与分歧，决定是否继续或回退";
      return oldInstruction(step) ? "核对这一步的分工与结果" : step;
    }),
  };
}

type OldPacket = Omit<Packet, "from"> & { from: Packet["from"] | "gemini" };
type OldEntry = Omit<Entry, "kind" | "packets"> & {
  kind: Entry["kind"] | "host" | "copied";
  packets: OldPacket[];
};
type OldRoom = Omit<Room, "entries"> & { hostId: string; entries: OldEntry[] };

export function migrateRoom(value: unknown): Room {
  const old = value as OldRoom;
  const invalid = () => new Error("旧版群聊记录不完整。");
  if (!recordId(old?.hostId) || !Array.isArray(old.entries)) throw invalid();
  const entries: Entry[] = [];
  for (const entry of old.entries) {
    if (!Array.isArray(entry?.packets)) throw invalid();
    const { id, kind, time } = entry;
    if (kind === "host" || kind === "copied") {
      if (entry.packets.length) throw invalid();
      continue;
    }
    const packets = entry.packets.map((p): Packet => {
      if (!p) throw invalid();
      const { agentId: _target, fromAgentId: _source, ...packet } = p;
      if (packet.from !== "gemini") return { ...packet, from: packet.from };
      if (kind !== "plan" && kind !== "retry") throw invalid();
      if (typeof p.body !== "string" || !p.body.trim() || p.body.length > 24000) throw invalid();
      return { ...packet, from: "me", body: "历史分工记录", historical: true };
    });
    const text = packets.some((p) => p.historical) ? "历史分工" : entry.text;
    entries.push({ id, kind, time, text, packets });
  }
  const { hostId: _unused, ...room } = old;
  return {
    ...room,
    historyOnly: true,
    entries,
  };
}
