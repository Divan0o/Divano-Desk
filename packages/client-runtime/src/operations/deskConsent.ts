import type { StartThreadTurnInput } from "./commands.ts";

// The app marks its shell before the client loads. The loopback check covers older shells.
export function isDivanoDesk() {
  return (
    typeof window !== "undefined" &&
    (window.location?.hostname === "127.0.0.1" ||
      (typeof document !== "undefined" &&
        document.documentElement.hasAttribute("data-divano-desk")))
  );
}

// Before a turn can use any original T3 entry point, consult the current
// workspace's historical and chair-only threads, including after a reload.
let protectedThread: ((environmentId: string, threadId: string) => boolean) | undefined;
export function guardDeskThreads(test: (environmentId: string, threadId: string) => boolean) {
  protectedThread = test;
  return () => {
    if (protectedThread === test) protectedThread = undefined;
  };
}

// One decision covers only the concrete messages the owner selected. Never serialize
// the grant, put it on a thread or enable a "skip confirmation" flag for other callers.
const permits = new WeakMap<
  StartThreadTurnInput,
  {
    environmentId: string;
    snapshot: string;
    until: number;
    used: boolean;
  }
>();

export function confirmDeskRound(
  environmentId: string,
  workspace: string,
  turns: readonly StartThreadTurnInput[],
  recipients?: readonly { id: string; name: string; member: string; detail?: string }[],
  apiTicket?: string,
) {
  if (
    typeof window === "undefined" ||
    window.location.hostname !== "127.0.0.1" ||
    document.visibilityState !== "visible" ||
    !turns.length
  )
    return false;
  const hasApi = turns.some((t) => t.modelSelection?.instanceId === "api");
  if (
    hasApi
      ? !apiTicket || !/^[a-f0-9-]{36}$/u.test(apiTicket) || !recipients
      : apiTicket !== undefined
  )
    return false;
  const people: readonly { id: string; name: string; member: string; detail?: string }[] =
    recipients ??
    turns.map((t) => {
      const id = t.modelSelection?.instanceId ?? "";
      return { id, member: id, name: id === "codex" ? "Codex" : "Antigravity" };
    });
  if (
    people.length !== turns.length ||
    new Set(people.map((p) => p.id)).size !== turns.length ||
    people.some(
      (p, i) =>
        !p.id ||
        !p.name.trim() ||
        /[\r\n\0]/u.test(p.name) ||
        (p.detail !== undefined && /[\r\n\0]/u.test(p.detail)) ||
        p.member !== turns[i]?.modelSelection?.instanceId,
    ) ||
    turns.some((turn) => protectedThread?.(environmentId, turn.threadId)) ||
    turns.some(
      (t) =>
        t.modelSelection?.instanceId !== "antigravity" &&
        t.modelSelection?.instanceId !== "codex" &&
        t.modelSelection?.instanceId !== "api",
    ) ||
    new Set(turns.map((t) => t.threadId)).size !== turns.length ||
    new Set(turns.map((t) => t.message.messageId)).size !== turns.length ||
    turns.some(
      (t) =>
        permits.has(t) ||
        t.runtimeMode !== "approval-required" ||
        t.dispatchMode !== "start" ||
        t.message.attachments.length ||
        !t.message.text.trim() ||
        t.message.context ||
        t.message.idleCompaction ||
        t.bootstrap?.prepareWorktree ||
        (t.creationSource !== undefined && t.creationSource !== "web"),
    )
  )
    return false;
  const captions = turns.map((t, i) => {
    const person = people[i]!;
    const product =
      person.member === "codex" ? "Codex" : person.member === "api" ? "第三方 API" : "Antigravity";
    const name = person.name === product ? product : person.name + "（" + product + "）";
    return (
      name +
      " · " +
      (person.detail ?? t.modelSelection?.model) +
      (turns.length > 4
        ? ""
        : "\n" + t.message.text.slice(0, 160) + (t.message.text.length > 160 ? "…" : ""))
    );
  });
  const title =
    turns.length === 1 ? "确认发送给所选助手？" : "确认发送给选中的 " + turns.length + " 位助手？";
  const prompt =
    title +
    "\n" +
    workspace +
    "\n\n" +
    captions.join(turns.length > 4 ? "\n" : "\n\n") +
    "\n\n每人一条，仅此一轮。工具授权另行确认。" +
    (apiTicket ? "\n[desk-ticket:" + apiTicket + "]" : "");
  // Bind the decision to the payload shown before the native confirmation
  // dialog opened. A change to any one recipient invalidates the entire round.
  const shown = turns.map((turn) => ({ turn, snapshot: JSON.stringify(turn) }));
  if (
    !window.confirm(prompt) ||
    document.visibilityState !== "visible" ||
    turns.length !== shown.length ||
    shown.some(
      ({ turn, snapshot }, i) =>
        turn !== turns[i] ||
        JSON.stringify(turn) !== snapshot ||
        permits.has(turn) ||
        protectedThread?.(environmentId, turn.threadId),
    )
  )
    return false;
  const until = performance.now() + 30_000;
  for (const { turn, snapshot } of shown) {
    permits.set(turn, { environmentId, snapshot, until, used: false });
  }
  return true;
}

// undefined is an ordinary single message, which still needs its normal prompt.
// An invalidated paired message must fail closed, never fall back to a solo send.
export function consumeDeskConsent(
  turn: StartThreadTurnInput,
  environmentId: string,
): boolean | undefined {
  const grant = permits.get(turn);
  if (!grant) return protectedThread?.(environmentId, turn.threadId) ? false : undefined;
  if (grant.used) return false;
  grant.used = true;
  return (
    grant.environmentId === environmentId &&
    grant.until > performance.now() &&
    grant.snapshot === JSON.stringify(turn)
  );
}
