import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import { DesktopStore, uuid } from "./macos/native/store.mjs";
import { Workspace } from "./macos/native/workspace.mjs";
import { handle } from "./macos/native/actions.mjs";
import { primaryBot } from "../apps/web/src/divano/direct.ts";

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
function fixture(t) {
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
