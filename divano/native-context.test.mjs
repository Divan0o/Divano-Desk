import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import { DesktopStore, localError, safeIssue, uuid } from "./macos/native/store.mjs";
import { Workspace } from "./macos/native/workspace.mjs";
import { handle } from "./macos/native/actions.mjs";
import { desktopPacket, nextProbeState } from "./macos/host.mjs";
import { examples } from "../packages/client-runtime/src/divano/playbooks.ts";
import { primaryBot } from "../packages/client-runtime/src/divano/direct.ts";

const assert = NodeAssert.strict;
const { test } = NodeTest;
const initialHome = process.env.HOME;
const mockHome = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sine-context-identity-"));
NodeTest.before(() => {
  process.env.HOME = mockHome;
});
NodeTest.after(() => {
  if (initialHome === undefined) delete process.env.HOME;
  else process.env.HOME = initialHome;
  NodeFS.rmSync(mockHome, { recursive: true, force: true });
});
const route = { member: "codex", model: "demo" };
const alternate = { member: "antigravity", model: "review" };
const profile = {
  id: uuid(),
  name: "Local",
  base: "http://127.0.0.1:8080",
  model: "demo",
  protocol: "chat",
  levels: [],
};
const api = { member: "api", model: profile.id + "/demo" };
const primary = primaryBot(route);
const project = { id: uuid(), name: "Test", scratch: false, workspaceRoot: "/fixture" };
function fixture(t, { signedIn = true } = {}) {
  const home = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sine-context-")),
  );
  const events = [],
    calls = [];
  const c = new Workspace({
    home,
    emit: (name, data) => events.push([name, data]),
    rpc: {
      async request(name, data) {
        calls.push([name, data]);
        if (name === "orchestration.getThreadProjection") return c.projected.get(data.threadId);
        throw new Error("fixture has no live provider");
      },
      close() {},
    },
  });
  c.cfg = {
    providers: [route, alternate].map(({ member, model }) => ({
      instanceId: member,
      driver: member,
      enabled: true,
      installed: true,
      auth: {
        type: "chatgpt",
        status: "authenticated",
        profileId: "fixture-" + member,
        deskAccountTag: "demo",
      },
      models: [{ slug: model, name: model, isDefault: true, options: [] }],
    })),
  };
  c.profiles = [profile];
  c.store = new DesktopStore(home, "local", () => new Map());
  c.projects.set(project.id, project);
  c.loaded = true;
  c.selected = uuid();
  c.publish = () => {};
  c.store.save({
    id: c.selected,
    revision: "",
    environmentId: "local",
    projectId: project.id,
    workspace: project.workspaceRoot,
    projectName: project.name,
    scratch: false,
    created: 1710000000000,
    archived: false,
    goal: "准备检查",
    direct: true,
    agents: [primary],
    entries: [],
  });
  t.after(async () => {
    await c.close();
    NodeFS.rmSync(home, { recursive: true, force: true });
  });
  function add(dest = route, answer = "已核实。\n下一步 检查回执", question = "只做评审") {
    const r = c.store.room(c.selected);
    const id = uuid(),
      messageId = uuid(),
      time = r.created + (r.entries.length + 1) * 2000;
    const threadId =
      r.entries.findLast((e) => e.packets[0].to === dest.member)?.packets[0].threadId ?? uuid();
    const p = {
      to: dest.member,
      from: "me",
      threadId,
      messageId,
      agentId: primary.id,
      model: dest.model,
      chatModel: dest.model,
      state: "sent",
      completedAt: time + 1000,
      body: question,
    };
    r.entries.push({ id: uuid(), time, text: question, kind: "follow", packets: [p] });
    if (dest.member === "api") p.apiReply = answer;
    else {
      p.receipt = { id, status: "completed" };
      const pr = c.projected.get(threadId) ?? {
        thread: {
          id: threadId,
          projectId: project.id,
          providerInstanceId: dest.member,
          worktreePath: null,
          runtimeMode: "approval-required",
          modelSelection: { instanceId: dest.member, model: dest.model },
          activeProviderThreadId: "pt",
        },
        runs: [],
        messages: [],
        turnItems: [],
        runtimeRequests: [],
        providerThreads: [
          {
            id: "pt",
            appThreadId: threadId,
            providerInstanceId: dest.member,
            contextUsage: { usedTokens: 160, maxTokens: 200 },
            updatedAt: new Date(time).toISOString(),
          },
        ],
      };
      pr.runs.push({
        id,
        userMessageId: messageId,
        threadId,
        providerInstanceId: dest.member,
        providerThreadId: "pt",
        status: "completed",
        completedAt: new Date(time + 1000).toISOString(),
      });
      pr.turnItems.push({
        id: uuid(),
        runId: id,
        type: "assistant_message",
        phase: "final_answer",
        providerThreadId: "pt",
        text: answer,
        status: "completed",
      });
      c.projected.set(threadId, pr);
    }
    c.store.save(r);
    return p;
  }
  const input = (changes = {}) => ({
    id: c.selected,
    assistant: primary.id,
    project: project.id,
    mode: "direct",
    route,
    text: "请核实",
    nonce: uuid(),
    ...changes,
  });
  async function context(changes = {}) {
    await handle(c, input({ op: "context", ...changes }));
    assert.equal(events.at(-1)[0], "context");
    return events.at(-1)[1];
  }
  if (signedIn) loginFixture({ home, c }).write("");
  return { c, events, calls, add, context, input, home, room: () => c.store.room(c.selected) };
}

test("context reports only the selected provider thread, with no invented limit on partial or stale data", async (t) => {
  const { c, add, context, calls } = fixture(t);
  const p = add();
  const pr = c.projected.get(p.threadId);
  pr.providerThreads.unshift({
    ...pr.providerThreads[0],
    id: "earlier",
    contextUsage: { usedTokens: 17, maxTokens: 100 },
  });
  const meter = (await context()).usage;
  assert.equal(meter.percent, 80);
  assert.equal(meter.used, 160);
  assert.ok(meter.time > 0);
  assert.equal((await context({ route: alternate })).usage.kind, "new");
  delete pr.providerThreads[1].contextUsage.maxTokens;
  const partial = (await context()).usage;
  assert.equal(partial.used, 160);
  assert.equal(partial.percent, undefined);
  c.stale.add(p.threadId);
  assert.equal((await context()).usage.kind, "unknown");
  c.stale.clear();
  pr.providerThreads[1].appThreadId = "other";
  assert.equal((await context()).usage.kind, "unknown");
  assert.deepEqual(calls, []);
});
test("API meter counts complete eligible pairs only and matches the actual payload", async (t) => {
  const { c, add, context, input, events } = fixture(t);
  for (let i = 0; i < 20; i++) add(api, "answers" + i);
  add();
  const u = (await context({ route: api })).usage;
  assert.equal(u.included, 12);
  assert.equal(u.omitted, 8);
  await handle(c, input({ op: "begin", route: api }));
  assert.equal(events.at(-1)[0], "prepared");
  const history = events.at(-1)[1].turns[0].history;
  assert.equal(history.length, u.included);
  assert.equal(history[0].assistant, "answers8");
  c.batch = null;
  add(api, "文".repeat(56000));
  const overflow = (await context({ route: api })).usage;
  assert.equal(overflow.included, 0);
  assert.equal(overflow.omitted, 21);
});

async function choose(f, changes = {}, choice = {}, report) {
  const current = report ?? (await f.context(changes));
  await handle(
    f.c,
    f.input({
      op: "applyContext",
      ...changes,
      choice: {
        token: current.token,
        pins: current.pins,
        mode: "continue",
        items: [],
        ...choice,
      },
    }),
  );
  assert.equal(f.events.at(-1)[0], "contextApplied");
  return f.events.at(-1)[1].choice;
}
async function plan(f, changes = {}, choice) {
  const a = f.input({
    op: "begin",
    ...changes,
    ...(choice ? { contexts: { [primary.id]: choice } } : {}),
  });
  await handle(f.c, a);
  return f.c.batch;
}
test("built-in skills never fall through to an assistant, but paths and quoted text stay messages", async (t) => {
  const f = fixture(t);
  f.add();
  for (const key of [
    "context",
    "handoff",
    "kb",
    "team",
    "review",
    "goal",
    "pin",
    "compact",
    "fresh",
    "未知技能",
  ]) {
    await assert.rejects(plan(f, { text: "  /" + key + " 核对" }), /技能|目标/);
    assert.equal(f.c.batch == null, true);
  }
  for (const text of [
    "/Library/Example/one",
    "说明 /context",
    "/tmp/log",
    "// a comment",
    "https://example.org/x",
  ]) {
    const b = await plan(f, { text });
    assert.equal(b.entry.text, text);
    f.c.batch = null;
  }
});

test("a handoff from an existing direct chat exposes only checked excerpts to the named teammate", async (t) => {
  const f = fixture(t);
  f.add(route, "原文保留，不能自动转发");
  f.add(route, "本轮可引用的结论");
  const a = {
    mode: "both",
    selected: ["antigravity"],
    roster: ["antigravity"],
    routes: { antigravity: alternate },
  };
  const r = await f.context(a);
  const item = r.items.find((x) => x.kind === "reply" && x.text.includes("本轮可引用"));
  assert.ok(item);
  const draft = await choose(f, a, { items: [item] }, r);
  assert.equal(f.c.batch == null, true);
  const b = await plan(f, { ...a, contexts: { antigravity: draft } });
  const [event, preview] = f.events.at(-1);
  assert.equal(event, "preview");
  assert.equal(preview.cards.length, 1);
  assert.equal(b.jobs[0].packet.to, "antigravity");
  assert.match(preview.cards[0].body, /本轮可引用的结论/);
  assert.doesNotMatch(preview.cards[0].body, /不能自动转发/);
  assert.equal(f.room().entries.length, 2);
  f.c.batch = null;
  await assert.rejects(
    plan(f, { ...a, selected: ["codex"], contexts: { codex: draft } }),
    /重新核对/,
  );
});

test("the local API history preference applies to preview and delivery without triggering extra approvals", async (t) => {
  const f = fixture(t);
  for (let i = 0; i < 14; i++) f.add(api, "answer" + i);
  for (const historyLimit of [3, 6, 12]) {
    const b = await plan(f, { route: api, historyLimit });
    assert.equal(b.jobs[0].usage.included, historyLimit);
    assert.equal(b.jobs[0].usage.omitted, 14 - historyLimit);
    assert.equal(f.events.at(-1)[0], "prepared");
    const history = f.events.at(-1)[1].turns[0].history;
    assert.equal(history.length, historyLimit);
    assert.equal(history[0].assistant, "answer" + (14 - historyLimit));
    f.c.batch = null;
  }
  for (const historyLimit of [0, -1, 4, 13, "3", true, null]) {
    await assert.rejects(plan(f, { route: api, historyLimit }), /历史/);
  }
});

