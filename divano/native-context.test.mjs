import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeTest from "node:test";
import { DesktopStore, localError, safeIssue, uuid, digest } from "./macos/native/store.mjs";
import { Workspace } from "./macos/native/workspace.mjs";
import { viewOf } from "./macos/native/timeline.mjs";
import { handle } from "./macos/native/actions.mjs";
import { desktopPacket, nextProbeState, safeStartupError } from "./macos/host.mjs";
import { examples } from "../packages/client-runtime/src/divano/playbooks.ts";
import { businessError } from "../packages/client-runtime/src/divano/businessIssue.ts";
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
test("only completed requested replies surface a card on Codex, Antigravity and API", (t) => {
  const f = fixture(t);
  for (const dest of [route, alternate, api]) {
    const p = f.add(dest, "答复\\n```a2ui\\n{}\\n```");
    const room = f.room();
    const packet = room.entries.at(-1).packets[0];
    const row = (state = {}) =>
      viewOf(room, f.c.projected, { loaded: true, ...state }).rows.find(
        (r) => r.id === p.messageId,
      );
    assert.equal(row().replyCard, undefined);
    packet.replyCard = 1;
    f.c.store.save(room);
    assert.equal(
      viewOf(f.room(), f.c.projected, { loaded: true }).rows.find((r) => r.id === p.messageId)
        .replyCard,
      true,
    );
    if (dest !== api) assert.equal(row({ stale: new Set([p.threadId]) }).replyCard, undefined);
    packet.historical = true;
    assert.equal(row().replyCard, undefined);
    assert.equal(row().cardSummary, true);
    room.imported = true;
    delete packet.historical;
    assert.equal(row().replyCard, undefined);
    assert.equal(row().cardSummary, true);
    delete room.imported;
    // Incomplete, interrupted, unverified or unrequested historical replies fall back to plain text.
    packet.historical = true;
    if (dest !== api) {
      const pr = f.c.projected.get(p.threadId);
      pr.runs.at(-1).status = "interrupted";
      assert.equal(row().replyCard, undefined);
      assert.equal(row().cardSummary, undefined);
      pr.runs.at(-1).status = "completed";
      assert.equal(row().cardSummary, true);
      assert.equal(row({ stale: new Set([p.threadId]) }).cardSummary, undefined);
    } else {
      const savedReply = packet.apiReply;
      delete packet.apiReply;
      assert.equal(row().cardSummary, undefined);
      packet.apiReply = savedReply;
    }
    delete packet.replyCard;
    assert.equal(row().replyCard, undefined);
    assert.equal(row().cardSummary, undefined);
  }
});

test("natural card requests, negations, discussions, previous answers and /ui behave precisely", async (t) => {
  const { requestsCard } = await import("./macos/native/cards.mjs");
  const { default: rules } = await import("./macos/native/rules.json", { with: { type: "json" } });
  const required = [
    "给我发布参数表单，包含项目名、数量、主题",
    "用交互卡片给我三种首页方案",
    "给我一份可勾选的任务清单，列出上线前的四项检查",
  ];
  for (const text of required) {
    const f = fixture(t);
    assert.equal(requestsCard({ mode: "direct", text }, "a"), true, text);
    const batch = await plan(f, { text });
    assert.equal(batch.jobs[0].packet.replyCard, 1, text);
    assert.ok(batch.jobs[0].text.includes("sine.cards.v1"), text);
  }
  for (const text of [
    "不要使用交互卡片",
    "请不要给我参数表单",
    "别给我生成任务清单卡",
    "我不需要可勾选的任务清单",
    "给我发布参数表单，不要用交互卡片",
    "给我三种方案，不用卡片",
    "请用交互卡片呈现的原理是什么",
    "请用交互卡片呈现，不要用卡片",
    "讨论参数表单校验",
    "交互卡片的实现",
    "参数表单校验",
    "给我解释交互卡片的实现",
    "帮我检查参数表单的校验逻辑",
    "交互卡片",
    "参数表单",
    "交互卡片怎么设计",
    "可勾选的任务清单怎么实现",
    "可勾选的任务清单，为什么不显示？",
    "给我一份报告，顺便提一下交互卡片",
    "我选择的方案是「启用交互卡片」。",
    "我选中的任务如下\n• 给我参数表单",
    "我填写的参数如下\n• 备注 给我交互卡片",
    "回复「小弦」的「给我参数表单」\n我选择的方案是「甲」。",
    "don't show an interactive card",
    "explain interactive card validation",
  ]) {
    const f = fixture(t);
    assert.equal(requestsCard({ mode: "direct", text }, "a"), false, text);
    const batch = await plan(f, { text });
    assert.equal(batch.jobs[0].packet.replyCard, undefined, text);
    assert.ok(!batch.jobs[0].text.includes("sine.cards.v1"), text);
  }
  for (const text of [
    "给我发布参数表单，不要包含密码字段",
    "分别给我一份参数表单",
    "帮我生成一份上线前可勾选的任务清单",
    "请用一张交互卡片展示三种首页方案",
    "Please give me an interactive card",
  ]) {
    assert.equal(requestsCard({ mode: "direct", text }, "a"), true, text);
  }
  assert.equal(
    requestsCard({ mode: "direct", requestCard: true, text: rules.uiPrompt + " 三种方案" }, "a"),
    true,
  );
  assert.equal(
    requestsCard({ mode: "direct", requestCard: true, text: "请用交互卡片呈现三种选项" }, "a"),
    true,
  );
  for (const text of ["请用交互卡片呈现的原理是什么", "请用交互卡片呈现，不要用卡片"]) {
    const f = fixture(t);
    assert.equal(requestsCard({ mode: "direct", requestCard: true, text }, "a"), false, text);
    const batch = await plan(f, { text, requestCard: true });
    assert.equal(batch.jobs[0].packet.replyCard, undefined, text);
    assert.ok(!batch.jobs[0].text.includes("sine.cards.v1"), text);
  }
  assert.equal(requestsCard({ mode: "direct", requestCard: false, text: "普通文本" }, "a"), false);
  assert.equal(
    requestsCard(
      { mode: "direct", requestCard: true, text: rules.uiPrompt, replyToCard: uuid() },
      "a",
    ),
    false,
  );
  const split = {
    mode: "split",
    text: "检查",
    assignments: { a: "请生成一张方案选择卡", b: "讨论参数表单校验" },
  };
  assert.equal(requestsCard(split, "a"), true);
  assert.equal(requestsCard(split, "b"), false);
  assert.equal(
    requestsCard({ mode: "direct", text: "给我交互卡片", replyToCard: uuid() }, "a"),
    false,
  );
});

test("one shared path corpus for native and service slash routing", async () => {
  const { isAllowedSlashPath } = await import("./macos/native/proposal.mjs");
  const { default: rules } = await import("./macos/native/rules.json", { with: { type: "json" } });
  for (const [name, expected] of Object.entries(rules.slashExamples))
    assert.equal(isAllowedSlashPath(name), expected, name);
});

test("card reply provenance survives draft edits, requires preview and cannot request another card", async (t) => {
  const f = fixture(t);
  const p = f.add(route, "example\n```a2ui\n{}\n```");
  const room = f.room();
  room.entries.at(-1).packets[0].replyCard = 1;
  f.c.store.save(room);
  f.add(route, "another answer");
  const row = (r) =>
    viewOf(r, f.c.projected, { loaded: true }).rows.find((v) => v.id === p.messageId);
  assert.equal(row(f.room()).previousCard, true);
  assert.equal(row({ ...f.room(), archived: true }).cardSummary, true);
  assert.equal(row({ ...f.room(), historyOnly: true }).replyCard, undefined);
  assert.equal(row({ ...f.room(), historyOnly: true }).cardSummary, true);
  const data = {
    text: "给我参数表单",
    replyToCard: p.messageId,
    draftRevision: uuid(),
    route: alternate,
  };
  await handle(f.c, f.input({ op: "draft", ...data }));
  assert.equal(f.c.store.get("draft:" + f.c.selected).replyToCard, p.messageId);
  await assert.rejects(plan(f, { ...data, replyToCard: uuid() }));
  await assert.rejects(plan(f, { ...data, draftRevision: uuid() }));
  const batch = await plan(f, { ...data, preview: false });
  assert.equal(f.events.at(-1)[0], "preview");
  assert.match(f.events.at(-1)[1].explain, /卡片来自/);
  assert.equal(batch.jobs[0].packet.replyCard, undefined);
  assert.equal(batch.jobs[0].packet.to, "antigravity");
  assert.equal(f.events.at(-1)[1].cards[0].replyCard, undefined);
  assert.ok(!f.events.some(([op]) => op === "prepared"));
});

test("card preview binds source and draftVersion across clear, swap, edit, projection change and normal Swift flow", async (t) => {
  const { recheckBatch } = await import("./macos/native/proposal.mjs");
  function cardFixture() {
    const f = fixture(t);
    const body = '说明\n```a2ui\n{"version":"1.0"}\n```';
    const cardA = f.add(route, body);
    const cardB = f.add(alternate, body);
    const room = f.room();
    for (const e of room.entries) for (const p of e.packets) p.replyCard = 1;
    f.c.store.save(room);
    return { f, cardA, cardB, body };
  }
  const mutations = [
    ["clear", async (f) => handle(f.c, f.input({ op: "draft", text: "", draftRevision: uuid() }))],
    [
      "clear-and-resave-same-revision",
      async (f, d) => {
        await handle(f.c, f.input({ op: "draft", text: "", draftRevision: uuid() }));
        await handle(f.c, f.input({ op: "draft", ...d }));
      },
    ],
    [
      "swap-card",
      async (f, d, cardB) =>
        handle(
          f.c,
          f.input({ op: "draft", ...d, replyToCard: cardB.messageId, draftRevision: uuid() }),
        ),
    ],
    [
      "swap-card-same-revision",
      async (f, d, cardB) =>
        handle(f.c, f.input({ op: "draft", ...d, replyToCard: cardB.messageId })),
    ],
    [
      "edit-text",
      async (f, d) =>
        handle(
          f.c,
          f.input({ op: "draft", ...d, text: d.text + "（修改）", draftRevision: uuid() }),
        ),
    ],
    [
      "edit-text-same-revision",
      async (f, d) => handle(f.c, f.input({ op: "draft", ...d, text: d.text + "（修改）" })),
    ],
    [
      "drop-card-link",
      async (f, d) => {
        const { replyToCard: _, ...plain } = d;
        await handle(f.c, f.input({ op: "draft", ...plain }));
      },
    ],
  ];
  for (const [label, mutate] of mutations) {
    const { f, cardA, cardB } = cardFixture();
    const d = {
      text: "回复「小弦」\n我选择的方案是「甲」。",
      replyToCard: cardA.messageId,
      draftRevision: uuid(),
    };
    await handle(f.c, f.input({ op: "draft", ...d }));
    const batch = await plan(f, { ...d, preview: false });
    assert.equal(f.events.at(-1)[0], "preview", label);
    assert.ok(batch.cardDraft, label);
    recheckBatch(f.c, batch);
    await mutate(f, d, cardB);
    assert.throws(() => recheckBatch(f.c, batch), /卡片草稿已变化/u, label);
    await assert.rejects(
      handle(f.c, { op: "confirm", nonce: batch.nonce, token: batch.token, picks: {} }),
      /卡片草稿已变化/u,
      label,
    );
    assert.equal(f.c.batch, null, label);
    assert.equal(f.room().entries.length, 2, label);
  }
  // Projection change after preview must be caught on confirm via fetchThread + recheckBatch.
  {
    const { f, cardA } = cardFixture();
    const d = { text: "回复卡片内容", replyToCard: cardA.messageId, draftRevision: uuid() };
    await handle(f.c, f.input({ op: "draft", ...d }));
    const batch = await plan(f, { ...d, preview: false });
    const pr = f.c.projected.get(cardA.threadId);
    pr.turnItems[0].text = "tampered\n```a2ui\n{}\n```";
    await assert.rejects(
      handle(f.c, { op: "confirm", nonce: batch.nonce, token: batch.token, picks: {} }),
      /卡片来源已变化/u,
    );
    assert.equal(f.c.batch, null);
  }
  // Omitted replyToCard still binds saved card draft, prevents install-check bypass, and never requests another card.
  {
    const { f, cardA } = cardFixture();
    const d = {
      text: "检查 Codex 的安装状态",
      replyToCard: cardA.messageId,
      draftRevision: uuid(),
    };
    await handle(f.c, f.input({ op: "draft", ...d }));
    const batch = await plan(f, { text: d.text, draftRevision: d.draftRevision, preview: false });
    assert.equal(f.events.at(-1)[0], "preview");
    assert.ok(batch.cardDraft);
    assert.equal(batch.jobs[0].packet.replyCard, undefined);
    assert.equal(f.room().local, undefined);
  }
  // Normal Swift manual card flow (refreshDraft save + begin saveDraft -> preview -> confirm -> dispatch)
  // replies to cardB using the mock Codex route (avoiding the unbound legacy Antigravity thread;
  // reassigning a Codex card to alternate is covered independently in the provenance test above).
  {
    const { f, cardB } = cardFixture();
    const d = {
      text: "回复「小弦」\n我选择的方案是「乙」。",
      replyToCard: cardB.messageId,
      draftRevision: uuid(),
      route,
    };
    await handle(f.c, f.input({ op: "draft", ...d }));
    const v1 = f.c.store.get("draft:" + f.c.selected).draftVersion;
    await handle(f.c, f.input({ op: "draft", ...d }));
    assert.equal(f.c.store.get("draft:" + f.c.selected).draftVersion, v1);
    const batch = await plan(f, { ...d, preview: true });
    assert.equal(f.events.at(-1)[0], "preview");
    await handle(f.c, { op: "confirm", nonce: batch.nonce, token: batch.token, picks: {} });
    assert.equal(f.events.at(-1)[0], "prepared");
    await handle(f.c, { op: "dispatch", nonce: batch.nonce, token: batch.delivery });
    assert.equal(f.room().entries.length, 3);
    assert.equal(f.c.store.get("draft:" + f.c.selected), null);
    assert.equal(f.room().entries.at(-1).packets[0].to, route.member);
    assert.equal(f.room().entries.at(-1).packets[0].replyCard, undefined);
  }
  // Concurrent edits to an ordinary non-card draft must not block an ordinary preview.
  {
    const f = fixture(t);
    const d = { text: "普通草稿", draftRevision: uuid() };
    await handle(f.c, f.input({ op: "draft", ...d }));
    const batch = await plan(f, { ...d, preview: true });
    assert.equal(batch.cardDraft, null);
    await handle(f.c, f.input({ op: "draft", text: "并发改稿", draftRevision: uuid() }));
    await handle(f.c, { op: "confirm", nonce: batch.nonce, token: batch.token, picks: {} });
    assert.equal(f.events.at(-1)[0], "prepared");
    await handle(f.c, { op: "dispatch", nonce: batch.nonce, token: batch.delivery });
    assert.equal(f.c.store.get("draft:" + f.c.selected).text, "并发改稿");
  }
});

test("card quoted lines pass direct and group both manual preview while unquoted mentions stay rejected", async (t) => {
  const quoted =
    "> 回复「小弦」的「选择 @ops 方案」\n> 我选择的方案是「联系 【Codex】 和 ＠bob」。\n> • 核对 【antigravity】";
  // Direct room manual preview accepts quoted lines, rejects unquoted @unknown or added @unknown.
  {
    const f = fixture(t);
    const card = f.add(route, "说明\n```a2ui\n{}\n```");
    const room = f.room();
    room.entries[0].packets[0].replyCard = 1;
    f.c.store.save(room);
    const rev = uuid();
    await handle(
      f.c,
      f.input({ op: "draft", text: quoted, replyToCard: card.messageId, draftRevision: rev }),
    );
    const batch = await plan(f, {
      text: quoted,
      replyToCard: card.messageId,
      draftRevision: rev,
      preview: true,
    });
    assert.equal(f.events.at(-1)[0], "preview");
    assert.ok(batch.cardDraft);
    f.c.batch = null;
    await assert.rejects(plan(f, { text: "普通消息 @unknown" }));
    await assert.rejects(plan(f, { text: quoted + "\n@unknown" }));
    await assert.rejects(plan(f, { text: quoted + "\n＠unknown" }));
  }
  // Group both manual preview accepts quoted lines, enforces exact text, binds pendingDraft and clears on dispatch.
  {
    const f = fixture(t);
    const card = f.add(route, "说明\n```a2ui\n{}\n```");
    const room = f.room();
    room.direct = false;
    room.groupId = uuid();
    room.groupMembers = ["codex", "antigravity"];
    room.agents = [];
    room.entries[0].packets[0].replyCard = 1;
    delete room.entries[0].packets[0].agentId;
    delete room.entries[0].packets[0].chatModel;
    f.c.store.save(room);
    const padded = "  " + quoted + "  ";
    const rev = uuid();
    await handle(
      f.c,
      f.input({ op: "draft", text: padded, replyToCard: card.messageId, draftRevision: rev }),
    );
    await assert.rejects(
      plan(f, { mode: "both", selected: ["codex"], text: quoted, draftRevision: rev }),
    );
    await assert.rejects(
      plan(f, {
        mode: "split",
        selected: ["codex"],
        assignments: { codex: "任务" },
        text: padded,
        draftRevision: rev,
      }),
    );
    await assert.rejects(
      plan(f, {
        mode: "split",
        selected: ["codex"],
        assignments: { codex: "任务" },
        text: "其他",
        replyToCard: card.messageId,
        draftRevision: rev,
      }),
    );
    await assert.rejects(
      plan(f, { mode: "direct", text: padded, replyToCard: card.messageId, draftRevision: rev }),
    );
    const batch = await plan(f, {
      mode: "both",
      selected: ["codex"],
      text: padded,
      draftRevision: rev,
      preview: false,
    });
    assert.equal(f.events.at(-1)[0], "preview");
    assert.ok(batch.cardDraft && batch.pendingDraft);
    assert.equal(batch.pendingDraft.text, padded);
    await handle(f.c, { op: "confirm", nonce: batch.nonce, token: batch.token, picks: {} });
    await handle(f.c, { op: "dispatch", nonce: batch.nonce, token: batch.delivery });
    assert.equal(f.c.store.get("draft:" + f.c.selected), null);
    await assert.rejects(
      plan(f, { mode: "both", selected: ["codex"], text: quoted + "\n@unknown" }),
    );
  }
});

test("card draft enforces mode, rejects unrelated explicit replyToCard, and keeps resume/repair unaffected", async (t) => {
  const { proposeRound } = await import("./macos/native/proposal.mjs");
  const { f, packet } = interruptedConversation(t, route, "direct");
  const card = f.add(alternate, "说明\n```a2ui\n{}\n```");
  const room = f.room();
  room.entries.at(-1).packets[0].replyCard = 1;
  f.c.store.save(room);
  const rev = uuid();
  await handle(
    f.c,
    f.input({ op: "draft", text: "回复卡片", replyToCard: card.messageId, draftRevision: rev }),
  );
  const currentRow = f.c.view(f.room()).rows.find((r) => r.id === packet.messageId);
  assert.ok(currentRow?.canRepair && currentRow.resumable && currentRow.issueToken);
  // Direct room cannot send card reply via mode "both", and unrelated modes reject explicit replyToCard.
  await assert.rejects(
    plan(f, { mode: "both", selected: ["codex"], text: "回复卡片", draftRevision: rev }),
  );
  await assert.rejects(
    plan(f, { mode: "outline", text: "拆解", replyToCard: card.messageId, draftRevision: rev }),
  );
  assert.throws(
    () =>
      proposeRound(
        f.c,
        f.input({
          mode: "resume",
          message: packet.messageId,
          issueToken: currentRow.issueToken,
          replyToCard: card.messageId,
        }),
        project,
      ),
    /卡片答复只能直接发送/u,
  );
  // Leftover card draft does not block ordinary resume or repair.
  const resumed = proposeRound(
    f.c,
    f.input({
      mode: "resume",
      message: packet.messageId,
      issueToken: currentRow.issueToken,
    }),
    project,
  ).batch;
  assert.ok(resumed && resumed.cardDraft === null);
  const repaired = proposeRound(
    f.c,
    f.input({
      mode: "repair",
      message: packet.messageId,
      issueToken: currentRow.issueToken,
    }),
    project,
  ).batch;
  assert.ok(repaired && repaired.cardDraft === null);
  assert.equal(f.c.store.get("draft:" + f.c.selected)?.replyToCard, card.messageId);
  // Implicit saved card draft matches by text, revision or goalCommandDraft must block non-card modes.
  for (const blocked of [
    { mode: "outline", text: "回复卡片" },
    { mode: "digest", text: "回复卡片" },
    { mode: "review", text: "回复卡片", selected: [primary.id], source: card.messageId },
    { mode: "ask", text: "回复卡片", selected: [primary.id], source: card.messageId },
    { mode: "answer", text: "回复卡片", selected: [primary.id], source: card.messageId },
    {
      mode: "split",
      text: "回复卡片",
      selected: [primary.id],
      assignments: { [primary.id]: "任务" },
    },
    { mode: "goal", goalAction: "set", text: "回复卡片" },
    { mode: "outline", text: "其他文本", draftRevision: rev },
    { mode: "digest", text: "其他文本", draftRevision: rev },
    {
      mode: "review",
      text: "其他文本",
      draftRevision: rev,
      selected: [primary.id],
      source: card.messageId,
    },
    {
      mode: "ask",
      text: "其他文本",
      draftRevision: rev,
      selected: [primary.id],
      source: card.messageId,
    },
    {
      mode: "answer",
      text: "其他文本",
      draftRevision: rev,
      selected: [primary.id],
      source: card.messageId,
    },
    {
      mode: "split",
      text: "其他文本",
      draftRevision: rev,
      selected: [primary.id],
      assignments: { [primary.id]: "任务" },
    },
    { mode: "goal", goalAction: "set", text: "其他目标", draftRevision: rev },
    { mode: "goal", goalAction: "set", text: "其他目标", goalCommandDraft: "回复卡片" },
  ]) {
    assert.throws(() => proposeRound(f.c, f.input(blocked), project), /卡片答复只能直接发送/u);
  }
  assert.equal(f.c.store.get("draft:" + f.c.selected)?.replyToCard, card.messageId);
  assert.equal(f.c.store.get("draft:" + f.c.selected)?.text, "回复卡片");
  // Ordinary non-card pendingDraft must never be created for or consume a replyToCard record.
  const { prepareDelivery, recordBatch } = await import("./macos/native/proposal.mjs");
  const clean = fixture(t);
  const cleanCard = clean.add(route, "说明\n```a2ui\n{}\n```");
  const cleanRoom = clean.room();
  cleanRoom.entries.at(-1).packets[0].replyCard = 1;
  clean.c.store.save(cleanRoom);
  const cleanRev = uuid();
  await handle(
    clean.c,
    clean.input({
      op: "draft",
      text: "回复卡片",
      replyToCard: cleanCard.messageId,
      draftRevision: cleanRev,
    }),
  );
  const cleanDraft = clean.c.store.get("draft:" + clean.c.selected);
  const detached = proposeRound(
    clean.c,
    clean.input({ mode: "direct", text: "回复卡片", draftRevision: cleanRev }),
    project,
    { savedDraft: cleanDraft, replyID: undefined },
  ).batch;
  assert.equal(detached.pendingDraft, null);
  prepareDelivery(clean.c, detached);
  recordBatch(clean.c, {
    ...detached,
    pendingDraft: {
      key: "draft:" + clean.c.selected,
      text: cleanDraft.text,
      draftRevision: cleanDraft.draftRevision,
      draftVersion: cleanDraft.draftVersion,
      goalCommand: false,
    },
  });
  assert.equal(clean.c.store.get("draft:" + clean.c.selected)?.replyToCard, cleanCard.messageId);
});

