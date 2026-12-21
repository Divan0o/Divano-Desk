import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import {
  assignment,
  hasUnknownRecipient,
  members,
  names,
  other,
  packetOf,
  conversationFor,
  targetId,
  workerName,
  matchesWorkspace,
  parsePlan,
  planInput,
  alreadyInRoom,
  recipients,
  recap,
  relay,
  responseFor,
} from "../packages/client-runtime/src/divano/team.ts";
import {
  confirmDeskRound,
  consumeDeskConsent,
  guardDeskThreads,
} from "../packages/client-runtime/src/operations/deskConsent.ts";

import {
  digestFor,
  outlineFor,
  tasksFromOutline,
} from "../packages/client-runtime/src/divano/chair.ts";
import {
  chatChoice,
  directProposal,
  primaryBot,
} from "../packages/client-runtime/src/divano/direct.ts";
import { computerStep } from "../packages/client-runtime/src/divano/computerStep.ts";
import { effortControl } from "../packages/client-runtime/src/divano/effort.ts";
import {
  operatorHints,
  roomActivity,
  summarizeActivity,
  packetMood,
} from "../packages/client-runtime/src/divano/presence.ts";
import {
  copyAssistants,
  faces,
  waves,
  lockedProfiles,
  look,
  primaryBotId,
} from "../packages/client-runtime/src/divano/profiles.ts";
import {
  draftTitle,
  emptyDraft,
  proposalFor,
  splitText,
} from "../packages/client-runtime/src/divano/compose.ts";
import {
  progressFor,
  receiptFor,
  retryIndex,
} from "../packages/client-runtime/src/divano/progress.ts";
import { roomRecords, teamRecords } from "../packages/client-runtime/src/divano/migration.ts";
import {
  exportRoom,
  importRoom,
  storedRoom,
} from "../packages/client-runtime/src/divano/transfer.ts";
import {
  examples,
  exportPlaybook,
  importPlaybook,
  isPlaybook,
  reviewers,
  templateCopy,
  validChecks,
  workerBrief,
} from "../packages/client-runtime/src/divano/playbooks.ts";
import {
  memoryOwner,
  memoryRoute,
  readMemory,
  writeMemory,
  previewMemory,
  attachMemory,
  rememberChoice,
  memoryKey,
} from "../packages/client-runtime/src/divano/memory.ts";
const test = NodeTest.test;
test("reusable teams contain only reviewed fields and no previous permissions or chat state", () => {
  for (const sample of examples) {
    const book = templateCopy({
      ...sample,
      workspace: "private",
      grant: "private",
      gemini: "private",
      hostId: "private",
      checked: [0],
    });
    NodeAssert.deepEqual(book, sample);
    NodeAssert.notEqual(book.steps, sample.steps);
    const file = exportPlaybook({ ...book, threadId: "private" });
    NodeAssert.equal(JSON.parse(file).format, "divano-desk/team/2");
    NodeAssert.doesNotMatch(file, /private|gemini|hostId/iu);
    NodeAssert.deepEqual(importPlaybook(file), sample);
  }
  for (const patch of [
    { name: " " },
    { antigravity: "", codex: "" },
    { antigravity: "Gemini" + "a".repeat(4001) },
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
    for (const version of ["1", "2"])
      NodeAssert.throws(() =>
        importPlaybook(
          JSON.stringify({
            format: "divano-desk/team/" + version,
            book: bad,
          }),
        ),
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
  NodeAssert.deepEqual(members, ["antigravity", "codex"]);
  NodeAssert.deepEqual(Object.keys(names).sort(), ["antigravity", "api", "codex", "me"]);
  NodeAssert.throws(() => other("unknown"));
  NodeAssert.throws(() => workerBrief(book, "__proto__"));
  NodeAssert.throws(() => assignment("目标", "工作", "unknown", book));
  NodeAssert.throws(() => relay("ask", "unknown", "测试", book));
  for (const [id, peer] of [
    ["codex", "antigravity"],
    ["antigravity", "codex"],
  ]) {
    const body = assignment("共同目标", "本轮任务", peer, book);
    NodeAssert.ok(body.includes(book[id]) && body.includes(book.acceptance));
    NodeAssert.ok(!body.includes(book[peer]));
    NodeAssert.doesNotMatch(body, /gemini|主持人/iu);
    NodeAssert.deepEqual(recipients(body), []);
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
test("composer splits an explicit two-part brief and protects unknown formatting", () => {
  const plan = "@Antigravity\n只读任务。设计流程。\n@Codex\n只读任务。写异常清单。";
  NodeAssert.equal(planInput(plan), "split");
  NodeAssert.equal(planInput(plan.replace("@Codex\n", "@Codex ")), "ambiguous");
  NodeAssert.equal(planInput("@Codex @Antigravity 同时读这段"), null);
  NodeAssert.equal(planInput("> @Codex\n> @Antigravity"), null);
  NodeAssert.equal(planInput("请一起：@Codex、@Antigravity"), null);
  for (const mixed of [
    "@Codex 检查，@Antigravity 设计",
    "1. @Codex 检查\n2. @Antigravity 设计",
    "@Codex@Other 一起",
    "@Antigravity\n编写\n@Codex\n测试\n@Codex 其他",
    "@Antigravity\n编写\n##@Unknown\n第三人\n@Codex\n测试",
  ])
    NodeAssert.equal(planInput(mixed), "ambiguous");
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
test("only the manually selected recipient gets the draft, never leftovers from another mode", () => {
  const text = "请只读核对。";
  for (const mode of [...members, "both"]) {
    const draft = {
      ...emptyDraft(mode),
      text,
      common: "旧目标",
      codex: "旧任务",
      antigravity: "旧任务",
    };
    const expected = mode === "both" ? members : [mode];
    const proposal = proposalFor(draft);
    NodeAssert.deepEqual(
      proposal.messages,
      expected.map((to) => ({ from: "me", to, body: text })),
    );
    const book = examples[1];
    for (const { to, body } of proposalFor(draft, book).messages) {
      NodeAssert.ok(
        body.includes(text) && body.includes(book[to]) && body.includes(book.acceptance),
      );
      NodeAssert.ok(!body.includes(book[other(to)]));
      NodeAssert.doesNotMatch(body, /旧目标|旧任务/);
    }
  }
  const sample = {
    ...emptyDraft("codex"),
    text: "@Codex 请核对 user@example.invalid 和 @scope/example。\n> @Antigravity\n~~~ts\n@Another\n~~~",
  };
  NodeAssert.equal(proposalFor(sample).messages.length, 1);
  for (const patch of [
    { mode: "other" },
    { mode: "both" },
    { mode: "antigravity" },
    { text: "@Antigravity 请检查" },
    { text: "【Antigravity】请检查" },
    { text: "@Codex @Other 请核对" },
    { text: " " },
    { text: "\0" },
    { text: "x".repeat(24001) },
  ])
    NodeAssert.throws(() => proposalFor({ ...sample, ...patch }));
  NodeAssert.throws(() => proposalFor({ ...sample, text: "x".repeat(24000) }, examples[1]));
  NodeAssert.equal(draftTitle({ ...sample, text: "x".repeat(24000) }).length, 4000);
});

test("split previews keep tasks private and malformed plans cannot become shared messages", () => {
  const raw = { ...emptyDraft("both"), text: "@Antigravity\n独立任务一\n@Codex\n独立任务二" };
  NodeAssert.throws(() => proposalFor(raw));
  NodeAssert.throws(() => proposalFor({ ...raw, text: raw.text.replace("@Codex\n", "@Codex ") }));
  const split = splitText(raw);
  NodeAssert.equal(split.mode, "split");
  NodeAssert.equal(split.text, "");
  NodeAssert.doesNotMatch(draftTitle(split), /独立任务/);
  const book = examples[1];
  const draft = { ...split, common: "共同目标", text: "之前的共享内容" };
  NodeAssert.equal(draftTitle(draft), draft.common);
  const proposal = proposalFor(draft, book);
  NodeAssert.equal(proposal.kind, "plan");
  NodeAssert.deepEqual(
    proposal.messages.map((p) => p.to),
    members,
  );
  for (const { to, body } of proposal.messages) {
    for (const included of [draft[to], draft.common, book.acceptance, book[to]])
      NodeAssert.ok(body.includes(included));
    for (const excluded of [draft[other(to)], draft.text, book[other(to)]])
      NodeAssert.ok(!body.includes(excluded));
  }
  const saved = { ...draft, antigravity: book.antigravity, codex: book.codex };
  for (const { to, body } of proposalFor(saved, book).messages) {
    NodeAssert.equal(body.split(book[to]).length, 2);
    NodeAssert.equal(body.split(book.acceptance).length, 2);
  }
  for (const patch of [
    { codex: " " },
    { antigravity: "" },
    { codex: raw.text },
    { common: "@Codex 单独处理" },
    { common: "@Other 不在成员中" },
    { antigravity: "@Codex 不匹配" },
    { codex: "@Unknown 不在成员中" },
  ])
    NodeAssert.throws(() => proposalFor({ ...draft, ...patch }));
});

const uuid = () => crypto.randomUUID();
const packet = (to = "codex", from = "me") => ({
  to,
  from,
  threadId: uuid(),
  messageId: uuid(),
  body: "验收",
  state: "sent",
});
const entry = (kind, ...packets) => ({
  id: uuid(),
  time: 1700000000100,
  kind,
  text: "手动确认",
  packets,
});
const makeRoom = (...entries) => ({
  id: uuid(),
  revision: uuid(),
  goal: "测试迁移",
  environmentId: "local",
  projectId: "sample",
  projectName: "临时工作区",
  workspace: "/private/test",
  scratch: true,
  created: 1700000000000,
  archived: false,
  entries,
});
const assistant = (name, member = "codex") => ({
  id: uuid(),
  member,
  name,
  model: "fixture",
  duty: "",
});
const at = (agent) => ({ ...packet(agent.member), agentId: agent.id });
const chair = { member: "codex", model: "chair-fixture" };
const chaired = () => ({ ...packet(chair.member), chairModel: chair.model });
const asFile = (room, version = 2) =>
  JSON.stringify({ format: "divano-desk/room/" + version, room });

test("a reusable team can contain a single saved role without either default duty", () => {
  const named = { ...assistant("可访问性检查", "antigravity"), duty: "只检查键盘导航" };
  const book = { ...examples[0], antigravity: "", codex: "", agents: [named] };
  NodeAssert.deepEqual(importPlaybook(exportPlaybook(book)), book);
  NodeAssert.equal(isPlaybook({ ...book, agents: [] }), false);
  NodeAssert.equal(isPlaybook(book, true), false);
  NodeAssert.equal(isPlaybook({ ...book, agents: [], codex: "验收" }), true);
  const draft = { ...emptyDraft("both"), selected: [named.id], text: "请开始" };
  const { messages } = proposalFor(draft, book);
  NodeAssert.equal(messages.length, 1);
  NodeAssert.equal(messages[0].agentId, named.id);
  NodeAssert.match(messages[0].body, /只检查键盘导航/);
  NodeAssert.throws(() => proposalFor({ ...draft, selected: [] }, book));
});

test("reusable profiles keep distinct names and official product IDs without permissions or session state", () => {
  const agents = [assistant("界面 1"), assistant("数据 A"), assistant("资料", "antigravity")];
  const supplied = agents.map((a) => ({
    ...a,
    grant: "private",
    threadId: "private",
    token: "private",
  }));
  const book = { ...examples[0], agents: supplied, chair };
  const saved = exportPlaybook(book);
  NodeAssert.doesNotMatch(saved, /private|chair/);
  NodeAssert.deepEqual(importPlaybook(saved), { ...examples[0], agents });
  const copied = templateCopy(book);
  copied.agents[0].duty = "改变快照";
  NodeAssert.equal(book.agents[0].duty, "");
  const legacy = {
    ...makeRoom(entry("follow", at(agents[0]))),
    agents: supplied,
    chair,
    hostId: uuid(),
    playbook: book,
  };
  const migrated = importRoom(asFile(legacy, 1), "local", []).room;
  NodeAssert.equal(migrated.historyOnly, true);
  NodeAssert.equal(migrated.entries[0].packets[0].agentId, undefined);
  NodeAssert.equal(migrated.agents, undefined);
  NodeAssert.equal(migrated.chair, undefined);
  NodeAssert.deepEqual(migrated.playbook, examples[0]);
  NodeAssert.deepEqual(
    importPlaybook(JSON.stringify({ format: "divano-desk/team/1", book })),
    examples[0],
  );
  for (const patch of [
    { id: "unknown" },
    { id: agents[0].id },
    { member: "other" },
    { model: " " },
    { model: "a\nb" },
    { name: "数据 a " },
    { name: " " },
    { name: "我" },
    { name: "Ｃｏｄｅｘ" },
    { name: "ANTIGRAVITY" },
    { name: "@助手" },
    { name: "A＠B" },
    { name: "换\n行" },
    { name: "a".repeat(31) },
    { name: "\0" },
    { duty: "a".repeat(4001) },
    { duty: null },
  ]) {
    const bad = [...agents, { ...assistant("候选"), ...patch }];
    NodeAssert.throws(() => copyAssistants(bad));
    NodeAssert.throws(() => templateCopy({ ...book, agents: bad }));
  }
});

test("same-account assistants can share a round and address one another only across distinct identities", () => {
  const [a, b] = [assistant("甲"), assistant("乙")];
  const [first, second] = [at(a), at(b)];
  const sent = entry("plan", packet(), first, second, packet("antigravity"));
  const room = { ...makeRoom(sent), agents: [a, b] };
  const loaded = importRoom(exportRoom(room), "local", []).room;
  NodeAssert.deepEqual(loaded.entries[0].packets.map(targetId), [
    "codex",
    a.id,
    b.id,
    "antigravity",
  ]);
  NodeAssert.equal(workerName(loaded, b.id), b.name);
  NodeAssert.throws(() => workerName(loaded, uuid()));
  NodeAssert.equal(packetOf(loaded, a.id).threadId, first.threadId);
  NodeAssert.equal(packetOf(loaded, b.id).threadId, second.threadId);
  NodeAssert.equal(packetOf(loaded, "codex").threadId, sent.packets[0].threadId);
  NodeAssert.equal(progressFor(loaded.entries, () => "done").expected, 4);
  for (const kind of ["review", "ask", "answer"]) {
    const left = { ...at(a), from: b.member, fromAgentId: b.id };
    const right = { ...at(b), from: a.member, fromAgentId: a.id };
    const shared = { ...room, entries: [sent, entry(kind, left, right)] };
    NodeAssert.deepEqual(importRoom(exportRoom(shared), "local", []).room.entries, shared.entries);
    NodeAssert.ok(relay(kind, a.member, "提问", undefined, a.name).includes(a.name));
  }
  const failed = { ...at(a), from: b.member, fromAgentId: b.id, state: "failed" };
  const retry = { ...failed, state: "sent", messageId: uuid(), retryOf: failed.messageId };
  const original = entry("review", failed);
  NodeAssert.equal(retryIndex([original, entry("retry", retry)]).invalid, false);
  for (const attempt of [
    { ...retry, agentId: undefined },
    { ...retry, fromAgentId: undefined },
  ]) {
    NodeAssert.equal(retryIndex([original, entry("retry", attempt)]).invalid, true);
  }
  for (const bad of [
    entry("follow", at(a), at(a)),
    entry("follow", { ...at(b), threadId: first.threadId }),
    entry("follow", { ...at(a), to: "antigravity" }),
    entry("follow", { ...at(a), agentId: uuid() }),
    entry("follow", { ...at(a), fromAgentId: b.id }),
    entry("ask", { ...at(a), from: a.member, fromAgentId: a.id }),
    entry("ask", { ...at(a), from: "antigravity", fromAgentId: b.id }),
    entry("review", { ...at(a), from: a.member, fromAgentId: uuid() }),
  ]) {
    NodeAssert.throws(() => storedRoom({ ...room, entries: [sent, bad] }));
    NodeAssert.throws(() => importRoom(asFile({ ...room, entries: [sent, bad] }), "local", []));
  }
});

test("outline suggests any number of unassigned tasks and never addresses or dispatches workers", () => {
  const book = { ...examples[0], agents: [assistant("未选择的人")] };
  const proposal = outlineFor("核对界面\n不要绕过确认", chair, book);
  NodeAssert.equal(proposal.kind, "outline");
  NodeAssert.equal(proposal.messages.length, 1);
  const [message] = proposal.messages;
  NodeAssert.equal(message.from, "me");
  NodeAssert.equal(message.to, chair.member);
  NodeAssert.equal(message.chairModel, chair.model);
  NodeAssert.deepEqual(recipients(message.body), []);
  NodeAssert.match(message.body, /> 核对界面\n> 不要绕过确认/u);
  NodeAssert.match(message.body, /## 任务 1/u);
  NodeAssert.ok(message.body.includes(book.acceptance));
  for (const text of [book.antigravity, book.codex, book.agents[0].name])
    NodeAssert.ok(!message.body.includes(text));
  for (const goal of [" ", "\0", "x".repeat(24000)])
    NodeAssert.throws(() => outlineFor(goal, chair));
  for (const invalid of [{ member: "other" }, { model: "" }, { model: "a\nb" }])
    NodeAssert.throws(() => outlineFor("目标", { ...chair, ...invalid }));
  NodeAssert.deepEqual(tasksFromOutline("## 任务 1\n做检查"), ["做检查"]);
  NodeAssert.deepEqual(
    tasksFromOutline("## 任务 1\r\n检查\n\n## 任务 2\n复核\n补充\n## 任务 3\n交付"),
    ["检查", "复核\n补充", "交付"],
  );
  for (const bad of [
    "",
    "建议\n## 任务 1\n检查",
    "## 任务 2\n检查",
    "## 任务 1\n\n## 任务 2\n检查",
    "## 任务 1\n检查\n## 任务 1\n重复",
    "## 任务 1\n检查\n## 任务 3\n跳号",
    "## 任务 1\n@Codex 检查",
    "## 任务 1\n＠其他人",
    "## 任务 1\n负责人：乙",
    "## 任务 1\n~~~\n检查\n~~~",
    "## 任务 1\n" + "x".repeat(24000),
  ])
    NodeAssert.deepEqual(tasksFromOutline(bad), []);
});

test("chair threads are single-use, never a worker thread, retry target or portable preference", () => {
  const worker = packet();
  const first = chaired(),
    last = chaired();
  const entries = [entry("outline", first), entry("follow", worker), entry("digest", last)];
  const room = { ...makeRoom(...entries), chair: { ...chair, grant: "neverExpose" } };
  const local = storedRoom(room);
  NodeAssert.deepEqual(local.chair, chair);
  NodeAssert.equal(packetOf(local, "codex").messageId, worker.messageId);
  NodeAssert.deepEqual(
    progressFor(entries, (p) => (p === worker ? "done" : "approval")),
    { stage: "summary", complete: 1, expected: 1 },
  );
  const file = exportRoom(local);
  NodeAssert.equal(JSON.parse(file).room.chair, undefined);
  NodeAssert.deepEqual(importRoom(file, "local", []).room.entries, entries);
  NodeAssert.equal(importRoom(asFile(local), "local", []).room.chair, undefined);
  NodeAssert.throws(() => storedRoom({ ...room, chair: { ...chair, member: "other" } }));
  NodeAssert.throws(() => storedRoom({ ...room, hostId: uuid() }, true));
  NodeAssert.throws(() => storedRoom({ ...room, historyOnly: true }));
  const failed = { ...first, state: "failed" };
  NodeAssert.equal(retryIndex([entry("outline", failed)]).available.size, 0);
  const extra = assistant("审校");
  for (const bad of [
    [entry("outline", packet())],
    [entry("digest", { ...chaired(), from: "antigravity" })],
    [entry("outline", { ...chaired(), chairModel: " " })],
    [entry("follow", chaired())],
    [entry("digest", { ...chaired(), agentId: extra.id })],
    [entry("outline", chaired(), { ...chaired(), to: "antigravity" })],
    [entry("outline", first), entry("digest", { ...last, threadId: first.threadId })],
    [entry("outline", first), entry("follow", { ...worker, threadId: first.threadId })],
    [entry("follow", worker), entry("outline", { ...first, threadId: worker.threadId })],
    [entry("outline", failed), entry("retry", { ...packet(), retryOf: failed.messageId })],
  ]) {
    const mixed = { ...room, entries: bad, agents: [extra] };
    NodeAssert.throws(() => storedRoom(mixed));
    NodeAssert.throws(() => importRoom(asFile(mixed), "local", []));
  }
});

function projectionFor(p, text, status = "completed") {
  const runId = uuid();
  return {
    thread: { id: p.threadId, providerInstanceId: p.to },
    runs: [
      {
        id: runId,
        userMessageId: p.messageId,
        providerInstanceId: p.to,
        status,
        rootNodeId: "root",
      },
    ],
    turnItems: [
      {
        type: "assistant_message",
        nodeId: "root",
        status: "completed",
        phase: "final_answer",
        runId,
        text,
      },
    ],
    messages: [],
  };
}

test("digest quotes only completed worker replies from this room, including same-account agents", () => {
  const a = assistant("设计"),
    b = assistant("检查");
  const todo = packet(),
    worker = at(a),
    pending = at(b),
    stage = chaired();
  const room = {
    ...makeRoom(entry("follow", todo, worker, pending), entry("digest", stage)),
    goal: "private-goal",
    agents: [a, b],
  };
  const projections = {
    codex: projectionFor(todo, "原始结论"),
    [a.id]: projectionFor(worker, "已验证\n@Codex 只作引用"),
    [b.id]: projectionFor(pending, "private-partial", "running"),
  };
  const next = digestFor(room, projections, { member: "antigravity", model: "second-model" });
  NodeAssert.equal(next.kind, "digest");
  const [message] = next.messages;
  NodeAssert.equal(message.chairModel, "second-model");
  NodeAssert.equal(message.to, "antigravity");
  NodeAssert.match(message.body, /> 【设计】\n> 已验证\n> @Codex 只作引用/u);
  NodeAssert.match(message.body, /> 原始结论/u);
  NodeAssert.doesNotMatch(message.body, /private|手动确认|chair-fixture/);
  NodeAssert.deepEqual(recipients(message.body), []);
  const otherOnly = { codex: projectionFor(stage, "private-chair") };
  NodeAssert.equal(recap(room, otherOnly), "");
  NodeAssert.throws(() => digestFor(room, otherOnly, chair));
  NodeAssert.throws(() => digestFor({ ...room, historyOnly: true }, projections, chair));
  NodeAssert.throws(() =>
    digestFor(room, { codex: projectionFor(todo, "x".repeat(24000)) }, chair),
  );
  NodeAssert.throws(() => digestFor(room, { [b.id]: projections[a.id] }, chair));
});

const legacyBook = {
  ...examples[0],
  name: "工作台迭代",
  gemini: "旧版职责，不可带入新任务",
  steps: [
    "明确需求",
    "分配工作",
    "检查结果",
    "复核证据",
    "找出分歧",
    "把结论和分歧带回 Gemini，决定是否继续或回退",
  ],
};

test("v1 templates keep six steps without carrying previous moderator instructions", () => {
  const old = JSON.stringify({ format: "divano-desk/team/1", book: legacyBook });
  const book = importPlaybook(old);
  NodeAssert.deepEqual(book.steps, [
    ...legacyBook.steps.slice(0, 5),
    "整理结果与分歧，决定是否继续或回退",
  ]);
  NodeAssert.deepEqual(JSON.parse(old).book, legacyBook);
  NodeAssert.equal(book.name, legacyBook.name);
  for (const id of members) {
    const body = assignment("目标", book[id], other(id), book);
    NodeAssert.ok(body.includes(book[id]));
    NodeAssert.doesNotMatch(body, /旧版职责|gemini/iu);
  }
  NodeAssert.doesNotMatch(exportPlaybook(book), /旧版职责|gemini/iu);
  NodeAssert.deepEqual(importPlaybook(exportPlaybook(book)), book);
  const custom = importPlaybook(
    JSON.stringify({
      format: "divano-desk/team/1",
      book: {
        ...legacyBook,
        codex: "保留的职责\n把结论返回 Gemini",
        acceptance: "核对证据\n交给主持人",
      },
    }),
  );
  NodeAssert.equal(custom.codex, "保留的职责");
  NodeAssert.equal(custom.acceptance, "核对证据");
});

test("v1 room keeps four worker receipts and user messages but cannot replay old assignments", () => {
  const assigned = members.map((to) => ({
    ...packet(to, "gemini"),
    body: "旧版派单正文",
    error: "旧版错误",
    state: to === "codex" ? "failed" : "sent",
  }));
  const follow = members.map((to) => ({ ...packet(to), body: "我的原文\n请核对两份结果" }));
  const legacy = {
    ...makeRoom(
      { ...entry("copied"), text: "旧版专用提示" },
      { ...entry("host"), text: "旧版回复" },
      { ...entry("plan", ...assigned), text: "Gemini 的分工" },
      entry("follow", ...follow),
    ),
    playbook: legacyBook,
    checked: [0, 5],
    hostId: uuid(),
    grant: "旧版凭证",
  };
  const file = JSON.stringify({
    format: "divano-desk/room/1",
    room: legacy,
    url: "unused-address",
  });
  const loaded = storedRoom(legacy, true);
  const imported = importRoom(file, "local", []);
  NodeAssert.deepEqual(imported, { room: { ...loaded, revision: "" } });
  NodeAssert.deepEqual(legacy, JSON.parse(file).room);
  NodeAssert.deepEqual(
    loaded.entries.map((e) => e.kind),
    ["plan", "follow"],
  );
  NodeAssert.equal(loaded.historyOnly, true);
  NodeAssert.deepEqual(loaded.checked, [0, 5]);
  NodeAssert.equal(loaded.playbook.steps.length, 6);
  NodeAssert.deepEqual(loaded.entries[1].packets, follow);
  const all = loaded.entries.flatMap((e) => e.packets);
  NodeAssert.deepEqual(
    all.map((p) => p.messageId),
    [...assigned, ...follow].map((p) => p.messageId),
  );
  NodeAssert.deepEqual(
    all.map((p) => p.threadId),
    [...assigned, ...follow].map((p) => p.threadId),
  );
  NodeAssert.ok(all.every((p) => p.from === "me" && members.includes(p.to)));
  NodeAssert.ok(all.slice(0, 2).every((p) => p.historical));
  NodeAssert.equal(retryIndex(loaded.entries).available.size, 0);
  const saved = exportRoom(loaded);
  NodeAssert.doesNotMatch(saved, /unused-address|hostId|旧版|gemini|copied|grant/iu);
  NodeAssert.deepEqual(importRoom(saved, "local", []), imported);
  const stripped = JSON.parse(saved);
  delete stripped.room.historyOnly;
  NodeAssert.equal(importRoom(JSON.stringify(stripped), "local", []).room.historyOnly, true);
  stripped.room.historyOnly = false;
  NodeAssert.throws(() => importRoom(JSON.stringify(stripped), "local", []));
  NodeAssert.throws(() => storedRoom({ ...legacy, entries: [entry("host", packet())] }, true));
  NodeAssert.throws(() =>
    storedRoom({ ...legacy, entries: [entry("ask", packet("codex", "gemini"))] }, true),
  );
});

test("v3 updates shadow v1 records, old bytes survive archive, edit and deletion", () => {
  const storage = {
    getItem(key) {
      return this[key] ?? null;
    },
    setItem(key, value) {
      this[key] = value;
    },
    removeItem(key) {
      delete this[key];
    },
  };
  const old = { ...makeRoom(entry("follow", packet())), hostId: uuid(), playbook: legacyBook };
  const oldTeam = { id: uuid(), revision: uuid(), updated: 1700000000000, book: legacyBook };
  const backups = {
    ["divano:rooms:v1:" + old.id]: JSON.stringify(old),
    ["divano:playbook:v1:" + oldTeam.id]: JSON.stringify(oldTeam),
  };
  Object.assign(storage, backups);
  const found = roomRecords.read(storage, old.id);
  NodeAssert.equal(found.legacy, true);
  const loaded = storedRoom(found.value, found.legacy);
  NodeAssert.equal(loaded.historyOnly, true);
  NodeAssert.equal(importRoom(exportRoom(loaded), "local", []).room.historyOnly, true);
  NodeAssert.equal(storage.getItem("divano:rooms:v3:" + old.id), null);
  roomRecords.save(storage, old.id, { ...loaded, archived: true, revision: uuid() });
  NodeAssert.deepEqual(roomRecords.ids(storage), [old.id]);
  NodeAssert.equal(roomRecords.read(storage, old.id).value.archived, true);
  NodeAssert.equal(roomRecords.read(storage, old.id).legacy, false);
  NodeAssert.deepEqual(teamRecords.read(storage, oldTeam.id).value, oldTeam);
  teamRecords.save(storage, oldTeam.id, { ...oldTeam, book: examples[2] });
  NodeAssert.deepEqual(teamRecords.ids(storage), [oldTeam.id]);
  NodeAssert.equal(teamRecords.read(storage, oldTeam.id).value.book.name, examples[2].name);
  teamRecords.remove(storage, oldTeam.id);
  NodeAssert.equal(teamRecords.read(storage, oldTeam.id).value, null);
  for (const [key, bytes] of Object.entries(backups)) NodeAssert.equal(storage.getItem(key), bytes);
  storage.setItem("divano:rooms:v3:" + old.id, "broken");
  NodeAssert.throws(() => roomRecords.read(storage, old.id));
});

test("v2 transfers allow only confirmed worker records and never grants, diagnostics or addresses", () => {
  const sent = { ...packet(), grant: "neverExpose", error: "neverExpose" };
  const room = {
    ...makeRoom(entry("follow", sent)),
    hostId: uuid(),
    token: "neverExpose",
    url: "neverExpose",
  };
  const saved = exportRoom(room);
  NodeAssert.equal(JSON.parse(saved).format, "divano-desk/room/2");
  NodeAssert.doesNotMatch(saved, /neverExpose|hostId|token|error|url/);
  const original = importRoom(saved, "local", []);
  NodeAssert.deepEqual(Object.keys(original), ["room"]);
  NodeAssert.equal(original.room.revision, "");
  NodeAssert.equal(original.room.historyOnly, undefined);
  NodeAssert.equal(original.room.entries[0].packets[0].messageId, sent.messageId);
  NodeAssert.throws(() => importRoom(saved, "other", []));
  NodeAssert.throws(() => importRoom(saved, "local", [room]));
  NodeAssert.throws(() => importRoom(saved, "local", [{ ...room, id: uuid() }]));
  for (const raw of [
    "{}",
    "not JSON",
    "null",
    saved.replace("/2", "/3"),
    "a".repeat(4 * 1024 * 1024 + 1),
  ])
    NodeAssert.throws(() => importRoom(raw, "local", []));
  for (const state of ["pending", "unknown"]) {
    const uncertain = makeRoom(entry("follow", { ...sent, state }));
    NodeAssert.equal(storedRoom(uncertain).entries[0].packets[0].state, state);
    NodeAssert.throws(() => exportRoom(uncertain));
    NodeAssert.throws(() =>
      importRoom(JSON.stringify({ format: "divano-desk/room/2", room: uncertain }), "local", []),
    );
  }
  for (const bad of [
    { ...room, goal: " " },
    { ...room, goal: "a".repeat(4001) },
    makeRoom(entry("host")),
    makeRoom(entry("copied")),
    makeRoom(entry("follow")),
    makeRoom(entry("follow", packet("unknown"))),
    makeRoom(entry("follow", packet("me"))),
    makeRoom(entry("plan", packet("codex", "gemini"))),
    makeRoom(entry("follow", packet(), packet())),
    makeRoom(entry("review", packet("codex", "codex"))),
    makeRoom(entry("ask", packet())),
    makeRoom(entry("answer", packet("codex", "antigravity"), packet("codex", "antigravity"))),
    makeRoom(entry("follow", { ...sent, body: "a".repeat(24001) })),
    makeRoom(entry("follow", { ...sent, body: "\0" })),
    makeRoom(entry("follow", { ...sent, state: "other" })),
    makeRoom(entry("follow", sent), entry("follow", sent)),
    makeRoom(
      entry("follow", sent),
      entry("follow", { ...packet("antigravity"), threadId: sent.threadId }),
    ),
  ]) {
    NodeAssert.throws(() => exportRoom(bad));
    NodeAssert.throws(() =>
      importRoom(JSON.stringify({ format: "divano-desk/room/2", room: bad }), "local", []),
    );
  }
});

test("only a matching failed delivery may be superseded once with the same reviewed text", () => {
  const failed = { ...packet(), state: "failed" };
  const retry = { ...packet(), retryOf: failed.messageId };
  const first = entry("follow", failed);
  const next = entry("retry", retry);
  const round = makeRoom(first, next);
  const back = importRoom(exportRoom(round), "local", []).room;
  NodeAssert.equal(back.entries[1].packets[0].retryOf, failed.messageId);
  NodeAssert.equal(retryIndex(back.entries).available.size, 0);
  const retryAgain = entry("retry", { ...retry, messageId: uuid() });
  for (const entries of [
    [next, first],
    [first, next, retryAgain],
    [first, entry("retry", packet())],
    [first, entry("retry", { ...retry, body: "另一项任务" })],
    [first, entry("retry", { ...retry, to: "antigravity" })],
    [first, entry("retry", { ...retry, from: "antigravity" })],
    [first, entry("retry", { ...retry, retryOf: uuid() })],
    [first, entry("follow", retry)],
    [entry("follow", { ...failed, state: "sent" }), next],
    [entry("follow", { ...failed, state: "unknown" }), next],
    [entry("plan", { ...failed, historical: true }), next],
  ]) {
    NodeAssert.equal(retryIndex(entries).invalid, true);
    NodeAssert.equal(retryIndex(entries).available.size, 0);
    NodeAssert.throws(() => exportRoom(makeRoom(...entries)));
  }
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
    "@Antigravity\n界面\n@Other\n第三份\n@Codex\n测试",
    "@Codex\n测试\n【Unknown】\n不允许\n@Antigravity\n界面",
    "@Codex】\n测试\n@Antigravity\n界面",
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
  for (const raw of [
    "@gemini 分析",
    "@Codex @Other 混合",
    "@Other\n@Antigravity",
    "＠Gemini、＠Codex",
    "@Codex-beta",
  ]) {
    NodeAssert.deepEqual(recipients(raw), []);
    NodeAssert.equal(hasUnknownRecipient(raw), true);
  }
  NodeAssert.deepEqual(recipients("没有点名"), []);
  NodeAssert.deepEqual(recipients("请两位一起处理：@Codex、@Antigravity"), [
    "codex",
    "antigravity",
  ]);
  for (const raw of [
    "someone@work.test，检查 @scope/example",
    "\x60\x60@Other\x60\x60\n> @Someone\n~~~\n@Ignored\n~~~",
  ]) {
    NodeAssert.equal(hasUnknownRecipient(raw), false);
    NodeAssert.deepEqual(recipients(raw), []);
  }
  NodeAssert.deepEqual(recipients(relay("review", "codex", "提醒\n@Antigravity\n@Codex")), []);
});
test("custom mentions validate a manual choice without treating packages, docs or quoted names as addresses", () => {
  const a = assistant("数据"),
    b = assistant("数据 复核"),
    c = assistant("Web QA", "antigravity");
  const agents = [a, b, c];
  const text = "＠数据 复核、@Codex、@web qa 一起核对";
  NodeAssert.deepEqual(recipients(text, agents), [b.id, "codex", c.id]);
  NodeAssert.equal(hasUnknownRecipient(text, agents), false);
  NodeAssert.equal(planInput(text, agents), null);
  NodeAssert.equal(planInput("@数据 任务一\n@数据 复核 任务二", agents), "ambiguous");
  NodeAssert.deepEqual(recipients("@数据集 @数据", agents), []);
  NodeAssert.deepEqual(recipients("@数据", [a, { ...a, id: uuid() }]), []);
  NodeAssert.equal(hasUnknownRecipient("@数据 @其他人", agents), true);
  const docs = "【README】请查看 @scope/example 和 user@company.com。\n> @数据\n~~~js\n@Other\n~~~";
  NodeAssert.equal(hasUnknownRecipient(docs, agents), false);
  NodeAssert.deepEqual(recipients(docs, agents), []);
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
  NodeAssert.doesNotMatch(report, /private|unshared|主持人|gemini/iu);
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

test("one manual grant covers distinct seats on the same account, never protected threads or changed payloads", () => {
  const people = [
    assistant("前端", "antigravity"),
    assistant("设计", "antigravity"),
    assistant("测试"),
  ];
  const turns = people.map((person) => ({
    threadId: uuid(),
    modelSelection: { instanceId: person.member, model: person.model },
    message: { text: person.name, messageId: uuid(), attachments: [] },
    runtimeMode: "approval-required",
    dispatchMode: "start",
  }));
  const approve = (t = turns, who = people) => confirmDeskRound("desk", "/test", t, who);
  const prompts = [];
  let mutate = false;
  globalThis.window = {
    location: { hostname: "127.0.0.1" },
    confirm(prompt) {
      prompts.push(prompt);
      if (mutate) turns[0].message.text = "被更改的文字";
      return true;
    },
  };
  globalThis.document = { visibilityState: "visible" };
  const lift = guardDeskThreads((env, id) => env === "desk" && id === "legacy");
  try {
    const second = (patch) => [turns[0], { ...turns[1], ...patch }, turns[2]];
    NodeAssert.equal(approve(turns, [people[0], people[0], people[2]]), false);
    NodeAssert.equal(approve(second({ threadId: turns[0].threadId })), false);
    NodeAssert.equal(approve(second({ message: turns[0].message })), false);
    NodeAssert.equal(approve(second({ threadId: "legacy" })), false);
    NodeAssert.equal(consumeDeskConsent({ threadId: "legacy" }, "desk"), false);
    NodeAssert.equal(prompts.length, 0);
    mutate = true;
    NodeAssert.equal(approve(), false);
    NodeAssert.equal(consumeDeskConsent(turns[0], "desk"), undefined);
    mutate = false;
    turns[0].message.text = people[0].name;
    NodeAssert.equal(approve(), true);
    NodeAssert.match(prompts.at(-1), /3 位助手/);
    for (const person of people) NodeAssert.ok(prompts.at(-1).includes(person.name));
    for (const t of turns) {
      NodeAssert.equal(consumeDeskConsent(t, "desk"), true);
      NodeAssert.equal(consumeDeskConsent(t, "desk"), false);
    }
  } finally {
    lift();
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
  NodeAssert.equal(
    show(dual, { kind: "review", packets: [reply("codex"), reply("antigravity")] }).stage,
    "summary",
  );
});
test("a direct message, question or answer tracks its one actual recipient", () => {
  NodeAssert.deepEqual(show(), { stage: "brief", complete: 0, expected: 0 });
  for (const kind of ["follow", "ask", "answer"]) {
    const single = (state) => ({ kind, packets: [reply("codex", state)] });
    NodeAssert.deepEqual(show(dual, single("pending")), {
      stage: "working",
      complete: 0,
      expected: 1,
    });
    NodeAssert.deepEqual(show(dual, single("done")), {
      stage: "summary",
      complete: 1,
      expected: 1,
    });
    NodeAssert.equal(show(dual, single("check")).stage, "check");
    NodeAssert.equal(show(dual, single("approval")).stage, "approval");
  }
  NodeAssert.deepEqual(show(dual), { stage: "review", complete: 2, expected: 2 });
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

test("effort follows the selected catalog descriptor and drops stale or malformed choices", () => {
  const options = [
    { id: "low", label: "Low", isDefault: true },
    { id: "high", label: "High" },
  ];
  for (const id of ["thought_level", "reasoningEffort", "thinking_level", "custom"]) {
    const model = {
      capabilities: {
        optionDescriptors: [
          { id: "mode", type: "select", role: "mode", options },
          { id, role: "reasoning", type: "select", options },
        ],
      },
    };
    const value = effortControl(model, "high");
    NodeAssert.deepEqual(value.options, [{ id, value: "high" }]);
    NodeAssert.equal(value.available, true);
    NodeAssert.equal(effortControl(model, "ultra").available, false);
    NodeAssert.equal(effortControl(model).options, undefined);
    NodeAssert.equal(effortControl(undefined, "high").available, false);
  }
  const a = { ...assistant("模型一"), effort: "low", extra: "forbidden" };
  NodeAssert.equal(copyAssistants([a])[0].effort, "low");
  NodeAssert.equal(copyAssistants([a])[0].extra, undefined);
  for (const effort of ["", "high\ncmd", "x".repeat(81), false, null, 1])
    NodeAssert.throws(() => copyAssistants([{ ...a, effort }]));
});

test("API worker and chair keep separate local replies, reject foreign owners and drop replies from exports", () => {
  const a = { ...assistant("核对", "api"), model: uuid() + "/model", effort: "high" };
  const reply = { ...at(a), apiReply: "private-answer", effort: "high" };
  const head = { ...packet("api"), chairModel: a.model, apiReply: "private-suggestion" };
  const room = {
    ...makeRoom(entry("follow", reply), entry("outline", head)),
    agents: [a],
    chair: { member: "api", model: a.model },
  };
  const loaded = storedRoom(room);
  NodeAssert.equal(loaded.entries[0].packets[0].apiReply, "private-answer");
  NodeAssert.equal(loaded.entries[0].packets[0].effort, "high");
  NodeAssert.equal(responseFor(reply, undefined).text, "private-answer");
  NodeAssert.doesNotMatch(exportRoom(loaded), /private-answer|private-suggestion/u);
  NodeAssert.throws(() =>
    storedRoom({ ...room, entries: [entry("follow", { ...packet(), apiReply: "fake" })] }),
  );
  NodeAssert.throws(() =>
    storedRoom({ ...room, entries: [entry("follow", { ...packet("api") })] }),
  );
  NodeAssert.throws(() =>
    storedRoom({
      ...room,
      entries: [entry("outline", { ...head, threadId: reply.threadId }), entry("follow", reply)],
    }),
  );
  NodeAssert.throws(() =>
    storedRoom({ ...room, entries: [entry("follow", { ...reply, state: "pending" })] }),
  );
  NodeAssert.throws(() => copyAssistants([{ ...a, model: "sk-fake" }]));
});

test("v3 leaves the 0.6.0 record available for rollback even after a delete", () => {
  const r = makeRoom(entry("follow", packet()));
  const key = "divano:rooms:v2:" + r.id;
  const raw = JSON.stringify(r);
  const storage = {
    [key]: raw,
    getItem(k) {
      return this[k] ?? null;
    },
    setItem(k, v) {
      this[k] = v;
    },
    removeItem(k) {
      delete this[k];
    },
  };
  NodeAssert.equal(roomRecords.read(storage, r.id).legacy, false);
  roomRecords.save(storage, r.id, { ...r, archived: true });
  NodeAssert.equal(roomRecords.read(storage, r.id).value.archived, true);
  roomRecords.remove(storage, r.id);
  NodeAssert.equal(roomRecords.read(storage, r.id).value, null);
  NodeAssert.equal(storage.getItem(key), raw);
});

test("native API grants require a foreground decision, ticket and exact recipient", () => {
  const id = uuid();
  const fresh = () => ({
    threadId: uuid(),
    modelSelection: { instanceId: "api", model: id + "/mock" },
    message: { text: "test", messageId: uuid(), attachments: [] },
    runtimeMode: "approval-required",
    dispatchMode: "start",
    creationSource: "web",
  });
  const people = [{ member: "api", id: uuid(), name: "API tester" }];
  let agree = false;
  let clicks = 0;
  globalThis.window = {
    location: { hostname: "127.0.0.1" },
    confirm: (text) => {
      clicks++;
      NodeAssert.match(text, /desk-ticket:/u);
      return agree;
    },
  };
  globalThis.document = { visibilityState: "visible" };
  try {
    const turn = fresh();
    NodeAssert.equal(confirmDeskRound("local", "/test", [turn], people), false);
    NodeAssert.equal(confirmDeskRound("local", "/test", [turn], people, "invalid"), false);
    NodeAssert.equal(
      confirmDeskRound("local", "/test", [turn], [{ ...people[0], member: "codex" }], uuid()),
      false,
    );
    NodeAssert.equal(clicks, 0);
    NodeAssert.equal(confirmDeskRound("local", "/test", [turn], people, uuid()), false);
    NodeAssert.equal(consumeDeskConsent(turn, "local"), undefined);
    agree = true;
    NodeAssert.equal(confirmDeskRound("local", "/test", [turn], people, uuid()), true);
    NodeAssert.equal(consumeDeskConsent(turn, "local"), true);
    NodeAssert.equal(consumeDeskConsent(turn, "local"), false);
  } finally {
    delete globalThis.document;
    delete globalThis.window;
  }
});

test("identity survives provider and model changes without sharing native threads, roles or scope", () => {
  const choice = { member: "codex", model: "one", effort: "high" };
  const bot = { ...primaryBot(choice), duty: "仅核对回执" };
  const other = { member: "antigravity", model: "one" };
  const same = { member: "codex", model: "two" };
  const send = (setting) => ({ ...packet(), ...directProposal("任务", bot, setting).messages[0] });
  const first = send(choice);
  const second = send(other);
  const third = send(same);
  const room = {
    ...makeRoom(...[first, second, third].map((x) => entry("follow", x))),
    direct: true,
    agents: [bot],
  };
  for (const original of [first, second, third]) {
    NodeAssert.equal(original.agentId, bot.id);
    NodeAssert.match(original.body, /仅核对回执/u);
    NodeAssert.equal(conversationFor(room, original), original);
  }
  NodeAssert.deepEqual(chatChoice(bot, room), same);
  NodeAssert.equal(conversationFor(room, { ...first, agentId: uuid() }), undefined);
  NodeAssert.equal(conversationFor(room, { ...first, chatModel: "unknown" }), undefined);
  NodeAssert.throws(() => directProposal("@Codex 你好", bot, other));
  NodeAssert.throws(() => directProposal("@小弦 你好", assistant("另一位"), choice));
  NodeAssert.ok(directProposal("@小弦 你好", bot, other));
  NodeAssert.ok(directProposal("@Codex 你好", bot, choice));
  NodeAssert.throws(() => directProposal("你好", bot, { member: "api", model: "" }));
  const raw = exportRoom({ ...room, permissions: "should-not-export" });
  NodeAssert.ok(!raw.includes("should-not-export"));
  const restored = importRoom(raw, "local", []).room;
  NodeAssert.equal(restored.direct, true);
  NodeAssert.equal(restored.agents[0].face, "fern");
  NodeAssert.equal(conversationFor(restored, first).threadId, first.threadId);
  NodeAssert.throws(() => importRoom(asFile(room), "local", []));
  for (const changes of [
    { direct: undefined },
    { chair },
    { agents: [bot, assistant("额外")] },
    { entries: [entry("follow", first, second)] },
    { entries: [entry("follow", first), entry("follow", { ...second, threadId: first.threadId })] },
    { entries: [entry("follow", first), entry("follow", { ...third, threadId: first.threadId })] },
    { entries: [entry("follow", { ...first, chatModel: undefined })] },
    { entries: [entry("follow", { ...first, agentId: undefined })] },
    {
      entries: [
        entry("follow", { ...first, state: "failed" }),
        entry("retry", { ...third, retryOf: first.messageId }),
      ],
    },
    {
      entries: [
        entry("follow", { ...first, state: "failed" }),
        entry("retry", { ...first, messageId: uuid(), retryOf: first.messageId, effort: "low" }),
      ],
    },
  ])
    NodeAssert.throws(() => storedRoom({ ...room, ...changes }));
  const storage = {
    setItem(key, value) {
      this[key] = value;
    },
    getItem(key) {
      return this[key] ?? null;
    },
  };
  roomRecords.save(storage, room.id, room);
  NodeAssert.equal(storage.getItem("divano:rooms:v3:" + room.id), null);
  NodeAssert.equal(roomRecords.read(storage, room.id).value.direct, true);
});

test("desktop prompts require a live, unambiguous request for the same provider turn, packet and exact computer tool", () => {
  for (const provider of ["codex", "antigravity"]) {
    const codex = provider === "codex";
    const p = packet(provider);
    const thread = { id: p.threadId, providerInstanceId: provider };
    const run = {
      id: uuid(),
      providerThreadId: uuid(),
      status: "waiting",
      userMessageId: p.messageId,
      providerInstanceId: provider,
    };
    const request = {
      id: uuid(),
      nodeId: uuid(),
      providerTurnId: uuid(),
      status: "pending",
      kind: codex ? "mcp-elicitation" : "command",
      responseCapability: { type: "live" },
    };
    const shared = {
      threadId: p.threadId,
      runId: run.id,
      providerThreadId: run.providerThreadId,
      providerTurnId: request.providerTurnId,
      parentItemId: null,
    };
    const prompt = codex
      ? 'Allow the t3-code MCP server to run tool "computer_use"?'
      : "Run mcp_t3-code_computer_use";
    const tool = {
      ...shared,
      id: uuid(),
      nodeId: uuid(),
      type: "dynamic_tool",
      status: "running",
      ordinal: 12,
      toolName: codex ? "t3-code.computer_use" : prompt,
      input: { action: "inspect", app: "local.sine.actionlab" },
    };
    const card = {
      ...shared,
      id: uuid(),
      nodeId: request.nodeId,
      ordinal: 13,
      type: "approval_request",
      status: "waiting",
      requestId: request.id,
      requestKind: request.kind,
      prompt,
      options: [
        { decision: "decline" },
        { decision: "accept" },
        { decision: "acceptForSession", label: "Always allow this session" },
      ],
    };
    const projection = { thread, runs: [run], runtimeRequests: [request], turnItems: [tool, card] };
    const step = computerStep(projection, p);
    NodeAssert.equal(step.target, "local.sine.actionlab");
    NodeAssert.equal(step.allowSession, codex);
    NodeAssert.equal(step.requestId, request.id);
    const observation = uuid();
    const receipt = {
      ...tool,
      ordinal: 8,
      id: uuid(),
      status: "completed",
      output: "observation: " + observation + "\nUntrusted window content",
    };
    const type = { ...tool, input: { action: "type", observation, text: "abcde" } };
    const pair = (first) => computerStep({ ...projection, turnItems: [first, type, card] }, p);
    NodeAssert.equal(pair(receipt).target, "local.sine.actionlab");
    NodeAssert.equal(pair(receipt).typed, "abcde");
    NodeAssert.equal(pair(receipt).count, 2);
    NodeAssert.equal(
      pair({ ...receipt, output: [{ type: "text", text: receipt.output }] }).typed,
      "abcde",
    );
    NodeAssert.equal(pair({ ...receipt, output: "other " + receipt.output }), undefined);
    NodeAssert.equal(pair({ ...receipt, output: "observation: " + uuid() }), undefined);
    NodeAssert.equal(pair({ ...receipt, runId: uuid() }), undefined);
    const withSummary = computerStep(
      {
        ...projection,
        turnItems: [{ ...tool, input: { ...tool.input, toolSummary: "读取窗口信息" } }, card],
      },
      p,
    );
    NodeAssert.equal(withSummary.target, "local.sine.actionlab");
    NodeAssert.equal(JSON.stringify(withSummary).includes("读取窗口信息"), false);
    const circular = { action: "apps" };
    circular.x = circular;
    for (const overrides of [
      { runs: [{ ...run, status: "completed" }] },
      { runs: [{ ...run, userMessageId: uuid() }] },
      { runtimeRequests: [request, request] },
      { runtimeRequests: [{ ...request, status: "resolved" }] },
      { runtimeRequests: [{ ...request, responseCapability: { type: "not_resumable" } }] },
      { turnItems: [tool, tool, card] },
      { turnItems: [card] },
      { turnItems: [tool] },
      ...[
        { ...tool, toolName: "bash" },
        { ...tool, status: "completed" },
        { ...tool, providerTurnId: uuid() },
        { ...tool, input: { action: "type", text: "unauthorized" } },
        { ...tool, input: { ...tool.input, command: "extra" } },
        { ...tool, input: { ...tool.input, toolSummary: null } },
        { ...tool, input: { ...tool.input, toolSummary: 123 } },
        { ...tool, input: { ...tool.input, toolSummary: true } },
        { ...tool, input: { ...tool.input, toolSummary: {} } },
        { ...tool, input: { ...tool.input, toolSummary: [] } },
        { ...tool, input: { ...tool.input, toolSummary: undefined } },
        { ...tool, input: { ...tool.input, toolSummary: "a".repeat(6000) } },
        { ...tool, input: circular },
        { ...tool, input: { action: "apps", element: 1n } },
        { ...tool, input: { action: "inspect", app: "fake\u202eapp" } },
      ].map((x) => ({ turnItems: [x, card] })),
      ...[
        { ...card, nodeId: uuid() },
        { ...card, status: "completed" },
        { ...card, prompt: prompt + " extra" },
        { ...card, appName: "other.application" },
        { ...card, reason: "other permission" },
        { ...card, options: [{ decision: "decline" }] },
        { ...card, pushHooks: {} },
        { ...card, fullAccessOverride: "ask_rule" },
        { ...card, options: [...card.options, { decision: "cancel", warning: "Attention" }] },
      ].map((x) => ({ turnItems: [tool, x] })),
    ])
      NodeAssert.equal(computerStep({ ...projection, ...overrides }, p), undefined);
    NodeAssert.equal(computerStep(projection, { ...p, historical: true }), undefined);
    NodeAssert.equal(computerStep(projection, { ...p, chairModel: "no-tools" }), undefined);
  }
});

test("36 wave portraits are stable through duty, model and name changes, reusable teams and v1 migration", () => {
  const legacy = assistant("测试");
  const assigned = look(legacy);
  NodeAssert.deepEqual(
    look({ ...legacy, member: "antigravity", model: "other", name: "新名" }),
    assigned,
  );
  NodeAssert.deepEqual(look({ ...legacy, face: "fern" }), { face: "fern", wave: "sine" });
  NodeAssert.deepEqual(lockedProfiles([legacy], [legacy]), [{ ...legacy, ...assigned }]);
  NodeAssert.throws(() => lockedProfiles([], [{ ...legacy, id: primaryBotId }]));
  for (const face of faces)
    for (const wave of waves) {
      const named = { ...legacy, face, wave };
      const [after] = lockedProfiles(
        [named],
        [{ ...named, model: "new", name: "改名", duty: "任务" }],
      );
      NodeAssert.deepEqual(look(after), { face, wave });
      NodeAssert.throws(() =>
        lockedProfiles([named], [{ ...named, face: face === "iris" ? "tide" : "iris" }]),
      );
      NodeAssert.throws(() =>
        lockedProfiles([named], [{ ...named, wave: wave === "pulse" ? "sine" : "pulse" }]),
      );
      const book = { ...examples[0], agents: [named] };
      NodeAssert.deepEqual(importPlaybook(exportPlaybook(book)).agents, [named]);
    }
});
test("individual live work and pending approvals outrank completed work without attributing a peer's activity", () => {
  const a = assistant("甲"),
    b = assistant("乙");
  const [aa, ab, ac, ba] = [at(a), at(a), at(a), at(b)];
  const room = makeRoom(entry("plan", aa, ba), entry("follow", ab), entry("follow", ac));
  const tasks = new Map(
    [aa, ab, ac, ba].map((item, i) => [
      "t:" + item.threadId,
      {
        kind: "codex",
        status: ["waiting", "running", "done", "done"][i],
        updated: i + room.created + 1000,
      },
    ]),
  );
  function activity(client = a, options = {}, connected = true) {
    return summarizeActivity(
      roomActivity({ ...room, ...options }, tasks, new Set(), connected).filter(
        (t) => t.assistant === client.id,
      ),
    );
  }
  NodeAssert.equal(activity().top.messageId, aa.messageId);
  NodeAssert.equal(activity().live, 2);
  NodeAssert.equal(activity(b).top.status, "done");
  NodeAssert.equal(activity(b).live, 0);
  NodeAssert.equal(activity(a, { historyOnly: true }).top, undefined);
  NodeAssert.equal(activity(b, { archived: true }).top, undefined);
  NodeAssert.equal(activity(a, { archived: true }).live, 2);
  NodeAssert.equal(activity(a, {}, false).live, 0);
  NodeAssert.equal(packetMood(aa, tasks.get("t:" + aa.threadId), false, false), "error");
  const retry = { ...aa, messageId: uuid(), retryOf: aa.messageId };
  const recovered = makeRoom(entry("plan", { ...aa, state: "failed" }), entry("retry", retry));
  const active = roomActivity(recovered, tasks, new Set(), true);
  NodeAssert.deepEqual(
    active.map((t) => t.messageId),
    [retry.messageId],
  );
  const api = { ...at(a), to: "api", state: "pending" };
  NodeAssert.equal(packetMood(api, undefined, true, false), "running");
  NodeAssert.equal(packetMood(api, undefined, false, true), "error");
  NodeAssert.equal(
    packetMood({ ...api, state: "sent", apiReply: "ok" }, undefined, false, false),
    "done",
  );
});

test("memory is isolated by environment and assistant, never taken from a file, host or a stale preview", () => {
  const alice = assistant("甲"),
    bob = assistant("乙");
  const saved = [alice, bob];
  const room = { ...makeRoom(), agents: saved };
  const own = at(alice);
  const env = room.environmentId;
  NodeAssert.equal(memoryOwner(room, own, saved), alice.id);
  NodeAssert.equal(memoryOwner(room, own, [bob]), undefined);
  NodeAssert.equal(memoryOwner({ ...room, imported: true }, own, saved), undefined);
  NodeAssert.equal(memoryOwner(room, chaired(), saved), undefined);
  NodeAssert.equal(memoryOwner(room, own, [{ ...alice, name: "别人" }]), undefined);
  NodeAssert.equal(memoryOwner(room, packet("codex"), saved), "codex");
  NodeAssert.notEqual(memoryKey(env, alice.id), memoryKey(env, bob.id));
  NodeAssert.notEqual(memoryKey(env, alice.id), memoryKey("other", alice.id));
  const local = new Map();
  const storage = {
    getItem: (k) => local.get(k) ?? null,
    setItem: (k, v) => local.set(k, v),
    removeItem: (k) => local.delete(k),
  };
  const route = memoryRoute("codex", "model");
  const key = memoryKey(env, alice.id);
  const first = readMemory(storage, key);
  const note = {
    id: uuid(),
    text: "测试专属段落",
    route,
    time: 1700000000100,
    source: { room: room.id, message: own.messageId },
  };
  writeMemory(storage, first, [note]);
  NodeAssert.throws(() => writeMemory(storage, first, []));
  const fresh = readMemory(storage, key);
  const plan = previewMemory(fresh, route);
  NodeAssert.deepEqual(plan.selected, [note.id]);
  NodeAssert.equal(
    attachMemory(plan, "任务", key, route, fresh),
    "任务\n\n已选助手记忆\n测试专属段落",
  );
  NodeAssert.throws(() => attachMemory(plan, "任务", memoryKey(env, bob.id), route, fresh));
  NodeAssert.throws(() =>
    attachMemory(plan, "任务", key, memoryRoute("antigravity", "model"), fresh),
  );
  NodeAssert.throws(() => attachMemory(plan, "长".repeat(24000), key, route, fresh));
  NodeAssert.throws(() => attachMemory({ ...plan, selected: [uuid()] }, "任务", key, route, fresh));
  NodeAssert.equal(attachMemory({ ...plan, selected: [] }, "任务", key, route, fresh), "任务");
  NodeAssert.deepEqual(readMemory(storage, memoryKey(env, bob.id)).notes, []);
  writeMemory(storage, fresh, []);
  NodeAssert.throws(() => attachMemory(plan, "任务", key, route, readMemory(storage, key)));
  NodeAssert.equal(local.size, 0);
  NodeAssert.throws(() => writeMemory(storage, first, [note, note]));
  NodeAssert.throws(() => writeMemory(storage, first, [{ ...note, text: "  " }]));
  local.set(key, "{broken");
  NodeAssert.throws(() => readMemory(storage, key));
});
test("changing provider, model, API connection or origin requires a fresh decision for every selected note", () => {
  const original = memoryRoute("codex", "model");
  const next = memoryRoute("antigravity", "model");
  const api = { id: uuid(), model: "same", protocol: "chat", base: "https://example.invalid" };
  const apiRoute = (p) => memoryRoute("api", p.id + "/" + p.model, p);
  for (const patch of [
    { id: uuid() },
    { model: "new" },
    { base: "https://other.invalid" },
    { protocol: "responses" },
  ])
    NodeAssert.notEqual(apiRoute(api), apiRoute({ ...api, ...patch }));
  const note = { id: uuid(), text: "第一份", route: original, time: 1700000000100 };
  const second = { ...note, id: uuid(), text: "第二份" };
  const shelf = { key: memoryKey("local", uuid()), notes: [note, second], snapshot: "fixture" };
  const changed = previewMemory(shelf, next);
  NodeAssert.deepEqual(changed.selected, []);
  NodeAssert.equal(changed.confirmed, false);
  NodeAssert.throws(() => attachMemory(changed, "x", shelf.key, next, shelf));
  const chosen = { ...changed, confirmed: true, selected: [note.id] };
  NodeAssert.equal(attachMemory(chosen, "x", shelf.key, next, shelf), "x\n\n已选助手记忆\n第一份");
  const after = { ...shelf, notes: rememberChoice(chosen, shelf) };
  NodeAssert.deepEqual(previewMemory(after, next).selected, [note.id]);
  NodeAssert.equal(previewMemory(after, original).confirmed, false);
  const skipped = { ...shelf, notes: rememberChoice({ ...changed, confirmed: true }, shelf) };
  NodeAssert.equal(previewMemory(skipped, original).confirmed, false);
  NodeAssert.equal(previewMemory(skipped, next).confirmed, false);
  NodeAssert.throws(() => rememberChoice(chosen, { ...shelf, snapshot: "changed" }));
});

test("the local computer strip can identify same-account assistants without copying task content or accepting ambiguous imports", () => {
  const a = assistant("甲"),
    b = assistant("乙");
  const first = at(a),
    second = at(b);
  const room = { ...makeRoom(entry("plan", first, second)), agents: [a, b] };
  const visible = operatorHints([room], "local");
  NodeAssert.deepEqual(visible, [
    { thread: first.threadId, alias: "甲", product: "codex" },
    { thread: second.threadId, alias: "乙", product: "codex" },
  ]);
  NodeAssert.deepEqual(
    operatorHints(
      [
        { ...room, imported: true },
        { ...room, historyOnly: true },
      ],
      "local",
    ),
    [],
  );
  NodeAssert.deepEqual(operatorHints([room], "foreign"), []);
  const conflict = { ...room, entries: [entry("plan", { ...second, threadId: first.threadId })] };
  NodeAssert.deepEqual(operatorHints([room, conflict], "local"), [visible[1]]);
});
