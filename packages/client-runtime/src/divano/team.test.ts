import { describe, expect, it } from "vite-plus/test";
import { conversationPackets, type Entry, type Packet } from "./team.ts";

describe("conversation history", () => {
  const selected: Packet = {
    to: "codex",
    from: "me",
    threadId: "t",
    messageId: "one",
    agentId: "a",
    chatModel: "m",
    body: "one",
    state: "sent",
  };
  const failed: Packet = { ...selected, messageId: "two", state: "failed" };
  const entries: Entry[] = [
    { id: "e", time: 1, kind: "plan", text: "", packets: [selected, failed] },
    {
      id: "f",
      time: 2,
      kind: "follow",
      text: "",
      packets: [
        { ...selected, agentId: "b" },
        { ...selected, to: "antigravity" },
        { ...selected, chatModel: "n" },
        { ...selected, chairModel: "m" },
      ],
    },
    { id: "g", time: 3, kind: "outline", text: "", packets: [selected] },
  ];

  it("keeps failed attempts visible without crossing direct assistant, provider, model or chair", () => {
    expect([...conversationPackets({ direct: true, entries }, selected)]).toEqual([
      failed,
      selected,
    ]);
  });

  it("includes all routes for a member lookup but never another member or the chair", () => {
    const found = [...conversationPackets({ entries }, "a")];
    expect(found).toEqual([
      { ...selected, chatModel: "n" },
      { ...selected, to: "antigravity" },
      failed,
      selected,
    ]);
  });
});
