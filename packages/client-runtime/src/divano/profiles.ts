import { recordId } from "./migration.ts";
import type { Member } from "./team.ts";
import { copyThinking, type Thinking } from "./effort.ts";

export const faces = ["fern", "tide", "ember", "iris", "honey", "berry"] as const;
export type Face = (typeof faces)[number];
export const waves = ["sine", "rounded", "triangle", "saw", "square", "pulse"] as const;
export type Wave = (typeof waves)[number];
export type Portrait = { face: Face; wave: Wave };
// Old face values are the permanent color keys. Never use a model or a
// mutable name when deriving a portrait for a pre-0.9 snapshot.
const legacyWaves: Record<Face, Wave> = {
  fern: "sine",
  tide: "triangle",
  ember: "saw",
  iris: "pulse",
  honey: "square",
  berry: "rounded",
};
export function look(person: Pick<Assistant, "id" | "face" | "wave">): Portrait {
  const face = person.face ?? faceFor(person.id);
  return { face, wave: person.wave ?? legacyWaves[face] };
}
export function lockedProfiles(before: readonly Assistant[], next: readonly Assistant[]) {
  const prior = new Map(before.map((a) => [a.id, look(a)]));
  return copyAssistants(next).map((a) => {
    const old = prior.get(a.id);
    const current = look(a);
    if (old && (current.face !== old.face || current.wave !== old.wave))
      throw new Error("助手创建后，颜色和波形已固定。");
    if (a.id === primaryBotId) throw new Error("不能替换小弦的身份。");
    return { ...a, ...current };
  });
}
function faceFor(id: string): Face {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return faces[1 + (h % (faces.length - 1))]!;
}
export const primaryBotId = "051e0000-0000-4000-8000-000000000001";
export type Assistant = Thinking & {
  face?: Face;
  wave?: Wave;
  id: string;
  member: Member;
  name: string;
  model: string;
  duty: string;
};

// A saved ID is only a preference. The provider's current model list is
// authoritative when the user confirms a new request.
export const validModelId = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 512 && /^[^\s\p{Cc}\p{Cf}]+$/u.test(value);

export function copyAssistants(value: unknown): Assistant[] {
  if (!Array.isArray(value)) throw new Error("助手列表不完整。");
  const assistants: Assistant[] = [];
  const ids = new Set<string>();
  const names = new Set(["antigravity", "codex", "我"]);
  for (const raw of value) {
    const assistant = raw as Assistant;
    if (
      !assistant ||
      !recordId(assistant.id) ||
      ids.has(assistant.id) ||
      (assistant.member !== "antigravity" &&
        assistant.member !== "codex" &&
        assistant.member !== "api") ||
      !validModelId(assistant.model) ||
      (assistant.member === "api" && !recordId(assistant.model.split("/")[0]))
    )
      throw new Error("请核对助手的编号、产品和模型。");
    const { id, member, name, model, duty } = assistant;
    if (
      typeof name !== "string" ||
      !name.trim() ||
      name.length > 30 ||
      /[@＠\p{Cc}\p{Cf}\u2028\u2029]/u.test(name)
    )
      throw new Error("助手名称需为 1 至 30 字，不能含点名符号或换行。");
    const key = name.trim().normalize("NFKC").toLowerCase();
    if (names.has(key)) throw new Error("助手名称重复，请换一个名称。");
    if (typeof duty !== "string" || duty.length > 4000 || duty.includes("\0"))
      throw new Error("助手职责最多 4,000 字。");
    ids.add(id);
    names.add(key);
    assistants.push({
      id,
      member,
      name: name.trim(),
      model,
      ...(assistant.face && faces.includes(assistant.face) ? { face: assistant.face } : {}),
      ...(assistant.wave && waves.includes(assistant.wave) ? { wave: assistant.wave } : {}),
      ...copyThinking(assistant),
      duty: duty.trim(),
    });
  }
  return assistants;
}
