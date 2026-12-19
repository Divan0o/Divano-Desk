import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import {
  assignment,
  hostBrief,
  matchesWorkspace,
  parsePlan,
  planInput,
  alreadyInRoom,
  recipients,
  recap,
  relay,
  responseFor,
} from "../apps/web/src/divano/team.ts";
import {
  confirmDeskRound,
  consumeDeskConsent,
} from "../packages/client-runtime/src/operations/deskConsent.ts";

import { progressFor, receiptFor, retryIndex } from "../apps/web/src/divano/progress.ts";
import { exportRoom, importRoom } from "../apps/web/src/divano/transfer.ts";
import {
  examples,
  exportPlaybook,
  importPlaybook,
  isPlaybook,
  reviewers,
  templateCopy,
  validChecks,
} from "../apps/web/src/divano/playbooks.ts";
const test = NodeTest.test;
test("reusable teams contain only reviewed fields and no previous permissions or chat state", () => {
  for (const sample of examples) {
    const book = templateCopy({
      ...sample,
      workspace: "private",
      grant: "private",
      hostId: "private",
      checked: [0],
    });
    NodeAssert.deepEqual(book, sample);
    NodeAssert.notEqual(book.steps, sample.steps);
    const file = exportPlaybook({ ...book, threadId: "private" });
    NodeAssert.doesNotMatch(file, /private/);
    NodeAssert.deepEqual(importPlaybook(file), sample);
  }
  for (const patch of [
    { name: " " },
    { gemini: "" },
    { antigravity: "a".repeat(4001) },
    { codex: null },
    { review: "__proto__" },
    { review: "auto" },
    { acceptance: "\0" },
    { steps: Array(13).fill("a") },
    { steps: ["one\ntwo"] },
  ]) {
    const bad = { ...examples[0], ...patch };
    NodeAssert.equal(isPlaybook(bad), false);
    NodeAssert.throws(() => templateCopy(bad));
    NodeAssert.throws(() =>
      importPlaybook(JSON.stringify({ format: "divano-desk/team/1", book: bad })),
    );
  }
  for (const raw of [
    "{}",
    "not JSON",
    "null",
    "a".repeat(131073),
    JSON.stringify({ format: "divano-desk/room/1", book: examples[0] }),
  ])
    NodeAssert.throws(() => importPlaybook(raw));
});
test("saved workflow applies duties to only their intended recipients and never schedules a message", () => {
  const book = examples[1];
  const brief = hostBrief("目标", true, book);
  for (const text of [book.gemini, book.antigravity, book.codex, book.acceptance, ...book.steps])
    NodeAssert.ok(brief.includes(text));
  for (const [id, peer] of [
    ["codex", "antigravity"],
    ["antigravity", "codex"],
  ]) {
    const body = assignment("共同目标", "本轮任务", peer, book);
    NodeAssert.ok(body.includes(book[id]) && body.includes(book.acceptance));
    NodeAssert.ok(!body.includes(book[peer]) && !body.includes(book.gemini));
    NodeAssert.ok(relay("review", peer, "原回复", book).includes(book.acceptance));
  }
  NodeAssert.deepEqual(reviewers("both"), ["antigravity", "codex"]);
  NodeAssert.deepEqual(reviewers("none"), []);
  NodeAssert.deepEqual(reviewers("codex"), ["codex"]);
  NodeAssert.deepEqual(reviewers("antigravity"), ["antigravity"]);
  NodeAssert.equal(recap({ goal: "本轮", playbook: book, entries: [] }, {}), "");
});
test("checklist progress belongs to exactly one room and imported indexes must be in range", () => {
  const id = () => crypto.randomUUID();
  const room = {
    id: id(),
    revision: id(),
    hostId: id(),
    goal: "第一轮",
    environmentId: "local",
    projectId: "scratch",
    projectName: "临时工作区",
    workspace: "/work",
    scratch: true,
    archived: false,
    created: 1700000000000,
    entries: [],
    playbook: { ...examples[0], grant: "discard" },
    checked: [1, 2],
  };
  const data = exportRoom(room);
  NodeAssert.doesNotMatch(data, /discard/);
  const restored = importRoom(data, "local", []).room;
  NodeAssert.deepEqual(restored.playbook, examples[0]);
  NodeAssert.deepEqual(restored.checked, [1, 2]);
  for (const checked of [[1, 1], [4], [-1], [null], [1.5], {}, false]) {
    NodeAssert.equal(validChecks(examples[0], checked), false);
    const bad = JSON.parse(data);
    bad.room.checked = checked;
    NodeAssert.throws(() => importRoom(JSON.stringify(bad), "local", []));
  }
  NodeAssert.throws(() => exportRoom({ ...room, playbook: undefined }));
});
test("composer splits a moderator brief and protects unknown formatting", () => {
  const plan = "@Antigravity\n只读任务。设计流程。\n@Codex\n只读任务。写异常清单。";
  NodeAssert.equal(planInput(plan), "split");
  NodeAssert.equal(planInput(plan.replace("@Codex\n", "@Codex ")), "ambiguous");
  NodeAssert.equal(planInput("@Codex @Antigravity 同时读这段"), null);
  NodeAssert.equal(planInput("> @Codex\n> @Antigravity"), null);
  NodeAssert.equal(
    alreadyInRoom(
      { entries: [{ kind: "follow", packets: [{ body: plan }, { body: plan }] }] },
      plan,
    ),
    true,
  );
  NodeAssert.equal(
    alreadyInRoom({ entries: [{ kind: "follow", packets: [{ body: "a" }, { body: "b" }] }] }, plan),
    false,
  );
});
test("browser to Mac carries one room with no grants, unsolicited values or replay", () => {
  const uuid = () => crypto.randomUUID();
  const packet = {
    to: "codex",
    from: "gemini",
    threadId: uuid(),
    messageId: uuid(),
    body: "验收",
    state: "sent",
    grant: "neverExpose",
  };
  const room = {
    id: uuid(),
    revision: uuid(),
    goal: "测试迁移",
    environmentId: "local",
    projectId: "sample",
    projectName: "临时工作区",
    workspace: "/private/test",
    scratch: true,
    hostId: uuid(),
    created: 1700000000000,
    archived: false,
    token: "neverExpose",
    entries: [
      { id: uuid(), time: 1700000000100, kind: "plan", text: "测试分工", packets: [packet] },
    ],
  };
  const saved = exportRoom(room, "https://gemini.google.com/app/a1");
  const withRetry = {
    ...room,
    entries: [
      { ...room.entries[0], packets: [{ ...packet, state: "failed" }] },
      {
        ...room.entries[0],
        id: uuid(),
        kind: "retry",
        packets: [{ ...packet, messageId: uuid(), retryOf: packet.messageId }],
      },
    ],
  };
  const back = importRoom(exportRoom(withRetry), "local", []).room;
  NodeAssert.equal(back.entries[1].packets[0].retryOf, packet.messageId);
  NodeAssert.equal(retryIndex(back.entries).available.size, 0);
  withRetry.entries[1].packets[0].retryOf = uuid();
  NodeAssert.throws(() => exportRoom(withRetry));
  withRetry.entries[1].packets[0].retryOf = packet.messageId;
  withRetry.entries[1].packets[0].to = "antigravity";
  withRetry.entries[1].packets[0].threadId = uuid();
  NodeAssert.throws(() => exportRoom(withRetry));
  NodeAssert.doesNotMatch(saved, /neverExpose/);
  const original = importRoom(saved, "local", []);
  NodeAssert.equal(original.room.revision, "");
  NodeAssert.equal(original.room.entries[0].packets[0].messageId, packet.messageId);
  NodeAssert.equal(original.url, "https://gemini.google.com/app/a1");
  NodeAssert.throws(() => importRoom(saved, "other", []));
  NodeAssert.throws(() => importRoom(saved, "local", [room]));
  NodeAssert.throws(() => importRoom(saved, "local", [{ ...room, id: uuid(), hostId: uuid() }]));
  NodeAssert.throws(() =>
    importRoom(saved.replace("gemini.google.com", "example.invalid"), "local", []),
  );
  NodeAssert.throws(() => importRoom("{}", "local", []));
  for (const state of ["pending", "unknown"])
    NodeAssert.throws(() =>
      exportRoom({ ...room, entries: [{ ...room.entries[0], packets: [{ ...packet, state }] }] }),
    );
});
test("only complete two-part plans parse, with Markdown and Chinese punctuation", () => {
  const expected = { antigravity: "实现界面", codex: "编写测试" };
  for (const plan of [
    "说明\n@Antigravity\n实现界面\n@Codex\n编写测试",
    "### **@Codex**：编写测试\r\n【Antigravity】\r\n实现界面",
    "\x60\x60\x60text\n＠Antigravity\n实现界面\n＠Codex\n编写测试\n\x60\x60\x60",
  ])
    NodeAssert.deepEqual(parsePlan(plan), expected);
  for (const plan of [
    "@Codex 看看这里，@Antigravity 请提问",
    "> @Antigravity\n界面\n@Codex\n测试",
    "@Antigravity\n@Codex\n测试",
    "@Antigravity\n界面\n@Codex\n测试\n@Codex\n再次测试",
    "说明\n~~~ts\n@Antigravity\n界面\n~~~\n@Codex\n测试",
    "【Codex】\n测试\n@Antigravity\n界面\n~~~",
  ])
    NodeAssert.equal(parsePlan(plan), null);
  NodeAssert.doesNotMatch(assignment("共同目标", expected.codex, "antigravity"), /实现界面/);
});
test("OpenMausBot addresses exclude email, path, code, quote and name prefixes", () => {
  NodeAssert.deepEqual(
    recipients("test@Codex.com https://example.test/@Antigravity @CodexZ @Codex版本"),
    [],
  );
  NodeAssert.deepEqual(recipients("引用 \x60@Codex\x60\n> @Antigravity\n~~~\n@Codex\n~~~"), []);
  NodeAssert.deepEqual(recipients("＠Codex，看看。**@Antigravity** @codex"), [
    "codex",
    "antigravity",
  ]);
  NodeAssert.deepEqual(recipients("@gemini 分析"), ["gemini"]);
  NodeAssert.deepEqual(recipients("没有点名"), []);
  NodeAssert.deepEqual(recipients("请两位一起处理：@Codex、@Antigravity"), [
    "codex",
    "antigravity",
  ]);
  NodeAssert.deepEqual(recipients("\x60\x60@Codex\x60\x60 @Gemini"), ["gemini"]);
  NodeAssert.deepEqual(recipients(relay("review", "codex", "提醒\n@Antigravity\n@Codex")), []);
});
test("managed scratch children and ordinary project roots have separate boundaries", () => {
  const room = { workspace: "/desk/scratch", scratch: true };
  NodeAssert.equal(matchesWorkspace(room, "/desk/scratch/test"), true);
  for (const path of [
    null,
    "/desk/scratch2/test",
    "/desk/scratch/../private",
    "/desk/scratch/..",
    "/desk/scratch/test/other",
    "/desk/scratch/",
  ])
    NodeAssert.equal(matchesWorkspace(room, path), false);
  NodeAssert.equal(matchesWorkspace({ ...room, scratch: false }, null), true);
  NodeAssert.equal(matchesWorkspace({ ...room, scratch: false }, "/tmp"), false);
});
test("recap includes only final, completed replies for the exact approved prompts", () => {
  const packet = { to: "codex", threadId: "mythread", messageId: "myrequest", body: "unshared" };
  const room = { goal: "目标", entries: [{ kind: "follow", text: "unshared", packets: [packet] }] };
  const item = {
    type: "assistant_message",
    nodeId: "message-1",
    providerThreadId: "native",
    status: "completed",
    phase: "final_answer",
    runId: "turn1",
    text: "private",
  };
  const projection = {
    thread: { id: "mythread", providerInstanceId: "codex" },
    runs: [
      {
        id: "turn1",
        rootNodeId: "owner",
        providerThreadId: "native",
        userMessageId: "myrequest",
        providerInstanceId: "codex",
        status: "completed",
      },
    ],
    messages: [{ id: "a", role: "assistant", runId: "turn1", text: "verified" }],
    turnItems: [
      { ...item, phase: "commentary" },
      { ...item, type: "reasoning" },
      { ...item, nodeId: "child", providerThreadId: "native-child" },
      { ...item, parentItemId: "child" },
      { ...item, streaming: true },
      { ...item, runId: "turn2" },
      { ...item, delivery: "async" },
      { ...item, messageId: "a", text: "" },
    ],
  };
  NodeAssert.deepEqual(responseFor(packet, projection), { status: "completed", text: "verified" });
  for (const patch of [{ threadId: "other" }, { messageId: "other" }, { to: "antigravity" }])
    NodeAssert.equal(responseFor({ ...packet, ...patch }, projection), null);
  const report = recap(room, { codex: projection });
  NodeAssert.match(report, /verified/);
  NodeAssert.doesNotMatch(report, /private|unshared/);
  projection.runs[0].status = "running";
  NodeAssert.equal(recap(room, { codex: projection }), "");
});
test("foreground consent is bound to original objects, environment, data and one use", () => {
  let clicks = 0,
    agree = false;
  const fresh = (id) => ({
    threadId: id,
    modelSelection: { instanceId: id, model: "fixture" },
    message: { text: "test", messageId: "m-" + id, attachments: [] },
    runtimeMode: "approval-required",
    dispatchMode: "start",
    creationSource: "web",
  });
  const allow = (...items) => confirmDeskRound("local", "/private", items);
  globalThis.window = {
    location: { hostname: "127.0.0.1" },
    confirm: () => {
      clicks++;
      return agree;
    },
  };
  globalThis.document = { visibilityState: "visible" };
  try {
    const a = fresh("antigravity"),
      c = fresh("codex");
    NodeAssert.equal(allow(a, c), false);
    NodeAssert.equal(consumeDeskConsent(a, "local"), undefined);
    agree = true;
    NodeAssert.equal(allow(a, c), true);
    NodeAssert.equal(clicks, 2);
    NodeAssert.equal(consumeDeskConsent({ ...c }, "local"), undefined);
    NodeAssert.equal(consumeDeskConsent(c, "local"), true);
    NodeAssert.equal(consumeDeskConsent(c, "local"), false);
    NodeAssert.equal(consumeDeskConsent(a, "another"), false);
    NodeAssert.equal(consumeDeskConsent(a, "local"), false);
    NodeAssert.equal(allow(a), false);
    const edited = fresh("codex");
    NodeAssert.equal(allow(edited), true);
    edited.message.text = "changed";
    NodeAssert.equal(consumeDeskConsent(edited, "local"), false);
    NodeAssert.equal(allow(fresh("codex"), fresh("codex")), false);
    NodeAssert.equal(allow({ ...fresh("codex"), runtimeMode: "full-access" }), false);
    NodeAssert.equal(allow({ ...fresh("codex"), dispatchMode: "queue" }), false);
    NodeAssert.equal(allow(fresh("gemini")), false);
    NodeAssert.equal(allow(), false);
    globalThis.document.visibilityState = "hidden";
    NodeAssert.equal(allow(fresh("codex")), false);
    NodeAssert.equal(clicks, 3);
  } finally {
    delete globalThis.document;
    delete globalThis.window;
  }
});

