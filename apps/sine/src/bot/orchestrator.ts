import { claimFolder, WorkspaceCleanup } from "./workspaces.ts";
import { appearance, updateUiSynth } from "./tracks.ts";
import type { JobCli } from "./cli.ts";
import { settle } from "./ledger.ts";
import { runCode, verifyMerge } from "./codeJob.ts";
import type { Projects } from "./worktree.ts";
import { escalate } from "./handoff.ts";
import { Seatbelt } from "./sandbox.ts";
import { Routines } from "./scheduler.ts";
import { skills } from "./skills.ts";
import { vault, propose, applyMemory } from "./memory.ts";
import { VaultWriters } from "./files.ts";
import { NodeCrypto } from "./platform.ts";
import * as DateTime from "effect/DateTime";
import type { BotSnapshot } from "@t3tools/contracts";
import { requestApproval, decide, type Decision } from "./approvals.ts";
import { validCheckpoint } from "./checkpoint.ts";
import {
  actionsFor,
  authorized,
  botFor,
  jobFor,
  sameBinding,
  tier as effectiveTier,
  transition,
  type Job,
  type Provider,
} from "./domain.ts";
import { Executions } from "./executions.ts";
import { appendRunlog, readIsolated, writeIsolated } from "./files.ts";
import {
  badCheckpoint,
  hash,
  protocolUUID,
  invalid,
  need,
  stale,
  text,
  unavailable,
} from "./guards.ts";
import { BotStore } from "./store.ts";

