import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeWorkerThreads from "node:worker_threads";
import { StableFiles } from "../apps/sine/src/bot/watcher.ts";
import { extract, saveSkill } from "../apps/sine/src/bot/skills.ts";
import { agentPlist, validatePlist, resident } from "./macos/native/resident.mjs";
import { openBots, handleBot } from "./macos/native/bots.mjs";
import { eligible } from "./macos/native/archive.mjs";
import { BotEngine } from "../apps/sine/src/bot/orchestrator.ts";
import { decide } from "../apps/sine/src/bot/approvals.ts";
import { actionsFor, jobFor } from "../apps/sine/src/bot/domain.ts";
import { appendRunlog, readIsolated, writeIsolated } from "../apps/sine/src/bot/files.ts";
import { safeIssue } from "./macos/native/store.mjs";

const settings = { name: "示例", slug: "demo", model: "test", provider: "codex", files: true };
const receipt = { id: "offline", outcome: "success", reply: "已完成" };
function fixture(t) {
  const home = NodeFS.mkdtempSync(NodePath.join(NodeFS.realpathSync(NodeOS.tmpdir()), "sine-bot-"));
  const f = {
    home,
    now: 1700000000000,
    sent: [],
    released: 0,
    prepared: 0,
    binding: { provider_id: "codex", model_id: "test", account_stamp: "A", connection_stamp: "C" },
    receipt,
  };
  const provider = {
    binding: () => f.binding,
    prepare: () => {
      f.prepared++;
      return {
        release: () => f.released++,
        send: async (a) => {
          f.sent.push(a.external_idem_key);
          return f.receipt;
        },
      };
    },
  };
  const open = () => new BotEngine(home, provider, () => f.now);
  let e = open();
  t.after(() => {
    e.close();
    NodeFS.rmSync(home, { recursive: true, force: true });
  });
  const botId = e.configure(settings);
  const input = { botId, prompt: "离线测试", key: NodeCrypto.randomUUID() };
  return Object.assign(f, {
    botId,
    input,
    provider,
    engine: () => e,
    run: () => e.dispatch(input),
    ticket: () => e.snapshot().tickets[0],
    approval: () => {
      const t = f.ticket();
      return { ticketId: t.id, token: t.token, decision: "approve" };
    },
    approve: () => decide(e.s, provider, f.approval(), e.clock),
    restart: async () => {
      e.close();
      e = open();
      e.recover();
      await Promise.all(e.active.values());
    },
    job: (id) => jobFor(e.s, id),
    action: (id) => actionsFor(e.s, id)[0],
  });
}

