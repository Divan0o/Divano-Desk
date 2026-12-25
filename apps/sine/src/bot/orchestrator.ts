import { NodeCrypto, NodePath } from "./platform.ts";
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
  transition,
  type Job,
  type Provider,
} from "./domain.ts";
import { Executions } from "./executions.ts";
import { appendRunlog, readIsolated, writeIsolated } from "./files.ts";
import { directory, hash, invalid, need, stale, text, unavailable } from "./guards.ts";
import { BotStore } from "./store.ts";

export type Settings = {
  name: string;
  slug: string;
  provider: string;
  model: string;
  files: boolean;
};
export type Dispatch = { botId: string; prompt: string; key: string; depth?: number };
const nowISO = (t: number) => DateTime.formatIso(DateTime.makeUnsafe(t));
export class BotEngine extends Executions {
  constructor(home: string, provider: Provider, clock = Date.now) {
    super(new BotStore(home, clock), provider, clock);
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
    const tier = input.files ? "L1A_FILE_IO" : "L0_READONLY";
    const cap = JSON.stringify({ fileIO: input.files });
    const botId = id ?? NodeCrypto.randomUUID();
    const release: string[] = [];
    s.tx(() => {
      const now = this.clock();
      if (id) {
        const b = botFor(s, id);
        need(generation === b.auth_generation, stale);
        const revoke =
          b.vault_dir_rel !== slug || b.autonomy_tier !== tier || !sameBinding(b, binding);
        if (revoke) {
          for (const { job_id } of s.all<Job>(
            "SELECT job_id FROM job_runs WHERE bot_id=? AND status IN ('queued','running','blocked','needs_approval')",
            id,
          )) {
            this.stop(job_id, now);
            release.push(job_id);
          }
        }
        s.run(
          "UPDATE bots SET display_name=?,slug=?,vault_dir_rel=?,provider_id=?,model_id=?,connection_stamp=?,account_stamp=?,autonomy_tier=?,capability_json=?,auth_generation=auth_generation+?,updated_at=? WHERE bot_id=?",
          name,
          slug,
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
        s.run(
          `INSERT INTO bots(bot_id,slug,display_name,status,vault_dir_rel,provider_id,model_id,connection_stamp,account_stamp,autonomy_tier,capability_json,budget_json,created_at,updated_at)
         VALUES(?,?,?,'active',?,?,?,?,?,?,?,'{"turns":1}',?,?)`,
          botId,
          slug,
          name,
          slug,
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
      s.event("bot", botId, id ? "updated" : "created", now);
    });
    for (const job of release) this.release(job);
    return botId;
  }
  dispatch(input: Dispatch) {
    const s = this.s;
    const depth = input.depth ?? 0;
    need(Number.isInteger(depth) && depth >= 0 && depth <= 2, "任务层级超出限制。");
    need(depth === 0 && /^[a-f0-9-]{36}$/iu.test(input.key), invalid);
    const prompt = text(input.prompt, 4096, true);
    const jobId = s.tx(() => {
      const old = s.get<Job>("SELECT * FROM job_runs WHERE idempotency_key=?", input.key);
      if (old) {
        need(old.bot_id === input.botId && old.input_prompt === prompt, invalid);
        return old.job_id;
      }
      const b = botFor(s, input.botId);
      need(b.status === "active", invalid);
      const now = this.clock(),
        id = NodeCrypto.randomUUID();
      const path = directory(s.root, b.vault_dir_rel, id);
      s.run(
        `INSERT INTO job_runs(job_id,bot_id,routine_id,root_job_id,depth,thread_id,trigger_source,idempotency_key,status,title,input_prompt,objective_digest,workspace_mode,workspace_path,auth_generation,provider_id,model_id,connection_stamp,account_stamp,created_at,updated_at)
       VALUES(?,?,NULL,?,?,?,'desktop_chat',?,'queued',?,?,?,'task_folder',?,?,?,?,?,?,?,?)`,
        id,
        b.bot_id,
        id,
        depth,
        NodeCrypto.randomUUID(),
        input.key,
        b.display_name,
        prompt,
        hash(prompt),
        path,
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
    });
    this.begin(jobId);
    return jobId;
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
      s.run(
        "UPDATE action_executions SET status='outcome_unknown',unknown_reason='interrupted',updated_at=? WHERE action_id=?",
        now,
        active.action_id,
      );
      s.event("action", active.action_id, "outcome_unknown", now);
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
  cancel(id: string) {
    this.s.tx(() => this.stop(id, this.clock()));
    this.release(id);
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
    this.release(id);
  }
  decide(input: Decision) {
    const id = decide(this.s, this.provider, input, this.clock);
    if (jobFor(this.s, id).status === "running") this.schedule(id);
    else this.release(id);
    return id;
  }
  finish(j: Job) {
    const s = this.s;
    const actions = actionsFor(s, j.job_id);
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
    if (!failed && b.autonomy_tier === "L1A_FILE_IO") {
      if (reply) {
        const digest = writeIsolated(j.workspace_path, "result.md", reply);
        need(hash(readIsolated(j.workspace_path, "result.md")) === digest, invalid);
        artifacts.push({ name: "result.md", digest });
      }
      if (!s.get("SELECT 1 FROM runlog_entries WHERE job_id=?", j.job_id)) {
        const entry = nowISO(j.created_at) + " desktop_chat " + (reply ? "result.md" : "已核对");
        const digest = appendRunlog(NodePath.join(s.root, b.vault_dir_rel), j.job_id, entry);
        s.run(
          "INSERT INTO runlog_entries VALUES(?,?,'desktop_chat',?,?)",
          j.job_id,
          j.bot_id,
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
  async drive(id: string) {
    const s = this.s;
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
    const s = this.s;
    const now = this.clock();
    for (const j of s.all<Job>("SELECT * FROM job_runs WHERE status='needs_approval'")) {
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
      if (expired) this.release(j.job_id);
      else if (now - j.updated_at > 60_000) this.suspend(j.job_id);
    }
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
  snapshot(): typeof BotSnapshot.Type {
    const s = this.s;
    return {
      bots: s.all<(typeof BotSnapshot.Type)["bots"][number]>(
        "SELECT bot_id id,display_name name,slug,model_id model,provider_id provider,auth_generation generation,autonomy_tier tier FROM bots ORDER BY updated_at DESC",
      ),
      jobs: s.all<
        (typeof BotSnapshot.Type)["jobs"][number]
      >(`SELECT j.job_id id,j.input_prompt prompt,j.title name,j.model_id model,j.status,j.summary_md reply,j.error_code issue,
     a.action_id actionId,a.attempt_count attempt,a.status execution,CASE WHEN a.receipt_json IS NULL THEN NULL WHEN json_extract(a.receipt_json,'$.via')='desktop' THEN 'manual' ELSE 'provider' END receipt
     FROM job_runs j LEFT JOIN action_executions a ON a.rowid=(SELECT rowid FROM action_executions WHERE job_id=j.job_id ORDER BY created_at DESC,rowid DESC LIMIT 1)
     WHERE j.status IN ('running','queued','needs_approval','needs_verification','blocked')
     OR j.job_id IN (SELECT job_id FROM job_runs ORDER BY updated_at DESC LIMIT 32)
     ORDER BY j.updated_at DESC`),
      tickets: s.all<(typeof BotSnapshot.Type)["tickets"][number]>(
        `SELECT t.ticket_id id,t.job_id jobId,t.decision_token token,t.title,t.rationale,t.a2ui_card_json card,t.expires_at expires,j.input_prompt prompt,j.model_id model,j.title name
     FROM approval_tickets t JOIN job_runs j ON j.job_id=t.job_id JOIN bots b ON b.bot_id=t.bot_id
     WHERE t.status='pending' AND t.expires_at>? AND t.auth_generation=b.auth_generation AND j.status='needs_approval' ORDER BY t.created_at`,
        this.clock(),
      ),
    };
  }
  close() {
    this.closing = true;
    for (const id of this.workers.keys()) this.release(id);
    this.s.db.close();
  }
}
