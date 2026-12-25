import * as Cron from "effect/Cron";
import { NodeCrypto } from "./platform.ts";
import { botFor, type Bot } from "./domain.ts";
import { directory, invalid, need, stale, text } from "./guards.ts";
import type { BotEngine } from "./orchestrator.ts";
import { schedule, slots } from "./slots.ts";
import { skillPrompt } from "./skills.ts";
import { StableFiles } from "./watcher.ts";

type Policy = "skip" | "coalesce" | "run_once";
type Arm = {
  botId: string;
  generation: number;
  enabled: boolean;
  queued_job_policy: "drain" | "cancel_queued";
};
type Plan = {
  botId: string;
  generation: number;
  id?: string | undefined;
  name: string;
  enabled: boolean;
  trigger_type: "cron" | "fsevents";
  expression: string;
  timezone: string;
  missed_run_policy: Policy;
  prompt: string;
  skillId?: string | undefined;
};
type Rule = Plan & { id: string; skillId: string; next: number | null };
const select = `SELECT routine_id id,bot_id botId,name,enabled,auth_generation generation,trigger_type,
 json_extract(trigger_config_json,'$.expression') expression,json_extract(trigger_config_json,'$.timezone') timezone,
 missed_run_policy,prompt_template prompt,coalesce(skill_id,'') skillId,next_fire_at AS "next" FROM bot_routines`;
