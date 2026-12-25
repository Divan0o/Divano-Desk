import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeWorkerThreads from "node:worker_threads";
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
