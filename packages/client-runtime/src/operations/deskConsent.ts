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

// A room round is one local decision over one or two concrete messages. Never serialize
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
) {
  if (
    typeof window === "undefined" ||
    window.location.hostname !== "127.0.0.1" ||
    document.visibilityState !== "visible" ||
    (turns.length !== 2 && turns.length !== 1)
  )
    return false;
  const providers = new Set(turns.map((t) => t.modelSelection?.instanceId));
  if (
    providers.size !== turns.length ||
    turns.some(
      (t) =>
        t.modelSelection?.instanceId !== "antigravity" && t.modelSelection?.instanceId !== "codex",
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
  const captions = turns.map(
    (t) =>
      (t.modelSelection?.instanceId === "codex" ? "Codex" : "Antigravity") +
      " · " +
      t.modelSelection?.model +
      "\n" +
      t.message.text.slice(0, 160) +
      (t.message.text.length > 160 ? "…" : ""),
  );
  if (
    !window.confirm(
      (turns.length === 2
        ? "确认整份计划，一次发送给 Antigravity 和 Codex？\n"
        : "确认发送给所选助手？\n") +
        workspace +
        "\n\n" +
        captions.join("\n\n") +
        "\n\n每位助手各收一条。仅此一轮，工具授权另行确认。",
    )
  )
    return false;
  const until = performance.now() + 30_000;
  for (const turn of turns) {
    permits.set(turn, { environmentId, snapshot: JSON.stringify(turn), until, used: false });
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
  if (!grant) return undefined;
  if (grant.used) return false;
  grant.used = true;
  return (
    grant.environmentId === environmentId &&
    grant.until > performance.now() &&
    grant.snapshot === JSON.stringify(turn)
  );
}
