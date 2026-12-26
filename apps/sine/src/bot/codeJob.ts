import { NodeCrypto } from "./platform.ts";
import { requestApproval } from "./approvals.ts";
import { saveCheckpoint, validCheckpoint } from "./checkpoint.ts";
import {
  actionsFor,
  botFor,
  authorized,
  jobFor,
  tier,
  transition,
  type Action,
  type Job,
} from "./domain.ts";
import { hash, protocolUUID, invalid, need, stale } from "./guards.ts";
import type { BotEngine } from "./orchestrator.ts";
import type { Check } from "./sandbox.ts";
import { Worktree, validateTarget, type Base, type Change } from "./worktree.ts";

type CodeScope = { repo: string; check: Check; base?: Base; prepared?: boolean; change?: Change };
type Input = { botId: string; key: string; repo: string; check: Check };
const labels = { test: "运行测试 test.mjs", build: "构建 build.mjs", lint: "静态检查 index.js" };
export function dispatchCode(e: BotEngine, input: Input) {
  need(e.projects && Object.hasOwn(labels, input.check) && protocolUUID(input.key), invalid);
  need(botFor(e.s, input.botId).autonomy_tier !== "L0_READONLY", invalid);
  validateTarget(input.repo);
  const { s, clock } = e;
  const id = s.tx(() => {
    const previous = s.get<Job>("SELECT * FROM job_runs WHERE idempotency_key=?", input.key);
    if (previous) {
      const p = JSON.parse(previous.scope_json);
      need(
        previous.bot_id === input.botId && p.repo === input.repo && p.check === input.check,
        invalid,
      );
      return previous.job_id;
    }
    const id = e.enqueue({ botId: input.botId, key: input.key, prompt: labels[input.check] });
    const scope: CodeScope = { repo: input.repo, check: input.check };
    s.run(
      "UPDATE job_runs SET workspace_mode='git_worktree',git_branch=?,scope_json=? WHERE job_id=?",
      "sine/" + id,
      JSON.stringify(scope),
      id,
    );
    const job = jobFor(s, id);
    need(tier(s, job) !== "L0_READONLY" && authorized(s, job, e.provider), invalid);
    transition(s, job, "running", clock());
    saveCheckpoint(s, job);
    return id;
  });
  if (!e.active.has(id) && jobFor(s, id).status === "running") e.schedule(id);
  return id;
}
function current(e: BotEngine, id: string) {
  need(!e.closing, stale);
  const j = jobFor(e.s, id);
  need(
    tier(e.s, j) !== "L0_READONLY" &&
      j.status === "running" &&
      authorized(e.s, j, e.provider) &&
      validCheckpoint(e.s, j),
    stale,
  );
  return j;
}
function claim(e: BotEngine, id: string, kind: "sandbox.run" | "worktree.merge", action?: Action) {
  const { s, clock } = e;
  return s.tx(() => {
    const j = current(e, id);
    const now = clock();
    const key = action?.action_id ?? NodeCrypto.randomUUID();
    if (action) {
      need(
        action.status === "pending_exec" &&
          action.action_kind === kind &&
          action.payload_sha256 === hash(action.payload_json) &&
          JSON.parse(action.payload_json).scope === hash(j.scope_json),
        stale,
      );
      need(
        s.run(
          `UPDATE action_executions SET status='executing',attempt_count=1,updated_at=? WHERE action_id=? AND status='pending_exec'
        AND EXISTS (SELECT 1 FROM approval_tickets WHERE ticket_id=? AND status='approved' AND action_kind=? AND payload_sha256=?)`,
          now,
          key,
          action.ticket_id,
          kind,
          action.payload_sha256,
        ) === 1,
        stale,
      );
    } else {
      need(tier(s, j) === "L1B_SANDBOX_EXEC" && kind === "sandbox.run", invalid);
      const payload = JSON.stringify({ scope: hash(j.scope_json) });
      s.run(
        `INSERT INTO action_executions(action_id,job_id,bot_id,action_kind,target_summary,payload_json,payload_sha256,external_idem_key,auth_generation,status,attempt_count,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,'executing',1,?,?)`,
        key,
        id,
        j.bot_id,
        kind,
        j.input_prompt,
        payload,
        hash(payload),
        NodeCrypto.randomUUID(),
        j.auth_generation,
        now,
        now,
      );
    }
    saveCheckpoint(s, j);
    s.event("action", key, "executing", now);
    return key;
  });
}
function receipt(e: BotEngine, j: Job, key: string, ok: boolean) {
  const status = ok ? "confirmed_success" : "confirmed_failed";
  need(
    e.s.run(
      "UPDATE action_executions SET status=?,receipt_json=?,updated_at=? WHERE action_id=? AND status='executing'",
      status,
      JSON.stringify({ via: "desktop", id: key }),
      e.clock(),
      key,
    ) === 1,
    stale,
  );
  saveCheckpoint(e.s, j);
  e.s.event("action", key, status, e.clock());
}
export async function runCode(e: BotEngine, id: string, signal: AbortSignal) {
  const { s, clock, projects, sandbox } = e;
  need(projects, invalid);
  let j = jobFor(s, id);
  const a = actionsFor(s, id).at(-1);
  if (a?.status === "executing") {
    e.record(a);
    return;
  }
  if (j.status !== "running") return;
  j = current(e, id);
  const scope: CodeScope = JSON.parse(j.scope_json);
  const cwd = j.workspace_path;
  const workspace = new Worktree(cwd, id, signal);
  if (a?.action_kind === "worktree.merge") {
    need(scope.change, invalid);
    if (a.status !== "confirmed_success") {
      const key = claim(e, id, "worktree.merge", a);
      await workspace.merge(scope.change);
      s.tx(() => receipt(e, current(e, id), key, true));
    }
    s.tx(() => transition(s, current(e, id), "completed", clock()));
    return;
  }
  const persist = () =>
    s.tx(() => {
      current(e, id);
      s.run("UPDATE job_runs SET scope_json=? WHERE job_id=?", JSON.stringify(scope), id);
      saveCheckpoint(s, jobFor(s, id));
    });
  if (!scope.base) {
    scope.base = await workspace.plan(projects, scope.repo);
    scope.prepared = false;
    persist();
  }
  if (scope.prepared === false) {
    await workspace.checkout(projects, scope.base);
    scope.prepared = true;
    persist();
  }
  if (a?.status !== "confirmed_success") {
    if (!a) await workspace.pristine(scope.base);
    const ready = (a || tier(s, j) === "L1B_SANDBOX_EXEC") && (await sandbox.available(cwd, id));
    if (e.closing) return;
    if (!ready) {
      if (a) {
        e.block(id);
        return;
      }
      s.tx(() =>
        requestApproval(s, current(e, id), clock(), undefined, {
          kind: "sandbox.run",
          preview: scope.base!.branch + " · " + labels[scope.check],
        }),
      );
      return;
    }
    const key = claim(e, id, "sandbox.run", a);
    const ok = await sandbox.run(cwd, id, scope.check);
    if (e.closing || jobFor(s, id).status !== "running") return;
    s.tx(() => {
      const job = current(e, id);
      receipt(e, job, key, ok);
      if (!ok) transition(s, job, "failed", clock(), "check");
    });
    if (!ok) return;
  }
  const result = await workspace.review(projects, scope.base);
  if (e.closing) return;
  s.tx(() => {
    const job = current(e, id);
    if (!result) {
      transition(s, job, "completed", clock());
      return;
    }
    s.run(
      "UPDATE job_runs SET scope_json=? WHERE job_id=?",
      JSON.stringify({ ...scope, change: result.change }),
      id,
    );
    requestApproval(s, jobFor(s, id), clock(), undefined, {
      kind: "worktree.merge",
      preview: result.preview,
    });
  });
}