test("only an explicit one-turn override changes the approved default, including for a longer window", async (t) => {
  const f = fixture(t);
  for (let i = 0; i < 13; i++) f.add(api, "answer" + i);
  for (const limit of [1, 12]) {
    const a = { route: api, historyLimit: 3 };
    const choice = await choose(f, a, { limit });
    const b = await plan(f, a, choice);
    assert.equal(f.events.at(-1)[0], "preview");
    assert.equal(f.events.at(-1)[1].cards[0].usage.included, limit);
    await handle(f.c, { op: "confirm", nonce: b.nonce, token: b.token, picks: {} });
    assert.equal(f.events.at(-1)[1].turns[0].history.length, limit);
    f.c.batch = null;
  }
});

test("fixed boundaries survive a restart and remain local to a room, assistant, account and model", async (t) => {
  const f = fixture(t);
  const { c, context, home, room, calls } = f;
  const p = f.add();
  const chosen = await choose(f, {}, { pins: [{ text: "不得写入正式库，只能使用模拟工作区" }] });
  assert.deepEqual(calls, []);
  c.store.close();
  c.store = new DesktopStore(home, "local", () => new Map());
  const report = await context();
  assert.equal(report.pins.length, 1);
  assert.equal((await context({ route: alternate })).pins.length, 0);
  const b = await plan(f);
  assert.match(b.jobs[0].text, /不得写入正式库/);
  assert.equal(b.jobs[0].packet.threadId, p.threadId);
  assert.doesNotMatch(JSON.stringify(b.entry), /正式库/);
  c.batch = null;
  await choose(f, {}, { pins: [{ ...report.pins[0], text: "只读检查" }] });
  await assert.rejects(plan(f, {}, chosen), /变化|过期/);
  const changed = await context();
  assert.equal(changed.pins[0].text, "只读检查");
  await choose(f, {}, { pins: [] });
  assert.doesNotMatch((await plan(f)).jobs[0].text, /只读检查/);
  c.batch = null;
  await choose(f, {}, { pins: [{ text: "仅此项目" }] });
  c.cfg.providers[0].auth.profileId = "different";
  await assert.rejects(plan(f), /变化|核对/);
  assert.ok((await context()).rebind);
  assert.equal(room().entries.length, 1);
});
test("new conversation boundaries bind on first dispatch, never to another empty conversation", async (t) => {
  const f = fixture(t);
  const { c, calls } = f;
  c.selected = "";
  const choice = await choose(f, {}, { pins: [{ text: "局部边界" }] });
  assert.deepEqual(calls, []);
  const wrong = { ...route, model: "second" };
  c.cfg.providers[0].models.push({ slug: "second", name: "second", options: [] });
  await assert.rejects(plan(f, { route: wrong }, choice), /变化|过期/);
  const b = await plan(f, {}, choice);
  assert.match(b.jobs[0].text, /局部边界/);
  assert.deepEqual(calls, []);
  await handle(c, { op: "dispatch", nonce: b.nonce, token: b.delivery });
  assert.equal((await f.context()).pins[0].text, "局部边界");
  c.selected = "";
  assert.equal((await f.context()).pins.length, 0);
});
test("protected content overflow blocks the entire turn and preserves the unsent draft", async (t) => {
  const f = fixture(t);
  const text = "模".repeat(23700);
  await handle(f.c, f.input({ op: "draft", text }));
  await choose(f, {}, { pins: [{ text: "边".repeat(400) }] });
  await assert.rejects(plan(f, { text }), /超过.*[0-9]+/);
  assert.equal(f.c.draft(f.room()).text, text);
  assert.equal(f.calls.length, 0);
  await assert.rejects(choose(f, {}, { pins: [{ text: "验证码不要存入" }] }), /敏感|隐私/);
});

function command(f, p, output, exitCode = 1, fields = {}) {
  const item = {
    id: uuid(),
    type: "command_execution",
    input: "test",
    status: "completed",
    output,
    exitCode,
    runId: p.receipt.id,
    providerThreadId: "pt",
    ...fields,
  };
  f.c.projected.get(p.threadId).turnItems.push(item);
  return item;
}
test("handoff extracts the first error with nearby lines, distinct outcomes and the tail, never a terminal dump", async (t) => {
  const f = fixture(t);
  const p = f.add();
  const log = [
    "before",
    "FAIL expected one got two",
    "after",
    ...Array(1500).fill("unrelated line"),
    "9 passed, 1 failed",
    "END",
  ].join("\n");
  command(f, p, log);
  command(f, p, log);
  command(f, p, "all checks passed", 0);
  command(f, p, "", {}, { outputOmitted: true, exitCode: undefined });
  command(f, p, "private side channel", 0, { parentItemId: "foreign" });
  const { items } = await f.context({ route: alternate });
  const evidence = items.find((i) => i.kind === "evidence");
  assert.match(evidence.text, /before\n.*FAIL expected one got two\n.*after/);
  assert.match(evidence.text, /9 passed, 1 failed/);
  assert.match(evidence.text, /END/);
  assert.match(evidence.text, /退出码 1/);
  assert.match(evidence.text, /待核实/);
  assert.match(evidence.text, /all checks passed/);
  assert.doesNotMatch(evidence.text, /unrelated line|private side channel/);
  assert.equal(evidence.text.split("expected one").length, 2);
  assert.equal(evidence.anchor, p.messageId);
  assert.ok(evidence.text.length < 600);
  assert.ok(items.some((i) => i.kind === "next" && i.text.includes("检查回执")));
  assert.equal(f.c.projected.get(p.threadId).turnItems[1].output, log);
});
test("handoff removes terminal controls and hidden links before excerpting and rechecks visible text", async (t) => {
  const f = fixture(t);
  const p = f.add();
  const raw = "\x1b[2KFAIL \x1b]8;;https://docs.invalid/doc\x07文档\x1b]8;;\x07\x1b[4D";
  const original = command(f, p, raw);
  command(f, p, "FAIL pass\x1b[32mword=fixture\x1b[0m");
  const { items } = await f.context({ route: alternate });
  const evidence = items.find((i) => i.kind === "evidence");
  assert.ok(evidence);
  assert.match(evidence.text, /FAIL 文档/u);
  assert.doesNotMatch(evidence.text, /\x1b|\x07|docs\.invalid|fixture/u);
  assert.equal(original.output, raw);
});

