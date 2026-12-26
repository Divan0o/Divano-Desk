import { NodeCrypto } from "./platform.ts";
import { requestApproval } from "./approvals.ts";
import { validCheckpoint } from "./checkpoint.ts";
import {
  authorized,
  botFor,
  delegable,
  jobFor,
  tier,
  transition,
  type Action,
  type Job,
} from "./domain.ts";
import { hash, protocolUUID, invalid, need, stale } from "./guards.ts";
import type { BotEngine } from "./orchestrator.ts";
import { planHandoff, type Level } from "./policy.ts";

export type Delegation = {
  parentId: string;
  botId: string;
  prompt: string;
  key: string;
  requested?: Level | undefined;
};
export function delegate(e: BotEngine, input: Delegation, via: "cli" | "handoff" = "handoff") {
  const { s, clock } = e;
  const { parentId, botId, prompt, key, requested } = input;
  const id = s.tx(() => {
    const parent = jobFor(s, parentId);
    const root = jobFor(s, parent.root_job_id);
    const target = botFor(s, botId);
    need(
      protocolUUID(key) &&
        ["running", "needs_approval"].includes(parent.status) &&
        botFor(s, parent.bot_id).status === "active" &&
        authorized(s, parent, e.provider) &&
        validCheckpoint(s, parent),
      stale,
    );
    const previous = s.get<Job>("SELECT * FROM job_runs WHERE idempotency_key=?", key);
    if (previous) {
      need(
        previous.parent_job_id === parentId &&
          previous.bot_id === botId &&
          previous.input_prompt === prompt,
        invalid,
      );
      return previous.job_id;
    }
    const ancestors = [parent.bot_id];
    if (parent.depth === 1) ancestors.unshift(root.bot_id);
    need(parent.depth === ancestors.length - 1, invalid);
    const budget = JSON.parse(botFor(s, root.bot_id).budget_json);
    const count = s.get<{ n: number }>(
      "SELECT count(*) n FROM job_runs WHERE root_job_id=? AND parent_job_id IS NOT NULL",
      root.job_id,
    )!.n;
    const plan = planHandoff({
      caller: delegable(tier(s, parent)),
      target: delegable(target.autonomy_tier),
      requested,
      ancestors,
      targetId: botId,
      count,
      limit: budget.fanout,
    });
    need(plan && target.status === "active", invalid);
    const child = e.enqueue({ botId, prompt, key }, null, via);
    const scope = { effective: plan.effective, ...(plan.escalation ? { requested } : {}) };
    s.run(
      "UPDATE job_runs SET parent_job_id=?,root_job_id=?,depth=?,scope_json=? WHERE job_id=?",
      parentId,
      root.job_id,
      plan.depth,
      JSON.stringify(scope),
      child,
    );
    const now = clock();
    s.run(
      "INSERT INTO handoff_edges VALUES(?,?,?,?,?,? ,?,'dispatched',?,?)",
      NodeCrypto.randomUUID(),
      parentId,
      child,
      parent.bot_id,
      botId,
      JSON.stringify({ artifacts: [], ...scope }),
      prompt,
      now,
      now,
    );
    s.event("handoff", child, "dispatched", now);
    if (plan.escalation) {
      const job = jobFor(s, child);
      need(authorized(s, job, e.provider), invalid);
      transition(s, job, "running", now);
      requestApproval(s, jobFor(s, child), now, undefined, {
        kind: "handoff_escalation",
        preview:
          botFor(s, parent.bot_id).display_name +
          " → " +
          target.display_name +
          "\n" +
          plan.effective +
          " → " +
          requested +
          "\n" +
          prompt,
      });
    }
    return child;
  });
  e.begin(id);
  return id;
}
export function escalate(e: BotEngine, j: Job, a: Action) {
  const { s, clock } = e;
  s.tx(() => {
    const now = clock();
    const scope = JSON.parse(j.scope_json);
    need(
      j.parent_job_id &&
        scope.requested &&
        authorized(s, j, e.provider) &&
        validCheckpoint(s, j) &&
        a.status === "pending_exec" &&
        hash(a.payload_json) === a.payload_sha256 &&
        JSON.parse(a.payload_json).scope === hash(j.scope_json),
      invalid,
    );
    need(
      s.run(
        `UPDATE action_executions SET status='confirmed_success',attempt_count=1,receipt_json=?,updated_at=? WHERE action_id=? AND status='pending_exec'
      AND EXISTS(SELECT 1 FROM approval_tickets WHERE ticket_id=? AND status='approved' AND action_kind='handoff_escalation' AND payload_sha256=?)`,
        JSON.stringify({ via: "desktop", id: a.action_id }),
        now,
        a.action_id,
        a.ticket_id,
        a.payload_sha256,
      ) === 1,
      stale,
    );
    s.run(
      "UPDATE job_runs SET scope_json=? WHERE job_id=?",
      JSON.stringify({ effective: scope.requested }),
      j.job_id,
    );
    s.event("action", a.action_id, "confirmed_success", now);
    requestApproval(s, jobFor(s, j.job_id), now);
  });
}