NodeTest.test(
  "empty v1 initializes all dependencies and directly dispatches a manual job",
  async (t) => {
    const f = fixture(t),
      e = f.engine(),
      s = e.s;
    const before = s.get("PRAGMA user_version");
    NodeAssert.equal(before.user_version, 1);
    for (const [p, n] of Object.entries({
      foreign_keys: 1,
      busy_timeout: 4000,
      synchronous: 2,
      secure_delete: 1,
    }))
      NodeAssert.equal(Object.values(s.get("PRAGMA " + p))[0], n);
    NodeAssert.deepEqual(s.all("PRAGMA foreign_key_check"), []);
    NodeAssert.deepEqual(
      s
        .all(
          "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .map((x) => x.name),
      [
        "action_executions",
        "approval_tickets",
        "bot_routines",
        "bot_skills",
        "bots",
        "daemon_events",
        "handoff_edges",
        "job_runs",
        "runlog_entries",
      ],
    );
    NodeAssert.equal(NodeFS.statSync(s.root).mode & 0o777, 0o700);
    NodeAssert.equal(
      NodeFS.statSync(NodePath.join(s.root, "sine-daemon.sqlite")).mode & 0o777,
      0o600,
    );
    NodeAssert.throws(() => e.dispatch({ ...f.input, depth: 3 }));
    const id = f.run();
    NodeAssert.equal(f.job(id).routine_id, null);
    NodeAssert.equal(f.job(id).status, "needs_approval");
    NodeAssert.equal(f.run(), id);
    NodeAssert.equal(f.prepared, 1);
    NodeAssert.throws(() => s.run("UPDATE job_runs SET depth=3"), /CHECK/);
    NodeAssert.throws(() => s.run("UPDATE job_runs SET depth=-1"), /CHECK/);
    NodeAssert.throws(() => s.run("UPDATE job_runs SET routine_id='missing'"), /FOREIGN KEY/);
    NodeAssert.equal(f.sent.length, 0);
    e.decide(f.approval());
    await e.active.get(id);
    NodeAssert.equal(f.job(id).status, "completed");
    NodeAssert.equal(readIsolated(f.job(id).workspace_path, "result.md"), receipt.reply);
    NodeAssert.equal(f.sent.length, 1);
    NodeAssert.ok(!NodeFS.existsSync(NodePath.join(f.home, "conversations.sqlite")));
  },
);
for (const delay of [0, 1]) {
  NodeTest.test("approval expires at deadline + " + delay, (t) => {
    const f = fixture(t),
      id = f.run(),
      e = f.engine(),
      input = f.approval();
    f.now = f.ticket().expires + delay;
    NodeAssert.throws(() => e.decide(input));
    NodeAssert.equal(e.s.get("SELECT changes() n").n, 0);
    NodeAssert.equal(f.action(id), undefined);
    e.tick();
    NodeAssert.equal(f.job(id).status, "expired");
    NodeAssert.equal(f.sent.length, 0);
  });
}
NodeTest.test(
  "approval rejects wrong token, generation and job status and rolls back with ledger",
  (t) => {
    const f = fixture(t),
      id = f.run(),
      e = f.engine(),
      s = e.s,
      input = f.approval();
    NodeAssert.throws(() => e.decide({ ...input, token: NodeCrypto.randomUUID() }));
    for (const [set, reset] of [
      ["status='running'", "status='needs_approval'"],
      ["auth_generation=2", "auth_generation=1"],
    ]) {
      s.run("UPDATE job_runs SET " + set);
      NodeAssert.throws(() => e.decide(input));
      s.run("UPDATE job_runs SET " + reset);
    }
    s.db.exec(
      "CREATE TRIGGER reject_exec BEFORE INSERT ON action_executions BEGIN SELECT RAISE(ABORT,'fixture'); END;",
    );
    NodeAssert.throws(() => e.decide(input));
    NodeAssert.equal(f.job(id).status, "needs_approval");
    NodeAssert.equal(f.approval().token, input.token);
    NodeAssert.equal(f.action(id), undefined);
    e.decide({ ...input, decision: "reject" });
    NodeAssert.equal(f.job(id).status, "failed");
    NodeAssert.equal(f.sent.length, 0);
  },
);
NodeTest.test("concurrent approvals from two database connections have one winner", async (t) => {
  const f = fixture(t),
    id = f.run();
  const data = {
    home: f.home,
    binding: f.binding,
    input: f.approval(),
    now: f.now,
    store: new URL("../apps/sine/src/bot/store.ts", import.meta.url).href,
    decisions: new URL("../apps/sine/src/bot/approvals.ts", import.meta.url).href,
  };
  const contend = () =>
    new Promise((resolve, reject) => {
      const worker = new NodeWorkerThreads.Worker(
        `
    const {parentPort,workerData:w}=require("node:worker_threads");
    Promise.all([import(w.store),import(w.decisions)]).then(([{BotStore},{decide}])=>{
      const s=new BotStore(w.home);
      try { decide(s,{binding:()=>w.binding},w.input,()=>w.now);parentPort.postMessage(true); }
      catch { parentPort.postMessage(false); } finally {s.db.close();}
    });
   `,
        { eval: true, workerData: data },
      );
      worker.on("message", resolve);
      worker.on("error", reject);
    });
  NodeAssert.deepEqual((await Promise.all([contend(), contend()])).sort(), [false, true]);
  NodeAssert.equal(actionsFor(f.engine().s, id).length, 1);
  await f.restart();
  NodeAssert.equal(f.sent.length, 1);
  NodeAssert.equal(f.job(id).status, "completed");
});
for (const point of ["approved", "accepted", "recorded", "lookup"]) {
  NodeTest.test("restart after " + point + " never duplicates delivery", async (t) => {
    const f = fixture(t),
      id = f.run(),
      e = f.engine();
    f.approve();
    NodeAssert.equal(f.action(id).status, "pending_exec");
    if (point !== "approved") {
      const a = e.claim(id);
      await e.workers.get(id).send(a);
      if (point === "recorded") e.record(a, receipt);
      if (point === "lookup")
        f.provider.lookup = async (x) => (x.external_idem_key === f.sent[0] ? receipt : undefined);
    }
    for (let n = 0; n < 3; n++) {
      await f.restart();
      NodeAssert.equal(f.sent.length, 1);
      NodeAssert.equal(f.job(id).status, point === "accepted" ? "needs_verification" : "completed");
      NodeAssert.equal(
        f.action(id).status,
        point === "accepted" ? "outcome_unknown" : "confirmed_success",
      );
    }
    if (point === "accepted") {
      const a = f.action(id),
        b = f.engine();
      b.verify(id, a.action_id, a.attempt_count, "completed");
      NodeAssert.throws(() => b.verify(id, a.action_id, a.attempt_count, "resend"));
      await f.restart();
      NodeAssert.equal(f.sent.length, 1);
      NodeAssert.equal(f.job(id).status, "completed");
    }
  });
}
NodeTest.test(
  "explicit re-send requires matching unknown attempt, no automatic retries",
  async (t) => {
    const f = fixture(t),
      id = f.run(),
      e = f.engine();
    f.receipt = undefined;
    e.decide(f.approval());
    await e.active.get(id);
    const a = f.action(id);
    NodeAssert.equal(f.job(id).status, "needs_verification");
    e.verify(id, a.action_id, 1, "resend");
    await e.drive(id);
    NodeAssert.equal(f.sent.length, 2);
    NodeAssert.equal(f.sent[0], f.sent[1]);
    NodeAssert.throws(() => e.verify(id, a.action_id, 1, "resend"));
    e.verify(id, a.action_id, 2, "abort");
    await f.restart();
    NodeAssert.equal(f.sent.length, 2);
    NodeAssert.equal(f.job(id).status, "failed");
  },
);
for (const change of [{ slug: "changed" }, { files: false }]) {
  NodeTest.test("configuration revokes pending ticket on " + Object.keys(change)[0], (t) => {
    const f = fixture(t),
      id = f.run(),
      input = f.approval(),
      e = f.engine();
    e.configure({ ...settings, ...change }, f.botId, 1);
    NodeAssert.equal(e.snapshot().bots[0].generation, 2);
    NodeAssert.equal(e.s.get("SELECT status FROM approval_tickets").status, "revoked");
    NodeAssert.throws(() => e.decide(input));
    NodeAssert.equal(f.job(id).status, "cancelled");
    NodeAssert.equal(f.sent.length, 0);
  });
}
NodeTest.test("suspension waits for a valid durable checkpoint after 60 seconds", async (t) => {
  const f = fixture(t),
    id = f.run(),
    e = f.engine();
  f.now += 60000;
  e.tick();
  NodeAssert.equal(f.released, 0);
  f.now++;
  const cp = f.job(id).checkpoint_json;
  e.s.run("UPDATE job_runs SET checkpoint_json=NULL");
  e.tick();
  NodeAssert.equal(f.released, 0);
  e.s.run("UPDATE job_runs SET checkpoint_json=?", cp);
  e.s.db.exec(
    "CREATE TRIGGER reject_save BEFORE UPDATE OF checkpoint_json ON job_runs BEGIN SELECT RAISE(ABORT,'fixture'); END;",
  );
  NodeAssert.throws(() => e.tick());
  NodeAssert.equal(f.released, 0);
  e.s.db.exec("DROP TRIGGER reject_save");
  e.tick();
  NodeAssert.equal(f.released, 1);
  await f.restart();
  f.engine().decide(f.approval());
  await f.engine().active.get(id);
  NodeAssert.equal(f.sent.length, 1);
  NodeAssert.equal(f.prepared, 2);
});
for (const drift of [
  "model_id",
  "provider_id",
  "account_stamp",
  "connection_stamp",
  "thread_id",
  "workspace",
  "ledger",
  "missing",
]) {
  NodeTest.test("recovery blocks " + drift + " drift", async (t) => {
    const f = fixture(t),
      id = f.run(),
      s = f.engine().s;
    f.approve();
    if (drift === "thread_id") s.run("UPDATE job_runs SET thread_id=?", NodeCrypto.randomUUID());
    else if (drift === "workspace") {
      const p = f.job(id).workspace_path;
      NodeFS.renameSync(p, p + "-old");
      NodeFS.mkdirSync(p);
    } else if (drift === "ledger")
      s.run("UPDATE action_executions SET external_idem_key=?", NodeCrypto.randomUUID());
    else if (drift === "missing") f.binding = undefined;
    else f.binding[drift] = "different";
    await f.restart();
    NodeAssert.equal(f.job(id).status, "blocked");
    NodeAssert.equal(f.sent.length, 0);
    NodeAssert.equal(f.prepared, 1);
  });
}
NodeTest.test("isolated file IO, protected names, traversal and RUNLOG crash replay", (t) => {
  const f = fixture(t),
    id = f.run(),
    root = f.job(id).workspace_path;
  const outside = NodePath.join(f.home, "outside.md");
  NodeFS.writeFileSync(outside, "外部数据");
  NodeFS.symlinkSync(f.home, NodePath.join(root, "outside"));
  NodeFS.symlinkSync(outside, NodePath.join(root, "linked.md"));
  NodeFS.linkSync(outside, NodePath.join(root, "hard.md"));
  for (const path of [
    "../file.txt",
    outside,
    "outside/outside.md",
    "linked.md",
    "hard.md",
    "SOUL.md",
    "sOuL.Md",
    "RUNLOG.md",
    "x.command",
    "script.sh",
    "task.js",
  ]) {
    NodeAssert.throws(() => writeIsolated(root, path, "测试"));
    NodeAssert.throws(() => readIsolated(root, path));
  }
  NodeAssert.equal(NodeFS.readFileSync(outside, "utf8"), "外部数据");
  const log = NodePath.join(root, "RUNLOG.md");
  appendRunlog(root, id, "完成");
  appendRunlog(root, id, "完成");
  NodeAssert.equal(NodeFS.readFileSync(log, "utf8").split("[job_id=").length, 2);
  NodeAssert.throws(() => appendRunlog(root, id, "不同"));
  NodeFS.unlinkSync(log);
  NodeFS.symlinkSync(outside, log);
  NodeAssert.throws(() => appendRunlog(root, id, "完成"));
});
NodeTest.test("unsafe input and raw exceptions never become visible or stored text", async (t) => {
  const f = fixture(t),
    e = f.engine();
  for (const prompt of [
    "https://example.invalid",
    "\u202e伪造",
    "/Users/test/source",
    "token=secret",
    "bad\u0000value",
  ]) {
    NodeAssert.throws(
      () => e.dispatch({ ...f.input, prompt }),
      (err) => !safeIssue(err).includes(prompt),
    );
  }
  const id = f.run();
  f.receipt = { ...receipt, reply: "https://example.invalid" };
  e.decide(f.approval());
  await e.active.get(id);
  NodeAssert.ok(!f.action(id).receipt_json.includes("example.invalid"));
  NodeAssert.ok(!JSON.stringify(e.snapshot()).includes("example.invalid"));
});

NodeTest.test("SOUL can only be read and L0 never writes artifacts", async (t) => {
  const f = fixture(t),
    e = f.engine();
  e.configure({ ...settings, files: false }, f.botId, 1);
  const id = f.run(),
    root = f.job(id).workspace_path;
  NodeFS.writeFileSync(NodePath.join(root, "SOUL.md"), "用户设定");
  NodeAssert.equal(readIsolated(root, "SOUL.md"), "用户设定");
  NodeAssert.throws(() => writeIsolated(root, "SOUL.md", "变更"));
  e.decide(f.approval());
  await e.active.get(id);
  NodeAssert.equal(f.job(id).status, "completed");
  NodeAssert.deepEqual(NodeFS.readdirSync(root), ["SOUL.md"]);
  NodeAssert.equal(e.s.get("SELECT count(*) n FROM runlog_entries").n, 0);
});
NodeTest.test(
  "cancellation and loss of the account before approval cannot start a send",
  async (t) => {
    const f = fixture(t),
      e = f.engine(),
      id = f.run(),
      decision = f.approval();
    e.cancel(id);
    NodeAssert.throws(() => e.decide(decision));
    f.input.key = NodeCrypto.randomUUID();
    const id2 = f.run();
    f.binding.account_stamp = "";
    e.decide(f.approval());
    NodeAssert.equal(f.job(id2).status, "blocked");
    NodeAssert.equal(f.action(id2), undefined);
    f.input.key = NodeCrypto.randomUUID();
    NodeAssert.equal(f.job(f.run()).status, "blocked");
    await f.restart();
    NodeAssert.equal(f.sent.length, 0);
  },
);
NodeTest.test(
  "commit and receipt survive a broken subscriber and RUNLOG is idempotent",
  async (t) => {
    const f = fixture(t),
      e = f.engine(),
      id = f.run();
    e.s.listeners.add(() => {
      throw new Error("fixture");
    });
    f.approve();
    const a = e.claim(id);
    e.record(a, await e.workers.get(id).send(a));
    const folder = NodePath.dirname(f.job(id).workspace_path);
    appendRunlog(folder, id, new Date(f.now).toISOString() + " desktop_chat result.md");
    await f.restart();
    NodeAssert.equal(f.job(id).status, "completed");
    NodeAssert.equal(f.sent.length, 1);
    NodeAssert.equal(
      NodeFS.readFileSync(NodePath.join(folder, "RUNLOG.md"), "utf8").split("[job_id=").length,
      2,
    );
    NodeAssert.equal(f.engine().s.get("SELECT count(*) n FROM runlog_entries").n, 1);
    NodeAssert.equal(JSON.parse(f.job(id).checkpoint_json).provider_thread_id, receipt.id);
  },
);

function plan(f, overrides = {}) {
  return {
    botId: f.botId,
    generation: 1,
    name: "日报",
    enabled: true,
    trigger_type: "cron",
    expression: "* * * * *",
    timezone: "Asia/Shanghai",
    missed_run_policy: "coalesce",
    prompt: "整理摘要",
    ...overrides,
  };
}
function arm(f, enabled = true, queued_job_policy = "drain") {
  f.engine().routines.arm({ botId: f.botId, generation: 1, enabled, queued_job_policy });
}
function approveLive(e, id) {
  const ticket = e.snapshot().tickets.find((row) => row.jobId === id);
  NodeAssert.ok(ticket);
  e.decide({ ticketId: ticket.id, token: ticket.token, decision: "approve" });
  return e.active.get(id);
}

for (const policy of ["skip", "coalesce", "run_once"]) {
  NodeTest.test(
    "cron explicit zone, missed " + policy + ", atomic slot after wake and restart",
    async (t) => {
      const f = fixture(t);
      const r = f.engine().routines;
      NodeAssert.throws(() => r.upsert(plan(f, { timezone: "" })));
      NodeAssert.throws(() => r.upsert(plan(f, { timezone: "Local/Fake" })));
      const id = r.upsert(plan(f, { expression: "0 9 * * *", missed_run_policy: policy }));
      arm(f);
      const due = r.list()[0].next;
      NodeAssert.equal(new Date(due).getUTCHours(), 1);
      f.now = due + 3 * 86400000 + 120000;
      const queued = r.collect();
      NodeAssert.equal(queued.length, policy === "skip" ? 0 : 1);
      if (queued.length) {
        const job = f.job(queued[0].job_id);
        NodeAssert.equal(
          job.idempotency_key,
          id + ":cron:" + (policy === "run_once" ? due : due + 3 * 86400000),
        );
        NodeAssert.equal(job.trigger_source, "routine_cron");
        NodeAssert.equal(job.depth, 0);
      }
      await f.restart();
      const e = f.engine();
      NodeAssert.equal(e.routines.collect().length, 0);
      NodeAssert.equal(e.snapshot().tickets.length, queued.length);
      NodeAssert.equal(f.sent.length, 0);
      if (queued.length) e.cancel(queued[0].job_id);
      e.s.run("UPDATE bot_routines SET next_fire_at=?", due);
      NodeAssert.deepEqual(e.routines.collect(), []);
      f.now = e.routines.list()[0].next;
      NodeAssert.equal(e.routines.collect().length, 1);
      NodeAssert.equal(
        e.s.get("SELECT concurrency_policy FROM bot_routines").concurrency_policy,
        "forbid",
      );
    },
  );
}
for (const policy of ["drain", "cancel_queued"]) {
  NodeTest.test(
    "ARM " + policy + " gates new triggers and preserves unrelated manual jobs",
    async (t) => {
      const f = fixture(t),
        e = f.engine(),
        r = e.routines;
      const id = r.upsert(plan(f));
      const key = NodeCrypto.randomUUID();
      NodeAssert.throws(() => r.triggerNow(id, key));
      arm(f);
      f.now = r.list()[0].next;
      const [{ job_id }] = r.collect();
      const manual = e.s.tx(() => e.enqueue(f.input));
      arm(f, false, policy);
      NodeAssert.equal(f.job(job_id).status, policy === "drain" ? "queued" : "cancelled");
      NodeAssert.equal(f.job(manual).status, "queued");
      NodeAssert.deepEqual(
        JSON.parse(e.s.get("SELECT auto_trigger_meta FROM bots").auto_trigger_meta),
        { scope: f.botId, operator: "desktop", effective_at: f.now, queued_job_policy: policy },
      );
      f.now += 360000;
      NodeAssert.throws(() => r.triggerNow(id, key));
      await f.restart();
      NodeAssert.equal(f.job(job_id).status, policy === "drain" ? "needs_approval" : "cancelled");
      NodeAssert.equal(f.engine().routines.collect().length, 0);
      NodeAssert.equal(f.sent.length, 0);
    },
  );
}

NodeTest.test(
  "two approved MEMORY writers serialize, rebase, reapprove and log once",
  async (t) => {
    const f = fixture(t),
      e = f.engine(),
      source = f.run();
    await approveLive(e, source);
    const path = NodePath.join(e.s.root, "demo", "MEMORY.md");
    const one = e.proposeMemory(source, "甲的偏好");
    const two = e.proposeMemory(source, "乙的偏好");
    const old = e.snapshot().tickets.find((x) => x.jobId === two);
    await Promise.all([approveLive(e, one), approveLive(e, two)]);
    NodeAssert.equal(NodeFS.readFileSync(path, "utf8"), "甲的偏好\n");
    NodeAssert.equal(f.job(two).status, "needs_approval");
    NodeAssert.equal(
      e.s.get("SELECT status FROM approval_tickets WHERE ticket_id=?", old.id).status,
      "conflict",
    );
    NodeAssert.match(f.ticket().prompt, /甲的偏好\n\+ 乙的偏好/u);
    NodeAssert.notEqual(f.ticket().token, old.token);
    await approveLive(e, two);
    NodeAssert.equal(NodeFS.readFileSync(path, "utf8"), "甲的偏好\n乙的偏好\n");
    NodeAssert.equal(f.job(two).status, "completed");
    NodeAssert.equal(e.trackSnapshot().data.loggedThreads.includes(f.job(two).thread_id), true);
    await f.restart();
    NodeAssert.equal(f.sent.length, 1);
    NodeAssert.equal(
      NodeFS.readFileSync(NodePath.join(e.s.root, "demo", "RUNLOG.md"), "utf8").match(/job_id=/gu)
        .length,
      3,
    );
  },
);
NodeTest.test(
  "manual changes after approval survive restart, conflict and new diff without sending",
  async (t) => {
    const f = fixture(t),
      e = f.engine(),
      source = f.run();
    await approveLive(e, source);
    const path = NodePath.join(e.s.root, "demo", "MEMORY.md");
    NodeFS.writeFileSync(path, "原文");
    const id = e.proposeMemory(source, "新增内容");
    const ticket = f.ticket();
    NodeAssert.equal(
      e.s.get("SELECT base_file_sha256 h FROM approval_tickets WHERE ticket_id=?", ticket.id).h,
      NodeCrypto.createHash("sha256").update("原文").digest("hex"),
    );
    f.approve();
    NodeFS.writeFileSync(path, "用户手改");
    await f.restart();
    NodeAssert.equal(NodeFS.readFileSync(path, "utf8"), "用户手改");
    NodeAssert.equal(f.job(id).status, "needs_approval");
    NodeAssert.match(f.ticket().prompt, /用户手改\n\+ 新增内容/u);
    NodeAssert.equal(f.sent.length, 1);
    NodeAssert.throws(() => f.engine().proposeMemory(source, "token=private"));
  },
);

NodeTest.test(
  "FSEvents authorized inbox, 3000ms quiet, stable stats, hash replay, revocation",
  async (t) => {
    let watch;
    t.mock.method(StableFiles.prototype, "start", function () {
      watch = this;
    });
    const f = fixture(t),
      e = f.engine(),
      r = e.routines;
    const id = r.upsert(plan(f, { trigger_type: "fsevents" }));
    arm(f);
    const inbox = NodePath.join(e.s.root, "demo", "inbox");
    const file = NodePath.join(inbox, "input.txt");
    const write = (value) => NodeFS.writeFileSync(file, value);
    const poll = (delay) => {
      f.now += delay;
      return r.collect();
    };
    write("甲");
    watch.changed("input.txt");
    NodeAssert.deepEqual(poll(2900), []);
    watch.changed("input.txt");
    NodeAssert.deepEqual(poll(2999), []);
    NodeAssert.deepEqual(poll(1), []);
    write("甲乙");
    NodeAssert.deepEqual(poll(500), []);
    NodeAssert.deepEqual(poll(2999), []);
    const [{ job_id }] = poll(1);
    NodeAssert.equal(f.job(job_id).input_prompt, "整理摘要\n甲乙");
    NodeAssert.equal(f.job(job_id).routine_id, id);
    e.begin(job_id);
    NodeAssert.equal(f.sent.length, 0);
    await approveLive(e, job_id);
    NodeAssert.equal(
      e.s.get("SELECT trigger_source FROM runlog_entries").trigger_source,
      "routine_fsevents",
    );
    await f.restart();
    f.engine().routines.sync();
    NodeFS.symlinkSync(file, NodePath.join(inbox, "link.txt"));
    for (const name of ["input.txt", "link.txt", "../input.txt", "SOUL.md"]) watch.changed(name);
    f.now += 3000;
    f.engine().routines.collect();
    f.now += 500;
    NodeAssert.deepEqual(f.engine().routines.collect(), []);
    NodeAssert.equal(f.sent.length, 1);
    f.engine().configure({ ...settings, files: false }, f.botId, 1);
    NodeAssert.throws(() =>
      f.engine().routines.upsert(plan(f, { trigger_type: "fsevents", generation: 2 })),
    );
    NodeAssert.equal(f.engine().snapshot().bots[0].armed, 0);
  },
);
NodeTest.test(
  "Skill extraction and save enforce redaction, owner, tools and digest at dispatch",
  async (t) => {
    const f = fixture(t),
      e = f.engine(),
      id = f.run();
    NodeAssert.throws(() => extract(e.s, id));
    await approveLive(e, id);
    const draft = extract(e.s, id);
    e.s.run("UPDATE job_runs SET summary_md=? WHERE job_id=?", "1. token=private", id);
    const redacted = extract(e.s, id);
    NodeAssert.doesNotMatch(JSON.stringify(redacted), /private/u);
    NodeAssert.throws(() => saveSkill(e.s, redacted, f.now));
    for (const tools of [["shell"], ["provider.send", "fs.write"], []])
      NodeAssert.throws(() => saveSkill(e.s, { ...draft, required_tools: tools }, f.now));
    const skillId = saveSkill(e.s, draft, f.now);
    const rule = e.routines.upsert(plan(f, { prompt: "", skillId }));
    arm(f);
    const key = NodeCrypto.randomUUID();
    const next = e.routines.triggerNow(rule, key);
    NodeAssert.equal(e.routines.triggerNow(rule, key), next);
    NodeAssert.equal(f.job(next).input_prompt, draft.steps);
    NodeAssert.throws(() => e.routines.triggerNow(rule, NodeCrypto.randomUUID()));
    e.cancel(next);
    NodeFS.writeFileSync(NodePath.join(e.s.root, "demo", "skills", skillId + ".md"), "手改");
    NodeAssert.throws(() => e.routines.triggerNow(rule, NodeCrypto.randomUUID()));
    e.routines.setEnabled(rule, false);
  },
);
NodeTest.test(
  "LaunchAgent is opt-in, canonical XML only, WAL checkpoint and epoch across release",
  (t) => {
    const f = fixture(t),
      e = f.engine();
    const root = "/Applications/A & B.app/Contents/Resources";
    NodeAssert.equal(resident(f.home, 1234), false);
    const xml = agentPlist(root);
    validatePlist(root, xml);
    NodeAssert.doesNotMatch(xml, /token|password|--lan|shell/iu);
    NodeAssert.throws(() => validatePlist(root, xml.replace("MacOS/node", "MacOS/sh")));
    NodeAssert.equal(e.s.get("PRAGMA journal_mode").journal_mode, "wal");
    const wal = NodePath.join(e.s.root, "sine-daemon.sqlite-wal");
    f.run();
    NodeAssert.ok(NodeFS.statSync(wal).size > 0);
    e.s.checkpoint();
    NodeAssert.equal(NodeFS.statSync(wal).size, 0);
    const dir = NodeFS.mkdtempSync(NodePath.join(f.home, "build-"));
    const start = (build) => new BotEngine(dir, f.provider, () => f.now, build.repeat(64));
    const a = start("a"),
      cursor = a.s.cursor();
    a.close();
    const b = start("a");
    NodeAssert.equal(b.s.epoch, cursor.daemon_epoch);
    b.close();
    const c = start("b");
    NodeAssert.notEqual(c.s.epoch, cursor.daemon_epoch);
    c.close();
    const rollback = start("a");
    NodeAssert.notEqual(rollback.s.epoch, cursor.daemon_epoch);
    rollback.close();
  },
);
NodeTest.test("cursor expires after retention and archive excludes only logged threads", (t) => {
  const f = fixture(t),
    e = f.engine(),
    s = e.s;
  const head = s.cursor();
  const cursor = { daemon_epoch: head.daemon_epoch, after_seq: head.cursor_seq };
  s.tx(() => {
    for (let i = 0; i < 1030; i++) s.event("job", f.botId, "fixture", f.now);
  });
  NodeAssert.equal(s.events(cursor).resync_required, true);
  NodeAssert.equal(s.events({ ...cursor, after_seq: s.cursor().cursor_seq - 1 }).events.length, 1);
  NodeAssert.equal(s.events({ ...cursor, daemon_epoch: "other" }).resync_required, true);
  const ctx = { loggedThreads: new Set(["logged"]) };
  const view = { rows: [{}], time: 1 };
  NodeAssert.equal(eligible({ id: "logged" }, view, f.now, false, ctx), false);
  NodeAssert.equal(
    eligible(
      { id: "other", entries: [{ packets: [{ threadId: "logged" }] }] },
      view,
      f.now,
      false,
      ctx,
    ),
    false,
  );
  NodeAssert.equal(eligible({ id: "normal" }, view, f.now, false, ctx), true);
});

NodeTest.test(
  "offline completion and revoked approvals catch up in one projection without adding rooms",
  async (t) => {
    const f = fixture(t),
      e = f.engine();
    const first = f.run();
    const second = e.dispatch({ ...f.input, key: NodeCrypto.randomUUID() });
    const projections = [];
    let notify,
      cursor,
      fills = 0;
    const desktop = {
      extra: new Set(),
      emit: (name, value) => {
        if (name === "botInbox") projections.push(value);
      },
      rpc: {
        supportsBots: true,
        request: async (method, input) => {
          if (method === "jobs.getTrackSnapshot") return e.trackSnapshot();
          NodeAssert.equal(method, "jobs.listEventsSince");
          fills++;
          return e.s.events(input);
        },
        subscribe: (_method, from, callback) => {
          notify = callback;
          cursor = from;
          return () => {};
        },
      },
    };
    await openBots(desktop);
    const stale = projections[0].tickets.find((t) => t.jobId === second);
    const threads = projections[0].jobs.map((j) => j.threadId).sort();
    await approveLive(e, first);
    e.cancel(second);
    NodeAssert.equal(
      e.s.get("SELECT status FROM approval_tickets WHERE ticket_id=?", stale.id).status,
      "revoked",
    );
    const backlog = e.s.events(cursor);
    await notify({ ...backlog, events: backlog.events.slice(-1) });
    await notify(backlog);
    NodeAssert.equal(fills, 1);
    NodeAssert.equal(projections.length, 2);
    NodeAssert.deepEqual(projections[1].jobs.map((j) => j.threadId).sort(), threads);
    NodeAssert.deepEqual(projections[1].jobs.map((j) => j.status).sort(), [
      "cancelled",
      "completed",
    ]);
    NodeAssert.deepEqual(projections[1].tickets, []);
    await handleBot(desktop, {
      requestId: NodeCrypto.randomUUID(),
      method: "approvals.decide",
      ticketId: stale.id,
      ref: stale.ref,
      decision: "approve",
    });
    NodeAssert.equal(f.sent.length, 1);
    NodeAssert.deepEqual(projections.at(-1).tickets, []);
  },
);
