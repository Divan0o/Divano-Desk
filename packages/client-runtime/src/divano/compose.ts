import { businessError } from "./businessIssue.ts";
import { graphemePrefix } from "../../../shared/src/graphemePrefix.ts";
/* oxlint-disable t3code/no-untranslated-copy -- Chinese desktop messages and participant labels. */
import {
  hasUnknownRecipient,
  maxBody,
  members,
  channels,
  names,
  parsePlan,
  planInput,
  recipients,
  targetId,
  type Member,
  type Chair,
  type Room,
  type Message,
  type Proposal,
} from "./team.ts";
import { baseTeam, templateCopy, type Playbook } from "./playbooks.ts";
import { copyAssistants, look, type Portrait, type Assistant } from "./profiles.ts";

export type Mode = Member | "both" | "split";
export type Writing = {
  mode: Mode;
  team?: true;
  choice?: Chair;
  text: string;
  antigravity: string;
  codex: string;
  common: string;
  selected?: string[];
  assignments?: Record<string, string>;
};
export type Person = {
  id: string;
  member: Member;
  name: string;
  face?: Portrait;
  model?: string;
  effort?: string | undefined;
  duty?: string;
};
export function people(agents: readonly Assistant[] = []): Person[] {
  return [
    ...members.map((member) => ({ id: member, member, name: names[member] })),
    ...agents.map((person) => ({ ...person, face: look(person) })),
  ];
}
export const emptyDraft = (mode: Mode = "codex"): Writing => ({
  mode,
  text: "",
  antigravity: "",
  codex: "",
  common: "",
});
export const hasWriting = (draft: Writing) =>
  !!(
    draft.text.trim() ||
    draft.antigravity.trim() ||
    draft.codex.trim() ||
    draft.common.trim() ||
    Object.values(draft.assignments ?? {}).some((s) => s.trim())
  );

export function selection(draft: Writing): string[] {
  if (draft.selected) return draft.selected;
  return draft.mode === "split" || draft.mode === "both" ? [...members] : [draft.mode];
}
export const taskOf = (draft: Writing, id: string) =>
  id === "codex" || id === "antigravity" ? draft[id] : (draft.assignments?.[id] ?? "");
export function withTask(draft: Writing, id: string, text: string): Writing {
  return id === "codex" || id === "antigravity"
    ? { ...draft, [id]: text }
    : { ...draft, assignments: { ...draft.assignments, [id]: text } };
}

export function preferredDraft(room: Room): Writing {
  const manual = room.entries.findLast((e) => e.kind === "follow" || e.kind === "plan");
  if (room.entries.at(-1)?.kind === "outline") return { ...emptyDraft("both"), selected: [] };
  if (!manual) return emptyDraft("codex");
  const selected = manual.packets.map(targetId);
  return {
    ...emptyDraft(selected.length > 1 ? "both" : (manual.packets[0]?.to ?? "codex")),
    selected,
  };
}
export function splitText(draft: Writing) {
  const fields = parsePlan(draft.text);
  if (!fields) throw businessError("SPLIT_FIELDS_REQUIRED");
  return { ...draft, mode: "split" as const, selected: [...members], ...fields, text: "" };
}

export function validateAddresses(text: string, ids: string[], agents: readonly Assistant[]) {
  if (hasUnknownRecipient(text, agents)) throw businessError("UNKNOWN_RECIPIENT");
  const plan = planInput(text, agents);
  if (plan) throw businessError(plan === "split" ? "PLAN_SPLIT_REQUIRED" : "PLAN_AMBIGUOUS");
  const named = recipients(text, agents);
  if (named.length && (named.length !== ids.length || !named.every((id) => ids.includes(id))))
    throw businessError("MENTION_MISMATCH");
}

export function proposalFor(
  draft: Writing,
  team?: Playbook,
  agents?: readonly Assistant[],
): Proposal {
  const book = team ? templateCopy(team) : undefined;
  const extra = copyAssistants(agents ?? book?.agents ?? []);
  const roster = new Map(people(extra).map((person) => [person.id, person]));
  const ids = selection(draft);
  const split = draft.mode === "split";
  if (draft.mode !== "split" && draft.mode !== "both" && !channels.includes(draft.mode))
    throw businessError("INVALID_MODE");
  if (!ids.length || ids.length !== new Set(ids).size || ids.some((id) => !roster.has(id)))
    throw businessError("INVALID_RECIPIENTS");
  const goal = split ? draft.common.trim() : draft.text.trim();
  if (!split && !goal) throw businessError("EMPTY_MESSAGE");
  validateAddresses(goal, split ? [] : ids, extra);
  const messages: Message[] = ids.map((id) => {
    const person = roster.get(id)!;
    const task = split ? taskOf(draft, id).trim() : goal;
    if (!task) throw businessError("EMPTY_TASK", "请写下给 " + person.name + " 的任务。");
    if (split) validateAddresses(task, [id], extra);
    const duty = id === "antigravity" || id === "codex" ? book?.[id] : person.duty;
    const body = [
      split && goal ? "任务\n" + task + "\n\n共同目标\n" + goal : task,
      ...(duty && task !== duty ? ["你的职责\n" + duty] : []),
      ...(book ? ["验收标准\n" + book.acceptance] : []),
      ...(split && goal
        ? ["只处理这份任务，避免覆盖其他人的修改。报告结果和待确认的问题，不要自行派单。"]
        : []),
    ].join("\n\n");
    if (body.length > maxBody || body.includes("\0"))
      throw businessError("MESSAGE_TOO_LONG", person.name + " 的消息含职责在内最多 24,000 字。");
    return {
      from: "me",
      to: person.member,
      body,
      ...(person.id === person.member ? {} : { agentId: person.id }),
    };
  });
  return { kind: split ? "plan" : "follow", text: goal || "分开发送", messages };
}
export function draftTitle(draft: Writing, book?: Playbook) {
  const goal = draft.mode === "split" ? draft.common.trim() : draft.text.trim();
  return graphemePrefix(goal, 4000) || book?.name || "协作分工";
}

export function fromDuties(
  value: Writing,
  book?: Playbook,
  agents?: readonly Assistant[],
): Playbook {
  const selected = selection(value);
  const extras = (agents ?? book?.agents ?? [])
    .filter((agent) => selected.includes(agent.id))
    .map((agent) => ({ ...agent, duty: taskOf(value, agent.id).trim() || agent.duty }));
  return {
    ...(book ?? baseTeam),
    name: "",
    antigravity: selected.includes("antigravity")
      ? value.antigravity.trim()
      : (book?.antigravity ?? ""),
    codex: selected.includes("codex") ? value.codex.trim() : (book?.codex ?? ""),
    agents: extras,
  };
}
