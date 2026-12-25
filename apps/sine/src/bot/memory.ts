import { NodePath } from "./platform.ts";
import { saveCheckpoint, validCheckpoint } from "./checkpoint.ts";
import {
  authorized,
  botFor,
  jobFor,
  transition,
  type Job,
  type Action,
  type Provider,
} from "./domain.ts";
import { memory, commitMemory } from "./files.ts";
import { hash, need, invalid, text } from "./guards.ts";
import type { BotStore } from "./store.ts";
import { requestApproval } from "./approvals.ts";

export function vault(s: BotStore, j: Job) {
  return NodePath.join(s.root, botFor(s, j.bot_id).vault_dir_rel);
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
  need(botFor(s, j.bot_id).autonomy_tier === "L1A_FILE_IO", invalid);
  const base = memory(vault(s, j));
  const { next, diff } = proposal(base.body, j.input_prompt);
  requestApproval(s, j, now, { base: base.digest, target: hash(next), diff, conflict });
}

// A durable executing marker distinguishes resuming a completed rename from
// an unrelated edit made before this action ever reached the writer.
export function applyMemory(s: BotStore, provider: Provider, a: Action, now: number) {
  const validate = () => {
    const j = jobFor(s, a.job_id);
    need(
      j.status === "running" &&
        authorized(s, j, provider) &&
        validCheckpoint(s, j) &&
        botFor(s, j.bot_id).autonomy_tier === "L1A_FILE_IO",
      invalid,
    );
    need(
      a.action_kind === "memory.append" &&
        a.payload_sha256 === hash(a.payload_json) &&
        s.get(
          "SELECT 1 FROM approval_tickets WHERE ticket_id=? AND job_id=? AND status='approved' AND action_kind='memory.append' AND payload_sha256=? AND base_file_sha256=json_extract(payload_json,'$.base')",
          a.ticket_id,
          j.job_id,
          a.payload_sha256,
        ),
      invalid,
    );
    return j;
  };
  const resume = a.status === "executing";
  if (!resume)
    s.tx(() => {
      const j = validate();
      need(
        s.run(
          "UPDATE action_executions SET status='executing',attempt_count=1,updated_at=? WHERE action_id=? AND status='pending_exec'",
          now,
          a.action_id,
        ) === 1,
        invalid,
      );
      saveCheckpoint(s, j);
      s.event("action", a.action_id, "executing", now);
    });
  return s.tx(() => {
    const j = validate();
    const { base, target } = JSON.parse(a.payload_json);
    const root = vault(s, j);
    const current = memory(root);
    const retry = () => {
      s.run("UPDATE approval_tickets SET status='conflict' WHERE ticket_id=?", a.ticket_id);
      s.run(
        "UPDATE action_executions SET status='cancelled',updated_at=? WHERE action_id=?",
        now,
        a.action_id,
      );
      s.event("ticket", a.ticket_id, "conflict", now);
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
        need(commitMemory(root, current, next) === target, invalid);
      } catch (error) {
        if (memory(root).digest !== base) return retry();
        throw error;
      }
    } else if (!resume || current.digest !== target) return retry();
    s.run("UPDATE bots SET memory_sha256=? WHERE bot_id=?", target, j.bot_id);
    s.run(
      "UPDATE action_executions SET status='confirmed_success',receipt_json=?,updated_at=? WHERE action_id=?",
      JSON.stringify({ via: "desktop", id: a.action_id }),
      now,
      a.action_id,
    );
    s.event("action", a.action_id, "confirmed_success", now);
    saveCheckpoint(s, j);
    return true;
  });
}
