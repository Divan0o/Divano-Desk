// Only the authenticated Web RPCs can grant a turn. Nothing here survives a server restart.
export const personalDesk = process.env.DIVANO_DESK === "local";
export const manualOnly = "只允许从工作台手动发送。请在对应产品的新会话中操作。";

// This synchronous grant check runs outside the Effect clock and must include machine sleep.
// oxlint-disable-next-line effecttsgo/global-date -- local wall time, shared across the HTTP and worker runtimes
export function makeTurnLedger(clock: () => number = () => Date.now()) {
  const grants = new Map<string, { thread: string; instance?: string; until: number }>();
  return {
    allow(thread: string, message: string, instance?: string) {
      const now = clock();
      for (const [id, entry] of grants) if (entry.until <= now) grants.delete(id);
      if (!grants.has(message))
        grants.set(message, {
          thread,
          ...(instance === undefined ? {} : { instance }),
          until: now + 300_000,
        });
    },
    matches(thread: string, message: string, instance: string) {
      const entry = grants.get(message);
      return (
        entry !== undefined &&
        entry.thread === thread &&
        entry.until > clock() &&
        (instance === "codex" || instance === "antigravity") &&
        (entry.instance === undefined || instance === entry.instance)
      );
    },
    take(thread: string, message: string, instance: string) {
      return this.matches(thread, message, instance) && grants.delete(message);
    },
  };
}
export const manualTurns = makeTurnLedger();