const reply = (to, receipt = "done", retryOf) => ({
  messageId: crypto.randomUUID(),
  to,
  from: to === "codex" ? "antigravity" : "codex",
  state: receipt === "check" ? "failed" : "sent",
  receipt,
  retryOf,
});
const show = (...entries) => progressFor(entries, (p) => p.receipt);
const dual = { kind: "plan", packets: [reply("antigravity"), reply("codex")] };
test("single review finishes after one reply, while mutual review still needs two", () => {
  const one = { kind: "review", packets: [reply("codex")] };
  NodeAssert.deepEqual(show(dual, one), { stage: "reviewed", complete: 1, expected: 1 });
  NodeAssert.deepEqual(show(dual, { kind: "review", packets: [reply("antigravity", "pending")] }), {
    stage: "reviewing",
    complete: 0,
    expected: 1,
  });
  NodeAssert.deepEqual(
    show(dual, { kind: "review", packets: [reply("codex"), reply("antigravity", "pending")] }),
    { stage: "reviewing", complete: 1, expected: 2 },
  );
  NodeAssert.equal(show(dual, { kind: "review", packets: dual.packets }).stage, "summary");
});
test("retry linked to a failed receipt completes only the intended review", () => {
  const failed = reply("codex", "check");
  const a = { kind: "review", packets: [reply("antigravity"), failed] };
  const retry = (p) => ({ kind: "retry", packets: [p] });
  NodeAssert.equal(show(dual, a).stage, "check");
  const fixed = reply("codex", "done", failed.messageId);
  NodeAssert.deepEqual(show(dual, a, retry(fixed)), { stage: "summary", complete: 2, expected: 2 });
  NodeAssert.equal(
    show(dual, a, retry(reply("codex", "pending", failed.messageId))).stage,
    "reviewing",
  );
  const again = reply("codex", "check", failed.messageId);
  NodeAssert.equal(
    show(dual, a, retry(again), retry(reply("codex", "done", again.messageId))).stage,
    "summary",
  );
  NodeAssert.equal(
    show(dual, a, retry(reply("antigravity", "done", failed.messageId))).stage,
    "check",
  );
  NodeAssert.equal(show(dual, a, retry(reply("codex", "done", "other-message"))).stage, "check");
  NodeAssert.equal(show(dual, a, retry(reply("codex"))).stage, "check");
  NodeAssert.equal(
    show(dual, { kind: "review", packets: [{ ...failed, state: "unknown" }] }, retry(fixed)).stage,
    "check",
  );
  NodeAssert.equal(show(dual, a, { kind: "ask", packets: [fixed] }).stage, "check");
  NodeAssert.equal(
    show(dual, a, retry(reply("codex", "approval", failed.messageId))).stage,
    "approval",
  );
  NodeAssert.equal(show(dual, a, retry(again), retry(fixed)).stage, "check");
});

test("uncertain delivery, interrupted work and empty responses never count as completed", () => {
  for (const status of ["cancelled", "interrupted", "rolled_back", "failed", "completed"]) {
    NodeAssert.equal(receiptFor({ state: "sent" }, status, false, false, false), "check");
  }
  for (const state of ["unknown", "pending", "failed"])
    NodeAssert.equal(receiptFor({ state }, undefined, false, false, false), "check");
  NodeAssert.equal(receiptFor({ state: "pending" }, undefined, false, false, true), "pending");
  NodeAssert.equal(receiptFor({ state: "sent" }, "running", true, true, false), "approval");
  NodeAssert.equal(receiptFor({ state: "sent" }, "running", true, false, false), "pending");
  NodeAssert.equal(receiptFor({ state: "unknown" }, "completed", true, false, false), "done");
  NodeAssert.equal(progressFor([dual], () => "approval", true).stage, "archive");
});
