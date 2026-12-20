import { recordId } from "./migration.ts";
import type { Member } from "./team.ts";
import { copyThinking, type Thinking } from "./effort.ts";

export type Assistant = Thinking & {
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
      ...copyThinking(assistant),
      duty: duty.trim(),
    });
  }
  return assistants;
}
