import { JobCli } from "./cli.ts";
import { need, unavailable } from "./guards.ts";
import type { BotEngine } from "./orchestrator.ts";
import type { Projects } from "./worktree.ts";

// A nullable service must not retain any leases until the app eventually exits.
// acquireRelease in the RPC layer still owns normal shutdown and interruption.
export async function initialize(
  engine: BotEngine,
  projects: Projects | null,
  tool: string,
  refresh: (signal: AbortSignal) => Promise<void>,
  signal: AbortSignal,
) {
  let started = false;
  try {
    need(projects, unavailable);
    engine.projects = projects;
    const pending = engine.s.get(
      "SELECT 1 FROM job_runs WHERE status IN ('queued','running','needs_approval','needs_verification') LIMIT 1",
    );
    if (pending) await refresh(signal);
    need(!signal.aborted && !engine.closing, unavailable);
    if (tool) {
      const cli = new JobCli(engine, tool, refresh);
      engine.cli = cli;
      await cli.listen();
      if (signal.aborted || engine.closing) {
        cli.close();
        return false;
      }
    }
    if (pending) engine.recover();
    engine.cleanup.recover(engine);
    started = true;
    return true;
  } finally {
    if (!started) engine.close();
  }
}