test("invalid draft replyToCard fails before unsavedDrafts barrier without clearing existing barrier", async (t) => {
  const f = fixture(t);
  const normal = f.add(route, "普通消息");
  const histCard = f.add(route, "旧卡\n```a2ui\n{}\n```");
  const validCard = f.add(route, "有效卡\n```a2ui\n{}\n```");
  const foreignId = uuid();
  const foreignCardId = uuid();
  const room = f.room();
  room.entries[1].packets[0].replyCard = 1;
  room.entries[1].packets[0].historical = true;
  room.entries[2].packets[0].replyCard = 1;
  f.c.store.save(room);
  f.c.store.save({
    ...room,
    id: foreignId,
    revision: "",
    entries: [
      {
        id: uuid(),
        time: room.created,
        text: "外房间",
        kind: "follow",
        packets: [{ ...room.entries[2].packets[0], messageId: foreignCardId, threadId: uuid() }],
      },
    ],
  });
  for (const bad of ["not-a-uuid", foreignCardId, normal.messageId, histCard.messageId]) {
    await assert.rejects(
      handle(f.c, f.input({ op: "draft", text: "草稿", replyToCard: bad })),
      /卡片/,
    );
    assert.equal(f.c.unsavedDrafts.has(f.c.selected), false, bad);
  }
  // Existing barrier survives invalid replyToCard.
  f.c.unsavedDrafts.add(f.c.selected);
  await assert.rejects(
    handle(f.c, f.input({ op: "draft", text: "草稿", replyToCard: foreignCardId })),
    /卡片/,
  );
  assert.equal(f.c.unsavedDrafts.has(f.c.selected), true);
  f.c.unsavedDrafts.delete(f.c.selected);
  // Real I/O failure with valid replyToCard still keeps barrier.
  const originalTransact = f.c.store.transact.bind(f.c.store);
  f.c.store.transact = () => {
    throw new Error("disk failure");
  };
  try {
    await assert.rejects(
      handle(f.c, f.input({ op: "draft", text: "草稿", replyToCard: validCard.messageId })),
    );
  } finally {
    f.c.store.transact = originalTransact;
  }
  assert.equal(f.c.unsavedDrafts.has(f.c.selected), true);
});

test("abandon during deferred refreshRoom cancels preparation, concurrent card edit rejects, and only idle expired previews recycle", async (t) => {
  // Deterministic deferred refreshRoom + matching abandon allows immediate next send.
  {
    const f = fixture(t);
    f.add(route, "旧回复");
    let releaseFirst;
    let firstStarted;
    const started = new Promise((resolve) => {
      firstStarted = resolve;
    });
    const gate = new Promise((resolve) => {
      releaseFirst = resolve;
    });
    const origRefresh = f.c.refreshRoom.bind(f.c);
    let callCount = 0;
    f.c.refreshRoom = async (...args) => {
      callCount++;
      if (callCount === 1) {
        firstStarted();
        await gate;
      }
      return origRefresh(...args);
    };
    const nonceA = uuid();
    const first = handle(
      f.c,
      f.input({ op: "begin", text: "第一条", preview: true, nonce: nonceA }),
    );
    await started;
    // Non-matching abandon must not cancel the in-flight preparation.
    await handle(f.c, { op: "abandon", nonce: uuid() });
    assert.equal(f.c.preparing?.nonce, nonceA);
    assert.equal(f.c.preparing?.abandoned, false);
    await handle(f.c, { op: "abandon", nonce: nonceA });
    assert.equal(f.c.preparing, false);
    // Next begin succeeds even before the abandoned refreshRoom resolves.
    const nonceB = uuid();
    await handle(f.c, f.input({ op: "begin", text: "第二条", preview: true, nonce: nonceB }));
    assert.equal(f.c.batch?.nonce, nonceB);
    releaseFirst();
    await first;
    assert.equal(f.c.batch?.nonce, nonceB);
    assert.equal(f.events.filter(([name]) => name === "preview").length, 1);
    assert.equal(f.events.at(-1)[1].nonce, nonceB);
    assert.equal(
      f.events.some(([name]) => name === "prepared"),
      false,
    );
  }
  // Concurrent card draft edit during await refreshRoom rejects stale card without install check bypass.
  {
    const f = fixture(t);
    const card = f.add(route, "说明\n```a2ui\n{}\n```");
    const room = f.room();
    room.entries[0].packets[0].replyCard = 1;
    f.c.store.save(room);
    const rev = uuid();
    const text = "检查 Codex 的安装状态";
    await handle(
      f.c,
      f.input({ op: "draft", text, replyToCard: card.messageId, draftRevision: rev }),
    );
    let release;
    let entered;
    const ready = new Promise((resolve) => {
      entered = resolve;
    });
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    f.c.refreshRoom = async () => {
      entered();
      await gate;
    };
    const pending = handle(f.c, f.input({ op: "begin", text, draftRevision: rev, preview: false }));
    await ready;
    await handle(f.c, f.input({ op: "draft", text: "", draftRevision: uuid() }));
    release();
    await assert.rejects(pending, /卡片草稿已变化/u);
    assert.equal(f.c.batch, null);
    assert.equal(f.c.preparing, false);
    assert.equal(f.room().local, undefined);
    assert.equal(
      f.events.some(([name]) => name === "preview" || name === "prepared"),
      false,
    );
  }
  // Recycle only expired previews that are neither confirming nor delivering.
  {
    const f = fixture(t);
    const first = await plan(f, { text: "待过期", preview: true });
    first.expires = 1;
    first.confirming = true;
    await assert.rejects(plan(f, { text: "不能回收confirming" }), /仍在核对/u);
    assert.equal(f.c.batch, first);
    first.confirming = false;
    first.delivery = uuid();
    await assert.rejects(plan(f, { text: "不能回收delivery" }), /仍在核对/u);
    assert.equal(f.c.batch, first);
    delete first.delivery;
    const next = await plan(f, { text: "可回收过期预览", preview: true });
    assert.notEqual(next, first);
    assert.equal(f.c.batch, next);
  }
});

test("steps use independent edits and reject stale, archived and read-only rooms", async (t) => {
  for (const flags of [
    { archived: true },
    { historyOnly: true },
    { imported: true },
    { environmentId: "other" },
    {},
  ]) {
    const f = fixture(t),
      r = f.room();
    r.playbook = { name: "one", steps: ["A", "B"], acceptance: "ok" };
    r.checked = [];
    const base = f.c.store.save({ ...r, ...flags });
    const action = {
      op: "steps",
      id: r.id,
      bookVersion: digest(JSON.stringify(r.playbook)),
      index: 0,
      on: true,
    };
    if (Object.keys(flags).length) {
      await assert.rejects(handle(f.c, action));
      assert.equal(f.room().revision, base.revision);
      continue;
    }
    for (const invalid of [
      { index: 3 },
      { index: -1 },
      { on: "yes" },
      { bookVersion: "old" },
      { index: undefined, checked: [0] },
    ])
      await assert.rejects(handle(f.c, { ...action, ...invalid }));
    f.c.selected = uuid();
    await assert.rejects(handle(f.c, action));
    f.c.selected = r.id;
    await Promise.all([handle(f.c, action), handle(f.c, { ...action, index: 1 })]);
    assert.deepEqual(f.room().checked, [0, 1]);
    const both = f.room().revision;
    await handle(f.c, action);
    assert.equal(f.room().revision, both);
    await handle(f.c, { ...action, on: false });
    assert.deepEqual(f.room().checked, [1]);
  }
});

test("card format stays turn-local, never becomes a tool or an implicit follow-up", async (t) => {
  const f = fixture(t);
  for (const text of ["请用交互卡片呈现三种选项", "给我参数表单", "可勾选的任务", "普通回复"]) {
    const batch = await plan(f, { text, route: api });
    const requested = text !== "普通回复";
    assert.equal(batch.entry.text, text);
    assert.equal(batch.jobs[0].packet.replyCard === 1, requested);
    assert.equal(batch.jobs[0].text.includes("sine.cards.v1"), requested);
    assert.equal(f.events.at(-1)[1].turns.length, 1);
    assert.ok(!batch.jobs[0].packet.body.includes("sine.cards.v1"));
    f.c.batch = null;
  }
});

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
    "ui",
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

