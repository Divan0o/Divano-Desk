import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import { BotEngine } from "../apps/sine/src/bot/orchestrator.ts";
import { decide } from "../apps/sine/src/bot/approvals.ts";
import { actionsFor, jobFor } from "../apps/sine/src/bot/domain.ts";
import { nativeExchange } from "../apps/sine/src/bot/files.ts";

const settings = { name: "示例", slug: "demo", model: "test", provider: "codex", files: true };
const receipt = { id: "offline", outcome: "success", reply: "已完成" };
let native;
NodeTest.before(() => {
  native = NodeFS.mkdtempSync(NodePath.join(NodeFS.realpathSync(NodeOS.tmpdir()), "sine-io-"));
  NodeChildProcess.execFileSync("/usr/bin/clang", [
    "-Wall",
    "-Wextra",
    "-Werror",
    "divano/macos/Packaging/AtomicRename.c",
    "-o",
    NodePath.join(native, "SineRename"),
  ]);
});
NodeTest.after(() => {
  if (native) NodeFS.rmSync(native, { recursive: true, force: true });
});
function fixture(t, cliHome = false) {
  const root = NodeFS.mkdtempSync(
    NodePath.join(
      cliHome ? "/private/tmp" : NodeFS.realpathSync(NodeOS.tmpdir()),
      cliHome === "long" ? "中文目录".repeat(8) : "sine-bot-",
    ),
  );
  const home = cliHome ? NodePath.join(root, "Library/Application Support/Divano Desk T3") : root;
  if (cliHome) NodeFS.mkdirSync(home, { recursive: true, mode: 0o700 });
  const f = {
    home,
    root,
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
  const open = () => {
    const engine = new BotEngine(home, provider, () => f.now);
    engine.exchangeMemory = nativeExchange(NodePath.join(native, "SineRename"));
    return engine;
  };
  let e = open();
  t.after(() => {
    e.close();
    NodeFS.rmSync(root, { recursive: true, force: true });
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
      const projects = e.projects;
      e.close();
      e = open();
      e.projects = projects;
      e.recover();
      await Promise.all(e.active.values());
    },
    job: (id) => jobFor(e.s, id),
    action: (id) => actionsFor(e.s, id)[0],
  });
}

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

function approveLive(e, id) {
  const ticket = e.snapshot().tickets.find((row) => row.jobId === id);
  NodeAssert.ok(ticket);
  e.decide({ ticketId: ticket.id, token: ticket.token, decision: "approve" });
  return e.active.get(id);
}

export { approveLive, fixture, native, plan, receipt, settings };
