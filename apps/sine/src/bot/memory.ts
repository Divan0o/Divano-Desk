import { claimAction, localReceipt, assertAction } from "./ledger.ts";
import { botFor, jobFor, transition, type Job, type Action, type Provider } from "./domain.ts";
import { memory, commitMemory, reconcileMemory, type MemoryExchange } from "./files.ts";
import { hash, need, invalid, text } from "./guards.ts";
import type { BotStore } from "./store.ts";
import { requestApproval } from "./approvals.ts";

export function vault(s: BotStore, j: Job) {
  return s.vault(botFor(s, j.bot_id));
}
function proposal(body: string, addition: string) {
  const prefix = body && !body.endsWith("\n") ? body + "\n" : body;
  const next = prefix + addition + "\n";
  text(next, 16384, true);
  need(Buffer.byteLength(next) <= 16384, "记忆已达容量上限。");
  const diff =
    "MEMORY.md\n" +
    prefix
      .split("\n")
      .slice(0, -1)
      .map((line) => "  " + line + "\n")
      .join("") +
    addition
      .split("\n")
      .map((line) => "+ " + line)
      .join("\n");
  return { next, diff: text(diff, 49152, true) };
}
export function propose(s: BotStore, j: Job, now: number, conflict = false) {
  need(botFor(s, j.bot_id).autonomy_tier !== "L0_READONLY", invalid);
  const base = memory(vault(s, j));
  const { next, diff } = proposal(base.body, j.input_prompt);
  requestApproval(s, j, now, { base: base.digest, target: hash(next), diff, conflict });
}

// A durable executing marker distinguishes resuming a completed rename from
// an unrelated edit made before this action ever reached the writer.
export function applyMemory(
  s: BotStore,
  provider: Provider,
  a: Action,
  now: number,
  exchange: MemoryExchange,
) {
  const resume = a.status === "executing";
  const claimed = resume
    ? a
    : s.tx(() => claimAction(s, jobFor(s, a.job_id), provider, a, "memory.append", now));
  return s.tx(() => {
    const j = jobFor(s, a.job_id);
    assertAction(s, j, provider, claimed, "memory.append");
    const ticket = a.ticket_id;
    need(ticket && botFor(s, j.bot_id).autonomy_tier !== "L0_READONLY", invalid);
    const { base, target } = JSON.parse(a.payload_json);
    const root = vault(s, j);
    const publication = { action: claimed.action_id, exchange };
    const current = resume ? reconcileMemory(root, publication, base, target) : memory(root);
    const retry = () => {
      s.run("UPDATE approval_tickets SET status='conflict' WHERE ticket_id=?", a.ticket_id);
      s.run(
        "UPDATE action_executions SET status='cancelled',updated_at=? WHERE action_id=?",
        now,
        a.action_id,
      );
      s.event("ticket", ticket, "conflict", now);
      s.event("action", a.action_id, "cancelled", now);
      try {
        propose(s, j, now, true);
      } catch {
        // Never project sensitive or oversized edits back into the inbox.
        s.run(
          "UPDATE approval_tickets SET status='revoked' WHERE job_id=? AND status='pending'",
          j.job_id,
        );
        transition(s, j, "blocked", now, "checkpoint");
      }
      return false;
    };
    if (current.digest === base) {
      const { next } = proposal(current.body, j.input_prompt);
      need(hash(next) === target, invalid);
      try {
        if (commitMemory(root, current, next, publication) !== target) return retry();
      } catch (error) {
        const latest = reconcileMemory(root, publication, base, target);
        if (latest.digest !== base) return retry();
        throw error;
      }
    } else if (!resume || current.digest !== target) return retry();
    s.run("UPDATE bots SET memory_sha256=? WHERE bot_id=?", target, j.bot_id);
    localReceipt(s, j, claimed, now);
    return true;
  });
}
