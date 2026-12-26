import { NodeCrypto } from "./platform.ts";
import { saveCheckpoint, validCheckpoint } from "./checkpoint.ts";
import { authorized, tier, type Action, type Job, type Provider } from "./domain.ts";
import { hash, invalid, need, stale } from "./guards.ts";
import type { BotStore } from "./store.ts";

type Kind =
  | "provider.send"
  | "handoff_escalation"
  | "memory.append"
  | "sandbox.run"
  | "worktree.merge";
const autoPayload = (j: Job) => JSON.stringify({ scope: hash(j.scope_json) });

// The only ticketless action. The payload shape is distinct from a ticket
// whose FK was cleared. The original scope and current tier are both required.
export function stageSandbox(s: BotStore, j: Job, now: number) {
  need(
    s.db.isTransaction &&
      j.workspace_mode === "git_worktree" &&
      tier(s, j) === "L1B_SANDBOX_EXEC" &&
      validCheckpoint(s, j),
    invalid,
  );
  const key = NodeCrypto.randomUUID(),
    payload = autoPayload(j);
  const action = s.get<Action>(
    `INSERT INTO action_executions(action_id,job_id,bot_id,action_kind,target_summary,payload_json,payload_sha256,external_idem_key,auth_generation,status,created_at,updated_at)
     VALUES(?,?,?,'sandbox.run',?,?,?,?,?,'pending_exec',?,?) RETURNING *`,
    key,
    j.job_id,
    j.bot_id,
    j.input_prompt,
    payload,
    hash(payload),
    NodeCrypto.randomUUID(),
    j.auth_generation,
    now,
    now,
  );
  need(action, invalid);
  s.event("action", key, "pending_exec", now);
  saveCheckpoint(s, j);
  return action;
}

export function assertAction(s: BotStore, j: Job, provider: Provider, a: Action, kind: Kind) {
  need(
    s.db.isTransaction &&
      j.status === "running" &&
      authorized(s, j, provider) &&
      validCheckpoint(s, j) &&
      a.action_kind === kind &&
      j.bot_id === a.bot_id &&
      j.job_id === a.job_id &&
      j.auth_generation === a.auth_generation &&
      a.payload_sha256 === hash(a.payload_json),
    stale,
  );
  if (a.ticket_id === null) {
    need(
      kind === "sandbox.run" &&
        j.workspace_mode === "git_worktree" &&
        tier(s, j) === "L1B_SANDBOX_EXEC" &&
        a.payload_json === autoPayload(j),
      stale,
    );
    return;
  }
  need(
    s.get(
      `SELECT 1 FROM approval_tickets WHERE ticket_id=? AND job_id=? AND bot_id=? AND auth_generation=?
     AND action_kind=? AND status='approved' AND payload_sha256=? AND payload_json=?
     AND (action_kind!='memory.append' OR base_file_sha256=json_extract(payload_json,'$.base'))`,
      a.ticket_id,
      j.job_id,
      j.bot_id,
      j.auth_generation,
      kind,
      a.payload_sha256,
      a.payload_json,
    ),
    stale,
  );
  if (kind !== "provider.send" && kind !== "memory.append")
    need(JSON.parse(a.payload_json).scope === hash(j.scope_json), stale);
}

export function claimAction(
  s: BotStore,
  j: Job,
  provider: Provider,
  a: Action,
  kind: Kind,
  now: number,
) {
  assertAction(s, j, provider, a, kind);
  need(
    a.status === "pending_exec" &&
      s.run(
        `UPDATE action_executions SET status='executing',attempt_count=attempt_count+1,updated_at=?,unknown_reason=NULL
      WHERE action_id=? AND job_id=? AND status='pending_exec' AND attempt_count=? AND action_kind=?
      AND ticket_id IS ? AND payload_sha256=? AND auth_generation=? AND external_idem_key=?`,
        now,
        a.action_id,
        j.job_id,
        a.attempt_count,
        kind,
        a.ticket_id,
        a.payload_sha256,
        j.auth_generation,
        a.external_idem_key,
      ) === 1,
    stale,
  );
  s.event("action", a.action_id, "executing", now);
  saveCheckpoint(s, j);
  return { ...a, status: "executing", attempt_count: a.attempt_count + 1 };
}

// A delayed result can only settle the exact attempt that started it.
export function settle(
  s: BotStore,
  j: Job,
  a: Action,
  now: number,
  data: string | null,
  ok: boolean,
  reason = "missing_receipt",
) {
  need(s.db.isTransaction && (a.status === "executing" || a.status === "outcome_unknown"), stale);
  const next = !data ? "outcome_unknown" : ok ? "confirmed_success" : "confirmed_failed";
  const valid = validCheckpoint(s, j);
  if (
    !s.run(
      `UPDATE action_executions SET status=?,receipt_json=?,updated_at=?,unknown_reason=?
    WHERE action_id=? AND status=? AND attempt_count=? AND job_id=? AND external_idem_key=? AND action_kind=?`,
      next,
      data,
      now,
      data ? null : reason,
      a.action_id,
      a.status,
      a.attempt_count,
      j.job_id,
      a.external_idem_key,
      a.action_kind,
    )
  )
    return false;
  s.event("action", a.action_id, next, now);
  if (valid) saveCheckpoint(s, j);
  return true;
}

export function localReceipt(s: BotStore, j: Job, a: Action, now: number, ok = true) {
  need(settle(s, j, a, now, JSON.stringify({ via: "desktop", id: a.action_id }), ok), stale);
}