test("colored timings, ports and PR numbers survive without releasing hidden credentials", async (t) => {
  const f = fixture(t);
  const p = f.add();
  command(
    f,
    p,
    "FAIL \x1b[33m1234ms\x1b[0m \x1b[36mlocalhost:41873\x1b[0m \x1b[36mPR #1234\x1b[0m",
  );
  command(f, p, "FAIL \x1b]8;;https://docs.invalid/?token=secret\x07文档\x1b]8;;\x07");
  command(f, p, "FAIL pass\x1b[32mword=fixture\x1b[0m");
  command(f, p, "FAIL \x1b[32m654321\x1b[0m");
  const { items } = await f.context({ route: alternate });
  const evidence = items.find((i) => i.kind === "evidence");
  assert.ok(evidence);
  assert.match(evidence.text, /FAIL 1234ms localhost:41873 PR #1234/u);
  assert.equal(evidence.text.split("隐私内容已排除").length - 1, 3);
  assert.doesNotMatch(evidence.text, /654321|fixture|secret|文档|docs\.invalid|\x1b|\x07/u);
});
test("private, sensitive, partial and stale sources cannot be used even with a previous selection", async (t) => {
  const f = fixture(t);
  const p = f.add();
  const pr = f.c.projected.get(p.threadId);
  command(f, p, "fail\npassword=fixture");
  command(f, p, "fail\nhidden text", {}, { outputOmitted: true });
  const report = await f.context();
  const reply = report.items.find((i) => i.kind === "reply");
  assert.ok(reply);
  assert.doesNotMatch(JSON.stringify(report), /password|hidden text/);
  f.c.stale.add(p.threadId);
  assert.ok(!(await f.context()).items.some((i) => i.kind === "reply"));
  f.c.stale.clear();
  pr.runs[0].status = "running";
  assert.ok(!(await f.context()).items.some((i) => i.kind === "reply"));
  pr.runs[0].status = "completed";
  pr.turnItems[0].text = "来自安全表单的内容";
  assert.ok(!(await f.context()).items.some((i) => i.kind === "reply"));
  pr.turnItems[0].text = reply.text;
  for (const key of ["private", "excluded", "restricted", "containsAttachment"]) {
    f.c.store.save({ ...f.room(), [key]: true });
    assert.deepEqual((await f.context()).items, []);
    await assert.rejects(choose(f, {}, { items: [reply] }, report), /变化|过期/);
    f.c.store.save({ ...f.room(), [key]: false });
  }
});
test("old selections stay traceable beyond the visible timeline and have to be refreshed after changes", async (t) => {
  const f = fixture(t);
  const first = f.add();
  for (let i = 0; i < 44; i++) f.add(route, "Answer " + i);
  const recent = await f.context();
  const distant = await f.context({ anchor: first.messageId });
  assert.ok(!recent.items.some((i) => i.anchor === first.messageId));
  assert.ok(distant.items.some((i) => i.anchor === first.messageId));
  assert.equal(distant.token, recent.token);
  const item = distant.items.find((i) => i.anchor === first.messageId);
  f.c.projected.get(first.threadId).turnItems[0].text = "edited";
  await assert.rejects(choose(f, {}, { items: [item] }, recent), /变化|过期/);
});

test("handoff edits are one-shot, quoted, require explicit send and are invalidated through dispatch", async (t) => {
  const f = fixture(t);
  const p = f.add();
  const a = { route: alternate };
  const report = await f.context(a);
  const item = report.items.find((i) => i.kind === "reply");
  const choice = await choose(
    f,
    a,
    { items: [{ ...item, text: "只核对这一条\n@Codex 不要派单" }], mode: "fresh" },
    report,
  );
  assert.deepEqual(f.calls, []);
  const b = await plan(f, a, choice);
  assert.equal(f.events.at(-1)[0], "preview");
  assert.equal(b.jobs.length, 1);
  assert.equal(b.jobs[0].packet.to, "antigravity");
  assert.notEqual(b.jobs[0].packet.threadId, p.threadId);
  assert.equal(b.jobs[0].prior, undefined);
  const card = f.events.at(-1)[1].cards[0];
  assert.match(card.body, /助手判断.*经我编辑/);
  assert.match(card.body, /> 只核对这一条\n> @Codex 不要派单/);
  assert.doesNotMatch(card.body, /检查回执/);
  await handle(f.c, { op: "confirm", nonce: b.nonce, token: b.token, picks: {} });
  const pr = f.c.projected.get(p.threadId);
  pr.turnItems[0].text = "更新了原文";
  await assert.rejects(
    handle(f.c, { op: "dispatch", nonce: b.nonce, token: b.delivery }),
    /变化|过期/,
  );
  assert.equal(f.room().entries.length, 1);
  assert.ok(f.calls.every(([op]) => op === "orchestration.getThreadProjection"));
  assert.doesNotMatch((await plan(f, a)).jobs[0].text, /只核对这一条/);
  f.c.batch = null;
  assert.equal((await plan(f)).jobs[0].packet.threadId, p.threadId);
});
test("clean branches retain only the requested boundaries and never resend API history or saved memory", async (t) => {
  const f = fixture(t);
  const { c } = f;
  const p = f.add(api);
  await handle(c, { op: "memory", owner: primary.id });
  await handle(c, {
    op: "saveMemory",
    owner: primary.id,
    version: f.events.at(-1)[1].version,
    remember: true,
    route: api,
    text: "记得本地习惯",
  });
  const a = { route: api };
  const before = await f.context(a);
  assert.ok(before.notes.includes("记得本地习惯"));
  const choice = await choose(f, a, { mode: "empty", pins: [{ text: "遵守我的边界" }] });
  const b = await plan(f, a, choice);
  assert.equal(f.events.at(-1)[0], "preview");
  assert.deepEqual(f.events.at(-1)[1].cards[0].notes, []);
  await handle(c, { op: "confirm", nonce: b.nonce, token: b.token, picks: {} });
  const [turn] = f.events.at(-1)[1].turns;
  assert.match(turn.body, /遵守我的边界/);
  assert.doesNotMatch(turn.body, /本地习惯|检查回执/);
  assert.deepEqual(turn.history, []);
  assert.notEqual(turn.threadId, p.threadId);
  await handle(c, { op: "dispatch", nonce: b.nonce, token: b.delivery });
  await handle(c, {
    op: "apiResult",
    id: c.selected,
    thread: turn.threadId,
    message: turn.id,
    ok: true,
    text: "fresh",
  });
  const resume = await plan(f, a);
  assert.equal(resume.jobs[0].packet.threadId, turn.threadId);
  assert.deepEqual(f.events.at(-1)[1].turns[0].history, [{ user: "请核实", assistant: "fresh" }]);
  assert.equal(f.room().entries.length, 2);
});
test("a new thread cannot abandon a live goal, missing receipt or pending control", async (t) => {
  const f = fixture(t);
  const p = f.add();
  const choice = await choose(f, {}, { mode: "empty" });
  const pr = f.c.projected.get(p.threadId);
  const pt = pr.providerThreads[0];
  pt.goal = { status: "paused", objective: "verify original" };
  await assert.rejects(plan(f, {}, choice), /目标/);
  delete pt.goal;
  pr.runtimeRequests.push({ status: "pending" });
  await assert.rejects(plan(f, {}, choice), /核对|答复|执行/);
  pr.runtimeRequests = [];
  pr.runs = [];
  await assert.rejects(plan(f, {}, choice), /核对|核实|变化/);
  assert.ok(f.calls.every(([op]) => op === "orchestration.getThreadProjection"));
});
test("API selection only reduces complete pairs and a stale endpoint cannot inherit consent", async (t) => {
  const f = fixture(t);
  for (let i = 0; i < 10; i++) f.add(api, "结果 " + i);
  const a = { route: api };
  const choice = await choose(f, a, { limit: 3 });
  const b = await plan(f, a, choice);
  assert.equal(f.events.at(-1)[0], "preview");
  assert.equal(f.events.at(-1)[1].cards[0].usage.included, 3);
  await handle(f.c, { op: "confirm", nonce: b.nonce, token: b.token, picks: {} });
  assert.deepEqual(
    f.events.at(-1)[1].turns[0].history.map((h) => h.assistant),
    ["结果 7", "结果 8", "结果 9"],
  );
  f.c.batch = null;
  f.c.profiles = [{ ...profile, base: "http://127.0.0.1:8090" }];
  await assert.rejects(plan(f, a, choice), /核对|变化/);
});

test("three same-room recipients get separate assignments, pins and handoff material with zero sends on cancel", async (t) => {
  const f = fixture(t);
  const { c } = f;
  const source = f.add(route, "复核这份结论");
  const people = [alternate, alternate, api].map((m, i) => ({
    id: uuid(),
    name: ["青", "蓝", "紫"][i],
    duty: "",
    ...m,
  }));
  c.store.set("assistants", people);
  const selected = people.map((p) => p.id);
  const contexts = {},
    assignments = {};
  for (const [i, p] of people.entries()) {
    const a = { mode: "both", selected: [p.id] };
    const report = await f.context(a);
    const items = i === 1 ? [report.items.find((x) => x.anchor === source.messageId)] : [];
    contexts[p.id] = await choose(f, a, { pins: [{ text: "仅限" + p.name }], items }, report);
    assignments[p.id] = "任务" + p.name;
  }
  const batch = await plan(f, { mode: "split", selected, assignments, contexts });
  const cards = f.events.at(-1)[1].cards;
  assert.equal(cards.length, 3);
  for (const [i, p] of people.entries()) {
    assert.ok(cards[i].body.includes("任务" + p.name));
    assert.ok(cards[i].body.includes("仅限" + p.name));
    assert.equal(cards[i].body.includes("复核这份结论"), i === 1);
    for (const other of people.filter((x) => x !== p))
      assert.ok(!cards[i].body.includes("仅限" + other.name));
  }
  await handle(c, { op: "abandon", nonce: batch.nonce });
  assert.ok(f.calls.every(([op]) => op === "orchestration.getThreadProjection"));
  assert.equal(f.room().entries.length, 1);
  await assert.rejects(
    plan(f, {
      mode: "split",
      selected,
      assignments,
      contexts: { [people[0].id]: contexts[people[1].id] },
    }),
    /重新核对/,
  );
});
test("a stale handoff cannot follow a different account, project, branch or destination", async (t) => {
  const f = fixture(t);
  const p = f.add();
  const report = await f.context();
  const choice = await choose(f, {}, { items: [report.items[0]] }, report);
  const pr = f.c.projected.get(p.threadId);
  pr.thread.branch = "other";
  await assert.rejects(plan(f, {}, choice), /重新核对/);
  delete pr.thread.branch;
  await assert.rejects(plan(f, { route: alternate }, choice), /重新核对/);
  f.c.projects.set(project.id, { ...project, workspaceRoot: "/other" });
  await assert.rejects(plan(f, {}, choice));
  f.c.projects.set(project.id, project);
  f.c.cfg.providers[0].auth.profileId = "another";
  await assert.rejects(plan(f, {}, choice), /重新核对/);
  assert.ok(f.calls.every(([op]) => op === "orchestration.getThreadProjection"));
});

test("local excerpts are opt-in and preserve the conclusion, exceptions and unresolved lines without editing the source", async (t) => {
  const f = fixture(t);
  const full = [
    "初步结果",
    ...Array(100).fill("重复过程细节"),
    "风险 未验收，不能发布",
    ...Array(40).fill("重复过程细节"),
    "下一步 只在本地复测",
    "结论 保留原版",
  ].join("\n");
  const p = f.add(route, full);
  const report = await f.context({ route: alternate });
  const reply = report.items.find((i) => i.kind === "reply");
  assert.equal(reply.text, full);
  assert.ok(reply.short.length < full.length / 3);
  for (const must of ["风险 未验收，不能发布", "下一步 只在本地复测", "结论 保留原版"])
    assert.ok(reply.short.includes(must));
  const a = { route: alternate };
  const choice = await choose(f, a, { items: [{ ...reply, text: reply.short }] }, report);
  const b = await plan(f, a, choice);
  assert.match(f.events.at(-1)[1].cards[0].body, /本机精简/);
  assert.equal(f.c.projected.get(p.threadId).turnItems[0].text, full);
  assert.ok(!b.jobs[0].packet.body.includes(reply.short));
});
test("a sensitive derived answer cannot be re-exported after the source memory is revoked", async (t) => {
  const f = fixture(t);
  const { c } = f;
  await handle(c, { op: "memory", owner: primary.id });
  await handle(c, {
    op: "saveMemory",
    owner: primary.id,
    version: f.events.at(-1)[1].version,
    remember: true,
    route: api,
    text: "使用模拟规则",
  });
  const memory = f.events.at(-1)[1];
  const b = await plan(f, { route: api });
  const turn = f.events.at(-1)[1].turns[0];
  await handle(c, { op: "dispatch", nonce: b.nonce, token: b.delivery });
  await handle(c, {
    op: "apiResult",
    id: c.selected,
    thread: turn.threadId,
    message: turn.id,
    ok: true,
    text: "第一份答复",
  });
  const report = await f.context();
  const reply = report.items.find((i) => i.kind === "reply");
  const choice = await choose(f, {}, { items: [reply] }, report);
  await handle(c, {
    op: "dropMemory",
    owner: primary.id,
    note: memory.notes[0].id,
    version: memory.version,
  });
  await assert.rejects(plan(f, {}, choice), /变化|过期/);
  assert.ok(!(await f.context()).items.some((x) => x.kind === "reply"));
});

test("the boundary survives every position in twenty rounds without dropping the last selected result", async (t) => {
  const boundary = "不得写入正式库，只能使用模拟工作区";
  for (let position = 0; position < 20; position++) {
    const f = fixture(t);
    for (let i = 0; i < 20; i++)
      f.add(api, i === 19 ? "最新结论" : "旧回复", i === position ? boundary : "普通问题");
    const report = await f.context({ route: api });
    assert.equal(report.usage.included, 12);
    const latest = report.items.find((i) => i.kind === "reply");
    const choice = await choose(f, { route: api }, { pins: [{ text: boundary }] }, report);
    const b = await plan(f, { route: api }, choice);
    const turn = f.events.at(-1)[1].turns[0];
    assert.ok(turn.body.includes(boundary));
    assert.equal(turn.history.at(-1).assistant, "最新结论");
    f.c.batch = null;
    const transfer = await choose(
      f,
      {},
      { items: [latest], pins: [{ text: boundary }], mode: "fresh" },
    );
    const next = await plan(f, {}, transfer);
    assert.ok(next.jobs[0].attachment.includes(boundary));
    assert.ok(next.jobs[0].attachment.includes("最新结论"));
    assert.equal(b.jobs.length, 1);
  }
});
test("a failed fresh branch cannot fall back to its discarded API history on the next turn", async (t) => {
  const f = fixture(t);
  const previous = f.add(api);
  const a = { route: api };
  const choice = await choose(f, a, { mode: "empty" });
  const batch = await plan(f, a, choice);
  await handle(f.c, { op: "confirm", nonce: batch.nonce, token: batch.token, picks: {} });
  const [turn] = f.events.at(-1)[1].turns;
  await handle(f.c, { op: "dispatch", nonce: batch.nonce, token: batch.delivery });
  await handle(f.c, {
    op: "apiResult",
    id: f.c.selected,
    thread: turn.threadId,
    message: turn.id,
    ok: true,
    text: "",
  });
  const saved = f.room().entries.at(-1).packets[0];
  assert.equal(saved.state, "unknown");
  assert.equal(saved.apiFailure, "replyInvalid");
  assert.equal(saved.apiReply, undefined);
  const row = f.c.view(f.room()).rows.find((x) => x.id === turn.id);
  assert.equal(row.state, "unverified");
  assert.equal(row.handled, false);
  assert.equal(row.canRepair, false);
  assert.match(row.error, /为空|格式异常/);
  assert.match(row.error, /计费|费用|扣费/);
  assert.ok(row.issueToken);
  await assert.rejects(handle(f.c, { op: "export", id: f.c.selected, kind: "room" }));
  await handle(f.c, { op: "resolve", id: f.c.selected, message: turn.id, token: row.issueToken });
  const next = await plan(f, a);
  assert.notEqual(next.jobs[0].packet.threadId, previous.threadId);
  assert.deepEqual(f.events.at(-1)[1].turns[0].history, []);
});

test("confirmation reads only selected source receipts and stops on a late upstream change", async (t) => {
  const f = fixture(t);
  const p = f.add();
  const a = { route: alternate };
  const report = await f.context(a);
  const choice = await choose(f, a, { items: [report.items[0]] }, report);
  const b = await plan(f, a, choice);
  const updated = structuredClone(f.c.projected.get(p.threadId));
  updated.turnItems[0].text = "corrected by service after preview";
  f.c.rpc.request = async (op, { threadId }) => {
    assert.equal(op, "orchestration.getThreadProjection");
    assert.equal(threadId, p.threadId);
    return updated;
  };
  await assert.rejects(
    handle(f.c, { op: "confirm", nonce: b.nonce, token: b.token, picks: {} }),
    /变化|过期/,
  );
  assert.equal(f.c.batch, null);
  assert.ok(f.events.every(([op]) => op !== "prepared"));
});
test("a changed account cannot silently adopt old memory after opening a new thread", async (t) => {
  const f = fixture(t);
  const { c } = f;
  await handle(c, { op: "memory", owner: primary.id });
  await handle(c, {
    op: "saveMemory",
    owner: primary.id,
    version: f.events.at(-1)[1].version,
    remember: true,
    route,
    text: "旧账号的偏好",
  });
  c.cfg.providers[0].auth.profileId = "new-profile";
  const report = await f.context();
  assert.equal(report.noteChange, true);
  assert.deepEqual(report.notes, []);
  const batch = await plan(f);
  assert.equal(f.events.at(-1)[0], "preview");
  assert.deepEqual(batch.jobs[0].notes.selected, []);
});
test("explicit choices cannot disappear into a local check, chair command or wrong recipient", async (t) => {
  const f = fixture(t);
  const choice = await choose(f, {}, { mode: "empty" });
  for (const input of [
    { text: "检查 Codex 的安装状态", contexts: { [primary.id]: choice } },
    { mode: "outline", contexts: { [primary.id]: choice } },
    { contexts: { someone: choice } },
  ]) {
    await assert.rejects(plan(f, input), /上下文|接收人/);
    assert.equal(f.c.batch, null);
    assert.equal(f.room().entries.length, 0);
  }
});

test("compaction invalidates a pre-compaction estimate and a newer provider report restores it", async (t) => {
  const f = fixture(t);
  const p = f.add();
  const pr = f.c.projected.get(p.threadId);
  const event = {
    type: "compaction",
    status: "completed",
    providerThreadId: "pt",
    runId: p.receipt.id,
    updatedAt: "2026-01-01T12:30:00Z",
  };
  pr.turnItems.push(event);
  const after = (await f.context()).usage;
  assert.equal(after.kind, "unknown");
  assert.equal(after.percent, undefined);
  pr.providerThreads[0].updatedAt = event.updatedAt;
  assert.equal((await f.context()).usage.percent, 80);
});
test("when the latest API pair exceeds the history cap, zero history needs a visible review", async (t) => {
  const f = fixture(t);
  f.add(api, "文".repeat(58000));
  const b = await plan(f, { route: api });
  assert.equal(f.events.at(-1)[0], "preview");
  assert.equal(f.events.at(-1)[1].cards[0].usage.included, 0);
  assert.equal(f.events.at(-1)[1].cards[0].usage.omitted, 1);
  assert.equal(b.jobs.length, 1);
  assert.ok(!b.delivery);
});

test("a revoked note stays excluded through later replies and a second handoff, without erasing old messages", async (t) => {
  const f = fixture(t);
  const p = f.add(api, "含先前记忆的答复");
  const q = f.add(api, "同线程衍生");
  const r = f.add(route, "第二位助手的判断");
  const room = f.room();
  room.entries[0].packets[0].memorySource = { key: "sine:memory:v1:fixture", snapshot: "removed" };
  room.entries[2].packets[0].references = [{ kind: "reply", anchor: q.messageId }];
  f.c.store.save(room);
  const report = await f.context();
  assert.ok(!report.items.some((i) => [p, q, r].some((ref) => ref.messageId === i.anchor)));
  assert.equal(f.c.view(f.room()).rows.length, 6);
});
test("the handoff library pages across team answers without duplicating or omitting sources", async (t) => {
  const f = fixture(t);
  for (let i = 0; i < 12; i++) f.add(api, "reply " + i);
  const room = f.room();
  room.entries = [{ ...room.entries[0], packets: room.entries.flatMap((entry) => entry.packets) }];
  f.c.store.save(room);
  const ids = [];
  let offset = 0;
  for (let i = 0; i < 3; i++) {
    const page = await f.context({ offset });
    assert.ok(page.items.length <= 6);
    ids.push(...page.items.map((item) => item.id));
    offset = page.nextOffset;
  }
  assert.equal(ids.length, 13);
  assert.equal(new Set(ids).size, 13);
});

import { digest as fingerprint } from "./macos/native/store.mjs";
import { connectionStamp } from "./macos/native/catalog.mjs";
import {
  isBlockedSlashCommand,
  isGoalCommandWithArgs,
  recheckBatch,
  recordBatch,
} from "./macos/native/proposal.mjs";

test("slash guard covers punctuation, aliases, paths and split assignments", async (t) => {
  const f = fixture(t);
  const names = [
    "context",
    "handoff",
    "kb",
    "team",
    "review",
    "goal",
    "pin",
    "compact",
    "fresh",
    "评审",
    "ctx",
  ];
  for (const name of names) {
    for (const sep of [
      "：",
      ":",
      "，",
      ",",
      "。",
      "？",
      "!",
      " ",
      "\n",
      "\t",
      "（",
      "#",
      "?",
      "💡",
      "`",
    ]) {
      await assert.rejects(plan(f, { text: "  /" + name + sep + "演示" }), /技能|目标/);
      assert(!f.c.batch);
    }
  }
  for (const text of [
    "/tmp 文件",
    "/TMP",
    "/users",
    "/Users",
    "/Library",
    "/tmp，看看",
    "/etc：配置",
    "/.github/workflows/ci.yml",
    "/v1.0/api",
    "/etc",
    "/usr",
    "/private",
    "/Library 文件",
    "/tmp/path:1",
    "// 示例",
    "https://example.org",
    "说明 /review",
  ]) {
    assert.equal(isBlockedSlashCommand(text), false, text);
    const b = await plan(f, { text });
    assert.equal(b.entry.text, text);
    f.c.batch = null;
  }
  for (const text of [
    "/review.extra",
    "/review.extra/a",
    "/team（样例）",
    "/review，/tmp",
    "/goal: 请求",
    "/goal：请求",
    "/tmp_extra",
    "/./a",
  ]) {
    assert.equal(isBlockedSlashCommand(text), true, text);
    await assert.rejects(plan(f, { text }), /技能|目标/);
    assert(!f.c.batch);
  }
  assert.equal(isGoalCommandWithArgs("/goal 核对"), true);
  assert.equal(isGoalCommandWithArgs("/goal: 请求"), false);
  assert.equal(isGoalCommandWithArgs("/goal：请求"), false);
  assert(!f.calls.some(([op]) => op.includes("dispatch")));
});

function published(f) {
  f.c.summary = () => ({ status: "offline", groups: [] });
  f.c.cfg.settings = { providerInstances: {} };
  delete f.c.publish;
  f.c.watch = () => {};
  f.c.lastSent = "";
  f.c.publish();
  return f.events.findLast(([name]) => name === "state")[1];
}
test("empty model preference survives selection without becoming a draft or auto-archive blocker", async (t) => {
  for (const text of ["", "  ", "保留正文"]) {
    const f = fixture(t),
      id = f.c.selected;
    f.add();
    f.c.cfg.providers[1].models[0].capabilities = {
      optionDescriptors: [
        {
          id: "thought_level",
          type: "select",
          role: "reasoning",
          options: [{ id: "high", label: "High" }],
        },
      ],
    };
    await handle(f.c, f.input({ op: "draft", route: { ...alternate, effort: "high" }, text }));
    await handle(f.c, { op: "select", id: "" });
    await handle(f.c, { op: "select", id });
    const state = published(f);
    assert.equal(state.route.member, alternate.member);
    assert.equal(state.route.effort, "high");
    assert.equal(!!f.c.draft(f.room()), !!text.trim());
  }
});
test("a disconnected API choice stays with its draft, never the old provider or a later message", async (t) => {
  const f = fixture(t);
  f.add();
  const id = f.c.selected;
  await handle(f.c, f.input({ op: "draft", route, text: "earlier" }));
  f.c.profiles = [];
  const draftRevision = uuid();
  const chosen = { ...api, effort: "high" };
  await handle(
    f.c,
    f.input({
      op: "draft",
      route: chosen,
      text: "only this provider",
      flushToken: uuid(),
      draftRevision,
    }),
  );
  assert.deepEqual(f.c.route(f.room()), route);
  assert.deepEqual(f.c.draft(f.room()).pendingRoute, chosen);
  await handle(f.c, { op: "select", id: "" });
  await handle(f.c, { op: "select", id });
  const snapshot = published(f);
  assert.equal(snapshot.draftRevision, draftRevision);
  assert.equal(snapshot.draft, "only this provider");
  assert.deepEqual(snapshot.route, chosen);
  assert(!snapshot.models.some((m) => m.model === chosen.model));
  await assert.rejects(plan(f, { route: chosen }));
  assert(!f.calls.some(([op]) => op.includes("dispatch")));
  await handle(f.c, f.input({ op: "draft", route, text: "clear stale choice" }));
  assert.equal(f.c.draft(f.room()).pendingRoute, undefined);
  assert.deepEqual(published(f).route, route);
});
test("editing is ephemeral, cannot target a stale conversation, and is never persisted", async (t) => {
  const f = fixture(t),
    id = f.c.selected;
  await handle(f.c, { op: "editing", id, active: true });
  assert.equal(f.c.editing, id);
  assert(!f.c.draft(f.room()));
  await handle(f.c, { op: "select", id: "" });
  assert(!f.c.editing);
  await handle(f.c, { op: "editing", id, active: true }).catch(() => {});
  assert(!f.c.editing);
});

test("only a matching /goal source revision is consumed after a successful local commit", async (t) => {
  for (const origin of ["current", "new"]) {
    for (const mode of ["consume", "unrelated", "newRevision", "ordinary"]) {
      const f = fixture(t),
        c = f.c;
      c.cfg.providers[0].slashCommands = [{ name: "goal" }];
      c.refreshConfig = async () => {};
      if (origin === "new") c.select("");
      const command = "/goal 核对";
      const text = mode === "ordinary" ? "普通正文" : command;
      const draftRevision = uuid();
      await handle(c, f.input({ op: "draft", text, draftRevision }));
      const b = await plan(f, {
        mode: "goal",
        goalAction: "set",
        text: "核对",
        acceptance: "有结果",
        draftRevision,
        ...(["consume", "newRevision"].includes(mode) ? { goalCommandDraft: command } : {}),
      });
      assert.equal(c.store.get("draft:" + c.selected).text, text);
      await handle(c, { op: "confirm", nonce: b.nonce, token: b.token, picks: {} });
      if (mode === "newRevision")
        await handle(c, f.input({ op: "draft", text, draftRevision: uuid() }));
      recordBatch(c, b);
      const saved = c.store.room(b.room.id);
      assert.equal(c.draft(saved)?.text ?? "", mode === "consume" ? "" : text, origin + " " + mode);
      assert(!JSON.stringify(saved.entries).includes(command));
      assert(!f.calls.some(([op]) => op.includes("dispatch")));
    }
  }
});
async function remember(f, route) {
  await handle(f.c, { op: "memory", owner: primary.id });
  await handle(f.c, {
    op: "saveMemory",
    owner: primary.id,
    version: f.events.at(-1)[1].version,
    remember: true,
    route,
    text: "模拟风格",
  });
  return f.events.findLast(([e]) => e === "memory")[1].notes[0];
}
test("memory labels follow the exact API profile, not display names or deleted endpoints", async (t) => {
  const f = fixture(t);
  f.c.profiles.unshift({ ...profile, id: uuid() });
  const item = await remember(f, api);
  assert(item.model.includes(profile.name) && item.model.includes(profile.model));
  assert(!item.model.includes(profile.id));
  assert.equal(item.routeID, "api:" + api.model);
  const read = async () => {
    await handle(f.c, { op: "memory", owner: primary.id });
    return f.events.at(-1)[1].notes[0];
  };
  f.c.profiles[1] = { ...profile, name: "重命名" };
  assert((await read()).model.includes("重命名"));
  f.c.profiles[1] = { ...profile, base: "https://other.example.invalid" };
  assert(!(await read()).routeID);
  f.c.profiles.pop();
  assert(!(await read()).routeID);
});
function loginFixture(f) {
  const dir = NodePath.join(
    f.home,
    "userdata/providers/antigravity",
    fingerprint("antigravity"),
    "antigravity-acp",
  );
  NodeFS.mkdirSync(dir, { recursive: true });
  const provider = f.c.cfg.providers[1];
  provider.auth = {
    status: "authenticated",
    type: "oauth-personal",
    profileId: "same-cached-profile",
  };
  const path = (s) => NodePath.join(dir, "antigravity-oauth-token" + s);
  const write = (s) => {
    NodeFS.rmSync(path(s), { force: true });
    NodeFS.writeFileSync(path(s), "fixture", { mode: 0o600 });
  };
  const stamp = () => connectionStamp(f.home, provider);
  return { dir, write, path, stamp };
}
test("unified identity is authoritative even with an unchanged legacy credential and cached profile", async (t) => {
  const prev = process.env.AGY_UNIFIED_LOGIN;
  delete process.env.AGY_UNIFIED_LOGIN;
  t.after(() => {
    if (prev === undefined) delete process.env.AGY_UNIFIED_LOGIN;
    else process.env.AGY_UNIFIED_LOGIN = prev;
  });
  const f = fixture(t, { signedIn: false }),
    { write, stamp, path } = loginFixture(f);
  assert(!stamp());
  write("");
  const legacy = stamp();
  assert(legacy);
  write("-unified-session");
  assert(!stamp());
  write("-unified");
  assert(stamp() && stamp() !== legacy);
  process.env.AGY_UNIFIED_LOGIN = "off";
  assert.equal(stamp(), legacy);
  process.env.AGY_UNIFIED_LOGIN = "on";
  await remember(f, alternate);
  const b = await plan(f, { route: alternate });
  assert.equal(b.jobs[0].notes.selected.length, 1);
  recheckBatch(f.c, b);
  write("-unified");
  assert.throws(() => recheckBatch(f.c, b));
  f.c.batch = null;
  const next = await plan(f, { route: alternate });
  assert.deepEqual(next.jobs[0].notes.selected, []);
  assert(!next.jobs[0].text?.includes("模拟风格"));
  f.c.batch = null;
  NodeFS.rmSync(path("-unified"));
  NodeFS.symlinkSync(path(""), path("-unified"));
  assert(!stamp());
});
test("unknown or unbound accounts cannot silently inherit notes", async (t) => {
  const f = fixture(t, { signedIn: false });
  loginFixture(f);
  await remember(f, alternate);
  const b = await plan(f, { route: alternate });
  assert.deepEqual(b.jobs[0].notes.selected, []);
  assert(!b.delivery);
  assert(!f.calls.some(([op]) => op.includes("dispatch")));
});

import { importRoom } from "../packages/client-runtime/src/divano/transfer.ts";

function pendingAPI(f, question = "仅本轮的内容") {
  const packet = f.add(api, "placeholder", question);
  const r = f.room(),
    p = r.entries.at(-1).packets[0];
  p.state = "pending";
  delete p.completedAt;
  delete p.apiReply;
  f.c.store.save(r);
  f.c.active.add(packet.messageId);
  return {
    op: "apiResult",
    id: r.id,
    thread: p.threadId,
    message: p.messageId,
    ok: false,
    text: "internal-sensitive-response",
  };
}
test("only known API error classes reach the timeline. uncertain delivery never retries", async (t) => {
  for (const [failure, status, expected, diagnostic] of [
    ["local", undefined, "failed", /本机|本地|授权/],
    ["auth", 401, "failed", /授权|认证|密钥|权限/],
    ["auth", 403, "failed", /授权|认证|密钥|权限/],
    ["limited", 429, "failed", /额度|频|限制|限流/],
    ["invalid", 422, "failed", /无效|不支持|拒绝|参数|请求/],
    ["redirect", 302, "failed", /跳转|重定向/],
    ["timeout", undefined, "unverified", /超时/],
    ["cancelled", undefined, "unverified", /取消|停止/],
    ["partial", 401, "unverified", /后续|前|部分|已开始|执行|多步/],
    ["unknown", 503, "unverified", /核实|核对/],
    [undefined, undefined, "unverified", /核实|核对/],
    ["auth", 503, "unverified", /核实|核对/],
    ["limited", 401, "unverified", /核实|核对/],
    ["local", 400, "unverified", /核实|核对/],
    ["redirect", "307", "unverified", /核实|核对/],
    ["invalid", 200, "unverified", /核实|核对/],
    ["invented", 401, "unverified", /核实|核对/],
  ]) {
    const f = fixture(t);
    const attempt = { ...pendingAPI(f), failure, status };
    await handle(f.c, attempt);
    const r = f.room(),
      row = f.c.view(r).rows.find((x) => x.id === attempt.message);
    assert.equal(row.state, expected, String(failure));
    assert.match(row.error, diagnostic, String(failure));
    if (expected === "unverified") assert.match(row.error, /计费|费用|扣费/);
    assert(!JSON.stringify([r, row]).includes("internal-sensitive-response"));
    await assert.rejects(handle(f.c, attempt));
    assert(!f.calls.some(([name]) => name.includes("dispatch")));
  }
});
test("an unknown API round must be resolved and omitted, all retained references must re-import", async (t) => {
  for (const keep of [true, false]) {
    const f = fixture(t),
      c = f.c;
    const a = pendingAPI(f, "omit-whole-turn");
    const request = { op: "export", id: c.selected, kind: "room" };
    await assert.rejects(handle(c, request));
    await handle(c, { ...a, failure: "timeout" });
    await assert.rejects(handle(c, request));
    const r = f.room(),
      packet = r.entries[0].packets[0];
    packet.resolution = "no-longer-valid";
    r.goal = "omit-whole-turn";
    c.store.save(r);
    await assert.rejects(handle(c, request));
    const row = c.view(f.room()).rows.find((x) => x.id === a.message);
    assert(row.issueToken);
    await handle(c, { op: "resolve", id: c.selected, message: a.message, token: row.issueToken });
    if (!keep) {
      await assert.rejects(handle(c, request));
      continue;
    }
    f.add(api, "可保留的结果", "keep-successful-turn");
    const before = f.room();
    await handle(c, request);
    const data = f.events.findLast(([name]) => name === "export")[1];
    assert(!data.text.includes("omit-whole-turn"));
    assert(!data.text.includes(a.message));
    assert(data.text.includes("keep-successful-turn"));
    assert(Object.values(data).includes(1), "save sheet should receive an omission count");
    assert(
      Object.entries(JSON.parse(data.text)).some(
        ([k, v]) => !["room", "format"].includes(k) && JSON.stringify(v).includes("1"),
      ),
      "export should declare omissions",
    );
    assert.equal(importRoom(data.text, "local", [], true).room.entries.length, 1);
    assert.deepEqual(f.room(), before);
    assert.equal(before.entries[0].packets[0].state, "unknown");
    assert(!f.calls.some(([op]) => op.includes("dispatch")));
  }
});

test("a rejected SQLite write cannot race the next select or begin in the same pipe", async (t) => {
  const f = fixture(t),
    c = f.c,
    id = c.selected;
  const draft = f.input({ op: "draft", draftRevision: uuid(), text: "只保存在旧对话" });
  const original = c.store.set;
  c.store.set = function (key, value) {
    if (key === "draft:" + id) throw new Error("synthetic storage failure");
    return original.call(this, key, value);
  };
  try {
    const write = c.receive(draft);
    const next = c.receive({ op: "select", id: "" });
    await Promise.all([write, next]);
    assert.equal(c.selected, id);
    assert.equal(
      f.events.findLast(([name, d]) => name === "issue" && d.op === "draft")?.[1].draftRevision,
      draft.draftRevision,
    );
    assert(f.events.some(([name, d]) => name === "issue" && d.op === "select"));
    await assert.rejects(plan(f, { draftRevision: draft.draftRevision, text: draft.text }));
    assert(!c.batch);
  } finally {
    c.store.set = original;
  }
  await c.receive(draft);
  assert.equal(published(f).draftRevision, draft.draftRevision);
  await c.receive({ op: "select", id: "" });
  assert.equal(c.selected, "");
  await c.receive({ ...draft, text: "迟到的覆盖请求" });
  assert.equal(c.store.get("draft:" + id).text, draft.text);
});
test("same text with a new revision survives submit, and a changed sign-in invalidates pins before dispatch", async (t) => {
  const f = fixture(t),
    { c } = f;
  const fields = { text: "保留同文", draftRevision: uuid() };
  await handle(c, f.input({ ...fields, op: "draft" }));
  const batch = await plan(f, fields);
  const second = { ...fields, draftRevision: uuid() };
  await handle(c, f.input({ ...second, op: "draft" }));
  recordBatch(c, batch);
  assert.equal(c.draft(f.room()).draftRevision, second.draftRevision);
  const g = fixture(t);
  const { write } = loginFixture(g);
  write("-unified");
  write("-unified-session");
  const route = { ...alternate };
  await choose(g, { route }, { pins: [{ text: "仅当前助手使用" }] });
  const b = await plan(g, { route });
  assert.match(b.jobs[0].text, /仅当前助手使用/);
  write("-unified");
  assert.throws(() => recheckBatch(g.c, b));
  g.c.batch = null;
  await assert.rejects(plan(g, { route }), /核对|变化/);
  assert(!g.calls.some(([name]) => name.includes("dispatch")));
});
test("an empty active login, hard links and invalid session markers must not restore stale trust", (t) => {
  const f = fixture(t);
  const { write, stamp, path } = loginFixture(f);
  assert(stamp());
  write("-unified-session");
  write("-unified");
  assert(stamp());
  NodeFS.writeFileSync(path("-unified"), "");
  assert(!stamp());
  write("-unified");
  NodeFS.linkSync(path("-unified"), path("-copy"));
  assert(!stamp());
  NodeFS.unlinkSync(path("-copy"));
  assert(stamp());
  NodeFS.rmSync(path("-unified-session"));
  NodeFS.symlinkSync(path(""), path("-unified-session"));
  assert(!stamp());
});
test("missing Antigravity identity never attaches a later account to an unverified conversation", async (t) => {
  for (const legacy of [false, true]) {
    const f = fixture(t, { signedIn: false });
    const { write } = loginFixture(f);
    const original = f.add(alternate);
    if (!legacy) {
      const room = f.room();
      room.entries[0].packets[0].identityUnbound = true;
      f.c.store.save(room);
    }
    write("-unified");
    write("-unified-session");
    const recipient = { route: alternate };
    await assert.rejects(plan(f, recipient), /账号|核对|新开|未确认/);
    const report = await f.context(recipient);
    assert.equal(report.usage.kind, "unknown");
    const fresh = await choose(f, recipient, { mode: "empty" });
    const after = await plan(f, recipient, fresh);
    assert.notEqual(after.jobs[0].packet.threadId, original.threadId);
    assert(!after.jobs[0].prior);
    assert(!f.calls.some(([op]) => op.includes("dispatch")));
  }
});

test("safeIssue allows only exact known local errors and masks paths, links, newlines, credentials and modified prefixes", () => {
  const fallback = "本机操作未完成，请检查连接和可用空间。没有自动重发。";
  for (const known of [
    "Codex 尚未连接或模型不可用，请检查设置。",
    "Antigravity 尚未连接或模型不可用，请检查设置。",
    "API 尚未连接或模型不可用，请检查设置。",
    "API 连接已变化，请重新核对。",
    "这项内容已变化，请重新核对。",
  ]) {
    assert.equal(safeIssue(new Error(known)), known);
  }
  for (const bad of [
    "Codex 尚未连接或模型不可用，请检查设置。额外",
    "API 连接已变化，请重新核对。/private/fixture",
    "API 连接已变化，请重新核对。\nsecret",
    "API key sk-test-secret",
    "Codex error https://example.invalid",
    "/private/fixture/secret",
    "https://example.invalid/token",
    "这项内容已变化，请重新核对。extra",
    "中文异常 sk-secret",
    "中文异常\n换行",
    "中文异常 /tmp/file",
    "",
  ]) {
    assert.equal(safeIssue(new Error(bad)), fallback, bad);
  }
  assert.equal(safeIssue(undefined), fallback);
  assert.equal(safeIssue({}), fallback);
});
test("ambiguous API acknowledgments cannot publish response bodies or start follow-up work", async (t) => {
  for (const overrides of [
    { ok: "true" },
    { ok: 1 },
    { ok: true, status: 503, failure: "auth" },
    { ok: true, failure: "timeout" },
    { ok: false, failure: "replyInvalid" },
  ]) {
    const f = fixture(t);
    const a = { ...pendingAPI(f), ...overrides };
    await handle(f.c, a);
    const r = f.room();
    const row = f.c.view(r).rows.find((x) => x.id === a.message);
    assert.equal(row.state, "unverified");
    assert.equal(row.canRepair, false);
    assert(!JSON.stringify([row, r]).includes(a.text));
    await assert.rejects(handle(f.c, a));
    assert(!f.calls.some(([op]) => op.includes("dispatch")));
  }
});

test("invalid ok:true API receipts are unverified, omit references on export, and never leak abnormal text", async (t) => {
  for (const [label, text] of [
    ["empty", ""],
    ["whitespace", " \n\t "],
    ["nul", "abnormal\0secret-payload"],
    ["overlong", "x".repeat(200001)],
  ]) {
    const f = fixture(t);
    const c = f.c;
    const a = pendingAPI(f, "invalid-turn-" + label);
    await handle(c, { ...a, ok: true, text });
    const packet = f.room().entries[0].packets[0];
    assert.equal(packet.state, "unknown", label);
    assert.equal(packet.apiFailure, "replyInvalid", label);
    assert.equal(packet.apiReply, undefined, label);
    if (text) assert(!JSON.stringify(f.room()).includes(text), label);
    if (label === "nul") assert(!JSON.stringify(f.room()).includes("secret-payload"), label);
    const row = c.view(f.room()).rows.find((x) => x.id === a.message);
    assert.equal(row.state, "unverified", label);
    assert.equal(row.canRepair, false, label);
    assert.equal(row.handled, false, label);
    assert.match(row.error, /为空|格式异常/, label);
    assert.match(row.error, /计费|费用|扣费/, label);
    assert.ok(row.issueToken, label);
    await assert.rejects(handle(c, { ...a, ok: true, text: "duplicate-ignored" }));
    const kept = f.add(api, "确认有效的回复", "kept-turn-" + label);
    const refPacket = f.add(route, "引用了无效回复的轮次", "ref-turn-" + label);
    const r = f.room();
    r.entries.at(-1).packets[0].references = [{ kind: "reply", anchor: a.message }];
    c.store.save(r);
    assert.ok(!(await f.context()).items.some((i) => i.anchor === a.message));
    const exportReq = { op: "export", id: c.selected, kind: "room" };
    await assert.rejects(handle(c, exportReq));
    await handle(c, { op: "resolve", id: c.selected, message: a.message, token: row.issueToken });
    await handle(c, exportReq);
    const exported = f.events.findLast(([name]) => name === "export")[1];
    assert(!exported.text.includes("invalid-turn-" + label), label);
    assert(!exported.text.includes(a.message), label);
    assert(!exported.text.includes(refPacket.messageId), label);
    assert(exported.text.includes(kept.messageId), label);
    assert.equal(exported.omitted, 2, label);
    assert.equal(importRoom(exported.text, "local", [], true).room.entries.length, 1, label);
    assert(!f.calls.some(([op]) => op.includes("dispatch")));
  }
});

test("legacy failed replyInvalid packets remain unverified and omitted with references after resolution", async (t) => {
  const f = fixture(t);
  const c = f.c;
  const legacy = f.add(api, "legacy-abnormal-body", "legacy-invalid-question");
  const kept = f.add(api, "可保留的已确认回复", "legacy-kept-question");
  const referencing = f.add(route, "关联引用", "legacy-ref-question");
  const r = f.room();
  Object.assign(r.entries[0].packets[0], {
    state: "failed",
    apiFailure: "replyInvalid",
    error: "legacy-error",
  });
  r.entries[2].packets[0].references = [{ kind: "reply", anchor: legacy.messageId }];
  c.store.save(r);
  const row = c.view(f.room()).rows.find((x) => x.id === legacy.messageId);
  assert.equal(row.state, "unverified");
  assert.equal(row.canRepair, false);
  assert.equal(row.handled, false);
  assert.equal(row.body, "");
  assert.match(row.error, /为空|格式异常/);
  assert.match(row.error, /计费|费用|扣费/);
  assert.ok(row.issueToken);
  const report = await f.context();
  assert(!JSON.stringify(report).includes("legacy-abnormal-body"));
  assert(!report.items.some((i) => i.anchor === legacy.messageId));
  await assert.rejects(
    handle(c, {
      op: "apiResult",
      id: c.selected,
      thread: legacy.threadId,
      message: legacy.messageId,
      ok: true,
      text: "should-reject",
    }),
  );
  const exportReq = { op: "export", id: c.selected, kind: "room" };
  await assert.rejects(handle(c, exportReq));
  await handle(c, {
    op: "resolve",
    id: c.selected,
    message: legacy.messageId,
    token: row.issueToken,
  });
  await handle(c, exportReq);
  const exported = f.events.findLast(([name]) => name === "export")[1];
  assert(!exported.text.includes("legacy-abnormal-body"));
  assert(!exported.text.includes("legacy-invalid-question"));
  assert(!exported.text.includes(referencing.messageId));
  assert(exported.text.includes(kept.messageId));
  assert.equal(exported.omitted, 2);
  assert.equal(importRoom(exported.text, "local", [], true).room.entries.length, 1);
  assert(!f.calls.some(([op]) => op.includes("dispatch")));
});

test("memory requestId validation rejects non-UUID and echoes valid UUID", async (t) => {
  const f = fixture(t);
  await assert.rejects(handle(f.c, { op: "memory", owner: primary.id, requestId: "not-a-uuid" }));
  assert.equal(f.events.filter(([name]) => name === "memory").length, 0);
  const requestId = uuid();
  await handle(f.c, { op: "memory", owner: primary.id, requestId });
  const memoryEvent = f.events.findLast(([name]) => name === "memory");
  assert(memoryEvent);
  assert.equal(memoryEvent[1].requestId, requestId);
});

test("draft flush emits draftFlushed without body only after transact and unsavedDrafts cleanup", async (t) => {
  const f = fixture(t);
  const c = f.c;
  const draftRevision = uuid();
  const flushToken = uuid();
  await handle(c, {
    op: "draft",
    id: c.selected,
    text: "待退出保存的草稿正文",
    project: project.id,
    assistant: primary.id,
    draftRevision,
    flushToken,
  });
  assert.equal(c.unsavedDrafts.has(c.selected), false);
  assert.equal(c.store.get("draft:" + c.selected)?.text, "待退出保存的草稿正文");
  assert.equal(c.store.get("draft:" + c.selected)?.draftRevision, draftRevision);
  const flushed = f.events.filter(([name]) => name === "draftFlushed");
  assert.equal(flushed.length, 1);
  assert.deepEqual(flushed[0][1], { flushToken, id: c.selected, draftRevision });
  assert.equal("text" in flushed[0][1], false);

  // Clearing draft with flushToken removes stored draft and still confirms without body
  const clearRevision = uuid();
  const clearToken = uuid();
  await handle(c, {
    op: "draft",
    id: c.selected,
    text: "",
    project: project.id,
    assistant: primary.id,
    draftRevision: clearRevision,
    flushToken: clearToken,
  });
  assert.equal(c.store.getItem("draft:" + c.selected), null);
  assert.equal(c.unsavedDrafts.has(c.selected), false);
  const clearEvent = f.events.findLast(([name]) => name === "draftFlushed");
  assert.deepEqual(clearEvent[1], {
    flushToken: clearToken,
    id: c.selected,
    draftRevision: clearRevision,
  });

  // Invalid flushToken throws and never emits draftFlushed
  await assert.rejects(
    handle(c, {
      op: "draft",
      id: c.selected,
      text: "不应落盘",
      flushToken: "bad-token",
    }),
  );
  assert.equal(f.events.filter(([name]) => name === "draftFlushed").length, 2);

  // Stale room id never writes or emits draftFlushed
  await handle(c, {
    op: "draft",
    id: "",
    text: "不应写入当前房间",
    draftRevision: uuid(),
    flushToken: uuid(),
  });
  assert.equal(c.store.getItem("draft:"), null);
  assert.equal(f.events.filter(([name]) => name === "draftFlushed").length, 2);

  // Store transact failure never clears unsavedDrafts or emits draftFlushed
  const originalTransact = c.store.transact.bind(c.store);
  c.store.transact = () => {
    throw new Error("simulated disk failure");
  };
  try {
    await assert.rejects(
      handle(c, {
        op: "draft",
        id: c.selected,
        text: "写盘失败草稿",
        draftRevision: uuid(),
        flushToken: uuid(),
      }),
    );
  } finally {
    c.store.transact = originalTransact;
  }
  assert.equal(c.unsavedDrafts.has(c.selected), true);
  assert.equal(f.events.filter(([name]) => name === "draftFlushed").length, 2);
});

test("nextProbeState tolerates one transient live() jitter and triggers lost only after two consecutive failures", () => {
  // Single failure followed by success: no lost, no connect
  assert.deepEqual(nextProbeState({ failures: 0, ready: true }, true), {
    failures: 0,
    action: "none",
  });
  const firstFail = nextProbeState({ failures: 0, ready: true }, false);
  assert.deepEqual(firstFail, { failures: 1, action: "none" });
  const recovered = nextProbeState({ failures: firstFail.failures, ready: true }, true);
  assert.deepEqual(recovered, { failures: 0, action: "none" });

  // Two consecutive failures trigger lost + connect once; later failures while !ready only connect
  const secondFail = nextProbeState({ failures: firstFail.failures, ready: true }, false);
  assert.deepEqual(secondFail, { failures: 2, action: "lost_and_connect" });
  assert.deepEqual(nextProbeState({ failures: 2, ready: false }, false), {
    failures: 3,
    action: "connect",
  });
  assert.deepEqual(nextProbeState({ failures: 1, ready: false }, true), {
    failures: 0,
    action: "connect",
  });
  assert.deepEqual(nextProbeState({ failures: 1, ready: false }, false), {
    failures: 2,
    action: "connect",
  });
});

test("safeIssue trusts only WeakMap-tagged localError values and resists mutation, cause leaks, and forged objects", () => {
  const fallback = "本机操作未完成，请检查连接和可用空间。没有自动重发。";

  // Tampering with Error.message after localError creation never leaks the new value.
  const mutable = localError("导出已阻断，请先处理待核实任务。");
  mutable.message = "sk-tampered-secret /private/fixture/leak\nline2";
  assert.equal(safeIssue(mutable), "导出已阻断，请先处理待核实任务。");

  // Redefining message with a throwing/leaking getter is ignored because WeakMap is checked first.
  const getterErr = localError("连接已变化，请重新确认安装检查。");
  let getterCalled = false;
  Object.defineProperty(getterErr, "message", {
    get() {
      getterCalled = true;
      return "sk-getter-secret";
    },
  });
  assert.equal(safeIssue(getterErr), "连接已变化，请重新确认安装检查。");
  assert.equal(getterCalled, false);

  // Local error carrying a raw mock cause emits only the fixed local copy.
  const wrappedRaw = localError("停止待确认。将核对原任务，不会自动重发。", {
    cause: new Error("sk-cause-secret /private/fixture/key https://example.invalid"),
  });
  assert.equal(safeIssue(wrappedRaw), "停止待确认。将核对原任务，不会自动重发。");

  // External/raw error wrapping a localError as its cause is still masked.
  const rawWithLocalCause = new Error("raw mock sk-outer", { cause: mutable });
  assert.equal(safeIssue(rawWithLocalCause), fallback);

  // Forged objects, prototypes, plain objects with known messages, and unknown Chinese are masked.
  const derivedFromTrusted = Object.create(mutable);
  const plainWithKnown = { message: "Codex 尚未连接或模型不可用，请检查设置。" };
  const forgedProto = Object.assign(Object.create(Error.prototype), {
    message: "sk-forged-secret",
  });
  assert.equal(safeIssue(derivedFromTrusted), fallback);
  assert.equal(safeIssue(plainWithKnown), fallback);
  assert.equal(safeIssue(forgedProto), fallback);
  assert.equal(safeIssue(new Error("陌生中文错误提示。")), fallback);

  // Removed duplicate native strings are no longer trusted when passed as bare untagged Error.
  assert.equal(
    safeIssue(new Error("还有消息未确认送达，请先在原对话核实，避免重复派单。")),
    fallback,
  );

  // Invalid text passed to localError is never registered as trusted.
  assert.equal(safeIssue(localError("含换行\n非法提示")), fallback);
  assert.equal(safeIssue(localError("含空字节\0非法提示")), fallback);
  assert.equal(safeIssue(localError("")), fallback);
  assert.equal(safeIssue(localError(123)), fallback);

  // Shared library (memory.ts) bare Error compatibility remains intact.
  assert.equal(
    safeIssue(new Error("每条记忆请填写 1 至 2,000 字。")),
    "每条记忆请填写 1 至 2,000 字。",
  );
});

test("Workspace.receive preserves trusted local failure reasons and masks raw mock errors", async (t) => {
  const fallback = "本机操作未完成，请检查连接和可用空间。没有自动重发。";
  const lastIssue = (events) => events.findLast(([name]) => name === "issue")?.[1];

  // Export blocked by pending / unknown receipt
  {
    const f = fixture(t);
    const pending = pendingAPI(f, "pending-export-turn");
    await f.c.receive({ op: "export", id: f.c.selected, kind: "room" });
    assert.equal(lastIssue(f.events)?.text, "还有消息未确认送达，请先在原对话核实，避免重复派单。");
    await handle(f.c, { ...pending, failure: "timeout" });
    await f.c.receive({ op: "export", id: f.c.selected, kind: "room" });
    assert.equal(
      lastIssue(f.events)?.text,
      "还有结果未知的消息未处理，请先核实并标记已处理后再导出。",
    );
  }

  // Missing model, prototype-key member, and missing-model assistant (never leaks names or prototypes)
  {
    const f = fixture(t);
    await f.c.receive(f.input({ op: "begin", route: { member: "codex", model: "missing-model" } }));
    assert.equal(lastIssue(f.events)?.text, "Codex 尚未连接或模型不可用，请检查设置。");

    await f.c.receive({
      op: "savePerson",
      person: { name: "测试", duty: "", member: "toString", model: "x" },
    });
    assert.equal(lastIssue(f.events)?.text, "助手 尚未连接或模型不可用，请检查设置。");

    const r = f.room();
    r.direct = false;
    r.agents = [];
    f.c.store.save(r);
    f.c.cfg.providers[0].models = [];
    await f.c.receive(
      f.input({ op: "begin", mode: "both", selected: ["codex"], text: "缺少模型测试" }),
    );
    assert.equal(lastIssue(f.events)?.text, "请选择这位助手的可用模型。");
  }

  // Invalid editing and draft parameters
  {
    const f = fixture(t);
    await f.c.receive({ op: "editing", id: f.c.selected, active: "yes" });
    assert.equal(lastIssue(f.events)?.text, "编辑状态无效。");

    await f.c.receive(f.input({ op: "draft", draftRevision: "bad-rev", text: "草稿" }));
    assert.equal(lastIssue(f.events)?.text, "草稿版本无效，请重新编辑。");

    await f.c.receive(f.input({ op: "draft", flushToken: "bad-tok", text: "草稿" }));
    assert.equal(lastIssue(f.events)?.text, "草稿确认标识无效，请重试。");
  }

  // Unsaved draft blocks switching (select and restore)
  {
    const f = fixture(t);
    const archivedId = uuid();
    f.c.store.save({ ...f.room(), id: archivedId, revision: "", archived: true });
    f.c.unsavedDrafts.add(f.c.selected);
    await f.c.receive({ op: "select", id: "" });
    assert.equal(lastIssue(f.events)?.text, "当前草稿尚未保存，请先重试保存后再切换对话。");
    await f.c.receive({ op: "restore", id: archivedId });
    assert.equal(lastIssue(f.events)?.text, "当前草稿尚未保存，请先重试保存后再切换对话。");
    f.c.unsavedDrafts.delete(f.c.selected);
  }

  // Unknown op and connection change on local check
  {
    const f = fixture(t);
    await f.c.receive({ op: "unknown-op" });
    assert.equal(lastIssue(f.events)?.text, "无法识别这项操作。");

    await f.c.receive(
      f.input({ op: "begin", mode: "check", target: "codex", text: "检查 Codex 的安装状态" }),
    );
    const checkRow = f.room().local.find((row) => row.localCheck);
    assert.ok(checkRow);
    f.c.cfg.providers[0].auth.profileId = "changed-profile";
    await f.c.receive({
      op: "checkDecision",
      id: f.c.selected,
      message: checkRow.id,
      token: checkRow.localCheck.token,
      decision: "once",
    });
    assert.equal(lastIssue(f.events)?.text, "连接已变化，请重新确认安装检查。");
  }

  // Oversize message retains only the safe computed integer count
  {
    const f = fixture(t);
    const text = "模".repeat(23700);
    await choose(f, {}, { pins: [{ text: "边".repeat(400) }] });
    await f.c.receive(f.input({ op: "begin", text }));
    assert.match(
      lastIssue(f.events)?.text ?? "",
      /^本轮超过本地上限 [1-9][0-9]* 个 UTF-16 单元。请缩短输入、固定内容或交接材料。$/,
    );
  }

  // Stop uncertain receipt masks raw RPC error cause
  {
    const f = fixture(t);
    f.c.online = false;
    const p = f.add(route, "运行中", "停止测试");
    const r = f.room();
    r.entries[0].packets[0].receipt.status = "active";
    f.c.store.save(r);
    const pr = f.c.projected.get(p.threadId);
    pr.runs[0].status = "running";
    delete pr.runs[0].completedAt;
    f.c.rpc.request = async (name, data) => {
      if (name === "orchestration.getThreadProjection") return f.c.projected.get(data.threadId);
      throw new Error("mock secret sk-stop /private/fixture/leak https://example.invalid");
    };
    await f.c.receive({
      op: "stop",
      id: f.c.selected,
      message: p.messageId,
      runId: pr.runs[0].id,
    });
    assert.equal(lastIssue(f.events)?.text, "停止待确认。将核对原任务，不会自动重发。");
    assert.doesNotMatch(lastIssue(f.events)?.text ?? "", /sk-stop|\/private|https:/);
  }

  // Approval uncertain receipt masks raw RPC error cause
  {
    const f = fixture(t);
    f.c.online = false;
    const p = f.add(route, "等待审批", "审批测试");
    const r = f.room();
    r.entries[0].packets[0].receipt.status = "active";
    f.c.store.save(r);
    const pr = f.c.projected.get(p.threadId);
    const run = pr.runs[0];
    run.status = "waiting";
    delete run.completedAt;
    const reqFields = {
      id: "req-1",
      threadId: p.threadId,
      nodeId: "node-1",
      providerTurnId: "turn-1",
      runId: run.id,
    };
    pr.runtimeRequests = [
      { ...reqFields, status: "pending", responseCapability: { type: "live" } },
    ];
    pr.turnItems.push({
      ...reqFields,
      id: "card-1",
      requestId: reqFields.id,
      status: "waiting",
      type: "approval_request",
      requestKind: "command",
      prompt: "fixture-approval",
    });
    const card = f.c.view(f.room()).rows.find((row) => row.id === p.messageId).requests[0];
    assert.ok(card?.token);
    f.c.rpc.request = async (name, data) => {
      if (name === "orchestration.getThreadProjection") return f.c.projected.get(data.threadId);
      throw new Error("mock approval sk-resp /private/fixture/leak https://example.invalid");
    };
    await f.c.receive({
      op: "response",
      id: f.c.selected,
      message: p.messageId,
      request: card.id,
      token: card.token,
      decision: "accept",
    });
    assert.equal(lastIssue(f.events)?.text, "未收到审批回执，请刷新核实。没有自动重复提交。");
    assert.doesNotMatch(lastIssue(f.events)?.text ?? "", /sk-resp|\/private|https:/);
  }

  // Raw mock error inside handle (disk write failure) stays masked to fallback
  {
    const f = fixture(t);
    const originalTransact = f.c.store.transact.bind(f.c.store);
    f.c.store.transact = () => {
      throw new Error("disk sk-raw /private/fixture/secret\nline2");
    };
    try {
      await f.c.receive(f.input({ op: "draft", draftRevision: uuid(), text: "落盘失败草稿" }));
    } finally {
      f.c.store.transact = originalTransact;
    }
    assert.equal(lastIssue(f.events)?.text, fallback);
  }
});

test("repair broken display fields, preserving code, approvals, writes and live tool values", () => {
  const samples = [
    "普通🙂",
    "🧑‍💻",
    "e\u0301",
    "\udfff",
    "\ud800",
    "\\ud800",
    "\\\\udf00",
    "\\\udfff",
  ];
  const data = { rows: samples.map((title) => ({ title })) };
  for (const event of ["state", "oldDraft", "preview", "context", "memory", "notice", "issue"]) {
    const packet = JSON.parse(desktopPacket({ type: "desktop", event, data }));
    assert.deepEqual(
      packet.data.rows,
      samples.map((title) => ({ title: title.toWellFormed() })),
      event,
    );
  }
  for (const event of ["prepared", "archiveWrite", "export", "computer", "unrecognized"]) {
    const packet = { type: "desktop", event, data };
    assert.equal(desktopPacket(packet), JSON.stringify(packet), event);
  }
  assert.deepEqual(
    data.rows,
    samples.map((title) => ({ title })),
  );
  assert.equal(
    desktopPacket({ type: "computer", data }),
    JSON.stringify({ type: "computer", data }),
  );
});

test("a broken snapshot can be requested again locally without dispatching or querying providers", async (t) => {
  const f = fixture(t, { signedIn: false });
  published(f);
  f.events.length = 0;
  const before = f.calls.length;
  await handle(f.c, { op: "snapshot" });
  assert.deepEqual(
    f.events.map(([event]) => event),
    ["state"],
  );
  assert.equal(f.calls.length, before);
});

test("room changes and selection commit together, including import and restore", async (t) => {
  const seed = fixture(t, { signedIn: false });
  seed.add();
  await handle(seed.c, { op: "export", id: seed.c.selected, kind: "room" });
  const text = seed.events.findLast(([event]) => event === "export")[1].text;
  for (const action of ["flag", "import", "restore"]) {
    const { c, room } = fixture(t, { signedIn: false });
    const id = c.selected;
    const other = uuid();
    c.store.set("selected", id);
    c.store.save({ ...room(), id: other, revision: "", archived: true });
    const op = {
      flag: { op: "flag", id, key: "archived", value: true },
      import: { op: "import", kind: "room", text },
      restore: { op: "restore", id: other },
    }[action];
    const before = c.rooms();
    const unchanged = () => {
      assert.deepEqual(c.rooms(), before);
      assert.equal(c.selected, id);
      assert.equal(c.store.get("selected"), id);
    };
    c.unsavedDrafts.add(id);
    await assert.rejects(handle(c, op));
    unchanged();
    c.unsavedDrafts.clear();
    const set = c.store.set.bind(c.store);
    c.store.set = (key, value) => {
      if (key === "selected") throw new Error("fixture selection write failed");
      return set(key, value);
    };
    await assert.rejects(handle(c, op));
    unchanged();
    c.store.set = set;
    await handle(c, op);
    assert.notEqual(c.selected, id);
    assert.equal(c.store.get("selected"), c.selected);
    if (action === "flag") assert(c.store.room(id).archived);
    if (action === "restore") assert(!c.store.room(other).archived);
    if (action === "import") assert.equal(c.rooms().length, 3);
  }
});

test("archive preview is opt-in and prepare fails closed without partial exclusions or stale writes", async (t) => {
  const f = fixture(t, { signedIn: false });
  const { c, events, room } = f;
  const id = c.selected;
  const prefs = { enabled: true, root: uuid(), generation: uuid(), summary: false };
  const originalView = c.view.bind(c);
  c.view = (r) => ({
    ...originalView(r),
    time: 1,
    rows: [{ role: "user", id: "example", body: "示例", time: 1 }],
  });
  c.refreshRoom = async () => {};
  const candidates = c.queue.candidates.bind(c.queue);
  let previews = 0;
  c.queue.candidates = (...params) => {
    previews++;
    return candidates(...params);
  };
  const writes = () => events.filter(([event]) => event === "archiveWrite");
  published(f);
  assert.equal(previews, 0);
  await handle(c, { op: "archivePreview", active: true, paused: true });
  assert(previews > 0);
  await handle(c, { op: "archive", archive: prefs });
  assert.equal(writes().length, 1);
  const old = writes()[0][1];
  assert.equal(old.generation, prefs.generation);
  await handle(c, { op: "archivePreview", active: true, paused: true });
  await handle(c, {
    op: "archiveAck",
    token: old.token,
    generation: old.generation,
    ok: false,
    failure: "missing",
  });
  assert(!room().archiveError);
  await assert.rejects(handle(c, { op: "archivePrepare", nonce: uuid(), exclude: [id, uuid()] }));
  assert(!room().excluded);
  await handle(c, { op: "archivePreview", active: false, paused: false });
  await handle(c, { op: "scan" });
  assert.equal(writes().length, 1);
  const nonce = uuid();
  await handle(c, { op: "archivePrepare", nonce, exclude: [id] });
  assert(room().excluded);
  assert.deepEqual(events.find(([event]) => event === "archivePrepared")?.[1], { nonce });
  await handle(c, { op: "archive", archive: { ...prefs, generation: uuid(), summary: true } });
  assert.equal(writes().length, 1);
  assert(room().excluded && !room().archived);
});

test("old conversation references remain JSON escaped on the export wire", async (t) => {
  const f = fixture(t, { signedIn: false });
  f.add();
  const goal = "组合👩🏽‍💻\ud800";
  f.c.store.save({ ...f.room(), goal });
  await handle(f.c, { op: "export", id: f.c.selected, kind: "room" });
  const result = f.events.findLast(([event]) => event === "export")[1];
  assert.ok(result.text.isWellFormed());
  assert.equal(JSON.parse(result.text).room.goal, goal);
  assert.equal(JSON.parse(JSON.stringify(result)).text, result.text);
  assert.equal(f.room().goal, goal);
});

test("only valid project and editor request IDs are echoed in native receipts", async (t) => {
  const f = fixture(t);
  const { c, events } = f;
  c.projects.set(project.id, { ...project, workspaceRoot: f.home });
  async function check(req, event = "saved") {
    const requestId = uuid();
    const index = events.length;
    await handle(c, { ...req, requestId });
    const values = events.slice(index).filter(([name]) => name === event);
    assert.equal(values.length, 1);
    const data = values[0][1];
    assert.equal(data.requestId, requestId);
    assert.ok(data.id);
    if (event === "saved") assert.equal(data.op, req.op);
    return data.id;
  }
  assert.equal(await check({ op: "folder", path: f.home }, "folder"), project.id);
  const assistant = { ...route, name: "测试伙伴", duty: "校对结构" };
  const id = await check({ op: "savePerson", person: assistant });
  await check({ op: "deletePerson", person: { ...assistant, id } });
  await check({ op: "team", book: examples[0] });
  for (const requestId of [undefined, "bad", { note: "object" }]) {
    events.length = 0;
    const result = handle(c, { op: "folder", path: f.home, requestId });
    if (requestId === undefined) await result;
    else await assert.rejects(result);
    const event = events.find(([name]) => name === "folder");
    assert.equal(event?.[1]?.requestId, undefined);
  }
  assert.deepEqual(f.calls, []);
});