function next(p: Plan, now: number) {
  if (p.trigger_type === "fsevents") return null;
  const t = Cron.next(schedule(p.expression, p.timezone), now).getTime();
  need(Number.isSafeInteger(t) && t > now, invalid);
  return t;
}
export class Routines {
  private engine: BotEngine;
  private watchers = new Map<string, StableFiles>();
  constructor(engine: BotEngine) {
    this.engine = engine;
  }
  list() {
    return this.engine.s
      .all<Omit<Rule, "enabled"> & { enabled: number }>(select + " ORDER BY created_at")
      .map((r) => ({ ...r, enabled: !!r.enabled }));
  }
  private rule(id: string) {
    const r = this.list().find((r) => r.id === id);
    need(r, invalid);
    return r;
  }
  resetSlots(botId: string, now: number) {
    for (const r of this.list())
      if (r.botId === botId && r.enabled)
        this.engine.s.run(
          "UPDATE bot_routines SET next_fire_at=? WHERE routine_id=?",
          next(r, now),
          r.id,
        );
  }
  arm(input: Arm) {
    const { s, clock } = this.engine;
    const { botId, enabled, queued_job_policy } = input;
    need(["cancel_queued", "drain"].includes(queued_job_policy), invalid);
    s.tx(() => {
      const b = botFor(s, botId);
      need(b.status === "active" && input.generation === b.auth_generation, stale);
      const now = clock();
      const meta = { operator: "desktop", scope: botId, effective_at: now, queued_job_policy };
      s.run(
        "UPDATE bots SET auto_trigger_enabled=?,auto_trigger_meta=?,updated_at=? WHERE bot_id=?",
        Number(enabled),
        JSON.stringify(meta),
        now,
        botId,
      );
      if (!enabled && queued_job_policy === "cancel_queued") {
        for (const j of s.all<{ job_id: string }>(
          "SELECT job_id FROM job_runs WHERE bot_id=? AND routine_id IS NOT NULL AND status='queued'",
          botId,
        ))
          this.engine.stop(j.job_id, now);
      }
      if (enabled && !b.auto_trigger_enabled) this.resetSlots(botId, now);
      s.event("bot", botId, enabled ? "armed" : "disarmed", now);
    });
    this.sync();
  }
  upsert(p: Plan) {
    const { s, clock } = this.engine;
    const id = p.id ?? NodeCrypto.randomUUID();
    s.tx(() => {
      const b = botFor(s, p.botId);
      need(b.status === "active" && b.auth_generation === p.generation, stale);
      if (p.id !== undefined) need(this.rule(id).botId === b.bot_id, invalid);
      const files = p.trigger_type === "fsevents";
      need(files || p.trigger_type === "cron", invalid);
      if (files) {
        need(b.autonomy_tier !== "L0_READONLY", invalid);
        directory(s.root, b.vault_dir_rel, "inbox");
      }
      const now = clock(),
        due = next(p, now);
      const config = JSON.stringify(
        files
          ? { expression: "", timezone: "", directory: "inbox" }
          : { expression: p.expression, timezone: p.timezone },
      );
      if (p.skillId) skillPrompt(s, b, p.skillId, files);
      const prompt = p.skillId && !p.prompt ? "" : text(p.prompt, 3600, true);
      s.run(
        `INSERT INTO bot_routines(routine_id,bot_id,skill_id,name,enabled,trigger_type,trigger_config_json,missed_run_policy,prompt_template,next_fire_at,auth_generation,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(routine_id) DO UPDATE SET
        skill_id=excluded.skill_id,name=excluded.name,enabled=excluded.enabled,trigger_type=excluded.trigger_type,
        trigger_config_json=excluded.trigger_config_json,missed_run_policy=excluded.missed_run_policy,prompt_template=excluded.prompt_template,
        next_fire_at=excluded.next_fire_at,auth_generation=excluded.auth_generation,updated_at=excluded.updated_at,paused_reason=NULL`,
        id,
        p.botId,
        p.skillId || null,
        text(p.name, 64),
        Number(p.enabled),
        p.trigger_type,
        config,
        p.missed_run_policy,
        prompt,
        due,
        b.auth_generation,
        now,
        now,
      );
      s.event("routine", id, "updated", now);
    });
    this.drop(id);
    this.sync();
    return id;
  }
  setEnabled(id: string, enabled: boolean) {
    const r = this.rule(id);
    if (enabled) return this.upsert({ ...r, enabled });
    const { s, clock } = this.engine;
    s.tx(() => {
      s.run("UPDATE bot_routines SET enabled=0,updated_at=? WHERE routine_id=?", clock(), id);
      s.event("routine", id, "disabled", clock());
    });
    this.drop(id);
    return id;
  }
  private allowed(b: Bot, r: Rule) {
    return (
      b.status === "active" &&
      b.auto_trigger_enabled === 1 &&
      r.enabled &&
      b.auth_generation === r.generation
    );
  }
  private enqueue(r: Rule, slot: string, body?: string) {
    const { s, clock } = this.engine;
    const b = botFor(s, r.botId);
    need(this.allowed(b, r), invalid);
    const key = r.id + ":" + slot;
    const prior = s.get<{ job_id: string }>(
      "SELECT job_id FROM job_runs WHERE idempotency_key=?",
      key,
    );
    if (prior) return prior.job_id;
    if (
      s.get(
        "SELECT 1 FROM job_runs WHERE routine_id=? AND status IN ('queued','running','needs_approval','needs_verification','blocked')",
        r.id,
      )
    )
      return;
    const prompt = [
      r.prompt,
      r.skillId ? skillPrompt(s, b, r.skillId, r.trigger_type === "fsevents") : "",
      body,
    ]
      .filter(Boolean)
      .join("\n");
    const id = this.engine.enqueue(
      { botId: r.botId, prompt, key },
      r.id,
      slot.startsWith("manual:") ? "desktop_chat" : body ? "routine_fsevents" : "routine_cron",
    );
    s.run("UPDATE bot_routines SET last_fired_at=? WHERE routine_id=?", clock(), r.id);
    s.event("routine", r.id, "fired", clock());
    return id;
  }
  triggerNow(id: string, key: string) {
    need(/^[a-f0-9-]{36}$/iu.test(key), invalid);
    const job = this.engine.s.tx(() => this.enqueue(this.rule(id), "manual:" + key));
    need(job, invalid);
    this.engine.begin(job);
    return job;
  }
  private drop(id: string) {
    this.watchers.get(id)?.close();
    this.watchers.delete(id);
  }
  close() {
    for (const id of this.watchers.keys()) this.drop(id);
  }
  sync() {
    const { s, clock } = this.engine;
    for (const r of this.list()) {
      const b = botFor(s, r.botId);
      if (
        !this.allowed(b, r) ||
        r.trigger_type !== "fsevents" ||
        b.autonomy_tier === "L0_READONLY"
      ) {
        this.drop(r.id);
        continue;
      }
      if (this.watchers.has(r.id)) continue;
      try {
        const w = new StableFiles(directory(s.root, b.vault_dir_rel, "inbox"), clock);
        w.start(() => this.drop(r.id));
        this.watchers.set(r.id, w);
      } catch {
        this.pause(r.id);
      }
    }
  }
  private pause(id: string) {
    const { s, clock } = this.engine;
    this.drop(id);
    s.tx(() => {
      s.run("UPDATE bot_routines SET enabled=0,paused_reason='invalid' WHERE routine_id=?", id);
      s.event("routine", id, "paused", clock());
    });
  }
  collect() {
    const { s, clock } = this.engine;
    this.sync();
    for (const [id, w] of this.watchers)
      w.poll((digest, body) => {
        s.tx(() => this.enqueue(this.rule(id), "file:" + digest, body));
      });
    const now = clock();
    for (const item of this.list()) {
      if (!item.enabled || item.next === null || item.next > now) continue;
      try {
        s.tx(() => {
          const r = this.rule(item.id);
          if (!this.allowed(botFor(s, r.botId), r) || r.next === null) return;
          const slot = slots(schedule(r.expression, r.timezone), r.next, now, r.missed_run_policy);
          s.run("UPDATE bot_routines SET next_fire_at=? WHERE routine_id=?", slot.next, r.id);
          s.event("routine", r.id, "advanced", now);
          if (slot.fire !== null) this.enqueue(r, "cron:" + slot.fire);
        });
      } catch {
        this.pause(item.id);
      }
    }
    return s.all<{ job_id: string }>(
      "SELECT job_id FROM job_runs WHERE routine_id IS NOT NULL AND status='queued' ORDER BY rowid",
    );
  }
}
