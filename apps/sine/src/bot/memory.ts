import { claimAction, localReceipt, assertAction } from "./ledger.ts";
import { harnessText } from "./harnessInput.ts";
import {
  isTrialJob,
  botFor,
  jobFor,
  transition,
  type Job,
  type Action,
  type Provider,
} from "./domain.ts";
import {
  memory,
  commitMemory,
  reconcileMemory,
  type LibraryFile,
  type MemoryExchange,
} from "./files.ts";
import {
  hash,
  need,
  invalid,
  text,
  safeIssue,
  routineUnavailable,
  libraryFull,
  experienceFull,
} from "./guards.ts";
import type { BotStore } from "./store.ts";
import { requestApproval } from "./approvals.ts";

export function vault(s: BotStore, j: Job) {
  return s.vault(botFor(s, j.bot_id));
}
function target(j: Job) {
  if (!isTrialJob(j))
    return { name: "MEMORY.md" as const, addition: j.input_prompt, kind: "memory.append" as const };
  const { offer } = JSON.parse(j.scope_json);
  need(offer && (offer.kind === "experience.append" || offer.kind === "memory.append"), invalid);
  const kind: "memory.append" | "experience.append" = offer.kind;
  return {
    name: kind === "experience.append" ? ("EXPERIENCE.md" as const) : ("MEMORY.md" as const),
    addition: harnessText(offer.addition),
    kind,
  };
}
const capacityWarning = "追加后将超过 8 KB，建议先整理经验库。硬上限为 16 KB。\n";
const addedLines = (addition: string) =>
  addition
    .split("\n")
    .map((line) => "+ " + line)
    .join("\n");

// The new lines come from the signed-off offer, never from interpreting user
// content in the existing file as a diff. Keep the desktop context local.
export function experienceDelta(preview: string, addition: string | null) {
  need(addition, invalid);
  const header = (preview.startsWith(capacityWarning) ? capacityWarning : "") + "EXPERIENCE.md\n";
  const added = addedLines(harnessText(addition));
  need(preview.startsWith(header) && preview.endsWith("\n" + added), invalid);
  return header + added;
}
function proposal(body: string, addition: string, name: LibraryFile) {
  const prefix = body && !body.endsWith("\n") ? body + "\n" : body;
  const next = prefix + addition + "\n";
  need(Buffer.byteLength(next) <= 16384, libraryFull);
  text(next, 16384, true);
  const diff =
    name +
    "\n" +
    prefix
      .split("\n")
      .slice(0, -1)
      .map((line) => "  " + line + "\n")
      .join("") +
    addedLines(addition);
  return { next, diff: text(diff, 49152, true) };
}
export function previewAppend(
  s: BotStore,
  j: Job,
  name: LibraryFile,
  addition: string,
  conflict = false,
) {
  need(botFor(s, j.bot_id).autonomy_tier !== "L0_READONLY", invalid);
  const base = memory(vault(s, j), name);
  if (isTrialJob(j) && base.body) harnessText(base.body, 16384);
  const { next, diff } = proposal(base.body, addition, name);
  const warning = name === "EXPERIENCE.md" && Buffer.byteLength(next) > 8192 ? capacityWarning : "";
  return {
    change: { base: base.digest, target: hash(next), diff, conflict },
    preview: warning + diff,
  };
}

export function propose(s: BotStore, j: Job, now: number, conflict = false) {
  const { name, addition, kind } = target(j);
  const { change, preview } = previewAppend(s, j, name, addition, conflict);
  requestApproval(s, j, now, change, isTrialJob(j) ? { kind, preview } : undefined);
}

export function reapprove(s: BotStore, j: Job, a: Action, now: number, proposeAgain: () => void) {
  const ticket = a.ticket_id;
  need(ticket, invalid);
  s.run("UPDATE approval_tickets SET status='conflict' WHERE ticket_id=?", a.ticket_id);
  s.run(
    "UPDATE action_executions SET status='cancelled',updated_at=? WHERE action_id=?",
    now,
    a.action_id,
  );
  s.event("ticket", ticket, "conflict", now);
  s.event("action", a.action_id, "cancelled", now);
  try {
    proposeAgain();
  } catch (error) {
    // Never project sensitive or oversized edits back into the inbox.
    s.run(
      "UPDATE approval_tickets SET status='revoked' WHERE job_id=? AND status='pending'",
      j.job_id,
    );
    const reason = safeIssue(error);
    transition(
      s,
      j,
      "blocked",
      now,
      reason === routineUnavailable
        ? "routine_prompt"
        : reason === experienceFull
          ? "experience_capacity"
          : reason === libraryFull
            ? "library_capacity"
            : "checkpoint",
    );
  }
  return false;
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
  const { name, addition, kind } = target(jobFor(s, a.job_id));
  const resume = a.status === "executing";
  const recovering = resume || a.attempt_count > 0;
  const claimed = resume
    ? a
    : s.tx(() => claimAction(s, jobFor(s, a.job_id), provider, a, kind, now));
  return s.tx(() => {
    const j = jobFor(s, a.job_id);
    assertAction(s, j, provider, claimed, kind);
    const ticket = a.ticket_id;
    need(ticket && botFor(s, j.bot_id).autonomy_tier !== "L0_READONLY", invalid);
    const { base, target } = JSON.parse(a.payload_json);
    const root = vault(s, j);
    const publication = { action: claimed.action_id, exchange, name };
    const retry = () => reapprove(s, j, a, now, () => propose(s, j, now, true));
    let current;
    try {
      current = recovering ? reconcileMemory(root, publication, base, target) : memory(root, name);
    } catch (error) {
      // An interrupted exchange may have displaced an independent edit.
      // Preserve both inodes for manual verification on ambiguous recovery.
      if (recovering || !isTrialJob(j)) throw error;
      return retry();
    }
    if (current.digest === null) return retry();
    if (current.digest === base) {
      const { next } = proposal(current.body, addition, name);
      need(hash(next) === target, invalid);
      try {
        if (commitMemory(root, current, next, publication) !== target) return retry();
      } catch (error) {
        const latest = reconcileMemory(root, publication, base, target);
        if (latest.digest !== base) return retry();
        throw error;
      }
    } else if (!recovering || current.digest !== target) return retry();
    if (name === "MEMORY.md")
      s.run("UPDATE bots SET memory_sha256=? WHERE bot_id=?", target, j.bot_id);
    localReceipt(s, j, claimed, now);
    return true;
  });
}