function published(f, { publish = true } = {}) {
  f.c.summary = () => ({ status: "offline", groups: [] });
  f.c.cfg.settings = { providerInstances: {} };
  delete f.c.publish;
  f.c.watch = () => {};
  f.c.lastSent = "";
  if (!publish) return;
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

test("safeIssue requires a trusted source for native failures and preserves only exact legacy memory notices", () => {
  const fallback = "本机操作未完成，请检查连接和可用空间。没有自动重发。";
  for (const known of [
    "Codex 尚未连接或模型不可用，请检查设置。",
    "Antigravity 尚未连接或模型不可用，请检查设置。",
    "API 尚未连接或模型不可用，请检查设置。",
    "这项内容已变化，请重新核对。",
  ]) {
    assert.equal(safeIssue(localError(known)), known);
    assert.equal(safeIssue(new Error(known)), fallback);
  }
  const legacy = "API 连接已变化，请重新核对。";
  assert.equal(safeIssue(new Error(legacy)), legacy);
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
  const writeID = uuid();
  await f.c.receive({
    op: "saveMemory",
    owner: primary.id,
    version: "stale",
    requestId: writeID,
    text: "omitted",
  });
  const issue = f.events.findLast(([name]) => name === "issue")[1];
  assert.equal(issue.owner, primary.id);
  assert.equal(issue.requestId, writeID);
  assert.equal(issue.op, "saveMemory");
  assert.doesNotMatch(JSON.stringify(issue), /omitted/u);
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

const lastIssue = (events) => events.findLast(([name]) => name === "issue")?.[1];

test("assistant validation preserves separate name and duty errors without echoing user text", async (t) => {
  const f = fixture(t);
  for (const [name, duty, reason] of [
    ["@private", "", /助手名称需为/u],
    ["测试", "private".repeat(600), /助手职责最多/u],
  ]) {
    f.events.length = 0;
    await f.c.receive({ op: "savePerson", person: { name, duty, ...route } });
    const msg = lastIssue(f.events)?.text ?? "";
    assert.match(msg, reason);
    assert.doesNotMatch(msg, /private/u);
    assert.deepEqual(f.c.assistants(), []);
    assert.deepEqual(f.calls, []);
  }
});

test("Workspace.receive preserves trusted local failure reasons and masks raw mock errors", async (t) => {
  const fallback = "本机操作未完成，请检查连接和可用空间。没有自动重发。";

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

test("a retried team creation is durable, not a second creation or a stale update", async (t) => {
  const { c, events, home } = fixture(t);
  const creationId = uuid();
  const book = examples[0];
  const save = async (data) => {
    const requestId = uuid();
    await handle(c, { op: "team", requestId, creationId, book, ...data });
    const [key, receipt] = events.at(-1);
    assert.equal(key, "saved");
    assert.equal(receipt.requestId, requestId);
    return receipt.id;
  };
  const id = await save();
  c.store.close();
  c.store = new DesktopStore(home, "local", () => new Map());
  assert.equal(await save(), id);
  assert.equal(c.store.list("team:").length, 1);
  await assert.rejects(save({ book: examples[1] }));
  assert.equal(c.store.get("team:" + id).book.name, book.name);
  const changed = { ...book, name: "已明确修改" };
  await handle(c, { op: "team", id, book: changed, requestId: uuid() });
  assert.equal(await save(), id);
  assert.equal(c.store.get("team:" + id).book.name, changed.name);
  assert.notEqual(await save({ creationId: uuid() }), id);
  assert.equal(c.store.list("team:").length, 2);
  await assert.rejects(save({ creationId: "not-an-id" }));
  assert.equal(c.store.list("team:").length, 2);
  await assert.rejects(save({ id }));
  await handle(c, { op: "deleteTeam", id });
  await assert.rejects(save(), /移除/u);
  assert.equal(c.store.list("team:").length, 1);
  const another = uuid();
  const database = c.store.db;
  database.exec(
    "CREATE TEMP TRIGGER fail_receipt BEFORE INSERT ON native WHEN NEW.key LIKE 'teamCreate:%' BEGIN SELECT RAISE(ABORT, 'simulated'); END",
  );
  await assert.rejects(save({ creationId: another }), /simulated/u);
  assert.equal(c.store.get("team:" + another), null);
  assert.equal(c.store.get("teamCreate:" + another), null);
  database.exec("DROP TRIGGER fail_receipt");
  assert.equal(await save({ creationId: another }), another);
  assert.equal(c.store.list("team:").length, 2);
});

test("only internal business errors carry a fixed notice, even after mutation", () => {
  const err = businessError("MENTION_MISMATCH", "secret-fixture");
  err.message = "untrusted-fixture";
  err.code = "NO_REPLIES_TO_DIGEST";
  assert.match(safeIssue(err), /点名.*收件人/u);
  assert.doesNotMatch(safeIssue(err), /fixture|汇总/u);
  const fake = Object.assign(new Error("secret-fixture"), { code: "MENTION_MISMATCH" });
  assert.equal(safeIssue(fake), safeIssue(null));
  assert.equal(safeIssue(Object.create(err)), safeIssue(null));
});

test("room validation gives actionable, bounded notices through the real receive path", async (t) => {
  const f = fixture(t),
    { c, events, calls } = f;
  const team = { ...f.room(), agents: [] };
  delete team.direct;
  c.store.save(team);
  async function rejects(req, expected) {
    events.length = 0;
    await c.receive(req);
    const issues = events.filter(([type]) => type === "issue");
    assert.equal(issues.length, 1);
    assert.match(issues[0][1].text, expected);
    assert.equal(
      events.some(([type]) => type === "prepared" || type === "preview"),
      false,
    );
    assert.ok(!c.batch && !c.preparing);
  }
  await rejects(
    f.input({ op: "begin", mode: "both", selected: ["codex"], text: "@Antigravity 请查看" }),
    /点名.*收件人/u,
  );
  await rejects({ op: "team", book: { ...examples[0], steps: Array(13).fill("检查") } }, /12/u);
  await rejects(f.input({ op: "begin", mode: "digest" }), /可汇总|汇总.*回复/u);
  f.add();
  const room = f.room();
  delete room.entries[0].packets[0].agentId;
  delete room.entries[0].packets[0].chatModel;
  c.store.save(room);
  await handle(c, { op: "export", id: c.selected, kind: "room" });
  const text = events.findLast(([type]) => type === "export")[1].text;
  await rejects({ op: "import", kind: "room", text }, /已在本机|已导入/u);
  const broken = JSON.parse(text);
  broken.room.entries[0].packets[0].effort = "invalid input";
  await rejects({ op: "import", kind: "room", text: JSON.stringify(broken) }, /群聊记录不完整/u);
  assert.deepEqual(calls, []);
});

test("colored tokens and cursor movement preserve code output, never control payloads", async (t) => {
  const samples = [
    ["localhost:\x1b[1m41873\x1b[0m", "localhost:41873"],
    ["1234\x1b[2Kms", null],
    ["#\x1b[2K1234", null],
    ["port\x1b[3C1234", null],
    ["45\x1b[1K65\x1b[3C47", null],
    ["1234\rms", null],
    ["pass\rword=fixture", null],
    ["65\r43\r21", null],
    ["#\x1b[0m\x1b[36m1234\x1b[0m", "#1234"],
    ["\x1b[1000Dknown timing 1234ms", "known timing 1234ms"],
    ["\x1b[2K1234ms", "1234ms"],
    ["12\x1b[34m34\x1b[0mms", "1234ms"],
    ["\x1b]8;;https://docs.invalid/?token=fixture\x1b\\隐藏\x1b]8;;\x1b\\", null],
    ["\x1b]8;;https://docs.invalid/?token=fixture\x07隐藏\x1b]8;;\x07", null],
    ["\x1b]8;;https://docs.invalid/truncated", null],
    ["\x1b]8;;https://docs.invalid/path\x07shown\x1b]8;;\x07", "shown"],
    ["pass\x1b]8;;https://docs.invalid/path\x07word=fixture\x1b]8;;\x07", null],
    ["\x9d8;;https://docs.invalid/?token=fixture\x9c隐藏", null],
    ["\x1b]0;fixture\x07", null],
    ["\x1b[22;", null],
    ["pass\x1b[32mword=fixture\x1b[0m", null],
    ["65\x1b[32m43\x1b[0m21", null],
  ];
  for (const [output, expected] of samples) {
    const f = fixture(t),
      p = f.add();
    command(f, p, "FAIL " + output);
    const { items } = await f.context({ route: alternate });
    const proof = items.find((i) => i.kind === "evidence").text;
    if (expected) assert.ok(proof.includes(expected), expected);
    else assert.match(proof, /隐私内容已排除/u);
    assert.doesNotMatch(proof, /docs\.invalid|fixture|隐藏|654321|\x1b|\x07/u);
  }
});

test("private thread launches do not copy the assistant or room title into local metadata", async (t) => {
  const { sendPacket } = await import("./macos/native/proposal.mjs");
  const f = fixture(t);
  for (const branch of [undefined, "empty", "fresh"]) {
    const packet = { commandId: uuid(), messageId: uuid(), threadId: uuid(), to: "codex", branch };
    let recorded;
    f.c.rpc.request = async (op, body) => {
      assert.equal(op, "orchestration.launchThread");
      recorded = body;
      return {
        threadId: body.threadId,
        projection: {
          thread: {
            id: body.threadId,
            projectId: project.id,
            providerInstanceId: "codex",
            modelSelection: body.modelSelection,
            worktreePath: null,
          },
        },
      };
    };
    const room = {
      ...f.room(),
      private: true,
      goal: "title-fixture",
      title: branch ? "custom-fixture" : "",
    };
    const j = {
      packet,
      text: "body-fixture",
      person: { name: "agent-fixture" },
      model: { wire: { instanceId: "codex", model: "demo" } },
    };
    await sendPacket(f.c, { room }, j);
    assert.doesNotMatch(recorded.title, /fixture/u);
    assert.equal(recorded.generateTitle, false);
    assert.equal(recorded.initialMessage.text, "body-fixture");
    await sendPacket(f.c, { room: { ...room, private: false } }, j);
    assert.match(recorded.title, /agent-fixture/u);
  }
});

function groupFixture(t) {
  const f = fixture(t);
  const members = [route.member, alternate.member];
  f.c.store.save({
    ...f.room(),
    direct: false,
    agents: [],
    groupId: uuid(),
    groupMembers: members,
    groupName: "模拟双人群聊",
  });
  for (const provider of f.c.cfg.providers) {
    provider.models[0].capabilities = {
      optionDescriptors: [
        {
          id: provider.driver === "codex" ? "reasoningEffort" : "thought_level",
          role: "reasoning",
          type: "select",
          options: [{ id: "low", isDefault: true }, { id: "high" }],
        },
      ],
    };
  }
  function complete(dest, effort = "high") {
    const p = f.add(dest);
    const r = f.room();
    const saved = r.entries.at(-1).packets[0];
    delete saved.agentId;
    delete saved.chatModel;
    if (effort) saved.effort = effort;
    else delete saved.effort;
    const provider = f.c.cfg.providers.find((pr) => pr.driver === dest.member);
    saved.connection = connectionStamp(f.home, provider);
    f.c.store.save(r);
    return p;
  }
  return { ...f, complete };
}

test("both built-in group members retain the actual effort across pages and chair turns", async (t) => {
  const { proposeRound, sendPacket } = await import("./macos/native/proposal.mjs");
  for (const dest of [route, alternate]) {
    const f = groupFixture(t),
      id = dest.member;
    const input = (fields) => f.input({ mode: "both", selected: [id], ...fields });
    const preview = (routes) => proposeRound(f.c, input({ routes }), project);
    assert.deepEqual(published(f).memberRoutes, {});
    const first = preview({ [id]: { ...dest, effort: "high" } });
    assert.equal(first.preview.cards[0].effort, "high");
    const original = f.complete(dest);
    const other = dest === route ? alternate : route;
    for (const count of [0, 85]) {
      for (let i = 0; i < count; i++) f.complete(other, "low");
      if (count) {
        const r = f.room();
        const chair = {
          ...r.entries.at(-1).packets[0],
          messageId: uuid(),
          to: id,
          chairModel: "chair",
          effort: "low",
          model: "chair",
          threadId: uuid(),
          historical: true,
        };
        r.entries.push({
          id: uuid(),
          text: "主持",
          kind: "outline",
          time: r.created + 900000,
          packets: [chair],
        });
        f.c.store.save(r);
      }
      const state = published(f);
      assert.deepEqual(state.memberRoutes[id], { ...dest, effort: "high" });
      if (count) {
        assert.ok(state.earlier > 0);
        assert.ok(!state.rows.some((r) => r.id === original.messageId));
      }
      const { batch, preview: card } = preview({ [id]: { ...dest } });
      const j = batch.jobs[0];
      assert.equal(j.packet.threadId, original.threadId);
      assert.equal(card.cards[0].effort, "high");
      assert.equal(card.cards[0].effortLabel, "高");
      assert.equal(j.packet.effort, "high");
      const calls = [];
      f.c.rpc.request = async (name, params) => calls.push([name, params]);
      await sendPacket(f.c, batch, { ...j, text: "模拟" });
      assert.equal(calls[0][0], "orchestration.dispatchCommand");
      assert.deepEqual(calls[0][1].modelSelection.options, [
        { id: id === "codex" ? "reasoningEffort" : "thought_level", value: "high" },
      ]);
      const explicitDefault = preview({ [id]: { ...dest, effort: "" } });
      assert.equal(explicitDefault.preview.cards[0].effort, "");
      assert.equal(explicitDefault.preview.cards[0].effortLabel, "默认 · 低");
      const cleared = explicitDefault.batch.jobs[0];
      await sendPacket(f.c, explicitDefault.batch, { ...cleared, text: "重置" });
      assert.deepEqual(
        calls[1][1].modelSelection.options,
        id === "antigravity" ? [{ id: "thought_level", value: "low" }] : undefined,
      );
    }
    const branch = f.complete(dest, "low");
    const room = f.room();
    room.entries.at(-1).packets[0].branch = "fresh";
    f.c.store.save(room);
    assert.notEqual(branch.threadId, original.threadId);
    assert.deepEqual(published(f).memberRoutes[id], { ...dest, effort: "low" });
    const next = preview({ [id]: { ...dest } });
    assert.equal(next.batch.jobs[0].packet.threadId, branch.threadId);
    assert.equal(next.preview.cards[0].effort, "low");
    f.c.selected = "";
    assert.deepEqual(published(f).memberRoutes, {});
  }
});

test("ACP default is resolved per model and checked again at confirmation", async (t) => {
  const { proposeRound, recheckBatch } = await import("./macos/native/proposal.mjs");
  const f = groupFixture(t);
  const choice = f.c.cfg.providers.find((p) => p.driver === "antigravity").models[0].capabilities
    .optionDescriptors[0];
  choice.options = [{ id: "low" }, { id: "medium" }, { id: "high" }];
  const input = (effort) =>
    f.input({
      mode: "both",
      selected: ["antigravity"],
      routes: { antigravity: { ...alternate, effort } },
    });
  const preview = () => proposeRound(f.c, input(""), project);
  assert.equal(preview().batch.jobs[0].model.wire.options, undefined);
  f.complete(alternate, "low");
  assert.throws(preview, /默认.*手动/u);
  choice.currentValue = "medium";
  const { batch, preview: card } = preview();
  assert.equal(card.cards[0].effortLabel, "默认 · 中");
  assert.deepEqual(batch.jobs[0].model.wire.options, [{ id: "thought_level", value: "medium" }]);
  recheckBatch(f.c, batch);
  choice.currentValue = "low";
  assert.throws(() => recheckBatch(f.c, batch), /重新核对/u);
  choice.options[2].isDefault = true;
  const selected = preview();
  assert.equal(selected.preview.cards[0].effortLabel, "默认 · 高");
  assert.deepEqual(selected.batch.jobs[0].model.wire.options, [
    { id: "thought_level", value: "high" },
  ]);
  const explicit = proposeRound(f.c, input("medium"), project);
  assert.deepEqual(explicit.batch.jobs[0].model.wire.options, [
    { id: "thought_level", value: "medium" },
  ]);
  assert.deepEqual(f.calls, []);
});

test("cursor and carriage returns keep distinct rows without inventing an error", async (t) => {
  const f = fixture(t),
    p = f.add();
  command(f, p, "progress\rsummary 0\x1b[2Cfailed\rcomplete", 0);
  const { items } = await f.context({ route: alternate });
  const proof = items.find((i) => i.kind === "evidence").text;
  assert.match(proof, /未识别到错误行/u);
  assert.match(proof, /0 +failed\ncomplete/u);
  assert.doesNotMatch(proof, /[\x1b\r]/u);
});

test("a long direct message with duties returns a bounded notice before any delivery", async (t) => {
  const f = fixture(t),
    room = f.room();
  const person = { ...primary, id: uuid(), name: "示例", duty: "只检查格式" };
  room.agents = [person];
  f.c.store.save(room);
  await f.c.receive(f.input({ op: "begin", assistant: person.id, text: "字".repeat(23998) }));
  assert.match(lastIssue(f.events)?.text ?? "", /职责.*24,000/u);
  assert.deepEqual(f.calls, []);
  assert.ok(!f.c.batch && !f.c.preparing);
});

test("invalid room migrations and agent records never surface arbitrary text", async (t) => {
  for (const format of ["divano-desk/room/1", "divano-desk/room/2"]) {
    const f = fixture(t),
      room = f.room();
    delete room.direct;
    room.agents = [{ name: "fixture never print" }];
    await f.c.receive({ op: "import", kind: "room", text: JSON.stringify({ format, room }) });
    assert.match(lastIssue(f.events)?.text ?? "", /记录不完整/u);
    assert.doesNotMatch(lastIssue(f.events).text, /fixture/u);
    assert.deepEqual(f.calls, []);
  }
});

test("startup timeout matches the service and never echoes the original error", () => {
  assert.equal(safeStartupError(new Error("本机服务启动超时")), "本机服务连接超时，请重试。");
  assert.doesNotMatch(safeStartupError(new Error("本机服务启动超时 /fixture")), /fixture/u);
});

test("group goals and repairs respect accepted routes and an explicit failed default", async (t) => {
  const { proposeRound } = await import("./macos/native/proposal.mjs");
  const f = groupFixture(t);
  f.c.cfg.providers[0].slashCommands = [{ name: "goal" }];
  const first = f.complete(route, "high");
  const r = f.room(),
    entry = r.entries.at(-1);
  const failed = { ...entry.packets[0], state: "failed", messageId: uuid(), error: "test" };
  delete failed.effort;
  delete failed.receipt;
  delete failed.completedAt;
  r.entries.push({ ...entry, id: uuid(), time: entry.time + 1, packets: [failed] });
  f.c.store.save(r);
  const view = published(f);
  const actor = view.goalActors.find((a) => a.id === route.member);
  assert.equal(actor?.effort, "high");
  const goal = (effort) =>
    proposeRound(
      f.c,
      f.input({
        mode: "goal",
        goalAction: "set",
        assistant: route.member,
        route: { ...route, effort },
        acceptance: "已复核",
        routes: { codex: { ...route, effort: "low" } },
      }),
      project,
    );
  assert.throws(() => goal(""), /核对目标助手/u);
  const set = goal("high");
  assert.equal(set.preview.cards[0].effort, "high");
  assert.equal(set.batch.jobs[0].packet.threadId, first.threadId);
  const row = view.rows.find((x) => x.id === failed.messageId);
  assert.ok(row?.canRepair);
  const redo = proposeRound(
    f.c,
    f.input({ mode: "repair", message: row.id, issueToken: row.issueToken }),
    project,
  );
  assert.equal(redo.preview.cards[0].effort, "");
  assert.equal(redo.batch.jobs[0].packet.effort, undefined);
  const onlyFailed = f.room();
  onlyFailed.entries.shift();
  f.c.store.save(onlyFailed);
  assert.equal(published(f).goalActors.length, 0);
});

test("ACP goals cannot silently keep an old, unknown thought level", async (t) => {
  const { proposeRound } = await import("./macos/native/proposal.mjs");
  const f = fixture(t),
    provider = f.c.cfg.providers[1];
  provider.slashCommands = [{ name: "goal" }];
  const option = {
    id: "thought_level",
    role: "reasoning",
    type: "select",
    options: [{ id: "low" }, { id: "high" }],
  };
  provider.models[0].capabilities = { optionDescriptors: [option] };
  const initial = f.add(alternate),
    room = f.room();
  const p = room.entries[0].packets[0];
  p.connection = connectionStamp(f.home, provider);
  p.effort = "high";
  f.c.store.save(room);
  const goal = (effort) =>
    proposeRound(
      f.c,
      f.input({
        mode: "goal",
        goalAction: "set",
        acceptance: "一项结果",
        route: { ...alternate, effort },
      }),
      project,
    );
  assert.throws(() => goal(""), /默认强度.*手动/u);
  assert.equal(f.room().entries.length, 1);
  assert.deepEqual(f.calls, []);
  assert.equal(goal("high").batch.jobs[0].packet.threadId, initial.threadId);
  option.currentValue = "low";
  const reset = goal("");
  assert.deepEqual(reset.batch.jobs[0].model.wire.options, [{ id: "thought_level", value: "low" }]);
  assert.equal(reset.preview.cards[0].effortLabel, "默认 · 低");
});

test("acknowledged interrupted legacy runs cannot start a different thread when the projection goes stale", async (t) => {
  const { proposeRound } = await import("./macos/native/proposal.mjs");
  const { previousPacket } = await import("./macos/native/context.mjs");
  const { storedRoom } = await import("../packages/client-runtime/src/divano/transfer.ts");
  for (const status of ["interrupted", "failed", "cancelled", "rolled_back"]) {
    const f = fixture(t);
    const msg = f.add();
    const room = storedRoom(f.room());
    const legacy = room.entries[0].packets[0];
    assert.equal(legacy.state, "sent");
    assert(!legacy.commandId && !legacy.receipt);
    f.c.store.save(room);
    const projection = f.c.projected.get(msg.threadId);
    projection.runs[0].status = status;
    const row = f.c.view(f.room()).rows.find((item) => item.id === msg.messageId);
    assert.equal(row.state, status);
    assert.ok(row.issueToken);
    await handle(f.c, {
      op: "resolve",
      id: room.id,
      message: msg.messageId,
      token: row.issueToken,
    });
    assert(f.c.view(f.room()).rows.find((item) => item.id === msg.messageId).handled);
    f.c.projected.delete(msg.threadId);
    f.c.stale.add(msg.threadId);
    assert.throws(() => proposeRound(f.c, f.input(), project), /连接待核实/u);
    assert.equal(previousPacket(f.c, f.room(), msg)?.threadId, msg.threadId);
    assert.equal(published(f).contexts[0]?.usage.kind, "unknown");
    assert.deepEqual(f.calls, []);
    f.c.rpc.request = async (name) => {
      f.calls.push([name]);
      throw new Error("offline");
    };
    await f.c.receive(f.input({ op: "begin" }));
    assert.match(lastIssue(f.events)?.text ?? "", /连接待核实/u);
    assert(!f.c.batch && !f.c.preparing);
    assert(!f.events.some(([type]) => type === "prepared" || type === "preview"));
    assert.deepEqual(f.calls, [["orchestration.getThreadProjection"]]);
    assert.equal(f.room().entries.length, 1);
    assert.equal(f.room().entries[0].packets[0].threadId, msg.threadId);
  }
});

test("a late receipt for a dismissed migrated delivery survives the next offline launch", async (t) => {
  const { proposeRound } = await import("./macos/native/proposal.mjs");
  const { storedRoom } = await import("../packages/client-runtime/src/divano/transfer.ts");
  const f = fixture(t);
  const msg = f.add();
  const projection = f.c.projected.get(msg.threadId);
  f.c.projected.delete(msg.threadId);
  const room = storedRoom(f.room());
  f.c.store.save(room);
  const row = f.c.view(f.room()).rows.find((item) => item.id === msg.messageId);
  assert.equal(row.state, "unverified");
  await handle(f.c, { op: "resolve", id: room.id, message: msg.messageId, token: row.issueToken });
  assert.equal(published(f).contexts[0]?.usage.kind, "new");
  f.c.rpc.request = async () => projection;
  await f.c.fetchThread(msg.threadId, true);
  assert.deepEqual(f.room().entries[0].packets[0].receipt, msg.receipt);
  assert.equal(published(f).contexts[0]?.usage.percent, 80);
  f.c.projected.delete(msg.threadId);
  f.c.stale.add(msg.threadId);
  assert.throws(() => proposeRound(f.c, f.input(), project), /连接待核实/u);
  assert.equal(published(f).contexts[0]?.usage.kind, "unknown");
});

test("acknowledged missing deliveries resume only within the same confirmed thread", async (t) => {
  const { proposeRound } = await import("./macos/native/proposal.mjs");
  for (const dest of [route, alternate])
    for (const mode of ["follow", "first", "empty", "fresh", "unknown-thread", "failed-branch"]) {
      const f = groupFixture(t),
        id = dest.member;
      const one = f.complete(dest);
      const r = f.room(),
        base = r.entries.at(-1);
      const p = {
        ...base.packets[0],
        messageId: uuid(),
        state: mode === "failed-branch" ? "failed" : "unknown",
        effort: "low",
      };
      delete p.receipt;
      delete p.completedAt;
      if (mode !== "follow") p.threadId = uuid();
      if (mode === "empty" || mode === "fresh") p.branch = mode;
      if (mode === "failed-branch") p.branch = "empty";
      if (mode === "first") r.entries = [];
      r.entries.push({ ...base, id: uuid(), time: base.time + 100, packets: [p] });
      f.c.store.save(r);
      const run = (extra = {}) =>
        proposeRound(
          f.c,
          f.input({ mode: "both", selected: [id], routes: { [id]: dest }, ...extra }),
          project,
        );
      if (mode === "follow") assert.throws(run, /尚未确认送达/u);
      const row = f.c.view(f.room()).rows.find((x) => x.id === p.messageId);
      assert.ok(row.issueToken);
      await handle(f.c, {
        op: "resolve",
        id: f.c.selected,
        message: p.messageId,
        token: row.issueToken,
      });
      const snap = published(f);
      const usage = snap.contexts.find(
        (item) => item.id === id + ":" + id + ":" + dest.model + ":team",
      )?.usage;
      assert.equal(usage?.kind, mode === "follow" ? "service" : "new", mode);
      const job = run().batch.jobs[0];
      if (mode === "follow") {
        assert.equal(usage.percent, 80);
        assert.equal(usage.last, one.completedAt);
        assert.equal(snap.memberRoutes[id]?.effort, "high");
        assert.equal(snap.goalActors.find((a) => a.id === id)?.effort, "high");
        assert.equal(job.packet.threadId, one.threadId);
        assert.equal(job.packet.effort, "high");
        // New upstream evidence wins over the earlier local disposition.
        const pr = f.c.projected.get(one.threadId);
        pr.runs.push({ ...pr.runs[0], id: uuid(), userMessageId: p.messageId });
        assert.equal(published(f).memberRoutes[id]?.effort, "low");
      } else {
        assert.equal(snap.memberRoutes[id], undefined, mode);
        assert(!snap.goalActors.some((a) => a.id === id));
        assert.notEqual(job.packet.threadId, one.threadId);
        assert.notEqual(job.packet.threadId, p.threadId);
      }
      assert.deepEqual(f.calls, []);
    }
});

async function activeGroupGoal(t, initial, last) {
  const { proposeRound } = await import("./macos/native/proposal.mjs");
  const f = groupFixture(t);
  f.c.cfg.providers[0].slashCommands = [{ name: "goal" }];
  const first = f.complete(route, initial);
  const set = proposeRound(
    f.c,
    f.input({
      assistant: "codex",
      mode: "goal",
      goalAction: "set",
      acceptance: "输出",
      route: { ...route, effort: initial },
    }),
    project,
  );
  const job = set.batch.jobs[0];
  const marker = f.complete(route, initial);
  const r = f.room();
  const packet = r.entries.at(-1).packets[0];
  packet.control = job.packet.control;
  f.c.store.save(r);
  const pr = f.c.projected.get(first.threadId);
  const g = { objective: job.controlText.slice("/goal ".length), status: "paused" };
  pr.providerThreads[0].goal = g;
  const original = published(f).goals[0];
  assert.ok(original?.canControl);
  assert.equal(original.id, marker.threadId);
  f.complete(route, last);
  return { f, g, first, original };
}

test("Goal controls follow the original target without rolling back the last ordinary effort", async (t) => {
  const { proposeRound, recheckBatch } = await import("./macos/native/proposal.mjs");
  for (const [initial, last] of [
    ["high", "low"],
    ["high", ""],
    ["", "high"],
  ]) {
    const { f, g, first, original } = await activeGroupGoal(t, initial, last);
    for (const op of ["resume", "pause", "clear"]) {
      g.status = op === "resume" ? "paused" : "active";
      const card = published(f).goals[0];
      assert.equal(card.effort ?? "", last);
      const input = f.input({
        assistant: card.owner,
        mode: "goal",
        goalAction: op,
        thread: card.id,
        goalKey: card.key,
        text: "",
        route: { ...route, effort: original.effort },
      });
      const preview = (changes = {}) => proposeRound(f.c, { ...input, ...changes }, project);
      const checked = preview();
      assert.equal(checked.batch.jobs[0].packet.threadId, first.threadId);
      assert.equal(checked.preview.cards[0].effort, last);
      assert.equal(checked.batch.jobs[0].packet.effort ?? "", last);
      recheckBatch(f.c, checked.batch);
      for (const wrong of [
        { assistant: "antigravity" },
        { thread: uuid() },
        { goalKey: uuid() },
        { route: { ...route, model: "bad" } },
      ])
        assert.throws(() => preview(wrong));
      const prev = g.status;
      g.status = "complete";
      assert.throws(() => recheckBatch(f.c, checked.batch));
      g.status = prev;
    }
    assert.deepEqual(f.calls, []);
  }
});

test("terminal receipt boundaries preserve numbered failures and reject cursor-split digits", async (t) => {
  for (const [output, expected] of [
    ["case-0 failed", /首错第 1 行/u],
    ["step 0 failed", /首错第 1 行/u],
    ["summary: 0 failed", /未识别到错误行/u],
    ["[0 failures]", /未识别到错误行/u],
    ["23 passed, 0 failed", /未识别到错误行/u],
    ["suite (0 failures) case-0 failed", /首错第 1 行/u],
    ["12\x1b[2K34ms", /隐私内容已排除/u],
    ["#12\x1b[2K34", /隐私内容已排除/u],
    ["1234\x1b[0mms", /1234ms/u],
  ]) {
    const f = fixture(t),
      p = f.add();
    command(f, p, output);
    const proof = (await f.context({ route: alternate })).items.find(
      (i) => i.kind === "evidence",
    ).text;
    assert.match(proof, expected);
  }
});

test("offline receipt overrides an older dismissal and is checked after reconnect", async (t) => {
  const { storedRoom } = await import("../packages/client-runtime/src/divano/transfer.ts");
  for (const migrated of [true, false])
    for (const status of ["active", "completed"]) {
      const f = fixture(t);
      const p = f.add();
      const pr = f.c.projected.get(p.threadId);
      pr.runs[0].status = status;
      f.c.projected.delete(p.threadId);
      const r = migrated ? storedRoom(f.room()) : f.room();
      const packet = r.entries[0].packets[0];
      if (!migrated) {
        delete packet.receipt;
        packet.commandId = uuid();
        packet.state = "unknown";
      }
      f.c.store.save(r);
      const row = () => f.c.view(f.room()).rows.find((item) => item.id === p.messageId);
      const token = row().issueToken;
      await handle(f.c, { op: "resolve", id: r.id, message: p.messageId, token });
      assert(row().handled);
      f.c.rpc.request = async (name, params) => {
        assert.equal(name, "orchestration.getThreadProjection");
        assert.equal(params.threadId, p.threadId);
        f.calls.push([name]);
        return pr;
      };
      await f.c.fetchThread(p.threadId, true);
      const current = f.room();
      const saved = current.entries[0].packets[0];
      assert.deepEqual(saved.receipt, { id: p.receipt.id, status });
      const priorResolution = saved.resolution;
      // A disk record from an earlier version can still contain both values.
      saved.resolution = token;
      f.c.store.save(current);
      f.c.projected.delete(p.threadId);
      f.c.stale.add(p.threadId);
      assert.equal(row().handled, false);
      assert.equal(row().stale, true);
      assert.equal(row().issueToken, "");
      assert.equal(row().problem, "待核实");
      assert.equal(priorResolution, undefined);
      assert.deepEqual(f.c.pendingThreads(), [p.threadId]);
      const reads = new Map();
      f.c.later = (name, _time, work) => reads.set(name, work);
      f.c.watch = () => {};
      await handle(f.c, { op: "network", online: false });
      await handle(f.c, { op: "network", online: true });
      const check = reads.get("check-thread:" + p.threadId);
      assert.equal(typeof check, "function");
      pr.runs[0].status = "completed";
      await check();
      assert.deepEqual(f.c.pendingThreads(), []);
      assert.equal(row().state, "completed");
      assert.equal(row().stale, false);
      assert.equal(f.calls.length, 2);
      assert.equal(f.room().entries.length, 1);
    }
});

function interruptedConversation(t, dest, target) {
  const f = fixture(t);
  const original = f.add(dest);
  const room = f.room();
  const packet = room.entries[0].packets[0];
  if (target !== "direct") delete packet.chatModel;
  if (target === "builtin") delete packet.agentId;
  if (target === "custom") {
    const assistant = { ...primary, ...dest, id: uuid(), name: "评审" };
    room.agents.push(assistant);
    packet.agentId = assistant.id;
  }
  packet.connection = connectionStamp(
    f.home,
    f.c.cfg.providers.find((p) => p.driver === dest.member),
  );
  packet.receipt.status = "interrupted";
  f.c.store.save(room);
  const pr = f.c.projected.get(original.threadId);
  const run = pr.runs[0];
  run.status = "interrupted";
  pr.providerThreads[0].providerSessionId = "s";
  pr.providerSessions = [
    {
      id: "s",
      providerInstanceId: dest.member,
      capabilities: { turns: { supportsNativeResume: true } },
    },
  ];
  pr.attempts = [{ runId: run.id, id: "a", attemptOrdinal: 1 }];
  pr.providerTurns = [{ runAttemptId: "a", promptDropped: false }];
  const row = f.c.view(f.room()).rows.find((r) => r.id === packet.messageId);
  assert.ok(row?.canRepair && row.resumable, target);
  return { f, packet, row, run };
}

test("only explicitly requested original packets inherit the card on resume and repair", async (t) => {
  const { proposeRound } = await import("./macos/native/proposal.mjs");
  for (const enabled of [true, false]) {
    const { f, packet, row } = interruptedConversation(t, route, "direct");
    const room = f.room();
    if (enabled)
      room.entries
        .flatMap((e) => e.packets)
        .find((p) => p.messageId === packet.messageId).replyCard = 1;
    f.c.store.save(room);
    for (const mode of ["resume", "repair"]) {
      const a = f.input({
        mode,
        message: packet.messageId,
        issueToken: row.issueToken,
        text: "请用交互卡片呈现",
      });
      const result = proposeRound(f.c, a, project);
      assert.equal(result.batch.jobs[0].packet.replyCard, enabled ? 1 : undefined);
    }
  }
});

test("direct window repairs and continuations preserve each collaboration thread", async (t) => {
  const { proposeRound, recheckBatch } = await import("./macos/native/proposal.mjs");
  for (const [dest, target] of [
    [route, "builtin"],
    [alternate, "builtin"],
    [route, "custom"],
    [route, "primary"],
    [route, "direct"],
  ]) {
    const { f, packet, row, run } = interruptedConversation(t, dest, target);
    for (const mode of ["repair", "resume"]) {
      const a = f.input({ mode, message: packet.messageId, issueToken: row.issueToken });
      const result = proposeRound(f.c, a, project);
      const { jobs } = result.batch;
      assert.equal(jobs.length, 1);
      assert.equal(jobs[0].packet.threadId, packet.threadId);
      assert.equal(jobs[0].packet.chatModel, packet.chatModel);
      assert.equal(jobs[0].packet.agentId, packet.agentId);
      assert.equal(jobs[0].packet.to, dest.member);
      assert.equal(jobs[0].packet.continuation, mode === "resume" ? run.id : undefined);
      assert.equal(result.preview.manual, true);
      recheckBatch(f.c, result.batch);
    }
    assert.deepEqual(f.calls, []);
  }
});

test("migrated API context counts match the direct badge and remain bound to the selected model", async (t) => {
  const { storedRoom } = await import("../packages/client-runtime/src/divano/transfer.ts");
  const f = fixture(t);
  f.add(api);
  const room = storedRoom(f.room());
  const packet = room.entries[0].packets[0];
  assert.equal(packet.model, undefined);
  assert.equal(packet.chatModel, api.model);
  f.c.store.save(room);
  const usage = (await f.context({ route: api })).usage;
  assert.equal(usage.kind, "api");
  assert.equal(usage.included, 1);
  assert.deepEqual(published(f).contexts[0].usage, usage);
  f.c.profiles = [];
  assert.equal(published(f).contexts[0].usage.kind, "unknown");
});

test("goal badges use the same latest delivery as the context panel", async (t) => {
  for (const firstGoal of [true, false]) {
    const f = fixture(t);
    const one = f.add();
    const r = f.room();
    const prev = r.entries[0].packets[0];
    if (firstGoal) prev.control = { type: "set", objective: "example" };
    f.c.store.save(r);
    assert.equal(published(f).contexts[0]?.usage.percent, 80);
    const next = { ...prev, messageId: uuid(), state: "unknown" };
    delete next.receipt;
    delete next.completedAt;
    if (firstGoal) delete next.control;
    else next.control = { type: "pause" };
    const updated = f.room();
    updated.entries.push({
      ...r.entries[0],
      id: uuid(),
      time: one.completedAt + 1,
      packets: [next],
    });
    f.c.store.save(updated);
    const current = () => published(f).contexts[0]?.usage;
    assert.equal(current()?.kind, "unknown");
    const row = f.c.view(f.room()).rows.find((x) => x.id === next.messageId);
    await handle(f.c, { op: "resolve", id: r.id, message: next.messageId, token: row.issueToken });
    assert.equal(current()?.percent, 80);
    assert.deepEqual(current(), (await f.context()).usage);
  }
});

test("API dismissal cannot restore an earlier turn as the active thread", async (t) => {
  const { previousPacket } = await import("./macos/native/context.mjs");
  const f = fixture(t);
  f.add(api);
  const a = pendingAPI(f);
  await handle(f.c, { ...a, failure: "timeout" });
  const row = f.c.view(f.room()).rows.find((r) => r.id === a.message);
  await handle(f.c, { op: "resolve", id: f.c.selected, message: a.message, token: row.issueToken });
  const p = f.room().entries.at(-1).packets[0];
  assert.equal(previousPacket(f.c, f.room(), p), undefined);
  assert.equal(published(f).contexts[0]?.usage.kind, "new");
  assert.equal((await f.context({ route: api })).usage.kind, "new");
});

test("missing effort level does not prevent a verified goal from being paused or cleared", async (t) => {
  const { proposeRound, recheckBatch } = await import("./macos/native/proposal.mjs");
  const { f, g, first } = await activeGroupGoal(t, "low", "high");
  const provider = f.c.cfg.providers[0];
  provider.models[0].capabilities.optionDescriptors[0].options.pop();
  for (const op of ["pause", "clear", "resume"]) {
    g.status = op === "resume" ? "paused" : "active";
    const card = published(f).goals[0];
    const input = f.input({
      assistant: card.owner,
      mode: "goal",
      goalAction: op,
      thread: card.id,
      goalKey: card.key,
      text: "",
      route,
    });
    const preview = () => proposeRound(f.c, input, project);
    if (op === "resume") {
      assert.throws(preview, /思考强度/u);
      continue;
    }
    const { batch } = preview();
    const [j] = batch.jobs;
    assert.equal(j.packet.threadId, first.threadId);
    assert.equal(j.packet.effort, undefined);
    assert.equal(j.controlText, "/goal " + op);
    recheckBatch(f.c, batch);
    assert.throws(() => proposeRound(f.c, { ...input, goalKey: uuid() }, project));
  }
  assert.deepEqual(f.calls, []);
});
test("repair after a fresh branch cannot send the earlier issue to another thread", async (t) => {
  const { proposeRound } = await import("./macos/native/proposal.mjs");
  const { f, packet, row } = interruptedConversation(t, route, "direct");
  const original = f.room();
  f.c.store.save({ ...original, entries: [] });
  const fresh = f.add();
  assert.notEqual(fresh.threadId, packet.threadId);
  const next = f.room().entries[0];
  next.packets[0].branch = "empty";
  const combined = { ...f.room(), entries: [...original.entries, next] };
  f.c.store.save(combined);
  const input = f.input({ mode: "repair", message: packet.messageId, issueToken: row.issueToken });
  assert.throws(() => proposeRound(f.c, input, project), /工作线程已变化/u);
  assert.deepEqual(f.calls, []);
});

test("wire UUIDs accept Swift casing without widening persistent record keys", async () => {
  const { recordId, protocolUUID } =
    await import("../packages/client-runtime/src/divano/migration.ts");
  const { isUUID } = await import("./macos/native/proposal.mjs");
  const id = "ba0705cf-03e5-4cee-a198-55361c2271bd";
  assert.equal(protocolUUID, isUUID);
  assert.ok(isUUID(id) && recordId(id));
  assert.equal(isUUID(id.toUpperCase()), true);
  assert.equal(recordId(id.toUpperCase()), false);
  for (const wrong of [0, null, {}, [id], id + "\n", id.slice(1), id.replace("a", "x")]) {
    assert.equal(isUUID(wrong), false);
    assert.equal(recordId(wrong), false);
  }
});

test("archive sensitivity avoids 2FA/OpenCV/mobile false positives while blocking fullwidth and separated 2FA", async () => {
  const { sensitiveReason, sensitiveReasons } = await import("./macos/native/archive.mjs");
  for (const allowed of [
    "Step 2: Fast",
    "Option 2: False",
    "Stage 2 Fallback",
    "OpenCV C++",
    "OpenCV Version",
    "手机端适配方案",
  ]) {
    assert.equal(sensitiveReason(allowed), "", allowed);
  }
  for (const blocked of [
    "2FA",
    "２ＦＡ",
    "2-F-A",
    "2 F A",
    "2_F_A",
    "2.F.A",
    "2/F/A",
    "2·F·A",
    "2\u200DF\u200DA",
    "2FA码",
    "12FA",
    "OTP",
    "PIN",
    "totp",
  ]) {
    assert.equal(sensitiveReason(blocked), sensitiveReasons.code, blocked);
  }
  assert.equal(sensitiveReason("手机号"), sensitiveReasons.contact);
  assert.equal(sensitiveReason("手机: 13800138000"), sensitiveReasons.contact);
  assert.equal(sensitiveReason("password"), sensitiveReasons.credential);
});

test("card replies reject non-empty contexts in direct and group chats", async (t) => {
  const { proposeRound } = await import("./macos/native/proposal.mjs");
  // Direct chat
  {
    const f = fixture(t);
    const card = f.add(route, "说明\n```a2ui\n{}\n```");
    const room = f.room();
    room.entries[0].packets[0].replyCard = 1;
    f.c.store.save(room);
    const rev = uuid();
    const d = { text: "回复卡片", replyToCard: card.messageId, draftRevision: rev };
    await handle(f.c, f.input({ op: "draft", ...d }));
    const choice = await choose(f, {}, { mode: "empty" });
    await assert.rejects(plan(f, d, choice), /卡片答复不能同时附带本轮上下文/u);
    assert.throws(
      () => proposeRound(f.c, f.input({ ...d, contexts: [] }), project),
      /卡片答复不能同时附带本轮上下文/u,
    );
    assert.throws(
      () => proposeRound(f.c, f.input({ ...d, contexts: "bad" }), project),
      /卡片答复不能同时附带本轮上下文/u,
    );
    assert.equal(f.c.batch, null);
    assert.equal(f.room().entries.length, 1);
    assert.equal(f.c.store.get("draft:" + f.c.selected)?.replyToCard, card.messageId);
    const okBatch = proposeRound(f.c, f.input({ ...d, contexts: {} }), project).batch;
    assert.ok(okBatch?.cardDraft);
  }
  // Group chat (mode "both")
  {
    const f = fixture(t);
    const card = f.add(route, "说明\n```a2ui\n{}\n```");
    const room = f.room();
    room.direct = false;
    room.groupId = uuid();
    room.groupMembers = ["codex", "antigravity"];
    room.agents = [];
    room.entries[0].packets[0].replyCard = 1;
    delete room.entries[0].packets[0].agentId;
    delete room.entries[0].packets[0].chatModel;
    f.c.store.save(room);
    const rev = uuid();
    const d = { text: "群卡片回复", replyToCard: card.messageId, draftRevision: rev };
    await handle(f.c, f.input({ op: "draft", ...d }));
    const groupInput = { mode: "both", selected: ["codex"], ...d };
    const report = await f.context({ mode: "both", selected: ["codex"] });
    const choice = await choose(
      f,
      { mode: "both", selected: ["codex"] },
      { mode: "empty" },
      report,
    );
    await assert.rejects(
      handle(f.c, f.input({ op: "begin", ...groupInput, contexts: { codex: choice } })),
      /卡片答复不能同时附带本轮上下文/u,
    );
    assert.equal(f.c.batch, null);
    assert.equal(f.room().entries.length, 1);
    assert.equal(f.c.store.get("draft:" + f.c.selected)?.replyToCard, card.messageId);
    const okBatch = proposeRound(f.c, f.input({ ...groupInput, contexts: {} }), project).batch;
    assert.ok(okBatch?.cardDraft);
  }
});

test("IPC draft rejects archived, imported, historyOnly, readonly and cross-environment rooms before unsavedDrafts", async (t) => {
  const cases = [
    ["archived", { archived: true }],
    ["imported", { imported: true }],
    ["historyOnly", { historyOnly: true }],
    ["readonly", { readonly: true }],
    ["cross-env", { environmentId: "other" }],
  ];
  for (const [label, patch] of cases) {
    const f = fixture(t);
    const r = f.room();
    f.c.store.save({ ...r, ...patch });
    const rev = uuid();
    const flushToken = uuid();
    for (const payload of [
      { text: "不应写入", draftRevision: rev, flushToken },
      { text: "", draftRevision: rev, flushToken },
      { text: "", route: alternate, draftRevision: rev },
    ]) {
      await assert.rejects(
        handle(f.c, f.input({ op: "draft", ...payload })),
        /这段对话仅供查阅/u,
        label,
      );
      assert.equal(f.c.unsavedDrafts.has(f.c.selected), false, label);
      assert.equal(f.c.store.get("draft:" + f.c.selected), null, label);
      assert.equal(f.c.store.get("route:" + f.c.selected), null, label);
      assert.equal(
        f.events.some(([name]) => name === "draftFlushed"),
        false,
        label,
      );
    }
    // Existing unsavedDrafts barrier stays intact when rejected.
    f.c.unsavedDrafts.add(f.c.selected);
    await assert.rejects(
      handle(f.c, f.input({ op: "draft", text: "不应清除屏障", draftRevision: uuid() })),
      /这段对话仅供查阅/u,
      label,
    );
    assert.equal(f.c.unsavedDrafts.has(f.c.selected), true, label);
  }
  // Legal new blank topic and provisional room remain writable.
  {
    const f = fixture(t);
    f.c.selected = "";
    const blankRev = uuid();
    const blankFlush = uuid();
    await handle(f.c, {
      op: "draft",
      id: "",
      text: "新话题草稿",
      draftRevision: blankRev,
      flushToken: blankFlush,
    });
    assert.equal(f.c.store.get("draft:")?.text, "新话题草稿");
    assert.equal(f.c.unsavedDrafts.has(""), false);
    assert.equal(
      f.events.findLast(([name]) => name === "draftFlushed")?.[1].flushToken,
      blankFlush,
    );
  }
  {
    const f = fixture(t);
    const r = f.room();
    f.c.store.save({ ...r, provisional: true });
    const rev = uuid();
    const flushToken = uuid();
    await handle(
      f.c,
      f.input({ op: "draft", text: "临时话题草稿", draftRevision: rev, flushToken }),
    );
    assert.equal(f.c.store.get("draft:" + f.c.selected)?.text, "临时话题草稿");
    assert.equal(f.c.unsavedDrafts.has(f.c.selected), false);
    assert.equal(
      f.events.findLast(([name]) => name === "draftFlushed")?.[1].flushToken,
      flushToken,
    );
  }
});

test("cross-environment completed requested cards surface only cardSummary", (t) => {
  const f = fixture(t);
  const p = f.add(route, "说明\n```a2ui\n{}\n```");
  const room = f.room();
  room.entries[0].packets[0].replyCard = 1;
  room.environmentId = "other-env";
  f.c.store.save(room);
  const rowViaWorkspace = f.c.view(f.room()).rows.find((r) => r.id === p.messageId);
  assert.equal(rowViaWorkspace.replyCard, undefined);
  assert.equal(rowViaWorkspace.cardSummary, true);
  const rowViaViewOf = viewOf(f.room(), f.c.projected, {
    loaded: true,
    environment: "local",
  }).rows.find((r) => r.id === p.messageId);
  assert.equal(rowViaViewOf.replyCard, undefined);
  assert.equal(rowViaViewOf.cardSummary, true);
  // Missing environmentId fails closed when workspace environment is specified.
  const noEnvRoom = { ...f.room() };
  delete noEnvRoom.environmentId;
  const rowNoEnv = viewOf(noEnvRoom, f.c.projected, {
    loaded: true,
    environment: "local",
  }).rows.find((r) => r.id === p.messageId);
  assert.equal(rowNoEnv.replyCard, undefined);
  assert.equal(rowNoEnv.cardSummary, true);
  // Unrequested cross-environment reply remains plain text.
  const plainRoom = structuredClone(f.room());
  delete plainRoom.entries[0].packets[0].replyCard;
  const plainRow = f.c.view(plainRoom).rows.find((r) => r.id === p.messageId);
  assert.equal(plainRow.replyCard, undefined);
  assert.equal(plainRow.cardSummary, undefined);
});

test("proposal preview hides API UUID prefix while preserving real cardDraft binding", async (t) => {
  const cases = [
    [profile.id + "/demo", "api / demo"],
    [profile.id + "/org/model-x", "api / org/model-x"],
    [profile.id + "/", "api / 原模型"],
  ];
  for (const [storedModel, expectedLabel] of cases) {
    const localF = fixture(t);
    const p = localF.add(api, "说明\n```a2ui\n{}\n```");
    const room = localF.room();
    const packet = room.entries[0].packets[0];
    packet.replyCard = 1;
    packet.model = storedModel;
    packet.chatModel = storedModel;
    localF.c.store.save(room);
    const d = {
      text: "回复 API 卡片",
      replyToCard: p.messageId,
      draftRevision: uuid(),
      route,
    };
    await handle(localF.c, localF.input({ op: "draft", ...d }));
    const batch = await plan(localF, { ...d, preview: false });
    const preview = localF.events.findLast(([name]) => name === "preview")[1];
    assert.ok(preview.explain.includes("卡片来自"), storedModel);
    assert.ok(preview.explain.includes(expectedLabel), preview.explain);
    assert.ok(!preview.explain.includes(profile.id), preview.explain);
    assert.equal(batch.cardDraft.model, storedModel);
    assert.equal(batch.cardDraft.replyToCard, p.messageId);
  }
});

function seedPublishRooms(c, count, { historyEntries = 1, includeGoal = false } = {}) {
  const created = 1710000000000;
  const items = [];
  c.store.transact(() => {
    for (let i = 0; i < count; i++) {
      const id = uuid();
      const threadId = uuid();
      const baseTime = created + i * 1000;
      const entries = [];
      const runs = [];
      const turnItems = [];
      for (let e = 0; e < historyEntries; e++) {
        const messageId = uuid();
        const runId = uuid();
        const entryTime = baseTime + e * 500;
        entries.push({
          id: uuid(),
          time: entryTime,
          text: `问题 ${i}-${e}`,
          kind: "follow",
          packets: [
            {
              to: route.member,
              from: "me",
              threadId,
              messageId,
              agentId: primary.id,
              model: route.model,
              chatModel: route.model,
              state: "sent",
              completedAt: entryTime + 200,
              body: `问题 ${i}-${e}`,
              receipt: { id: runId, status: "completed" },
            },
          ],
        });
        runs.push({
          id: runId,
          userMessageId: messageId,
          threadId,
          providerInstanceId: route.member,
          providerThreadId: "pt",
          status: "completed",
          completedAt: new Date(entryTime + 200).toISOString(),
        });
        turnItems.push({
          id: uuid(),
          runId,
          type: "assistant_message",
          phase: "final_answer",
          providerThreadId: "pt",
          text: `回复 ${i}-${e}`,
          status: "completed",
        });
      }
      const isGoalRoom = includeGoal && i === 0;
      const pt = {
        id: "pt",
        appThreadId: threadId,
        providerInstanceId: route.member,
        contextUsage: { usedTokens: 120, maxTokens: 200 },
        updatedAt: new Date(baseTime).toISOString(),
        ...(isGoalRoom ? { goal: { objective: "持续核对", status: "paused" } } : {}),
      };
      if (isGoalRoom) {
        const packet = entries.at(-1).packets[0];
        packet.control = { type: "set", objective: "持续核对" };
        packet.connection = connectionStamp(c.home, c.cfg.providers[0]);
      }
      const pr = {
        thread: {
          id: threadId,
          projectId: project.id,
          providerInstanceId: route.member,
          worktreePath: null,
          runtimeMode: "approval-required",
          modelSelection: { instanceId: route.member, model: route.model },
          activeProviderThreadId: "pt",
        },
        runs,
        messages: [],
        turnItems,
        runtimeRequests: [],
        providerThreads: [pt],
      };
      const room = {
        id,
        revision: uuid(),
        environmentId: "local",
        projectId: project.id,
        workspace: project.workspaceRoot,
        projectName: project.name,
        scratch: false,
        created: baseTime,
        archived: false,
        goal: `话题 ${i}`,
        title: `话题 ${i}`,
        direct: true,
        agents: [primary],
        entries,
      };
      c.store.set("room:" + id, room);
      c.projected.set(threadId, pr);
      items.push({
        id,
        threadId,
        messageId: entries.at(-1).packets[0].messageId,
        runId: runs.at(-1).id,
        pr,
      });
    }
  });
  return items;
}

test("Workspace.publish reuses stable room summaries across 500 rooms and invalidates reliably", async (t) => {
  const f = fixture(t);
  const { c, events, home } = f;
  published(f, { publish: false });
  const seeded = seedPublishRooms(c, 499, { historyEntries: 1, includeGoal: true });
  const initialRoomId = c.selected;
  const targetA = seeded[100];
  const targetB = seeded[200];
  const goalItem = seeded[0];
  const deleteLocal = seeded[300];
  const deleteExternal = seeded[301];
  const origView = c.view.bind(c);
  const origList = c.store.list.bind(c.store);
  const origRoom = c.store.room.bind(c.store);
  const origGet = c.store.get.bind(c.store);
  const counts = { view: 0, roomList: 0, roomGet: 0, draftGet: 0, contactGet: 0, viewIds: [] };
  const resetCounts = () => {
    counts.view = 0;
    counts.roomList = 0;
    counts.roomGet = 0;
    counts.draftGet = 0;
    counts.contactGet = 0;
    counts.viewIds = [];
  };
  c.view = (room) => {
    counts.view++;
    counts.viewIds.push(room.id);
    return origView(room);
  };
  c.store.list = (prefix) => {
    if (prefix === "room:") counts.roomList++;
    return origList(prefix);
  };
  c.store.room = (id) => {
    counts.roomGet++;
    return origRoom(id);
  };
  c.store.get = (key, fallback) => {
    if (typeof key === "string" && key.startsWith("draft:")) counts.draftGet++;
    if (typeof key === "string" && key.startsWith("contact:")) counts.contactGet++;
    return origGet(key, fallback);
  };
  const lastState = () => events.findLast(([name]) => name === "state")?.[1];

  // Cold publish reads all 500 rooms once.
  resetCounts();
  c.publish();
  assert.equal(lastState().rooms.length, 500);
  assert.equal(counts.view, 500);

  // Switch select across 500 rooms: only selected + dynamic goal room recompute; no room table scan or 500 draft queries.
  resetCounts();
  c.select(targetA.id);
  assert.equal(lastState().id, targetA.id);
  assert.equal(lastState().rooms.length, 500);
  assert.equal(counts.roomList, 0);
  assert.ok(counts.view <= 2, `unexpected view count: ${counts.view}`);
  assert.ok(counts.viewIds.includes(targetA.id));
  assert.ok(counts.draftGet <= 2, `unexpected draft get count: ${counts.draftGet}`);
  assert.ok(counts.contactGet <= 2, `unexpected contact get count: ${counts.contactGet}`);

  resetCounts();
  c.select(targetA.id);
  assert.equal(counts.roomList, 0);
  assert.ok(counts.view <= 2, `unexpected repeat select view count: ${counts.view}`);
  assert.ok(counts.draftGet <= 2);

  resetCounts();
  c.select(targetB.id);
  assert.equal(lastState().id, targetB.id);
  assert.equal(counts.roomList, 0);
  assert.ok(counts.view <= 2);
  assert.ok(counts.viewIds.includes(targetB.id));
  assert.ok(counts.draftGet <= 2);

  // Single-room draft update and clear recompute only changed room.
  resetCounts();
  await handle(
    c,
    f.input({ op: "draft", id: targetB.id, text: "单房间草稿", draftRevision: uuid() }),
  );
  c.publish();
  assert.equal(lastState().draft, "单房间草稿");
  assert.equal(lastState().rooms.find((r) => r.id === targetB.id).draft, true);
  assert.equal(counts.roomList, 0);
  assert.ok(counts.view <= 2);
  assert.ok(counts.draftGet <= 4, `unexpected draft get count on draft save: ${counts.draftGet}`);

  resetCounts();
  c.store.set("draft:" + targetA.id, { text: "后台草稿" });
  c.publish();
  assert.equal(lastState().rooms.find((r) => r.id === targetA.id).draft, true);
  assert.equal(counts.roomList, 0);
  assert.ok(counts.view <= 2);
  assert.ok(counts.draftGet <= 3);

  resetCounts();
  c.store.removeItem("draft:" + targetA.id);
  c.publish();
  assert.equal(lastState().rooms.find((r) => r.id === targetA.id).draft, false);
  assert.equal(counts.roomList, 0);
  assert.ok(counts.view <= 2);

  // Mutating emitted snapshot must not pollute cached room or contact data.
  const emitted = lastState();
  const originalTitle = emitted.rooms.find((r) => r.id === targetA.id).title;
  const originalContactName = emitted.contacts[0].name;
  emitted.rooms.find((r) => r.id === targetA.id).title = "POLLUTED";
  emitted.contacts[0].name = "POLLUTED";
  c.lastSent = "";
  c.publish();
  assert.equal(lastState().rooms.find((r) => r.id === targetA.id).title, originalTitle);
  assert.equal(lastState().contacts[0].name, originalContactName);

  // Same revision updates: pinned flag, projected replacement, in-place projection mutation, active, stale, hydrating, verifiedAt, loaded, goal status.
  const roomA = origRoom(targetA.id);
  c.store.set("room:" + targetA.id, { ...roomA, pinned: true });
  c.publish();
  assert.equal(lastState().rooms[0].id, targetA.id);
  assert.equal(lastState().rooms[0].pinned, true);

  const replacedPr = structuredClone(targetA.pr);
  replacedPr.runs[0].status = "failed";
  c.projected.set(targetA.threadId, replacedPr);
  c.publish();
  assert.equal(lastState().rooms.find((r) => r.id === targetA.id).state, "failed");

  replacedPr.runs[0].status = "interrupted";
  c.publish();
  assert.equal(lastState().rooms.find((r) => r.id === targetA.id).unresolved, 1);
  replacedPr.runs[0].status = "completed";
  c.publish();
  assert.equal(lastState().rooms.find((r) => r.id === targetA.id).state, "idle");

  c.active.add(targetA.messageId);
  replacedPr.runs[0].status = "active";
  c.publish();
  assert.equal(lastState().rooms.find((r) => r.id === targetA.id).active, 1);
  c.active.delete(targetA.messageId);
  replacedPr.runs[0].status = "completed";
  c.publish();
  assert.equal(lastState().rooms.find((r) => r.id === targetA.id).active, 0);

  c.stale.add(targetA.threadId);
  c.publish();
  assert.equal(lastState().rooms.find((r) => r.id === targetA.id).uncertain, true);
  c.stale.delete(targetA.threadId);
  c.publish();
  assert.equal(lastState().rooms.find((r) => r.id === targetA.id).uncertain, false);

  resetCounts();
  c.hydrating.add(targetA.threadId);
  c.publish();
  assert.ok(counts.viewIds.includes(targetA.id));
  resetCounts();
  c.hydrating.delete(targetA.threadId);
  c.publish();
  assert.ok(counts.viewIds.includes(targetA.id));

  resetCounts();
  c.verifiedAt.set(targetA.threadId, 1710008888000);
  c.publish();
  assert.ok(counts.viewIds.includes(targetA.id));

  const verifiedStamp = 1710009999000;
  c.verifiedAt.set(targetB.threadId, verifiedStamp);
  c.publish();
  assert.equal(lastState().rows.find((r) => r.id === targetB.messageId).checkedAt, verifiedStamp);

  const beforeUnload = events.length;
  c.loaded = false;
  c.publish();
  assert.equal(events.length, beforeUnload);
  c.loaded = true;
  c.publish();
  assert.equal(lastState().rooms.length, 500);

  goalItem.pr.providerThreads[0].goal.status = "complete";
  c.publish();
  assert.equal(lastState().rooms.find((r) => r.id === goalItem.id).openGoals, 0);

  // Rolled-back transaction must not leak uncommitted room or draft changes into cache.
  assert.throws(() =>
    c.store.transact(() => {
      c.store.set("room:" + targetA.id, { ...origRoom(targetA.id), title: "ROLLED_BACK" });
      c.store.set("draft:" + targetA.id, { text: "rolled-back-draft" });
      throw new Error("rollback");
    }),
  );
  c.publish();
  assert.equal(lastState().rooms.find((r) => r.id === targetA.id).title, originalTitle);
  assert.equal(lastState().rooms.find((r) => r.id === targetA.id).draft, false);

  // Same-connection raw SQLite write keeping identical revision must invalidate.
  c.store.db
    .prepare("UPDATE native SET data=? WHERE key=?")
    .run(JSON.stringify({ ...origRoom(targetA.id), title: "RAW_SQL" }), "room:" + targetA.id);
  c.publish();
  assert.equal(lastState().rooms.find((r) => r.id === targetA.id).title, "RAW_SQL");

  // External SQLite connection write and delete keeping identical revision must invalidate.
  const dbPath = NodePath.join(home, "sine-native", "conversations.sqlite");
  const ext = new NodeSqlite.DatabaseSync(dbPath);
  try {
    ext
      .prepare("UPDATE native SET data=? WHERE key=?")
      .run(JSON.stringify({ ...origRoom(targetA.id), title: "EXT_SQL" }), "room:" + targetA.id);
    ext.prepare("DELETE FROM native WHERE key=?").run("room:" + deleteExternal.id);
  } finally {
    ext.close();
  }
  c.publish();
  assert.equal(lastState().rooms.find((r) => r.id === targetA.id).title, "EXT_SQL");
  assert.equal(
    lastState().rooms.some((r) => r.id === deleteExternal.id),
    false,
  );
  assert.equal(lastState().rooms.length, 499);

  // Contact preference update and cross-environment change must reflect.
  const primaryContactKey = "person:" + primary.id;
  c.store.set("contact:" + primaryContactKey, {
    id: primaryContactKey,
    pinned: true,
    section: "重点",
  });
  c.publish();
  assert.equal(lastState().contacts.find((item) => item.id === primaryContactKey).section, "重点");
  c.store.set("room:" + initialRoomId, { ...origRoom(initialRoomId), environmentId: "other-env" });
  c.publish();
  assert.equal(lastState().rooms.find((r) => r.id === initialRoomId).contact, "");

  // In-process delete removes room from published snapshot and cache.
  c.store.removeItem("room:" + deleteLocal.id);
  c.publish();
  assert.equal(
    lastState().rooms.some((r) => r.id === deleteLocal.id),
    false,
  );
  assert.equal(lastState().rooms.length, 498);

  // Tie-breaking preserves SQLite rowid order after room rewrite.
  const tieA = uuid();
  const tieB = uuid();
  const tieTime = 1720000000000;
  const makeTieRoom = (id, title) => ({
    id,
    revision: uuid(),
    environmentId: "local",
    projectId: project.id,
    workspace: project.workspaceRoot,
    projectName: project.name,
    scratch: false,
    created: tieTime,
    archived: false,
    pinned: true,
    goal: title,
    title,
    direct: true,
    agents: [primary],
    entries: [],
  });
  c.store.set("room:" + tieA, makeTieRoom(tieA, "Tie A"));
  c.store.set("room:" + tieB, makeTieRoom(tieB, "Tie B"));
  c.publish();
  const tieIdsBefore = lastState()
    .rooms.filter((r) => r.id === tieA || r.id === tieB)
    .map((r) => r.id);
  assert.deepEqual(tieIdsBefore, [tieA, tieB]);
  c.store.save(origRoom(tieA));
  c.publish();
  const tieIdsAfter = lastState()
    .rooms.filter((r) => r.id === tieA || r.id === tieB)
    .map((r) => r.id);
  assert.deepEqual(tieIdsAfter, [tieB, tieA]);

  // Publish failure (mid-view or emit) must not advance cursor or poison cache.
  const failRoom = seeded[400];
  c.store.set("room:" + failRoom.id, { ...origRoom(failRoom.id), title: "AFTER_VIEW_ERROR" });
  let failViewOnce = true;
  c.view = (room) => {
    if (failViewOnce && room.id === failRoom.id) {
      failViewOnce = false;
      throw new Error("synthetic view error");
    }
    counts.view++;
    counts.viewIds.push(room.id);
    return origView(room);
  };
  assert.throws(() => c.publish(), /synthetic view error/u);
  c.publish();
  assert.equal(lastState().rooms.find((r) => r.id === failRoom.id).title, "AFTER_VIEW_ERROR");

  const origEmit = c.emit;
  let failEmitOnce = true;
  c.store.set("room:" + failRoom.id, { ...origRoom(failRoom.id), title: "AFTER_EMIT_ERROR" });
  c.emit = (name, data) => {
    if (failEmitOnce && name === "state") {
      failEmitOnce = false;
      throw new Error("synthetic emit error");
    }
    return origEmit(name, data);
  };
  try {
    assert.throws(() => c.publish(), /synthetic emit error/u);
  } finally {
    c.emit = origEmit;
  }
  c.publish();
  assert.equal(lastState().rooms.find((r) => r.id === failRoom.id).title, "AFTER_EMIT_ERROR");

  // Reordering a shared group contact by rowid rewrite updates contact metadata.
  const sharedGroupId = uuid();
  const groupBase = {
    environmentId: "local",
    projectId: project.id,
    workspace: project.workspaceRoot,
    projectName: project.name,
    scratch: false,
    created: tieTime,
    archived: false,
    direct: false,
    groupId: sharedGroupId,
    groupMembers: [route.member, alternate.member],
    agents: [],
    entries: [],
  };
  const groupFirstId = uuid();
  const groupSecondId = uuid();
  c.store.set("room:" + groupFirstId, {
    ...groupBase,
    id: groupFirstId,
    revision: uuid(),
    groupName: "群旧名",
    goal: "群 1",
  });
  c.store.set("room:" + groupSecondId, {
    ...groupBase,
    id: groupSecondId,
    revision: uuid(),
    groupName: "群新名",
    goal: "群 2",
  });
  c.publish();
  assert.equal(
    lastState().contacts.find((item) => item.id === "group:" + sharedGroupId)?.name,
    "群旧名",
  );
  c.store.save(origRoom(groupFirstId));
  c.publish();
  assert.equal(
    lastState().contacts.find((item) => item.id === "group:" + sharedGroupId)?.name,
    "群新名",
  );

  // Deleting an uncached dynamic-goal room still removes its unique group contact.
  const goalGroupId = uuid();
  const goalGroupRoomId = uuid();
  const goalGroupThreadId = uuid();
  const goalGroupMsgId = uuid();
  const goalGroupRunId = uuid();
  c.store.set("room:" + goalGroupRoomId, {
    ...groupBase,
    id: goalGroupRoomId,
    revision: uuid(),
    groupId: goalGroupId,
    groupName: "动态目标群",
    goal: "目标群",
    entries: [
      {
        id: uuid(),
        time: tieTime,
        text: "目标",
        kind: "follow",
        packets: [
          {
            to: route.member,
            from: "me",
            threadId: goalGroupThreadId,
            messageId: goalGroupMsgId,
            model: route.model,
            state: "sent",
            completedAt: tieTime + 200,
            body: "目标",
            receipt: { id: goalGroupRunId, status: "completed" },
            control: { type: "set", objective: "目标" },
            connection: connectionStamp(home, c.cfg.providers[0]),
          },
        ],
      },
    ],
  });
  c.projected.set(goalGroupThreadId, {
    thread: {
      id: goalGroupThreadId,
      projectId: project.id,
      providerInstanceId: route.member,
      worktreePath: null,
      runtimeMode: "approval-required",
      modelSelection: { instanceId: route.member, model: route.model },
      activeProviderThreadId: "pt",
    },
    runs: [
      {
        id: goalGroupRunId,
        userMessageId: goalGroupMsgId,
        threadId: goalGroupThreadId,
        providerInstanceId: route.member,
        providerThreadId: "pt",
        status: "completed",
        completedAt: new Date(tieTime + 200).toISOString(),
      },
    ],
    messages: [],
    turnItems: [],
    runtimeRequests: [],
    providerThreads: [
      {
        id: "pt",
        appThreadId: goalGroupThreadId,
        providerInstanceId: route.member,
        updatedAt: new Date(tieTime).toISOString(),
        goal: { objective: "目标", status: "paused" },
      },
    ],
  });
  c.publish();
  assert.equal(
    lastState().contacts.some((item) => item.id === "group:" + goalGroupId),
    true,
  );
  c.store.removeItem("room:" + goalGroupRoomId);
  c.publish();
  assert.equal(
    lastState().contacts.some((item) => item.id === "group:" + goalGroupId),
    false,
  );
});

test("archive preview matches normal publish output, disables reuse, and restores cache on exit", async (t) => {
  const f = fixture(t);
  const { c, events } = f;
  published(f, { publish: false });
  const lastState = () => events.findLast(([name]) => name === "state")?.[1];
  const oldTime = 1710000000000;
  f.add(route, "旧回复", "旧问题");
  const eligibleId = c.selected;
  const eligibleRoom = c.store.room(eligibleId);
  c.store.save({ ...eligibleRoom, created: oldTime, title: "可归档对话" });

  // Second primary room uses alternate route and drives primaryRoute via contactPrefs.
  const altRoomId = uuid();
  const altThreadId = uuid();
  const altMsgId = uuid();
  const altRunId = uuid();
  c.store.set("room:" + altRoomId, {
    id: altRoomId,
    revision: uuid(),
    environmentId: "local",
    projectId: project.id,
    workspace: project.workspaceRoot,
    projectName: project.name,
    scratch: false,
    created: oldTime + 1000,
    archived: false,
    pinned: true,
    goal: "备用小弦对话",
    title: "备用小弦对话",
    direct: true,
    agents: [primary],
    entries: [
      {
        id: uuid(),
        time: oldTime + 1000,
        text: "切换模型",
        kind: "follow",
        packets: [
          {
            to: alternate.member,
            from: "me",
            threadId: altThreadId,
            messageId: altMsgId,
            agentId: primary.id,
            model: alternate.model,
            chatModel: alternate.model,
            state: "sent",
            completedAt: oldTime + 1500,
            body: "切换模型",
            receipt: { id: altRunId, status: "completed" },
          },
        ],
      },
    ],
  });
  c.projected.set(altThreadId, {
    thread: {
      id: altThreadId,
      projectId: project.id,
      providerInstanceId: alternate.member,
      worktreePath: null,
      runtimeMode: "approval-required",
      modelSelection: { instanceId: alternate.member, model: alternate.model },
      activeProviderThreadId: "pt",
    },
    runs: [
      {
        id: altRunId,
        userMessageId: altMsgId,
        threadId: altThreadId,
        providerInstanceId: alternate.member,
        providerThreadId: "pt",
        status: "completed",
        completedAt: new Date(oldTime + 1500).toISOString(),
      },
    ],
    messages: [],
    turnItems: [],
    runtimeRequests: [],
    providerThreads: [
      {
        id: "pt",
        appThreadId: altThreadId,
        providerInstanceId: alternate.member,
        updatedAt: new Date(oldTime + 1000).toISOString(),
      },
    ],
  });
  c.store.set("draft:" + altRoomId, { text: "待发草稿" });

  // Readonly, private (with oldDraft) and cross-environment rooms.
  const readonlyId = uuid();
  c.store.set("room:" + readonlyId, {
    id: readonlyId,
    revision: uuid(),
    environmentId: "local",
    projectId: project.id,
    workspace: project.workspaceRoot,
    projectName: project.name,
    scratch: false,
    created: oldTime + 2000,
    archived: false,
    readonly: true,
    private: true,
    goal: "私密只读",
    title: "私密只读",
    direct: true,
    agents: [primary],
    entries: [],
  });
  const crossEnvId = uuid();
  c.store.set("room:" + crossEnvId, {
    id: crossEnvId,
    revision: uuid(),
    environmentId: "other-env",
    projectId: project.id,
    workspace: project.workspaceRoot,
    projectName: project.name,
    scratch: false,
    created: oldTime + 3000,
    archived: false,
    goal: "异环境",
    title: "异环境",
    direct: true,
    agents: [primary],
    entries: [],
  });
  const linkedDraftId = uuid();
  c.store.set("oldDraft:" + linkedDraftId, {
    id: linkedDraftId,
    room: readonlyId,
    prompt: "private",
    attachment: false,
  });
  const orphanDraftId = uuid();
  c.store.set("oldDraft:" + orphanDraftId, {
    id: orphanDraftId,
    prompt: "orphan",
    attachment: true,
  });

  const totalRooms = 4;
  c.select(readonlyId);
  assert.equal(lastState().readonly, true);

  // Set contact preference after visiting readonlyId so primaryRoute points at altRoomId.
  const primaryContactKey = "person:" + primary.id;
  c.store.set("contact:" + primaryContactKey, {
    id: primaryContactKey,
    last: altRoomId,
    visited: oldTime + 2000,
    section: "常用",
  });
  c.select("");
  const normal = lastState();
  assert.equal(normal.readonly, false);
  assert.deepEqual(normal.primaryRoute, alternate);
  assert.deepEqual(normal.route, alternate);
  assert.deepEqual(normal.candidates, []);
  assert.equal(normal.rooms.length, totalRooms);
  assert.equal(normal.rooms.find((r) => r.id === crossEnvId).contact, "");
  assert.equal(normal.rooms.find((r) => r.id === altRoomId).draft, true);
  assert.equal(normal.contacts.find((item) => item.id === primaryContactKey).section, "常用");
  assert.ok(normal.oldDrafts.some((d) => d.title === "私密话题"));
  assert.ok(normal.oldDrafts.some((d) => d.title === "旧版草稿"));

  const origView = c.view.bind(c);
  const origCandidates = c.queue.candidates.bind(c.queue);
  const viewIds = [];
  let candidateArgs = null;
  c.view = (room) => {
    viewIds.push(room.id);
    return origView(room);
  };
  c.queue.candidates = (now, roomsArg, viewsArg) => {
    candidateArgs = { roomsArg, viewsArg };
    return origCandidates(now, roomsArg, viewsArg);
  };

  await handle(c, { op: "archivePreview", active: true, paused: true });
  const preview = lastState();
  assert.ok(candidateArgs, "archivePreview must invoke queue.candidates");
  assert.equal(candidateArgs.roomsArg.length, totalRooms);
  assert.ok(candidateArgs.viewsArg instanceof Map);
  assert.equal(candidateArgs.viewsArg.size, totalRooms);
  assert.equal(viewIds.length, totalRooms);
  assert.ok(preview.candidates.some((item) => item.id === eligibleId));
  assert.deepEqual({ ...preview, candidates: [] }, { ...normal, candidates: [] });

  // Switch back to normal publish: exact match and cache reuse resumes.
  viewIds.length = 0;
  candidateArgs = null;
  const beforeSwitchBack = events.length;
  await handle(c, { op: "archivePreview", active: false, paused: false });
  assert.ok(events.length > beforeSwitchBack);
  assert.equal(candidateArgs, null);
  const restored = lastState();
  assert.deepEqual(restored, normal);

  // Subsequent normal select recomputes only the newly selected room.
  viewIds.length = 0;
  c.select(eligibleId);
  assert.deepEqual(viewIds, [eligibleId]);
});

test("archive sensitiveReason blocks recovery/wallet/card codes from export without over-blocking normal text", async (t) => {
  const { ArchiveQueue, noteFor, retention, sensitiveReason, sensitiveReasons } =
    await import("./macos/native/archive.mjs");
  const blockedCases = [
    ["助记词", sensitiveReasons.credential],
    ["seed phrase", sensitiveReasons.credential],
    ["SEED-PHRASE", sensitiveReasons.credential],
    ["mnemonic", sensitiveReasons.credential],
    ["ｍｎｅｍｏｎｉｃ", sensitiveReasons.credential],
    ["passphrase", sensitiveReasons.credential],
    ["Pass-Phrase", sensitiveReasons.credential],
    ["恢复码 ABCD-EFGH", sensitiveReasons.code],
    ["字母型恢复码", sensitiveReasons.code],
    ["recovery code: WXYZ-ABCD", sensitiveReasons.code],
    ["RECOVERY_CODE", sensitiveReasons.code],
    ["CVV", sensitiveReasons.code],
    ["CVC", sensitiveReasons.code],
    ["ＣＶＶ", sensitiveReasons.code],
    ["Ｃ－Ｖ－Ｃ", sensitiveReasons.code],
    ["Ｃ·Ｖ·Ｖ", sensitiveReasons.code],
    ["C\u200DV\u200DC", sensitiveReasons.code],
    ["CVV2", sensitiveReasons.code],
    ["3CVC", sensitiveReasons.code],
    ["Pásswörd", sensitiveReasons.credential],
    ["Pa\u{0301}sswo\u{0308}rd", sensitiveReasons.credential],
    ["密\u{0301}码", sensitiveReasons.credential],
    ["密\u{0308}\u{20DD}码", sensitiveReasons.credential],
    ["2fá", sensitiveReasons.code],
    ["2f\u{0301}a", sensitiveReasons.code],
    ["ĆVC", sensitiveReasons.code],
    ["C\u{0301}VC", sensitiveReasons.code],
    ["P\u{0130}N", sensitiveReasons.code],
  ];
  const f = fixture(t, { signedIn: false });
  const { c } = f;
  const room = f.room();
  const queue = new ArchiveQueue(c, () => 2 + retention + 1);
  for (const [sample, expected] of blockedCases) {
    assert.equal(sensitiveReason(sample), expected, sample);
    const view = {
      time: 2,
      rows: [
        { id: "u1", role: "user", body: "核对内容", time: 1 },
        { id: "a1", role: "assistant", name: "小弦", state: "completed", body: sample, time: 2 },
      ],
    };
    assert.equal(noteFor(room, view), undefined, sample);
    const [candidate] = queue.candidates(
      view.time + retention + 1,
      [room],
      new Map([[room.id, view]]),
    );
    assert.equal(candidate?.blocked, true, sample);
    assert.equal(candidate?.reason, expected, sample);
  }
  for (const allowed of [
    "Step 2: Fast",
    "OpenCV C++",
    "OpenCV Version",
    "手机端适配方案",
    "邮箱格式校验逻辑",
    "src/recovery/code.ts",
    "credential provider 设计",
  ]) {
    assert.equal(sensitiveReason(allowed), "", allowed);
  }
  const cleanView = {
    time: 2,
    rows: [
      { id: "u1", role: "user", body: "正常记录", time: 1 },
      {
        id: "a1",
        role: "assistant",
        name: "小弦",
        state: "completed",
        body: "OpenCV Version 与 src/recovery/code.ts",
        time: 2,
      },
    ],
  };
  assert.ok(noteFor(room, cleanView));
  const diacriticView = {
    time: 2,
    rows: [
      { id: "u1", role: "user", body: "记录原样保留", time: 1 },
      {
        id: "a1",
        role: "assistant",
        name: "小弦",
        state: "completed",
        body: "café 和 naïve · OpenCV Version",
        time: 2,
      },
    ],
  };
  const diacriticNote = noteFor(room, diacriticView);
  assert.ok(diacriticNote?.text.includes("café 和 naïve · OpenCV Version"));
});

test("ArchiveQueue protects selected draftless rooms during c.preparing and c.batch across 168h scan and receipt", async (t) => {
  const { ArchiveQueue, eligible, retention } = await import("./macos/native/archive.mjs");
  const f = fixture(t, { signedIn: false });
  const { c, events } = f;
  const prefs = { enabled: true, root: uuid(), generation: uuid(), summary: false };
  f.add(route, "已完成的普通回复", "普通问题");
  const roomId = c.selected;
  const clock = c.view(f.room()).time + retention + 1;
  c.refreshRoom = async () => {};
  c.queue = new ArchiveQueue(c, () => clock);
  c.queue.reset(prefs);
  assert.equal(c.draft(f.room()), null);
  assert.equal(eligible(f.room(), c.view(f.room()), clock, null, c), true);

  await c.queue.scan(true);
  const firstWrite = events.findLast(([name]) => name === "archiveWrite")?.[1];
  assert.ok(firstWrite);
  const ack = {
    token: firstWrite.token,
    root: prefs.root,
    generation: prefs.generation,
    ok: true,
    file: firstWrite.month + "/" + roomId + "-" + firstWrite.contentId + ".md",
    checksum: firstWrite.checksum,
  };
  const pendingItem = c.queue.pending.get(firstWrite.token);

  const prepNonce = uuid();
  c.preparing = { nonce: prepNonce, id: roomId, abandoned: false };
  assert.equal(c.queue.editing(roomId), true);
  assert.equal(eligible(f.room(), c.view(f.room()), clock, null, c), false);
  assert.deepEqual(c.queue.candidates(clock), []);
  c.queue.mark(pendingItem, { file: ack.file, checksum: ack.checksum });
  assert.equal(f.room().archived, false);
  assert.equal(c.selected, roomId);
  await c.queue.receipt(ack);
  assert.equal(f.room().archived, false);
  assert.equal(c.selected, roomId);
  assert.equal(c.preparing.nonce, prepNonce);
  await c.queue.scan(true);
  assert.equal(events.filter(([name]) => name === "archiveWrite").length, 1);

  await handle(c, { op: "abandon", nonce: prepNonce });
  assert.equal(c.preparing, false);
  assert.equal(c.queue.editing(roomId), false);
  const batchNonce = uuid();
  const batch = {
    origin: roomId,
    room: f.room(),
    nonce: batchNonce,
    token: uuid(),
    expires: clock + 1000,
  };
  c.batch = batch;
  assert.equal(c.queue.editing(roomId), true);
  assert.equal(eligible(f.room(), c.view(f.room()), clock, null, c), false);
  assert.deepEqual(c.queue.candidates(clock), []);
  c.queue.mark(pendingItem, { file: ack.file, checksum: ack.checksum });
  assert.equal(f.room().archived, false);
  assert.equal(c.selected, roomId);
  c.queue.pending.set(firstWrite.token, pendingItem);
  await c.queue.receipt(ack);
  assert.equal(f.room().archived, false);
  assert.equal(c.selected, roomId);
  assert.equal(c.batch, batch);
  await c.queue.scan(true);
  assert.equal(events.filter(([name]) => name === "archiveWrite").length, 1);

  c.batch = null;
  c.queue.pending.set(firstWrite.token, pendingItem);
  c.refreshRoom = async () => {
    c.batch = batch;
  };
  await c.queue.receipt(ack);
  assert.equal(f.room().archived, false);
  assert.equal(c.selected, roomId);
  assert.equal(c.batch, batch);

  c.refreshRoom = async () => {};
  await handle(c, { op: "abandon", nonce: batchNonce });
  assert.equal(c.batch, null);
  assert.equal(eligible(f.room(), c.view(f.room()), clock, null, c), true);
  await c.queue.scan(true);
  const secondWrite = events.findLast(([name]) => name === "archiveWrite")?.[1];
  assert.equal(events.filter(([name]) => name === "archiveWrite").length, 2);
  await c.queue.receipt({
    token: secondWrite.token,
    root: prefs.root,
    generation: prefs.generation,
    ok: true,
    file: secondWrite.month + "/" + roomId + "-" + secondWrite.contentId + ".md",
    checksum: secondWrite.checksum,
  });
  assert.equal(c.store.room(roomId).archived, true);
  assert.equal(c.selected, "");
});

test("room.readonly matches historyOnly protection across turns, controls, steps, archive and preserves new chats", async (t) => {
  const { ArchiveQueue, eligible, retention } = await import("./macos/native/archive.mjs");
  const { isReadOnlyRoom } = await import("./macos/native/timeline.mjs");
  const { recheckBatch } = await import("./macos/native/proposal.mjs");
  const f = fixture(t);
  const { c } = f;
  const msg = f.add(route, "等待处理", "只读检查");
  const run = c.projected.get(msg.threadId).runs[0];
  const r = f.room();
  r.playbook = { name: "flow", steps: ["A"], acceptance: "ok" };
  r.checked = [];
  c.store.save(r);

  const batch = await plan(f, { text: "待确认消息", preview: true });
  assert.ok(batch);
  assert.equal(f.events.at(-1)?.[0], "preview");
  recheckBatch(c, batch);

  const roRoom = { ...f.room(), readonly: true };
  c.store.set("room:" + roRoom.id, roRoom);
  assert.equal(isReadOnlyRoom(roRoom, c.store.environment), true);
  assert.equal(
    isReadOnlyRoom({ ...roRoom, readonly: false, historyOnly: true }, c.store.environment),
    true,
  );
  assert.equal(
    isReadOnlyRoom({ ...roRoom, readonly: false, imported: true }, c.store.environment),
    true,
  );
  assert.equal(
    isReadOnlyRoom({ ...roRoom, readonly: false, environmentId: "other" }, c.store.environment),
    true,
  );
  assert.equal(published(f).readonly, true);

  assert.throws(() => recheckBatch(c, batch), /仅供查阅/u);
  const deliveryToken = uuid();
  batch.delivery = deliveryToken;
  await assert.rejects(
    handle(c, { op: "dispatch", nonce: batch.nonce, token: deliveryToken }),
    /仅供查阅/u,
  );
  delete batch.delivery;
  c.batch = batch;
  await assert.rejects(
    handle(c, { op: "confirm", nonce: batch.nonce, token: batch.token, picks: {} }),
    /仅供查阅/u,
  );
  assert.equal(c.batch, null);
  await assert.rejects(plan(f, { text: "不应发送" }), /仅供查阅/u);
  await assert.rejects(
    handle(c, { op: "stop", id: roRoom.id, message: msg.messageId, runId: run.id }),
    /仅供查阅/u,
  );
  await assert.rejects(
    handle(c, {
      op: "response",
      id: roRoom.id,
      message: msg.messageId,
      request: "req-1",
      token: uuid(),
      decision: "accept",
    }),
    /仅供查阅/u,
  );
  await assert.rejects(
    handle(c, {
      op: "steps",
      id: roRoom.id,
      bookVersion: digest(JSON.stringify(roRoom.playbook)),
      index: 0,
      on: true,
    }),
  );
  await assert.rejects(
    handle(c, { op: "flag", id: roRoom.id, key: "archived", value: true }),
    /仅供查阅/u,
  );
  assert.equal(f.room().archived, false);
  assert.deepEqual(f.room().checked, []);

  const clock = c.view(f.room()).time + retention + 1;
  c.queue = new ArchiveQueue(c, () => clock);
  assert.equal(eligible(f.room(), c.view(f.room()), clock, null, c), false);
  c.queue.mark({ id: roRoom.id, revision: f.room().revision }, { file: "x.md", checksum: "c" });
  assert.equal(f.room().archived, false);

  const issueF = fixture(t);
  const issueMsg = issueF.add(route, "等待处理", "只读检查");
  issueF.c.projected.get(issueMsg.threadId).runs[0].status = "interrupted";
  const issueRow = issueF.c.view(issueF.room()).rows.find((row) => row.id === issueMsg.messageId);
  assert.ok(issueRow?.issueToken);
  const roIssueRoom = { ...issueF.room(), readonly: true };
  issueF.c.store.set("room:" + roIssueRoom.id, roIssueRoom);
  await assert.rejects(
    handle(issueF.c, {
      op: "resolve",
      id: roIssueRoom.id,
      message: issueMsg.messageId,
      token: issueRow.issueToken,
    }),
    /仅供查阅/u,
  );
  assert.equal(
    issueF.c.view(issueF.room()).rows.find((row) => row.id === issueMsg.messageId).handled,
    false,
  );

  c.selected = "";
  c.recover = () => {};
  assert.equal(isReadOnlyRoom(undefined, c.store.environment), false);
  const freshBatch = await plan(f, { id: "", text: "合法新对话", preview: true });
  assert.ok(freshBatch);
  await handle(c, { op: "confirm", nonce: freshBatch.nonce, token: freshBatch.token, picks: {} });
  assert.ok(freshBatch.delivery);
  await handle(c, { op: "dispatch", nonce: freshBatch.nonce, token: freshBatch.delivery });
  assert.equal(c.store.room(freshBatch.room.id)?.entries.length, 1);
});

test("Workspace.publish keeps dynamic goal view and watch fresh while reusing unchanged sort and contacts", async (t) => {
  const f = fixture(t);
  const { c, events } = f;
  published(f, { publish: false });
  const seeded = seedPublishRooms(c, 5, { historyEntries: 1, includeGoal: true });
  const goalItem = seeded[0];
  const roomA = seeded[1];
  const watched = [];
  c.watch = (ids) => watched.push(new Set(ids));
  const viewIds = [];
  const origView = c.view.bind(c);
  c.view = (room) => {
    viewIds.push(room.id);
    return origView(room);
  };
  const lastState = () => events.findLast(([name]) => name === "state")?.[1];

  c.select(roomA.id);
  const stableSorted = c._publishCache.sortedEntries;
  const stableContacts = c._publishCache.contacts;
  const cachedGoal = c._publishCache.rooms.get(goalItem.id);
  assert.equal(cachedGoal?.dynamicGoal, true);
  assert.deepEqual(Object.keys(cachedGoal).sort(), [
    "contactMetaJson",
    "dynamicGoal",
    "id",
    "summaryJson",
  ]);
  assert.ok(watched.at(-1).has(goalItem.threadId));

  // Repeated publishes recompute the dynamic goal view and watch set without re-sorting or rebuilding contacts.
  viewIds.length = 0;
  c.publish();
  assert.ok(viewIds.includes(goalItem.id));
  assert.ok(watched.at(-1).has(goalItem.threadId));
  assert.equal(c._publishCache.sortedEntries, stableSorted);
  assert.equal(c._publishCache.contacts, stableContacts);

  // Real summary change (goal completion) and contact metadata change reflect immediately.
  goalItem.pr.providerThreads[0].goal.status = "complete";
  c.publish();
  assert.notEqual(c._publishCache.sortedEntries, stableSorted);
  assert.equal(lastState().rooms.find((r) => r.id === goalItem.id).openGoals, 0);
  assert.equal(watched.at(-1).has(goalItem.threadId), false);

  const beforeContactChange = c._publishCache.contacts;
  const gRoom = c.store.room(goalItem.id);
  c.store.set("room:" + goalItem.id, {
    ...gRoom,
    direct: false,
    groupId: uuid(),
    groupName: "更新后的目标群",
  });
  c.publish();
  assert.notEqual(c._publishCache.contacts, beforeContactChange);
  assert.equal(
    lastState().contacts.some((item) => item.name === "更新后的目标群"),
    true,
  );
});

test("bound snapshot recovers committed dispatch receipt in memory without DB writes or replay", async (t) => {
  const f = fixture(t);
  const { c, events, calls } = f;
  c.recover = () => {};
  const rev = uuid();
  const d = { text: "只读回执核对", route: api, draftRevision: rev };
  await handle(c, f.input({ op: "draft", ...d }));
  const batch = await plan(f, { ...d, preview: true });
  await handle(c, { op: "confirm", nonce: batch.nonce, token: batch.token, picks: {} });

  // While batch is still pending before dispatch, bound snapshot must neither emit sent nor issue.
  const sentBeforePending = events.filter(([n]) => n === "sent").length;
  const issuesBeforePending = events.filter(([n]) => n === "issue").length;
  await handle(c, { op: "snapshot", nonce: batch.nonce, origin: batch.origin });
  assert.equal(events.filter(([n]) => n === "sent").length, sentBeforePending);
  assert.equal(events.filter(([n]) => n === "issue").length, issuesBeforePending);

  await handle(c, { op: "dispatch", nonce: batch.nonce, token: batch.delivery });
  assert.equal(c._lastDispatchReceipt?.nonce, batch.nonce);
  assert.equal(c._lastDispatchReceipt?.origin, batch.origin);
  assert.equal(c._lastDispatchReceipt?.id, batch.room.id);
  assert.equal(c._lastDispatchReceipt?.draftCleared, true);
  assert.equal("text" in c._lastDispatchReceipt, false);

  const dbRows = c.store.db.prepare("SELECT key, data FROM native").all();
  assert.equal(
    dbRows.some((row) => row.key.includes("Receipt") || row.data.includes(batch.nonce)),
    false,
  );

  const changesBefore = c.store.db.prepare("SELECT total_changes() AS n").get().n;
  const callsBefore = calls.length;
  const apiBefore = events.filter(([n]) => n === "api").length;
  const sentBefore = events.filter(([n]) => n === "sent").length;
  const issuesBefore = events.filter(([n]) => n === "issue").length;
  const roomBefore = c.store.room(batch.room.id);

  // Unbound snapshot never emits sent or issue.
  await handle(c, { op: "snapshot" });
  assert.equal(events.filter(([n]) => n === "sent").length, sentBefore);
  assert.equal(events.filter(([n]) => n === "issue").length, issuesBefore);

  // Mismatched origin never emits sent or issue.
  await handle(c, { op: "snapshot", nonce: batch.nonce, origin: "other-origin" });
  assert.equal(events.filter(([n]) => n === "sent").length, sentBefore);
  assert.equal(events.filter(([n]) => n === "issue").length, issuesBefore);

  // Matching nonce+origin replays only the minimal sent proof with zero DB writes or API/RPC calls.
  await handle(c, { op: "snapshot", nonce: batch.nonce, origin: batch.origin });
  assert.equal(events.filter(([n]) => n === "sent").length, sentBefore + 1);
  assert.deepEqual(events.findLast(([n]) => n === "sent")[1], {
    id: batch.room.id,
    origin: batch.origin,
    nonce: batch.nonce,
  });
  assert.equal(events.filter(([n]) => n === "api").length, apiBefore);
  assert.equal(calls.length, callsBefore);
  assert.equal(c.store.db.prepare("SELECT total_changes() AS n").get().n, changesBefore);
  assert.equal(c.store.room(batch.room.id).revision, roomBefore.revision);
  assert.equal(c.store.room(batch.room.id).entries.length, roomBefore.entries.length);

  // Unknown nonce with no active batch/preparing or matching receipt returns explicit dispatch issue.
  const unknownNonce = uuid();
  await handle(c, { op: "snapshot", nonce: unknownNonce, origin: batch.origin });
  assert.equal(events.filter(([n]) => n === "sent").length, sentBefore + 1);
  const lastIssue = events.findLast(([n]) => n === "issue")[1];
  assert.equal(lastIssue.op, "dispatch");
  assert.equal(lastIssue.nonce, unknownNonce);
  assert.equal(c.store.db.prepare("SELECT total_changes() AS n").get().n, changesBefore);

  // Dispatch without a consumed pending draft reports text: "" so Swift preserves the draft.
  const f2 = fixture(t);
  f2.c.recover = () => {};
  const b2 = await plan(f2, { text: "未预存草稿派单", route: api, preview: true });
  await handle(f2.c, { op: "confirm", nonce: b2.nonce, token: b2.token, picks: {} });
  await handle(f2.c, { op: "dispatch", nonce: b2.nonce, token: b2.delivery });
  assert.equal(f2.c._lastDispatchReceipt?.draftCleared, false);
  await handle(f2.c, { op: "snapshot", nonce: b2.nonce, origin: b2.origin });
  assert.deepEqual(f2.events.findLast(([n]) => n === "sent")[1], {
    id: b2.room.id,
    origin: b2.origin,
    nonce: b2.nonce,
    text: "",
  });
  await f2.c.close();
  assert.equal(f2.c._lastDispatchReceipt, null);
  await c.close();
  assert.equal(c._lastDispatchReceipt, null);
});

test("restoreInterrupted, makeRoomSummary and actions.flags protect readonly, imported and cross-env rooms", async (t) => {
  const f = fixture(t, { signedIn: false });
  const { c, events } = f;
  const makeRoom = (id, patch = {}) => {
    const rev = uuid();
    const room = {
      id,
      revision: rev,
      environmentId: "local",
      projectId: project.id,
      workspace: project.workspaceRoot,
      projectName: project.name,
      scratch: false,
      created: 1710000000000,
      archived: false,
      goal: "只读保护测试",
      title: "只读保护测试",
      direct: true,
      agents: [primary],
      entries: [
        {
          id: uuid(),
          time: 1710000001000,
          text: "挂起消息",
          kind: "follow",
          packets: [
            {
              to: route.member,
              from: "me",
              threadId: uuid(),
              messageId: uuid(),
              agentId: primary.id,
              model: route.model,
              chatModel: route.model,
              state: "pending",
              body: "挂起消息",
            },
          ],
        },
      ],
      local: [
        {
          id: uuid(),
          role: "assistant",
          localToken: uuid(),
          state: "running",
          time: 1710000002000,
          body: "检查中",
        },
      ],
      ...patch,
    };
    c.store.set("room:" + id, room);
    return room;
  };
  const roId = uuid();
  const roArchivedId = uuid();
  const crossId = uuid();
  const importedId = uuid();
  const normalId = uuid();
  const roOrig = makeRoom(roId, { readonly: true });
  const roArchivedOrig = makeRoom(roArchivedId, { readonly: true, archived: true });
  const crossOrig = makeRoom(crossId, { environmentId: "other-env" });
  const importedOrig = makeRoom(importedId, { imported: true });
  const normalOrig = makeRoom(normalId);

  c.restoreInterrupted();
  for (const [id, orig] of [
    [roId, roOrig],
    [roArchivedId, roArchivedOrig],
    [crossId, crossOrig],
    [importedId, importedOrig],
  ]) {
    const after = c.store.room(id);
    assert.equal(after.revision, orig.revision, id);
    assert.equal(after.entries[0].packets[0].state, "pending", id);
    assert.equal(after.local[0].localToken, orig.local[0].localToken, id);
    assert.equal(after.local[0].state, "running", id);
  }
  const normalAfter = c.store.room(normalId);
  assert.notEqual(normalAfter.revision, normalOrig.revision);
  assert.equal(normalAfter.entries[0].packets[0].state, "unknown");
  assert.equal(normalAfter.local[0].localToken, undefined);
  assert.equal(normalAfter.local[0].state, "failed");

  published(f, { publish: false });
  c.publish();
  const summaries = events.findLast(([n]) => n === "state")[1].rooms;
  assert.equal(summaries.find((r) => r.id === roId).readonly, true);
  assert.equal(summaries.find((r) => r.id === crossId).readonly, true);
  assert.equal(summaries.find((r) => r.id === importedId).readonly, true);
  assert.equal(summaries.find((r) => r.id === normalId).readonly, false);

  for (const [id, orig] of [
    [roId, roOrig],
    [roArchivedId, roArchivedOrig],
    [crossId, crossOrig],
    [importedId, importedOrig],
  ]) {
    for (const action of [
      { op: "rename", id, title: "不应改名" },
      { op: "flag", id, key: "pinned", value: true },
      { op: "flag", id, key: "private", value: true },
      { op: "flag", id, key: "excluded", value: true },
      { op: "flag", id, key: "archived", value: true },
      { op: "restore", id },
    ]) {
      await assert.rejects(handle(c, action), /仅供查阅/u, `${id}:${action.op}`);
    }
    assert.equal(c.store.room(id).revision, orig.revision, id);
    assert.equal(c.store.room(id).title, orig.title, id);
  }

  // Normal room mutations still work.
  await handle(c, { op: "rename", id: normalId, title: "正常改名" });
  await handle(c, { op: "flag", id: normalId, key: "pinned", value: true });
  assert.equal(c.store.room(normalId).title, "正常改名");
  assert.equal(c.store.room(normalId).pinned, true);
});

test("ArchiveQueue scan isolates refreshRoom errors and receipt refresh failure skips mark while publishing", async (t) => {
  const { ArchiveQueue, retention } = await import("./macos/native/archive.mjs");
  const f = fixture(t, { signedIn: false });
  const { c, events } = f;
  const prefs = { enabled: true, root: uuid(), generation: uuid(), summary: false };
  const oldTime = 1710000000000;
  const clock = oldTime + 10000 + retention + 1;
  const makeEligibleRoom = (label) => {
    const id = uuid();
    const threadId = uuid();
    const messageId = uuid();
    const runId = uuid();
    const room = {
      id,
      revision: uuid(),
      environmentId: "local",
      projectId: project.id,
      workspace: project.workspaceRoot,
      projectName: project.name,
      scratch: false,
      created: oldTime,
      archived: false,
      goal: label,
      title: label,
      direct: true,
      agents: [primary],
      entries: [
        {
          id: uuid(),
          time: oldTime + 1000,
          text: label,
          kind: "follow",
          packets: [
            {
              to: route.member,
              from: "me",
              threadId,
              messageId,
              agentId: primary.id,
              model: route.model,
              chatModel: route.model,
              state: "sent",
              completedAt: oldTime + 2000,
              body: label,
              receipt: { id: runId, status: "completed" },
            },
          ],
        },
      ],
    };
    c.store.set("room:" + id, room);
    c.projected.set(threadId, {
      thread: {
        id: threadId,
        projectId: project.id,
        providerInstanceId: route.member,
        worktreePath: null,
        runtimeMode: "approval-required",
        modelSelection: { instanceId: route.member, model: route.model },
        activeProviderThreadId: "pt",
      },
      runs: [
        {
          id: runId,
          userMessageId: messageId,
          threadId,
          providerInstanceId: route.member,
          providerThreadId: "pt",
          status: "completed",
          completedAt: new Date(oldTime + 2000).toISOString(),
        },
      ],
      messages: [],
      turnItems: [
        {
          id: uuid(),
          runId,
          type: "assistant_message",
          phase: "final_answer",
          providerThreadId: "pt",
          text: "已完成 " + label,
          status: "completed",
        },
      ],
      runtimeRequests: [],
      providerThreads: [
        {
          id: "pt",
          appThreadId: threadId,
          providerInstanceId: route.member,
          updatedAt: new Date(oldTime + 2000).toISOString(),
        },
      ],
    });
    return id;
  };
  const roomA = makeEligibleRoom("失败房间");
  const roomB = makeEligibleRoom("正常房间");
  let publishCount = 0;
  c.publish = () => {
    publishCount++;
  };
  const refreshed = [];
  c.refreshRoom = async (room) => {
    refreshed.push(room.id);
    if (room.id === roomA) throw new Error("synthetic refresh failure");
  };
  c.queue = new ArchiveQueue(c, () => clock);
  c.queue.reset(prefs);
  c.queue.pending.set("expired-token", { id: "gone", until: clock - 1 });

  await c.queue.scan(true);
  assert.deepEqual(refreshed, [roomA, roomB]);
  const writes = events.filter(([name]) => name === "archiveWrite").map(([, data]) => data);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].id, roomB);
  assert.equal(c.queue.pending.has("expired-token"), false);
  assert.equal(publishCount, 1);
  assert.equal(c.queue.busy, false);

  // Receipt refresh failure does not mark room archived but still publishes UI update.
  const writeB = writes[0];
  publishCount = 0;
  c.refreshRoom = async () => {
    throw new Error("receipt refresh failure");
  };
  await c.queue.receipt({
    token: writeB.token,
    root: prefs.root,
    generation: prefs.generation,
    ok: true,
    file: writeB.month + "/" + roomB + "-" + writeB.contentId + ".md",
    checksum: writeB.checksum,
  });
  assert.equal(c.store.room(roomB).archived, false);
  assert.equal(c.queue.pending.has(writeB.token), false);
  assert.deepEqual(c.store.get("note:" + prefs.root + ":" + writeB.contentId), {
    file: writeB.month + "/" + roomB + "-" + writeB.contentId + ".md",
    checksum: writeB.checksum,
  });
  assert.equal(publishCount, 1);
});

test("uppercase snapshot nonce preserves case convention and expired idle batch emits dispatch issue", async (t) => {
  // Uppercase wire UUID recovers exact matching receipt without matching lowercase or writing DB/RPC.
  {
    const f = fixture(t);
    const { c, events, calls } = f;
    c.recover = () => {};
    const upperNonce = uuid().toUpperCase();
    const rev = uuid();
    const d = { text: "大写 nonce 回执测试", route: api, draftRevision: rev };
    await handle(c, f.input({ op: "draft", ...d }));
    const batch = await plan(f, { ...d, nonce: upperNonce, preview: true });
    assert.equal(batch.nonce, upperNonce);
    await handle(c, { op: "confirm", nonce: upperNonce, token: batch.token, picks: {} });

    const sentBeforePending = events.filter(([n]) => n === "sent").length;
    const issuesBeforePending = events.filter(([n]) => n === "issue").length;
    await handle(c, { op: "snapshot", nonce: upperNonce, origin: batch.origin });
    assert.equal(events.filter(([n]) => n === "sent").length, sentBeforePending);
    assert.equal(events.filter(([n]) => n === "issue").length, issuesBeforePending);

    await handle(c, { op: "dispatch", nonce: upperNonce, token: batch.delivery });
    assert.equal(c._lastDispatchReceipt?.nonce, upperNonce);
    const changesBefore = c.store.db.prepare("SELECT total_changes() AS n").get().n;
    const callsBefore = calls.length;
    const apiBefore = events.filter(([n]) => n === "api").length;
    const sentBefore = events.filter(([n]) => n === "sent").length;

    // Lowercase variant must not match the stored uppercase nonce.
    await handle(c, { op: "snapshot", nonce: upperNonce.toLowerCase(), origin: batch.origin });
    assert.equal(events.filter(([n]) => n === "sent").length, sentBefore);
    assert.equal(events.findLast(([n]) => n === "issue")?.[1].op, "dispatch");
    assert.equal(events.findLast(([n]) => n === "issue")?.[1].nonce, upperNonce.toLowerCase());

    // Wrong origin with uppercase nonce emits neither sent nor issue.
    const issuesAfterCase = events.filter(([n]) => n === "issue").length;
    await handle(c, { op: "snapshot", nonce: upperNonce, origin: "other-origin" });
    assert.equal(events.filter(([n]) => n === "sent").length, sentBefore);
    assert.equal(events.filter(([n]) => n === "issue").length, issuesAfterCase);

    // Exact uppercase nonce recovers minimal sent proof with zero DB writes or API/RPC calls.
    await handle(c, { op: "snapshot", nonce: upperNonce, origin: batch.origin });
    assert.equal(events.filter(([n]) => n === "sent").length, sentBefore + 1);
    assert.deepEqual(events.findLast(([n]) => n === "sent")[1], {
      id: batch.room.id,
      origin: batch.origin,
      nonce: upperNonce,
    });
    assert.equal(events.filter(([n]) => n === "api").length, apiBefore);
    assert.equal(calls.length, callsBefore);
    assert.equal(c.store.db.prepare("SELECT total_changes() AS n").get().n, changesBefore);
  }
  // Expired idle batch emits explicit dispatch issue; confirming or delivered batch stays protected.
  {
    const f = fixture(t);
    const { c, events, calls } = f;
    const idleNonce = uuid().toUpperCase();
    const batch = await plan(f, { text: "过期未确认批次", nonce: idleNonce, preview: true });
    batch.expires = 1;
    const issuesBefore = events.filter(([n]) => n === "issue").length;

    batch.confirming = true;
    await handle(c, { op: "snapshot", nonce: idleNonce, origin: batch.origin });
    assert.equal(events.filter(([n]) => n === "issue").length, issuesBefore);
    assert.equal(c.batch, batch);

    batch.confirming = false;
    batch.delivery = uuid();
    await handle(c, { op: "snapshot", nonce: idleNonce, origin: batch.origin });
    assert.equal(events.filter(([n]) => n === "issue").length, issuesBefore);
    assert.equal(c.batch, batch);

    delete batch.delivery;
    // Lowercase nonce and mismatched origin must not clear the uppercase expired batch.
    await handle(c, { op: "snapshot", nonce: idleNonce, origin: "other-origin" });
    assert.equal(events.filter(([n]) => n === "issue").length, issuesBefore);
    assert.equal(c.batch, batch);

    await handle(c, { op: "snapshot", nonce: idleNonce.toLowerCase(), origin: batch.origin });
    assert.equal(events.filter(([n]) => n === "issue").length, issuesBefore + 1);
    assert.equal(c.batch, batch);

    await handle(c, { op: "snapshot", nonce: idleNonce, origin: batch.origin });
    assert.equal(c.batch, null);
    const lastIssue = events.findLast(([n]) => n === "issue")[1];
    assert.equal(lastIssue.op, "dispatch");
    assert.equal(lastIssue.nonce, idleNonce);
    assert.match(lastIssue.text, /过期|未提交/u);
    assert.match(lastIssue.text, /未自动重发/u);
    assert.deepEqual(calls, []);
  }
});

test("group members allow intentional model change and archived prior thread on empty/fresh while continue and missing receipt stay blocked", async (t) => {
  const { proposeRound } = await import("./macos/native/proposal.mjs");
  const groupInput = (id, modelRoute, choice) => ({
    mode: "both",
    selected: [id],
    routes: { [id]: modelRoute },
    ...(choice ? { contexts: { [id]: choice } } : {}),
  });
  const planGroup = async (f, id, modelRoute, choice) => {
    await handle(f.c, f.input({ op: "begin", ...groupInput(id, modelRoute, choice) }));
    return f.c.batch;
  };
  const assertBranched = (f, batch, { old, id, model, branch, references }) => {
    const [job] = batch.jobs;
    assert.equal(job.prior, undefined);
    assert.equal(job.fork?.messageId, old.messageId);
    assert.equal(job.packet.branch, branch);
    assert.equal(job.packet.to, id);
    assert.equal(job.packet.model, model);
    assert.equal(job.route.model, model);
    assert.notEqual(job.packet.threadId, old.threadId);
    if (references) assert.deepEqual(job.packet.references, references);
    assert.equal(f.events.at(-1)[0], "preview");
    recheckBatch(f.c, batch);
  };

  // Built-in group members (Codex and Antigravity): model switch rejects continue; empty/fresh fork cleanly.
  for (const dest of [route, alternate]) {
    const f = groupFixture(t);
    const id = dest.member;
    const old = f.complete(dest, "");
    const provider = f.c.cfg.providers.find((p) => p.driver === id);
    provider.models.push({ slug: "second", name: "second", options: [] });
    const newModel = { ...dest, model: "second" };
    const beforeEntries = f.room().entries.length;
    const req = groupInput(id, newModel);

    await assert.rejects(planGroup(f, id, newModel), /模型|授权|原会话/u);
    assert.equal(f.c.batch, null);
    const report = await f.context(req);
    assert.equal(report.owner, id);
    assert.equal(report.model, "second");
    const cont = await choose(f, req, { mode: "continue" }, report);
    await assert.rejects(planGroup(f, id, newModel, cont), /模型|授权|原会话/u);
    assert.equal(f.c.batch, null);

    const emptyChoice = await choose(f, req, { mode: "empty" }, report);
    const emptyBatch = await planGroup(f, id, newModel, emptyChoice);
    assertBranched(f, emptyBatch, { old, id, model: "second", branch: "empty" });

    f.c.batch = null;
    const replyItem = report.items.find((i) => i.kind === "reply");
    assert.ok(replyItem);
    const freshChoice = await choose(f, req, { mode: "fresh", items: [replyItem] }, report);
    const freshBatch = await planGroup(f, id, newModel, freshChoice);
    assertBranched(f, freshBatch, {
      old,
      id,
      model: "second",
      branch: "fresh",
      references: [{ kind: "reply", anchor: replyItem.anchor }],
    });
    assert.equal(f.room().entries.length, beforeEntries);
  }

  // Archived prior thread: continue rejects; empty/fresh open a new thread; missing receipt blocks fork.
  {
    const f = groupFixture(t);
    const id = route.member;
    const handoff = f.complete(alternate, "");
    const old = f.complete(route, "");
    const pr = f.c.projected.get(old.threadId);
    pr.thread.archivedAt = new Date(1710000005000).toISOString();
    const beforeEntries = f.room().entries.length;
    const req = groupInput(id, route);

    await assert.rejects(planGroup(f, id, route), /模型|授权|原会话/u);
    assert.equal(f.c.batch, null);
    const report = await f.context(req);
    assert.equal(report.owner, id);
    const cont = await choose(f, req, { mode: "continue" }, report);
    await assert.rejects(planGroup(f, id, route, cont), /模型|授权|原会话/u);
    assert.equal(f.c.batch, null);

    const emptyChoice = await choose(f, req, { mode: "empty" }, report);
    const emptyBatch = await planGroup(f, id, route, emptyChoice);
    assertBranched(f, emptyBatch, { old, id, model: route.model, branch: "empty" });

    f.c.batch = null;
    const replyItem = report.items.find((i) => i.anchor === handoff.messageId);
    assert.ok(replyItem);
    const freshChoice = await choose(f, req, { mode: "fresh", items: [replyItem] }, report);
    const freshBatch = await planGroup(f, id, route, freshChoice);
    assertBranched(f, freshBatch, {
      old,
      id,
      model: route.model,
      branch: "fresh",
      references: [{ kind: "reply", anchor: handoff.messageId }],
    });

    f.c.batch = null;
    pr.runs = [];
    assert.throws(
      () => proposeRound(f.c, f.input(groupInput(id, route, emptyChoice)), project),
      /原任务|核对/u,
    );
    assert.equal(f.c.batch, null);
    assert.equal(f.room().entries.length, beforeEntries);
  }
});

test("readonly, imported, historyOnly and cross-env rooms render legacy pending/localCheck/localToken without counts, owners or actions", async (t) => {
  const { eligible, retention } = await import("./macos/native/archive.mjs");
  const baseTime = 1710000000000;
  function populateLegacy(f, patch = {}) {
    const activeMsg = f.add(route, "旧运行输出", "运行中任务");
    const pr = f.c.projected.get(activeMsg.threadId);
    const run = pr.runs[0];
    run.status = "running";
    delete run.completedAt;
    const reqFields = {
      id: "req-legacy",
      threadId: activeMsg.threadId,
      nodeId: "node-legacy",
      providerTurnId: "turn-legacy",
      runId: run.id,
    };
    pr.runtimeRequests = [
      { ...reqFields, status: "pending", responseCapability: { type: "live" } },
    ];
    pr.turnItems.push({
      ...reqFields,
      id: "card-legacy",
      requestId: reqFields.id,
      status: "waiting",
      type: "approval_request",
      requestKind: "command",
      prompt: "legacy-approval",
    });
    const pendingPacketId = uuid();
    const room = f.room();
    room.entries[0].packets[0].receipt.status = "active";
    room.entries.push({
      id: uuid(),
      time: baseTime + 5000,
      text: "遗留待发送",
      kind: "follow",
      packets: [
        {
          to: route.member,
          from: "me",
          threadId: uuid(),
          messageId: pendingPacketId,
          agentId: primary.id,
          model: route.model,
          chatModel: route.model,
          state: "pending",
          body: "遗留待发送",
        },
      ],
    });
    room.local = [
      {
        id: uuid(),
        role: "assistant",
        name: "小弦",
        state: "waiting",
        time: baseTime + 6000,
        body: "历史安装检查",
        localOnly: true,
        localCheck: {
          token: uuid(),
          label: "Codex",
          project: project.name,
          scope: "fixed",
          member: "codex",
        },
      },
      {
        id: uuid(),
        role: "assistant",
        name: "小弦",
        state: "running",
        time: baseTime + 7000,
        body: "历史检查执行中",
        localOnly: true,
        localToken: uuid(),
      },
    ];
    Object.assign(room, patch);
    f.c.store.save(room);
    f.c.active.add(pendingPacketId);
    return { activeMsg, pendingPacketId };
  }

  for (const [label, patch] of [
    ["readonly", { readonly: true }],
    ["imported", { imported: true }],
    ["historyOnly", { historyOnly: true }],
    ["cross-env", { environmentId: "other-env" }],
  ]) {
    const f = fixture(t);
    const { activeMsg, pendingPacketId } = populateLegacy(f, patch);
    const id = f.c.selected;
    const before = structuredClone(f.c.store.room(id));
    const view = viewOf(f.c.store.room(id), f.c.projected, {
      loaded: true,
      active: f.c.active,
      environment: "local",
    });
    assert.equal(view.activeCount, 0, label);
    assert.equal(view.pending, 0, label);
    assert.deepEqual(view.owners, [], label);
    assert.ok(view.state !== "running" && view.state !== "waiting", label);
    const activeRow = view.rows.find((r) => r.id === activeMsg.messageId);
    assert.deepEqual(activeRow.requests, [], label);
    assert.equal(activeRow.canStop, false, label);
    assert.equal(activeRow.canRepair, false, label);
    assert.equal(activeRow.resumable, false, label);
    const pendingRow = view.rows.find((r) => r.id === pendingPacketId);
    assert.equal(pendingRow.canStop, false, label);
    const checkRow = view.rows.find((r) => r.body === "历史安装检查");
    assert.ok(checkRow, label);
    assert.equal(checkRow.localCheck, undefined, label);
    const tokenRow = view.rows.find((r) => r.body === "历史检查执行中");
    assert.ok(tokenRow, label);
    assert.equal(tokenRow.localToken, undefined, label);

    const state = published(f);
    const summary = state.rooms.find((r) => r.id === id);
    assert.equal(summary.readonly, true, label);
    assert.equal(summary.active, 0, label);
    assert.equal(summary.pending, 0, label);
    assert.ok(summary.state !== "running" && summary.state !== "waiting", label);
    assert.deepEqual(state.owners, [], label);
    assert.equal(
      eligible(f.c.store.room(id), view, baseTime + retention + 1, null, f.c),
      false,
      label,
    );
    assert.deepEqual(f.c.store.room(id), before, label);
  }

  // Real active room keeps its counts, owners, requests and actionable local check/stop flags.
  {
    const f = fixture(t);
    const { activeMsg } = populateLegacy(f);
    const view = f.c.view(f.room());
    assert.ok(view.activeCount >= 2);
    assert.ok(view.pending >= 2);
    assert.ok(view.owners.length >= 1);
    assert.equal(view.state, "waiting");
    const activeRow = view.rows.find((r) => r.id === activeMsg.messageId);
    assert.equal(activeRow.requests.length, 1);
    assert.equal(activeRow.canStop, true);
    assert.ok(view.rows.find((r) => r.body === "历史安装检查")?.localCheck);
    assert.ok(view.rows.find((r) => r.body === "历史检查执行中")?.localToken);
  }
});

test("shared rules.json privateLabelExamples and archive noteFor block Hangul fillers, pure invisible text and compound fields while preserving Korean and emojis", async (t) => {
  const { default: rules } = await import("./macos/native/rules.json", { with: { type: "json" } });
  const { noteFor, sensitive } = await import("./macos/native/archive.mjs");
  assert.ok(Object.keys(rules.privateLabelExamples).length > 0);
  for (const [sample, expected] of Object.entries(rules.privateLabelExamples)) {
    assert.equal(sensitive(sample), expected, sample);
  }
  const f = fixture(t, { signedIn: false });
  const baseRoom = f.room();
  const makeView = (body, name = "小弦") => ({
    time: 2,
    rows: [
      { id: "u1", role: "user", body: "核对归档", time: 1 },
      { id: "a1", role: "assistant", name, state: "completed", body, time: 2 },
    ],
  });
  for (const blocked of [
    "密\u3164码",
    "p\u115Fassword",
    "jwt\u3164Token",
    "oauth\u1160Token",
    "id\u3164Token",
    "login\uFFA0Token",
    "sms\u3164Otp",
    "bank\u115FPin",
    "work\u1160Phone",
    "12-f-a",
    "12\u3164-\u1160f\uFFA0-\u115Fa",
    "API\u3164Token 预算",
    "正常\u3164文字",
    "\u3164",
    "\u115F\u1160\uFFA0",
    "\u200B",
    "\u200D",
    "\uFE0F",
  ]) {
    assert.equal(noteFor(baseRoom, makeView(blocked)), undefined, blocked);
  }
  assert.equal(noteFor({ ...baseRoom, title: "密\u3164码" }, makeView("正常回复")), undefined);
  const packetDisguised = {
    ...baseRoom,
    entries: [
      { id: uuid(), time: 1, text: "问", kind: "follow", packets: [{ body: "work\u3164Phone" }] },
    ],
  };
  assert.equal(noteFor(packetDisguised, makeView("正常回复")), undefined);
  const keptText =
    "한글 제목 · 안녕하세요 · 👩🏽‍💻 · 👨‍👩‍👧‍👦 · 🏳️‍🌈 · ❤️ · می\u200Cخواهم · iPhone · headphones · OpenCV C++ · Step 2: Fast · Token 额度";
  const keptNote = noteFor(baseRoom, makeView(keptText));
  assert.ok(keptNote);
  assert.ok(keptNote.text.includes(keptText));
  // Compound word boundaries distinguish technical phrases from complete sensitive compounds.
  const { sensitiveReason, sensitiveReasons } = await import("./macos/native/archive.mjs");
  for (const allowed of [
    "pin codec",
    "pin codecs",
    "Pin Codec",
    "pinCodec",
    "pinCodecs",
    "valid token budget",
    "invalid token count",
    "VALID TOKEN BUDGET",
    "INVALID TOKEN COUNT",
    "capital key",
    "network phone",
    "src/recovery/code.ts",
  ]) {
    assert.equal(sensitiveReason(allowed), "", allowed);
  }
  assert.equal(sensitiveReason("valid\u3164token\u3164budget"), "");
  assert.equal(noteFor(baseRoom, makeView("valid\u3164token\u3164budget")), undefined);
  const techText = "pin codec · valid token budget · invalid token count";
  assert.ok(noteFor(baseRoom, makeView(techText))?.text.includes(techText));
  for (const [sample, expected] of [
    ["pin code", sensitiveReasons.code],
    ["pinCode", sensitiveReasons.code],
    ["pin_code", sensitiveReasons.code],
    ["pin-code", sensitiveReasons.code],
    ["pin\u3164code", sensitiveReasons.code],
    ["myPinCode", sensitiveReasons.code],
    ["pinCodeString", sensitiveReasons.code],
    ["PIN_CODE", sensitiveReasons.code],
    ["bankPin", sensitiveReasons.code],
    ["bank pin", sensitiveReasons.code],
    ["bank\u115FPin", sensitiveReasons.code],
    ["myBankPin", sensitiveReasons.code],
    ["BANK_PIN", sensitiveReasons.code],
    ["idToken", sensitiveReasons.credential],
    ["id token", sensitiveReasons.credential],
    ["id_token", sensitiveReasons.credential],
    ["id-token", sensitiveReasons.credential],
    ["id\u3164Token", sensitiveReasons.credential],
    ["userIdToken", sensitiveReasons.credential],
    ["idTokens", sensitiveReasons.credential],
    ["ID_TOKEN", sensitiveReasons.credential],
    ["valid\u3164id\u3164token", sensitiveReasons.credential],
    ["银行卡", sensitiveReasons.contact],
    ["银行卡号", sensitiveReasons.contact],
    ["j/w/t/T/o/k/e/n", sensitiveReasons.credential],
    ["j|w|t|T|o|k|e|n", sensitiveReasons.credential],
    ["j / w / t / T / o / k / e / n", sensitiveReasons.credential],
    ["j | w | t | T | o | k | e | n", sensitiveReasons.credential],
    ["J/W/T/T/O/K/E/N", sensitiveReasons.credential],
    ["j/w/t/T/o/k/e/n/s", sensitiveReasons.credential],
    ["j/w/t/T/o/k/e/ns", sensitiveReasons.credential],
    ["ｊ／ｗ／ｔ／Ｔ／ｏ／ｋ／ｅ／ｎ", sensitiveReasons.credential],
    ["j/w|t/T|o/k|e/n", sensitiveReasons.credential],
    ["j/\u0301w/t/T/o/k/e/n", sensitiveReasons.credential],
    ["请检查j/w/t/T/o/k/e/n字段", sensitiveReasons.credential],
    ["i/d/T/o/k/e/n", sensitiveReasons.credential],
    ["i|d|T|o|k|e|n", sensitiveReasons.credential],
    ["i/d/t/o/k/e/n", sensitiveReasons.credential],
    ["s/m/s/O/t/p", sensitiveReasons.code],
    ["s|m|s|O|t|p", sensitiveReasons.code],
    ["\u017f/m/s/O/t/p", sensitiveReasons.code],
    ["\u017fmsOtp", sensitiveReasons.code],
    ["w/o/r/k/P/h/o/n/e", sensitiveReasons.contact],
    ["w|o|r/k|P/h|o/n|e", sensitiveReasons.contact],
    ["w|o|r|k|P|h|o|n|e", sensitiveReasons.contact],
    ["b/a/n/k/P/i/n", sensitiveReasons.code],
    ["b|a|n|k|P|i|n", sensitiveReasons.code],
    ["p/i/n/C/o/d/e", sensitiveReasons.code],
    ["p|i|n|C|o|d|e", sensitiveReasons.code],
    ["ｐ｜ｉ｜ｎ｜Ｃ｜ｏ｜ｄ｜ｅ", sensitiveReasons.code],
    ["| p|i|n|C|o|d|e |", sensitiveReasons.code],
    ["bank/pin 和 b/a/n/k/P/i/n", sensitiveReasons.code],
    ["sms/otp", sensitiveReasons.code],
  ]) {
    assert.equal(sensitiveReason(sample), expected, sample);
    assert.equal(noteFor(baseRoom, makeView(sample)), undefined, sample);
  }
  for (const allowed of [
    "src/recovery/code.ts",
    "docs/api/key.md",
    "docs/jwt/token",
    "auth/token",
    "jwt/token",
    "id/token",
    "work/phone",
    "bank/pin",
    "pin/code",
    "pin/codes",
    "pin/codec",
    "| recovery | code |",
    "| jwt | token |",
    "| id | token | 说明 |",
    "jwt | token 说明",
    "bank | pin 流程",
    "pin | code 枚举",
    "work | phone 字段说明",
  ]) {
    assert.equal(sensitiveReason(allowed), "", allowed);
    assert.ok(noteFor(baseRoom, makeView(allowed))?.text.includes(allowed), allowed);
  }
});

test("archived rooms cannot be renamed and rename/section enforce Unicode validation with correlated requestId receipts", async (t) => {
  const f = fixture(t, { signedIn: false });
  const { c, events } = f;
  const roomId = c.selected;
  const archivedId = uuid();
  c.store.save({ ...f.room(), id: archivedId, revision: "", archived: true, title: "归档原标题" });
  const badArchivedReq = uuid();
  await c.receive({ op: "rename", id: archivedId, title: "新名称", requestId: badArchivedReq });
  const archivedIssue = events.findLast(([n]) => n === "issue")?.[1];
  assert.equal(archivedIssue?.op, "rename");
  assert.equal(archivedIssue?.requestId, badArchivedReq);
  assert.match(archivedIssue?.text ?? "", /已归档/u);
  assert.equal(c.store.room(archivedId).title, "归档原标题");

  const invalidSamples = [
    "   ",
    "\u3164",
    "a\u3164b",
    "a\u115Fb",
    "a\u1160b",
    "a\uFFA0b",
    "\u200B",
    "\u034F",
    "\u180E",
    "\u2060",
    "\uFEFF",
    "\u00AD",
    "\u200Ea",
    "a\u200F",
    "\u202Aa",
    "\u202Ea",
    "\u2066a",
    "\u2069a",
    "\u061Ca",
    "a\u2028b",
    "a\u2029b",
    "a\nb",
    "a\rb",
    "a\tb",
    "a\0b",
    "a\u0007b",
    "a\u0085b",
    "\u200D",
    "a\u200D",
    "a\u200D\u200Db",
    "\uFE0F",
    "a\uFE0F",
    "❤️\uFE0F",
    "\u0301",
  ];
  for (const bad of [...invalidSamples, "", "\u{1F30A}".repeat(50) + "字"]) {
    const requestId = uuid();
    await c.receive({ op: "rename", id: roomId, title: bad, requestId });
    const issue = events.findLast(([n]) => n === "issue")?.[1];
    assert.equal(issue?.op, "rename", bad);
    assert.equal(issue?.requestId, requestId, bad);
    assert.equal(c.store.room(roomId).title, undefined, bad);
  }
  const okRenameReq = uuid();
  const okTitle = "\u{1F30A}".repeat(50);
  await c.receive({ op: "rename", id: roomId, title: okTitle, requestId: okRenameReq });
  assert.deepEqual(events.findLast(([n]) => n === "saved")?.[1], {
    op: "rename",
    id: roomId,
    requestId: okRenameReq,
  });
  assert.equal(c.store.room(roomId).title, okTitle);
  for (const goodTitle of ["한글 제목", "发布 👩🏽‍💻", "设计 ❤️", "می\u200Cخواهم"]) {
    const req = uuid();
    await c.receive({ op: "rename", id: roomId, title: goodTitle, requestId: req });
    assert.equal(c.store.room(roomId).title, goodTitle, goodTitle);
  }

  const contactId = "person:" + primary.id;
  for (const bad of [...invalidSamples, "\u{1F30A}".repeat(12) + "字", "置顶"]) {
    const requestId = uuid();
    await c.receive({ op: "contact", contact: contactId, key: "section", value: bad, requestId });
    const issue = events.findLast(([n]) => n === "issue")?.[1];
    assert.equal(issue?.op, "contact", bad);
    assert.equal(issue?.requestId, requestId, bad);
  }
  for (const goodSection of ["\u{1F30A}".repeat(12), "한글", ""]) {
    const requestId = uuid();
    await c.receive({
      op: "contact",
      contact: contactId,
      key: "section",
      value: goodSection,
      requestId,
    });
    assert.deepEqual(events.findLast(([n]) => n === "saved")?.[1], {
      op: "contact",
      id: contactId,
      requestId,
    });
  }
});

test("multi-connection same-model API card preview distinguishes sanitized source/target, warns on deleted profile and binds origin", async (t) => {
  const profA = {
    id: uuid(),
    name: "华东网关",
    base: "https://user:pass@east.example:8443/v1?api_key=sk-eastsecret",
    model: "demo",
    protocol: "chat",
    levels: [],
  };
  const profB = {
    id: uuid(),
    name: "华北网关",
    base: "https://north.example/v1?token=sk-northsecret",
    model: "demo",
    protocol: "chat",
    levels: [],
  };
  const f = fixture(t);
  f.c.profiles = [profA, profB];
  const routeA = { member: "api", model: profA.id + "/demo" };
  const routeB = { member: "api", model: profB.id + "/demo" };
  const card = f.add(routeA, "说明\n```a2ui\n{}\n```");
  const room = f.room();
  room.entries[0].packets[0].replyCard = 1;
  f.c.store.save(room);
  const d = {
    text: "回复同名多连接卡片",
    replyToCard: card.messageId,
    draftRevision: uuid(),
    route: routeB,
  };
  await handle(f.c, f.input({ op: "draft", ...d }));
  await plan(f, { ...d, preview: false });
  const preview = f.events.findLast(([n]) => n === "preview")?.[1];
  assert.equal(preview.origin, f.c.selected);
  assert.equal(preview.id, f.c.selected);
  assert.ok(preview.explain.includes("api / demo"), preview.explain);
  assert.ok(preview.explain.includes("华东网关"), preview.explain);
  assert.ok(preview.explain.includes("east.example:8443"), preview.explain);
  assert.equal(preview.cards[0].service, "华北网关");
  assert.equal(preview.cards[0].model, "demo");
  assert.equal(preview.cards[0].endpoint, "north.example");
  for (const secret of [
    profA.id,
    profB.id,
    "user:pass",
    "/v1",
    "sk-eastsecret",
    "sk-northsecret",
  ]) {
    assert.ok(!preview.explain.includes(secret), secret);
    assert.ok(!preview.cards[0].endpoint.includes(secret), secret);
  }
  // Deleted historical source connection warns explicitly without leaking UUID.
  f.c.batch = null;
  f.c.profiles = [profB];
  await plan(f, { ...d, preview: false });
  const deletedPreview = f.events.findLast(([n]) => n === "preview")?.[1];
  assert.ok(deletedPreview.explain.includes("原连接已删除，无法核实"), deletedPreview.explain);
  assert.ok(!deletedPreview.explain.includes(profA.id));
  // Blank session preview keeps empty origin and id.
  f.c.batch = null;
  f.c.selected = "";
  await handle(f.c, {
    op: "begin",
    id: "",
    assistant: primary.id,
    project: project.id,
    mode: "direct",
    route: routeB,
    text: "空白会话预览",
    nonce: uuid(),
    preview: true,
  });
  const blankPreview = f.events.findLast(([n]) => n === "preview")?.[1];
  assert.equal(blankPreview.origin, "");
  assert.equal(blankPreview.id, "");
});

test("DesktopStore rejects symlink, dangling symlink, non-regular and hard-linked store/sidecar paths and tightens sine-native to 0700 without chmodding parent", (t) => {
  const root = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sine-store-")),
  );
  t.after(() => {
    NodeFS.rmSync(root, { recursive: true, force: true });
  });
  const externalDir = NodePath.join(root, "external");
  const externalFile = NodePath.join(externalDir, "target.sqlite");
  NodeFS.mkdirSync(externalDir, { mode: 0o755 });
  NodeFS.chmodSync(externalDir, 0o755);
  NodeFS.writeFileSync(externalFile, "dummy", { mode: 0o644 });
  NodeFS.chmodSync(externalFile, 0o644);
  const missingTarget = NodePath.join(root, "does-not-exist");

  // Symlink home is rejected before creating sine-native or chmodding external dir.
  const linkedHome = NodePath.join(root, "linked-home");
  NodeFS.symlinkSync(externalDir, linkedHome);
  assert.throws(() => new DesktopStore(linkedHome, "local", () => new Map()), /对话目录已更改/u);
  assert.equal(NodeFS.existsSync(NodePath.join(externalDir, "sine-native")), false);
  assert.equal(NodeFS.lstatSync(externalDir).mode & 0o777, 0o755);

  // Live symlink and dangling symlink sine-native directories are rejected without following or chmodding.
  for (const [label, target] of [
    ["live-dir-link", externalDir],
    ["dangling-dir-link", missingTarget],
  ]) {
    const home = NodePath.join(root, label);
    NodeFS.mkdirSync(home, { mode: 0o755 });
    NodeFS.chmodSync(home, 0o755);
    NodeFS.symlinkSync(target, NodePath.join(home, "sine-native"));
    assert.throws(() => new DesktopStore(home, "local", () => new Map()), /对话目录已更改/u, label);
    assert.equal(NodeFS.lstatSync(home).mode & 0o777, 0o755, label);
    assert.equal(NodeFS.lstatSync(externalDir).mode & 0o777, 0o755, label);
  }

  // Regular file in place of sine-native directory is rejected.
  const fileFolderHome = NodePath.join(root, "file-folder");
  NodeFS.mkdirSync(fileFolderHome, { mode: 0o755 });
  NodeFS.writeFileSync(NodePath.join(fileFolderHome, "sine-native"), "not-a-dir");
  assert.throws(
    () => new DesktopStore(fileFolderHome, "local", () => new Map()),
    /对话目录已更改/u,
  );

  // Database and SQLite sidecars reject live symlink, dangling symlink, directory and hard link.
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    const fileName = "conversations.sqlite" + suffix;
    for (const kind of ["live-link", "dangling-link", "dir", "hard-link"]) {
      const home = NodePath.join(root, `bad-${suffix || "main"}-${kind}`);
      const folder = NodePath.join(home, "sine-native");
      NodeFS.mkdirSync(folder, { recursive: true, mode: 0o700 });
      NodeFS.chmodSync(folder, 0o700);
      const targetPath = NodePath.join(folder, fileName);
      let extraHardLink = "";
      if (kind === "live-link") {
        NodeFS.symlinkSync(externalFile, targetPath);
      } else if (kind === "dangling-link") {
        NodeFS.symlinkSync(missingTarget, targetPath);
      } else if (kind === "dir") {
        NodeFS.mkdirSync(targetPath);
      } else {
        extraHardLink = NodePath.join(folder, "extra-link-" + fileName);
        NodeFS.writeFileSync(targetPath, "dummy");
        NodeFS.linkSync(targetPath, extraHardLink);
      }
      assert.throws(
        () => new DesktopStore(home, "local", () => new Map()),
        /对话目录已更改/u,
        `${fileName}:${kind}`,
      );
      assert.equal(NodeFS.readFileSync(externalFile, "utf8"), "dummy");
      if (extraHardLink) NodeFS.unlinkSync(extraHardLink);
    }
  }

  // Existing sine-native at 0755 is tightened to 0700 while parent home remains 0755 and DB works.
  const okHome = NodePath.join(root, "ok-home");
  const okFolder = NodePath.join(okHome, "sine-native");
  NodeFS.mkdirSync(okFolder, { recursive: true, mode: 0o755 });
  NodeFS.chmodSync(okHome, 0o755);
  NodeFS.chmodSync(okFolder, 0o755);
  const store = new DesktopStore(okHome, "local", () => new Map());
  try {
    assert.equal(NodeFS.lstatSync(okHome).mode & 0o777, 0o755);
    assert.equal(NodeFS.lstatSync(okFolder).mode & 0o777, 0o700);
    assert.equal(
      NodeFS.lstatSync(NodePath.join(okFolder, "conversations.sqlite")).mode & 0o777,
      0o600,
    );
    store.set("probe", { ok: true });
    assert.deepEqual(store.get("probe"), { ok: true });
  } finally {
    store.close();
  }
  const reopened = new DesktopStore(okHome, "local", () => new Map());
  try {
    assert.deepEqual(reopened.get("probe"), { ok: true });
  } finally {
    reopened.close();
  }
});

test("titleOf keeps explicit room.title up to 100 UTF-16 units in snapshot and rooms[].title, caps derived titles at 64, and never backfills private goals", async (t) => {
  const { titleOf } = await import("./macos/native/timeline.mjs");
  const { sendPacket } = await import("./macos/native/proposal.mjs");
  const f = fixture(t, { signedIn: false });
  const { c, events } = f;
  const roomId = c.selected;
  const longGoal = "字".repeat(100);
  c.store.save({ ...f.room(), goal: longGoal });
  assert.equal(titleOf(f.room()).length, 64);
  assert.equal(titleOf(f.room(), 100).length, 64);
  const autoState = published(f);
  assert.equal(autoState.title.length, 64);
  assert.equal(autoState.rooms.find((r) => r.id === roomId).title.length, 64);
  assert.equal(titleOf({ title: "", goal: "\u{1F30A}".repeat(40) }).length, 64);
  assert.equal(titleOf({ title: "", goal: "\u{1F30A}".repeat(40) }, 100).length, 64);
  assert.equal(titleOf({ title: "字".repeat(63) + "\u{1F30A}", goal: "goal" }), "字".repeat(63));
  assert.equal(
    titleOf({ title: "字".repeat(63) + "\u{1F30A}", goal: "goal" }, 100),
    "字".repeat(63) + "\u{1F30A}",
  );
  assert.equal(titleOf({ title: "\u{1F30A}".repeat(55), goal: "goal" }), "\u{1F30A}".repeat(32));
  assert.equal(
    titleOf({ title: "\u{1F30A}".repeat(55), goal: "goal" }, 100),
    "\u{1F30A}".repeat(50),
  );
  assert.equal(
    titleOf({ title: "\u{1F30A}".repeat(55), goal: "goal" }, 120),
    "\u{1F30A}".repeat(50),
  );
  assert.equal(
    titleOf({ title: "字".repeat(99) + "\u{1F30A}", goal: "goal" }, 100),
    "字".repeat(99),
  );
  assert.equal(titleOf({ title: "\nsecond", goal: "私密目标" }), "");
  assert.equal(titleOf({ title: "\nsecond", goal: "私密目标" }, 100), "");
  assert.equal(titleOf({ title: "   ", goal: "私密目标" }), "   ");
  assert.equal(titleOf({ title: "   ", goal: "私密目标" }, 100), "   ");

  const longEmojiTitle = "\u{1F30A}".repeat(50);
  const req1 = uuid();
  await c.receive({ op: "rename", id: roomId, title: longEmojiTitle, requestId: req1 });
  assert.deepEqual(events.findLast(([n]) => n === "saved")?.[1], {
    op: "rename",
    id: roomId,
    requestId: req1,
  });
  assert.equal(titleOf(f.room()), "\u{1F30A}".repeat(32));
  assert.equal(titleOf(f.room(), 100), longEmojiTitle);
  const longState = published(f);
  assert.equal(longState.title, longEmojiTitle);
  assert.equal(longState.rooms.find((r) => r.id === roomId).title, longEmojiTitle);

  const editedTitle = "新" + "字".repeat(99);
  const req2 = uuid();
  await c.receive({ op: "rename", id: roomId, title: editedTitle, requestId: req2 });
  assert.deepEqual(events.findLast(([n]) => n === "saved")?.[1], {
    op: "rename",
    id: roomId,
    requestId: req2,
  });
  assert.equal(titleOf(f.room()), editedTitle.slice(0, 64));
  assert.equal(titleOf(f.room(), 100), editedTitle);
  const editedState = published(f);
  assert.equal(editedState.title, editedTitle);
  assert.equal(editedState.rooms.find((r) => r.id === roomId).title, editedTitle);

  const badReq = uuid();
  await c.receive({ op: "rename", id: roomId, title: editedTitle + "超", requestId: badReq });
  assert.equal(events.findLast(([n]) => n === "issue")?.[1].requestId, badReq);
  assert.equal(c.store.room(roomId).title, editedTitle);

  // Private rooms keep masked labels in oldDrafts and launched thread titles.
  c.store.save({ ...f.room(), private: true, goal: "private-goal-fixture" });
  const draftId = uuid();
  c.store.set("oldDraft:" + draftId, {
    id: draftId,
    room: roomId,
    prompt: "private-draft",
    attachment: false,
  });
  const privState = published(f);
  assert.equal(privState.oldDrafts.find((d) => d.id === draftId)?.title, "私密话题");
  let launchTitle = "";
  c.rpc.request = async (op, body) => {
    assert.equal(op, "orchestration.launchThread");
    launchTitle = body.title;
    return {
      threadId: body.threadId,
      projection: {
        thread: {
          id: body.threadId,
          projectId: project.id,
          providerInstanceId: "codex",
          modelSelection: body.modelSelection,
          worktreePath: null,
        },
      },
    };
  };
  await sendPacket(
    c,
    { room: f.room() },
    {
      packet: { commandId: uuid(), messageId: uuid(), threadId: uuid(), to: "codex" },
      text: "body",
      person: { name: "agent" },
      model: { wire: { instanceId: "codex", model: "demo" } },
    },
  );
  assert.equal(launchTitle, "私密话题");
});

test("sanitizeEndpointHost filters secret-like prefixes across nested subdomains without blocking normal hosts", async (t) => {
  const { sanitizeEndpointHost } = await import("./macos/native/proposal.mjs");
  for (const blocked of [
    "api.sk-abcde.example",
    "https://api.sk-abcde.example:8443/v1",
    "https://a.b.SK-ABCDE.example",
    "https://sk-a.example",
    "https://proxy-sk-abcde.example",
    "https://api.foo_sk-abcde.example",
    "https://api.rk-12345.example",
    "https://api.ghp_abcde.example",
    "https://api.github_pat_abcde.example",
    "https://api.AIzaSy12345.example",
    "https://api.AKIAIOSFODNN7.example",
    "https://api.xoxb-12345.example",
  ]) {
    assert.equal(sanitizeEndpointHost(blocked), "", blocked);
  }
  for (const [raw, expected] of [
    ["https://east.example:8443/v1?api_key=sk-secret", "east.example:8443"],
    ["https://task-runner.example", "task-runner.example"],
    ["https://desk-api.example", "desk-api.example"],
    ["https://network-proxy.example", "network-proxy.example"],
    ["https://[::1]:8080/v1", "[::1]:8080"],
  ]) {
    assert.equal(sanitizeEndpointHost(raw), expected, raw);
  }

  const secretProf = {
    id: uuid(),
    name: "嵌套子域网关",
    base: "https://api.sk-abcde.example/v1",
    model: "demo",
    protocol: "chat",
    levels: [],
  };
  const f = fixture(t);
  f.c.profiles = [secretProf];
  await plan(f, {
    route: { member: "api", model: secretProf.id + "/demo" },
    text: "预览端点脱敏",
    preview: true,
  });
  const preview = f.events.findLast(([n]) => n === "preview")?.[1];
  assert.equal(preview?.cards[0].endpoint, "");
});

test("archived rooms reject pinned/private/excluded flags, manual archive guards active editing/batch/preparing/unsavedDrafts, and export blocks unverified non-API rounds while clearing entry.id and messageId refs", async (t) => {
  // Archived rooms reject conventional flags while keeping restore.
  {
    const f = fixture(t, { signedIn: false });
    const { c } = f;
    const roomId = c.selected;
    const archived = c.store.save({ ...f.room(), archived: true });
    for (const key of ["pinned", "private", "excluded"]) {
      for (const value of [true, false]) {
        await assert.rejects(handle(c, { op: "flag", id: roomId, key, value }), /已归档/u);
      }
    }
    assert.equal(c.store.room(roomId).revision, archived.revision);
    assert.equal(c.store.room(roomId).archived, true);
    await handle(c, { op: "restore", id: roomId });
    assert.equal(c.store.room(roomId).archived, false);
    await handle(c, { op: "flag", id: roomId, key: "pinned", value: true });
    assert.equal(c.store.room(roomId).pinned, true);
  }

  // Manual archive protects the targeted room without blocking unrelated or idle rooms.
  {
    const f = fixture(t, { signedIn: false });
    const { c } = f;
    const targetId = c.selected;
    const otherId = uuid();
    c.store.save({ ...f.room(), id: otherId, revision: "" });
    await handle(
      c,
      f.input({ op: "draft", id: targetId, text: "已持久化草稿", draftRevision: uuid() }),
    );

    const blockers = [
      [
        "editing",
        () => {
          c.editing = targetId;
        },
        () => {
          c.editing = null;
        },
      ],
      [
        "unsavedDrafts",
        () => {
          c.unsavedDrafts.add(targetId);
        },
        () => {
          c.unsavedDrafts.delete(targetId);
        },
      ],
      [
        "preparing",
        () => {
          c.preparing = { nonce: uuid(), id: targetId, abandoned: false };
        },
        () => {
          c.preparing = false;
        },
      ],
      [
        "batch",
        () => {
          c.batch = { origin: targetId, room: f.room(), nonce: uuid(), token: uuid() };
        },
        () => {
          c.batch = null;
        },
      ],
    ];
    for (const [label, enter, leave] of blockers) {
      enter();
      try {
        await assert.rejects(
          handle(c, { op: "flag", id: targetId, key: "archived", value: true }),
          /编辑|待确认/u,
          label,
        );
        assert.equal(c.store.room(targetId).archived, false, label);
      } finally {
        leave();
      }
    }

    // Unrelated room can still be archived while targetId is guarded.
    c.editing = targetId;
    c.batch = { origin: targetId, room: f.room(), nonce: uuid(), token: uuid() };
    await handle(c, { op: "flag", id: otherId, key: "archived", value: true });
    assert.equal(c.store.room(otherId).archived, true);
    c.editing = null;
    c.batch = null;

    // Idle room with only a persisted draft can still be archived manually.
    await handle(c, { op: "flag", id: targetId, key: "archived", value: true });
    assert.equal(c.store.room(targetId).archived, true);
  }

  // Export uniformly intercepts unverified non-API rounds and cleans both entry.id and messageId refs.
  {
    const f = fixture(t);
    const { c } = f;
    const unverified = f.add(route, "无投影回复", "unverified-entry-question");
    c.projected.delete(unverified.threadId);
    const exportReq = { op: "export", id: c.selected, kind: "room" };
    // With receipt present, unverified non-API round cannot be dismissed or exported.
    await assert.rejects(handle(c, exportReq), /结果未知的消息未处理/u);

    // Without receipt, export stays blocked until resolved; then entry.id and messageId refs are omitted.
    const r = f.room();
    const entry1 = r.entries[0];
    delete entry1.packets[0].receipt;
    c.store.save(r);
    const refByEntry = f.add(route, "引用了条目ID", "ref-entry-question");
    const chained = f.add(route, "链式引用条目", "chained-ref-question");
    const refByMsg = f.add(route, "引用了消息ID", "ref-msg-question");
    const kept = f.add(route, "确认保留", "kept-question");
    const updated = f.room();
    updated.entries[1].packets[0].references = [{ kind: "prompt", anchor: entry1.id }];
    updated.entries[2].packets[0].references = [{ kind: "reply", anchor: refByEntry.messageId }];
    updated.entries[3].packets[0].references = [{ kind: "reply", anchor: unverified.messageId }];
    c.store.save(updated);

    await assert.rejects(handle(c, exportReq), /结果未知的消息未处理/u);
    const row = c.view(f.room()).rows.find((x) => x.id === unverified.messageId);
    assert.equal(row.state, "unverified");
    assert.ok(row.issueToken);
    await handle(c, {
      op: "resolve",
      id: c.selected,
      message: unverified.messageId,
      token: row.issueToken,
    });
    await handle(c, exportReq);
    const exported = f.events.findLast(([n]) => n === "export")?.[1];
    assert.equal(exported.omitted, 4);
    assert.equal(JSON.parse(exported.text).omittedUnknownRounds, 4);
    for (const omittedId of [
      entry1.id,
      unverified.messageId,
      refByEntry.messageId,
      chained.messageId,
      refByMsg.messageId,
    ]) {
      assert.ok(!exported.text.includes(omittedId), omittedId);
    }
    assert.ok(exported.text.includes(kept.messageId));
    assert.equal(importRoom(exported.text, "local", [], true).room.entries.length, 1);
  }
});

test("newTopic group names reuse validateLabelText Unicode rules (max 60) while keeping source/assistant empty-name defaults", async (t) => {
  const { validateLabelText: contactsValidate } = await import("./macos/native/contacts.mjs");
  const { validateLabelText: actionsValidate } = await import("./macos/native/actions.mjs");
  assert.equal(actionsValidate, contactsValidate);
  const f = fixture(t);
  const { c } = f;
  c.scratch = project.id;

  const invalidNames = [
    undefined,
    "",
    "   ",
    "\u3164",
    "a\u3164b",
    "a\u115Fb",
    "a\u1160b",
    "a\uFFA0b",
    "\u200B",
    "\u200Ea",
    "a\u202Eb",
    "a\u2028b",
    "a\nb",
    "a\u200C",
    "\u200Ca",
    "a\u200C b",
    "a\u200C\u200Cb",
    "a\u200D",
    "a\uFE0F",
    "❤️\uFE0F",
    "\u0301",
    "\ud800",
    "\u{1F30A}".repeat(30) + "字",
    "  " + "a".repeat(59),
    "小\u200D弦",
    "小\u200C弦",
    "a\u200Db",
    "a\u200Cb",
    "小\u0301\u200D弦",
    "a\u0301\u200Db",
    "한\u200D글",
    "می\u200Dخواهم",
    "👨\u200C👩",
    "۱\u200C۲",
    "👩🏽‍💻 小\u200D弦",
  ];
  for (const name of invalidNames) {
    await assert.rejects(
      handle(c, {
        op: "newTopic",
        origin: c.selected,
        id: uuid(),
        name,
        members: ["codex", "antigravity"],
      }),
      undefined,
      String(name),
    );
  }

  let groupRoomId = "";
  for (const goodName of [
    "\u{1F30A}".repeat(30),
    "한글 그룹",
    "发布 👩🏽‍💻",
    "设计 ❤️",
    "می\u200Cخواهم",
    "👨‍⚖️",
    "بِ\u200Cخوبی",
    "café",
    "a\u0301b",
    "1️⃣",
  ]) {
    const id = uuid();
    await handle(c, {
      op: "newTopic",
      origin: c.selected,
      id,
      name: goodName,
      members: ["codex", "antigravity"],
    });
    assert.equal(c.store.room(id)?.groupName, goodName, goodName);
    groupRoomId = id;
  }

  // Empty/omitted name remains allowed for existing group topic and direct assistant topic.
  const groupRoom = c.store.room(groupRoomId);
  const existingGroupTopicId = uuid();
  await handle(c, {
    op: "newTopic",
    origin: c.selected,
    id: existingGroupTopicId,
    source: groupRoomId,
    contact: "group:" + groupRoom.groupId,
    name: "",
  });
  assert.equal(c.store.room(existingGroupTopicId)?.groupId, groupRoom.groupId);

  const directTopicId = uuid();
  await handle(c, {
    op: "newTopic",
    origin: c.selected,
    id: directTopicId,
    assistant: primary.id,
    route,
  });
  assert.equal(c.store.room(directTopicId)?.direct, true);
});

test("archive blocks camelCase sensitive fields and simple privacy words separated char-by-char by · / |", async (t) => {
  const { noteFor, sensitiveReason, sensitiveReasons } = await import("./macos/native/archive.mjs");
  const f = fixture(t, { signedIn: false });
  const baseRoom = f.room();
  const makeView = (body) => ({
    time: 2,
    rows: [
      { id: "u1", role: "user", body: "核对归档", time: 1 },
      { id: "a1", role: "assistant", name: "小弦", state: "completed", body, time: 2 },
    ],
  });
  for (const [sample, expected] of [
    ["userJwtToken", sensitiveReasons.credential],
    ["appOauthToken", sensitiveReasons.credential],
    ["loginTokenValue", sensitiveReasons.credential],
    ["userBankPin", sensitiveReasons.code],
    ["userPinCode", sensitiveReasons.code],
    ["smsOtpValue", sensitiveReasons.code],
    ["myWorkPhone", sensitiveReasons.contact],
    ["p·i·n", sensitiveReasons.code],
    ["p/i/n", sensitiveReasons.code],
    ["p|i|n", sensitiveReasons.code],
    ["o·t·p", sensitiveReasons.code],
    ["o/t/p", sensitiveReasons.code],
    ["o|t|p", sensitiveReasons.code],
    ["2·f·a", sensitiveReasons.code],
    ["2/f/a", sensitiveReasons.code],
    ["2|f|a", sensitiveReasons.code],
    ["c·v·v", sensitiveReasons.code],
    ["c/v/v", sensitiveReasons.code],
    ["c|v|v", sensitiveReasons.code],
    ["p·a·s·s·w·o·r·d", sensitiveReasons.credential],
    ["p/a/s/s/w/o/r/d", sensitiveReasons.credential],
    ["p|a|s|s|w|o|r|d", sensitiveReasons.credential],
    ["密·码", sensitiveReasons.credential],
    ["密/码", sensitiveReasons.credential],
    ["密|码", sensitiveReasons.credential],
    ["我的密/码是", sensitiveReasons.credential],
    ["我的密|码是", sensitiveReasons.credential],
    ["p·i·n·C·o·d·e", sensitiveReasons.code],
    ["j·w·t·T·o·k·e·n", sensitiveReasons.credential],
    ["i·d·T·o·k·e·n", sensitiveReasons.credential],
    ["s·m·s·O·t·p", sensitiveReasons.code],
    ["b·a·n·k·P·i·n", sensitiveReasons.code],
    ["w·o·r·k·P·h·o·n·e", sensitiveReasons.contact],
  ]) {
    assert.equal(sensitiveReason(sample), expected, sample);
    assert.equal(noteFor(baseRoom, makeView(sample)), undefined, sample);
  }
  for (const allowed of ["pin codec", "src/recovery/code.ts", "jwt/token", "pin | code 枚举"]) {
    assert.equal(sensitiveReason(allowed), "", allowed);
    assert.ok(noteFor(baseRoom, makeView(allowed))?.text.includes(allowed), allowed);
  }
});
