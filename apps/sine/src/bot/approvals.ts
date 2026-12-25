import { NodeCrypto } from "./platform.ts";
import { saveCheckpoint, validCheckpoint } from "./checkpoint.ts";
import { authorized, jobFor, transition, type Job, type Provider } from "./domain.ts";
import { hash, invalid, need, stale, text } from "./guards.ts";
import type { BotStore } from "./store.ts";

type Ticket = {
  preview_json: string;
  action_kind: string;
  base_file_sha256: string | null;
  job_id: string;
  ticket_id: string;
  decision_token: string;
  payload_json: string;
  payload_sha256: string;
  auth_generation: number;
};
export type Decision = { ticketId: string; token: string; decision: "approve" | "reject" };
export type LocalAction = {
  kind: "handoff_escalation" | "worktree.merge" | "sandbox.run";
  preview: string;
};
const titles = {
  handoff_escalation: "允许本次委派增加权限？",
  "worktree.merge": "将以下改动合并到原分支？",
  "sandbox.run": "允许在强隔离环境中运行一次检查？",
};
export function requestApproval(
  s: BotStore,
  j: Job,
  now: number,
  change?: { base: string; target: string; diff: string; conflict: boolean },
  op?: LocalAction,
) {
  const id = NodeCrypto.randomUUID();
  const payload = JSON.stringify({
    ...(op
      ? { kind: op.kind, scope: hash(j.scope_json), preview: hash(text(op.preview, 65536, true)) }
      : {}),
    ...(change ? { base: change.base, target: change.target } : {}),
    session: j.thread_id,
    model: j.model_id,
    objective: j.objective_digest,
  });
  const title = op
    ? titles[op.kind]
    : change
      ? change.conflict
        ? "记忆已变化，重新确认追加内容？"
        : "追加到本机记忆？"
      : "将本次任务发送至指定模型？";
  const options = ["批准一次", "拒绝"];
  const card = {
    version: "1.0",
    createSurface: {
      surfaceId: "approval",
      catalogId: "sine.cards.v1",
      components: [{ id: "root", component: "Choice", title, items: options }],
    },
  };
  s.run(
    `INSERT INTO approval_tickets(ticket_id,job_id,bot_id,risk_level,action_kind,title,rationale,payload_json,payload_sha256,base_file_sha256,preview_json,a2ui_card_json,options_json,status,decision_token,auth_generation,expires_at,created_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?,?,?)`,
    id,
    j.job_id,
    j.bot_id,
    op || change ? "L2" : "L3",
    op ? op.kind : change ? "memory.append" : "provider.send",
    title,
    op
      ? op.kind === "sandbox.run"
        ? "当前不能静默执行。批准后仍须通过系统隔离检查。"
        : "仅批准下方操作。本次授权不会改变助手的默认权限。"
      : change
        ? "只在本机写入。加号表示新增行。"
        : "仅发送下方文字，可能消耗模型额度。",
    payload,
    hash(payload),
    change?.base ?? null,
    JSON.stringify(
      op ? { diff: op.preview } : change ? { diff: change.diff } : { model: j.model_id },
    ),
    JSON.stringify(card),
    JSON.stringify(options),
    NodeCrypto.randomUUID(),
    j.auth_generation,
    now + 15 * 60_000,
    now,
  );
  saveCheckpoint(s, j);
  transition(s, j, "needs_approval", now);
  s.event("ticket", id, "pending", now);
}
export function decide(s: BotStore, provider: Provider, input: Decision, clock: () => number) {
  return s.tx(() => {
    const now = clock();
    need(input.decision === "approve" || input.decision === "reject", invalid);
    const approved = input.decision === "approve";
    const status = approved ? "approved" : "rejected";
    const result = s.db
      .prepare(`UPDATE approval_tickets SET status=:status,decided_at=:now_ms,
       decided_option_id=:decision,decided_via='desktop'
       WHERE ticket_id=:id AND status='pending' AND decision_token=:token
       AND auth_generation=(SELECT auth_generation FROM bots WHERE bot_id=approval_tickets.bot_id AND status='active')
       AND expires_at > :now_ms
       AND EXISTS (SELECT 1 FROM job_runs j WHERE j.job_id=approval_tickets.job_id AND j.bot_id=approval_tickets.bot_id
         AND j.auth_generation=approval_tickets.auth_generation AND j.status='needs_approval')`)
      .run({
        status,
        decision: input.decision,
        now_ms: now,
        id: input.ticketId,
        token: input.token,
      });
    need(result.changes === 1, stale);
    const t = s.get<Ticket>("SELECT * FROM approval_tickets WHERE ticket_id=?", input.ticketId);
    need(t, stale);
    const j = jobFor(s, t.job_id);
    if (!approved) {
      s.event("ticket", t.ticket_id, status, now);
      transition(s, j, "failed", now, "rejected");
      return j.job_id;
    }
    if (!authorized(s, j, provider) || !validCheckpoint(s, j)) {
      s.run(
        "UPDATE approval_tickets SET status='revoked',decided_via='system_revoke',decided_option_id=NULL WHERE ticket_id=?",
        t.ticket_id,
      );
      s.event("ticket", t.ticket_id, "revoked", now);
      transition(s, j, "blocked", now, "checkpoint");
      return j.job_id;
    }
    const memory = t.action_kind === "memory.append";
    const local = Object.hasOwn(titles, t.action_kind);
    need(memory ? t.base_file_sha256 : local || t.action_kind === "provider.send", invalid);
    need(
      t.payload_sha256 === hash(t.payload_json) &&
        t.payload_json ===
          JSON.stringify({
            ...(local
              ? {
                  kind: t.action_kind,
                  scope: hash(j.scope_json),
                  preview: hash(JSON.parse(t.preview_json).diff),
                }
              : {}),
            ...(memory
              ? { base: t.base_file_sha256, target: JSON.parse(t.payload_json).target }
              : {}),
            session: j.thread_id,
            model: j.model_id,
            objective: j.objective_digest,
          }),
      invalid,
    );
    const id = NodeCrypto.randomUUID();
    s.event("ticket", t.ticket_id, status, now);
    s.run(
      `INSERT INTO action_executions(action_id,job_id,ticket_id,bot_id,action_kind,target_summary,payload_json,payload_sha256,external_idem_key,auth_generation,status,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,'pending_exec',?,?)`,
      id,
      j.job_id,
      t.ticket_id,
      j.bot_id,
      t.action_kind,
      local ? t.action_kind : memory ? "MEMORY.md" : j.model_id,
      t.payload_json,
      t.payload_sha256,
      NodeCrypto.randomUUID(),
      j.auth_generation,
      now,
      now,
    );
    transition(s, j, "running", now);
    s.event("action", id, "pending_exec", now);
    saveCheckpoint(s, j);
    return j.job_id;
  });
}