export type Settings = {
  name: string;
  slug: string;
  provider: string;
  model: string;
  files: boolean;
  sandbox?: boolean | undefined;
  fanout?: number | undefined;
  thinking_level?: string | undefined;
  controlled?: boolean | undefined;
};
export type Dispatch = { botId: string; prompt: string; key: string; depth?: number };
const nowISO = (t: number) => DateTime.formatIso(DateTime.makeUnsafe(t));
export class BotEngine extends Executions {
  private readonly gitTasks = new Map<string, AbortController>();
  readonly sandbox = new Seatbelt();
  readonly cleanup = new WorkspaceCleanup();
  projects?: Projects;
  cli?: JobCli;
  grantCli(id: string) {
    need(this.cli, invalid);
    return this.cli.grant(id);
  }
  readonly routines = new Routines(this);
  private writers = new VaultWriters();
  constructor(home: string, provider: Provider, clock = Date.now, build = "") {
    super(new BotStore(home, clock, build), provider, clock);
    this.s.onEnd = (id, status, now) => {
      if (status !== "completed") this.stopDescendants(id, now);
      this.s.afterCommit(() => {
        if (status === "needs_verification") super.release(id);
        else this.release(id);
        if (status !== "needs_verification" && status !== "blocked") this.cleanup.enqueue(this, id);
        this.cli?.revoke(id);
      });
    };
  }
  updateUiSynth(input: unknown) {
    return updateUiSynth(this.s, input, this.clock);
  }
  private stopBot(id: string, now: number) {
    for (const { job_id } of this.s.all<Job>(
      "SELECT job_id FROM job_runs WHERE bot_id=? AND status IN ('queued','running','blocked','needs_approval')",
      id,
    )) {
      if (
        ["queued", "running", "blocked", "needs_approval"].includes(jobFor(this.s, job_id).status)
      )
        this.stop(job_id, now);
    }
  }
  setStatus(input: { botId: string; generation: number; status: string }) {
    const { botId, generation, status } = input;
    need(["active", "paused", "archived"].includes(status), invalid);
    this.s.tx(() => {
      const previous = botFor(this.s, botId);
      need(previous.auth_generation === generation, stale);
      if (previous.status === status) return;
      const now = this.clock();
      if (status === "archived") this.stopBot(botId, now);
      if (status === "active") this.routines.resetSlots(botId, now);
      else this.routines.clearWaiting(botId);
      this.s.run("UPDATE bots SET status=?,updated_at=? WHERE bot_id=?", status, now, botId);
      this.s.event("bot", botId, status, now);
    });
    this.routines.sync();
    return botId;
  }
  configure(input: Settings, id?: string, generation?: number) {
    const s = this.s;
    const name = text(input.name, 60);
    const slug = text(input.slug, 48);
    const model = text(input.model, 100);
    need(
      /^[a-z0-9][a-z0-9_-]*$/u.test(slug) &&
        typeof input.files === "boolean" &&
        /^[a-zA-Z0-9][\w.-]*$/u.test(model),
      invalid,
    );
    const binding = this.provider.binding(input.provider, model);
    need(
      binding &&
        binding.provider_id === input.provider &&
        binding.model_id === model &&
        sameBinding(binding, binding),
      unavailable,
    );
    const limit =
      input.fanout ?? (id ? JSON.parse(botFor(s, id).budget_json).fanout : undefined) ?? 4;
    need(
      Number.isInteger(limit) && limit >= 1 && limit <= 8 && (!input.sandbox || input.files),
      invalid,
    );
    need(!input.controlled || (input.files && !input.sandbox), invalid);
    const tier = input.controlled
      ? "L2_CONTROLLED"
      : input.sandbox
        ? "L1B_SANDBOX_EXEC"
        : input.files
          ? "L1A_FILE_IO"
          : "L0_READONLY";
    const cap = JSON.stringify({ fileIO: input.files });
    const botId = id ?? NodeCrypto.randomUUID();
    s.tx(() => {
      const now = this.clock();
      const thinking = input.thinking_level ?? (id ? botFor(s, id).thinking_level : "medium");
      need(["low", "medium", "high", "xhigh"].includes(thinking), invalid);
      if (id) {
        const b = botFor(s, id);
        need(generation === b.auth_generation, stale);
        const revoke =
          b.slug !== slug ||
          b.autonomy_tier !== tier ||
          b.thinking_level !== thinking ||
          (JSON.parse(b.budget_json).fanout ?? 4) !== limit ||
          !sameBinding(b, binding);
        if (revoke) {
          s.run(
            "UPDATE bots SET auto_trigger_enabled=0,auto_trigger_meta=? WHERE bot_id=?",
            JSON.stringify({
              operator: "system_revoke",
              scope: id,
              effective_at: now,
              queued_job_policy: "cancel_queued",
            }),
            id,
          );
          s.run("UPDATE bot_routines SET enabled=0,paused_reason='revoked' WHERE bot_id=?", id);
          this.routines.clearWaiting(id);
          this.stopBot(id, now);
        }
        s.run(
          "UPDATE bots SET display_name=?,slug=?,provider_id=?,model_id=?,connection_stamp=?,account_stamp=?,autonomy_tier=?,capability_json=?,auth_generation=auth_generation+?,updated_at=? WHERE bot_id=?",
          name,
          slug,
          input.provider,
          model,
          binding.connection_stamp,
          binding.account_stamp,
          tier,
          cap,
          Number(revoke),
          now,
          id,
        );
      } else {
        const allocated = s.createVault(botId, slug);
        s.run(
          `INSERT INTO bots(bot_id,slug,display_name,status,vault_dir_rel,vault_identity,provider_id,model_id,connection_stamp,account_stamp,autonomy_tier,capability_json,budget_json,created_at,updated_at)
         VALUES(?,?,?,'active',?,?,?,?,?,?,?,?,'{"turns":1}',?,?)`,
          botId,
          slug,
          name,
          allocated.name,
          allocated.identity,
          input.provider,
          model,
          binding.connection_stamp,
          binding.account_stamp,
          tier,
          cap,
          now,
          now,
        );
      }
      s.run(
        "UPDATE bots SET thinking_level=?,budget_json=json_set(budget_json,'$.fanout',?) WHERE bot_id=?",
        thinking,
        limit,
        botId,
      );
      s.event("bot", botId, id ? "updated" : "created", now);
    });
    this.routines.sync();
    return botId;
  }
  dispatch(input: Dispatch) {
    const s = this.s;
    const depth = input.depth ?? 0;
    need(Number.isInteger(depth) && depth >= 0 && depth <= 2, "任务层级超出限制。");
    need(depth === 0 && protocolUUID(input.key), invalid);
    const id = s.tx(() => this.enqueue(input));
    this.begin(id);
    return id;
  }
  proposeMemory(jobId: string, addition: string) {
    const s = this.s;
    return s.tx(() => {
      const source = jobFor(s, jobId);
      need(
        effectiveTier(s, source) !== "L0_READONLY" &&
          source.status === "completed" &&
          authorized(s, source, this.provider),
        invalid,
      );
      const id = this.enqueue({
        botId: source.bot_id,
        prompt: addition,
        key: NodeCrypto.randomUUID(),
      });
      transition(s, jobFor(s, id), "running", this.clock());
      propose(s, jobFor(s, id), this.clock());
      return id;
    });
  }
  enqueue(input: Dispatch, routineId: string | null = null, source = "desktop_chat") {
    const s = this.s;
    need(s.db.isTransaction, invalid);
    const prompt = text(input.prompt, 4096, true);

    const old = s.get<Job>("SELECT * FROM job_runs WHERE idempotency_key=?", input.key);
    if (old) {
      need(old.bot_id === input.botId && old.input_prompt === prompt, invalid);
      return old.job_id;
    }
    const b = botFor(s, input.botId);
    need(b.status === "active", invalid);
    const now = this.clock(),
      id = NodeCrypto.randomUUID();
    const { target: path, pin } = claimFolder(this, s.vault(b), id);
    s.run(
      `INSERT INTO job_runs(job_id,bot_id,routine_id,root_job_id,depth,thread_id,trigger_source,idempotency_key,status,title,input_prompt,objective_digest,workspace_mode,workspace_path,workspace_pin,auth_generation,provider_id,model_id,connection_stamp,account_stamp,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,'queued',?,?,?,'task_folder',?,?,?,?,?,?,?,?,?)`,
      id,
      b.bot_id,
      routineId,
      id,
      0,
      NodeCrypto.randomUUID(),
      source,
      input.key,
      b.display_name,
      prompt,
      hash(prompt),
      path,
      pin,
      b.auth_generation,
      b.provider_id,
      b.model_id,
      b.connection_stamp,
      b.account_stamp,
      now,
      now,
    );
    s.event("job", id, "queued", now);
    return id;
  }
  begin(id: string) {
    const s = this.s;
    const staged = s.tx(() => {
      const j = jobFor(s, id);
      if (j.status !== "queued") return;
      const now = this.clock();
      if (!authorized(s, j, this.provider)) {
        transition(s, j, "blocked", now, "binding");
        return;
      }
      transition(s, j, "running", now);
      const running = jobFor(s, id);
      requestApproval(s, running, now);
      return running;
    });
    if (staged) {
      try {
        this.prepare(staged);
      } catch {
        this.block(id);
      }
    }
  }
  stop(id: string, now: number) {
    const s = this.s;
    const j = jobFor(s, id);
    need(["queued", "running", "needs_approval", "blocked"].includes(j.status), stale);
    const active = actionsFor(s, id).find((a) => a.status === "executing");
    if (active) {
      need(settle(s, j, active, now, null, false, "interrupted"), stale);
      s.afterCommit(() => this.release(id));
      transition(s, j, "needs_verification", now, "unknown");
    } else transition(s, j, "cancelled", now);
    s.run(
      "UPDATE approval_tickets SET status='revoked',decided_at=?,decided_via='system_revoke' WHERE job_id=? AND status='pending'",
      now,
      id,
    );
    s.run(
      "UPDATE action_executions SET status='cancelled',updated_at=? WHERE job_id=? AND status='pending_exec'",
      now,
      id,
    );
  }
  override release(id: string) {
    this.gitTasks.get(id)?.abort();
    this.sandbox.stop(id);
    super.release(id);
  }
  private stopDescendants(id: string, now: number) {
    // Descend through an already-completed intermediary as well. Each stop
    // cascades to the next level while the same immediate transaction is open.
    for (const child of this.s.all<Job>(
      "SELECT job_id,status FROM job_runs WHERE parent_job_id=? AND depth=(SELECT depth+1 FROM job_runs WHERE job_id=?)",
      id,
      id,
    )) {
      if (["queued", "running", "blocked", "needs_approval"].includes(child.status))
        this.stop(child.job_id, now);
      else this.stopDescendants(child.job_id, now);
    }
  }
  cancel(id: string) {
    this.s.tx(() => this.stop(id, this.clock()));
  }
  block(id: string) {
    const s = this.s;
    s.tx(() => {
      const j = jobFor(s, id);
      if (j.status === "running" || j.status === "needs_approval" || j.status === "queued") {
        const now = this.clock();
        s.run(
          "UPDATE approval_tickets SET status='revoked',decided_at=?,decided_via='system_revoke' WHERE job_id=? AND status='pending'",
          now,
          id,
        );
        transition(s, j, "blocked", now, "checkpoint");
      }
    });
  }
  decide(input: Decision) {
    const id = decide(this.s, this.provider, input, this.clock);
    if (jobFor(this.s, id).status === "running") this.schedule(id);
    return id;
  }
  finish(j: Job) {
    const s = this.s;
    const actions = actionsFor(s, j.job_id).filter((a) => a.status !== "cancelled");
    if (
      !actions.length ||
      !actions.every((a) => a.status === "confirmed_success" || a.status === "confirmed_failed")
    )
      return;
    const failed = actions.some((a) => a.status === "confirmed_failed");
    const receipt = JSON.parse(actions.at(-1)!.receipt_json ?? "null");
    need(receipt?.id, invalid);
    const b = botFor(s, j.bot_id);
    const reply = receipt.reply ? text(receipt.reply, 32768, true) : null;
    const artifacts = [];
    if (!failed && effectiveTier(s, j) !== "L0_READONLY") {
      if (reply) {
        const digest = writeIsolated(j.workspace_path, "result.md", reply);
        need(hash(readIsolated(j.workspace_path, "result.md")) === digest, invalid);
        artifacts.push({ name: "result.md", digest });
      }
      if (!s.get("SELECT 1 FROM runlog_entries WHERE job_id=?", j.job_id)) {
        const entry =
          nowISO(j.created_at) +
          " " +
          j.trigger_source +
          " " +
          (reply
            ? "result.md"
            : actions.at(-1)?.action_kind === "memory.append"
              ? "MEMORY.md"
              : j.workspace_mode === "git_worktree"
                ? actions.at(-1)?.action_kind === "worktree.merge"
                  ? "已合并改动"
                  : "隔离检查完成"
                : "已核对");
        const digest = appendRunlog(s.vault(b), j.job_id, entry);
        s.run(
          "INSERT INTO runlog_entries VALUES(?,?,?,?,?)",
          j.job_id,
          j.bot_id,
          j.trigger_source,
          digest,
          this.clock(),
        );
      }
    }
    s.run(
      "UPDATE job_runs SET summary_md=?, artifacts_json=? WHERE job_id=?",
      reply,
      JSON.stringify(artifacts),
      j.job_id,
    );
    transition(s, j, failed ? "failed" : "completed", this.clock(), failed ? "provider" : null);
  }
  async verifyJob(
    id: string,
    action: string,
    attempt: number,
    choice: string,
    signal: AbortSignal,
  ) {
    const a = actionsFor(this.s, id).at(-1);
    need(
      a && a.action_id === action && a.attempt_count === attempt && a.status === "outcome_unknown",
      stale,
    );
    if (a.action_kind === "worktree.merge" && choice === "completed") {
      await verifyMerge(this, a, signal);
    } else this.verify(id, action, attempt, choice);
    this.schedule(id);
  }
  async drive(id: string) {
    const s = this.s;
    const job = jobFor(s, id);
    if (job.workspace_mode === "git_worktree") {
      const controller = new AbortController();
      this.gitTasks.set(id, controller);
      try {
        return await runCode(this, id, controller.signal);
      } finally {
        this.gitTasks.delete(id);
      }
    }
    const last = actionsFor(s, id).at(-1);
    if (last?.action_kind === "handoff_escalation" && job.status === "running") {
      escalate(this, job, last);
      return;
    }
    if (last?.action_kind === "memory.append") {
      if (job.status !== "running") return;
      await this.writers.write(vault(s, job), () => {
        if (this.closing || jobFor(s, id).status !== "running") return;
        if (
          last.status === "confirmed_success" ||
          applyMemory(s, this.provider, last, this.clock())
        )
          this.complete(id);
      });
      return;
    }
    for (const a of actionsFor(s, id)) {
      if (a.status === "executing" || a.status === "outcome_unknown") await this.recoverAction(a);
      if (this.closing) return;
      const j = jobFor(s, id);
      if (j.status !== "running") return;
      if (!authorized(s, j, this.provider) || !validCheckpoint(s, j)) {
        this.block(id);
        return;
      }
      if (a.status === "pending_exec") await this.execute(id);
      if (this.closing) return;
      const current = actionsFor(s, id).find((row) => row.action_id === a.action_id);
      if (current?.status === "confirmed_failed") {
        s.tx(() => transition(s, jobFor(s, id), "failed", this.clock(), "provider"));
        return;
      }
      if (current?.status !== "confirmed_success") return;
    }
    await this.finishJob(job);
  }
  async finishJob(job: Job) {
    await this.writers.write(vault(this.s, job), () => {
      if (!this.closing) this.complete(job.job_id);
    });
  }
  private complete(id: string) {
    const s = this.s;
    s.tx(() => {
      const j = jobFor(s, id);
      if (j.status !== "running") return;
      if (!authorized(s, j, this.provider) || !validCheckpoint(s, j))
        transition(s, j, "blocked", this.clock(), "checkpoint");
      else this.finish(j);
    });
  }
  schedule(id: string) {
    if (this.closing) return;
    const current = this.active.get(id);
    if (current) {
      // An operator can finish verification while a read-only lookup is pending.
      void current.then(() => {
        if (!this.closing) this.schedule(id);
      });
      return;
    }
    const task = Promise.resolve()
      .then(() => (this.closing ? undefined : this.drive(id)))
      .catch(() => {
        if (this.closing) return;
        // Keep a claimed action recoverable even if receipt persistence failed.
        try {
          const executing = actionsFor(this.s, id).find((a) => a.status === "executing");
          if (executing) this.record(executing);
          else this.block(id);
        } catch {
          // The last durable state remains authoritative on next open.
          this.release(id);
        }
      })
      .finally(() => {
        this.active.delete(id);
      });
    this.active.set(id, task);
  }
  tick() {
    let failed = false;
    try {
      this.cli?.sweep();
    } catch {
      failed = true;
    }
    const s = this.s;
    const now = this.clock();
    for (const j of s.all<Job>("SELECT * FROM job_runs WHERE status='needs_approval'")) {
      try {
        const expired = s.tx(() => {
          if (
            !s.run(
              "UPDATE approval_tickets SET status='expired',decided_at=?,decided_via='system_timeout' WHERE job_id=? AND status='pending' AND expires_at<=?",
              now,
              j.job_id,
              now,
            )
          )
            return false;
          transition(s, j, "expired", now);
          return true;
        });
        if (!expired && now - j.updated_at > 60_000) this.suspend(j.job_id);
      } catch {
        failed = true;
      }
    }
    need(!failed, badCheckpoint);
  }
  recover() {
    this.tick();
    for (const j of this.s.all<Job>(
      "SELECT * FROM job_runs WHERE status IN ('queued','running','needs_approval','needs_verification')",
    )) {
      if (j.status === "queued") this.begin(j.job_id);
      else if (j.status === "needs_approval") {
        if (!authorized(this.s, j, this.provider) || !validCheckpoint(this.s, j))
          this.block(j.job_id);
      } else this.schedule(j.job_id);
    }
  }
  trackSnapshot() {
    return this.s.tx(() => ({ ...this.s.cursor(), data: this.snapshot() }));
  }
  snapshot(): typeof BotSnapshot.Type {
    const s = this.s;
    return {
      routines: this.routines.list(),
      skills: skills(s).map(({ id, botId, title }) => ({ id, botId, title })),
      loggedThreads: s
        .all<{ id: string }>(
          "SELECT thread_id id FROM job_runs JOIN runlog_entries USING(job_id) WHERE thread_id IS NOT NULL",
        )
        .map((r) => r.id),
      handoffs: s.all<(typeof BotSnapshot.Type)["handoffs"][number]>(
        `SELECT handoff_id id,from_job_id fromJob,to_job_id toJob,from_bot_id fromBot,to_bot_id toBot,status,updated_at updatedAt
         FROM handoff_edges WHERE status IN ('dispatched','accepted') OR handoff_id IN
         (SELECT handoff_id FROM handoff_edges ORDER BY updated_at DESC,rowid DESC LIMIT 64)
         ORDER BY updated_at DESC,rowid DESC`,
      ),
      bots: s
        .all<
          Omit<(typeof BotSnapshot.Type)["bots"][number], "ui_synth_json"> & {
            ui_synth_json: string;
          }
        >(
          "SELECT bot_id id,display_name name,slug,status,thinking_level,ui_synth_json,model_id model,provider_id provider,auth_generation generation,autonomy_tier tier,auto_trigger_enabled armed,coalesce(json_extract(budget_json,'$.fanout'),4) fanout FROM bots ORDER BY created_at,rowid",
        )
        .map((b) => ({ ...b, ui_synth_json: appearance(b.ui_synth_json) }))
        .sort((a, b) => a.ui_synth_json.track_order - b.ui_synth_json.track_order),
      jobs: s.all<
        (typeof BotSnapshot.Type)["jobs"][number]
      >(`SELECT j.job_id id,j.bot_id botId,j.depth,j.workspace_mode workspaceMode,COALESCE(json_extract(j.scope_json,'$.effective'),(SELECT autonomy_tier FROM bots WHERE bot_id=j.bot_id)) effective,j.thread_id threadId,EXISTS(SELECT 1 FROM runlog_entries l WHERE l.job_id=j.job_id) skip_seven_day_archive,j.created_at createdAt,j.updated_at updatedAt,j.routine_id routineId,
     CASE WHEN json_extract(j.artifacts_json,'$[0].name')='result.md' THEN 'result.md'
        WHEN j.status='completed' AND a.action_kind='worktree.merge' THEN '已合并改动'
        WHEN j.status='completed' AND a.action_kind='memory.append' THEN 'MEMORY.md' ELSE NULL END artifact,
     j.trigger_source source,j.input_prompt prompt,j.title name,j.model_id model,j.status,j.summary_md reply,j.error_code issue,
     a.action_id actionId,a.attempt_count attempt,a.status execution,CASE WHEN a.receipt_json IS NULL THEN NULL WHEN json_extract(a.receipt_json,'$.via')='desktop' THEN 'manual' ELSE 'provider' END receipt
     FROM job_runs j LEFT JOIN action_executions a ON a.rowid=(SELECT rowid FROM action_executions WHERE job_id=j.job_id ORDER BY created_at DESC,rowid DESC LIMIT 1)
     WHERE j.status IN ('running','queued','needs_approval','needs_verification','blocked')
     OR j.job_id IN (SELECT job_id FROM job_runs ORDER BY updated_at DESC LIMIT 32)
     ORDER BY j.updated_at DESC,j.rowid DESC`),
      tickets: s.all<(typeof BotSnapshot.Type)["tickets"][number]>(
        `SELECT t.ticket_id id,t.job_id jobId,t.decision_token token,t.title,t.rationale,t.a2ui_card_json card,t.expires_at expires,t.action_kind kind,coalesce(json_extract(t.preview_json,'$.diff'),j.input_prompt) prompt,j.model_id model,j.title name
     FROM approval_tickets t JOIN job_runs j ON j.job_id=t.job_id JOIN bots b ON b.bot_id=t.bot_id
     WHERE t.status='pending' AND t.expires_at>? AND t.auth_generation=b.auth_generation AND j.status='needs_approval' ORDER BY t.created_at`,
        this.clock(),
      ),
    };
  }
  close() {
    if (!this.s.db.isOpen) return;
    this.closing = true;
    for (const id of this.workers.keys()) this.release(id);
    this.routines.close();
    for (const controller of this.gitTasks.values()) controller.abort();
    this.cleanup.close();
    this.sandbox.close();
    this.cli?.close();
    try {
      this.s.checkpoint();
    } finally {
      this.s.db.close();
    }
  }
}
