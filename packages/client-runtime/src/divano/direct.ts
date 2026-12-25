import {
  type Chair,
  type Room,
  type Packet,
  type Proposal,
  isChair,
  maxBody,
  recipients,
} from "./team.ts";
import { businessError } from "./businessIssue.ts";
import { copyThinking } from "./effort.ts";
import { validateAddresses } from "./compose.ts";
import { type Assistant, primaryBotId } from "./profiles.ts";

export function primaryBot(choice: Chair): Assistant {
  return {
    id: primaryBotId,
    face: "fern",
    name: "小弦",
    member: choice.member,
    model: choice.model,
    ...copyThinking(choice),
    duty: "",
  };
}

export function chatChoice(person: Assistant, room?: Room): Chair {
  const packet = room?.entries.findLast(
    (e) => e.kind === "follow" && e.packets[0]?.chatModel !== undefined,
  )?.packets[0];
  return packet?.chatModel
    ? { member: packet.to, model: packet.chatModel, ...copyThinking(packet) }
    : { member: person.member, model: person.model, ...copyThinking(person) };
}

export function validateDirect(text: string, person: Assistant, to: Packet["to"]) {
  // A provider mention may name the selected channel. Never route based on a mention.
  const ids = recipients(text, [person]);
  validateAddresses(text, ids.length === 1 && ids[0] === to ? [to] : [person.id], [person]);
}

export function directProposal(text: string, person: Assistant, choice: Chair): Proposal {
  if (!isChair(choice)) throw businessError("INVALID_MODEL");
  const goal = text.trim();
  if (!goal) throw businessError("EMPTY_MESSAGE");
  validateDirect(goal, person, choice.member);
  const duty = person.duty.trim();
  const body = duty && goal !== duty ? goal + "\n\n你的职责\n" + duty : goal;
  if (body.length > maxBody || body.includes("\0"))
    throw businessError("MESSAGE_TOO_LONG", "消息含职责在内最多 24,000 字。");
  return {
    kind: "follow",
    text: goal,
    messages: [
      {
        from: "me",
        to: choice.member,
        agentId: person.id,
        chatModel: choice.model,
        ...copyThinking(choice),
        body,
      },
    ],
  };
}
