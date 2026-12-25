import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeURL from "node:url";
import * as NodeAssert from "node:assert";
import * as NodeTimersPromises from "node:timers/promises";
import { bundleNative } from "./macos/Packaging/bundle-native.mjs";
import { providerFixtures } from "./verify-providers.mjs";

// When a signed app is supplied, run its exact transport, storage, service and actions.
// The two disposable CLI fixtures live outside the app and never inherit account data.
const app = process.argv[2];
if (app && (!NodePath.isAbsolute(app) || !app.endsWith("/Sine.app"))) {
  throw new Error("Expected a candidate Sine.app");
}
const baseURL = app
  ? NodeURL.pathToFileURL(NodePath.join(app, "Contents/Resources/divano/") + "/")
  : new URL("./", import.meta.url);
const load = (relative) => import(new URL(relative, baseURL));
const { root, start, session, live } = await load("start.mjs");
const { Workspace } = await load("macos/native/workspace.mjs");
const { DesktopStore } = await load("macos/native/store.mjs");
const { handle } = await load("macos/native/actions.mjs");
const { importRoom } = await load("../packages/client-runtime/src/divano/transfer.ts");
const { installationIntent } = await load("macos/native/checks.mjs");

const { strict: assert } = NodeAssert;
assert.equal(installationIntent("帮我检查一下 Antigravity 的安装状态。"), "antigravity");
for (const command of [
  "运行 agy --version",
  "检查 Codex 版本; pwd",
  "查看 Codex 版本\n再运行命令",
  "请查看 Codex 版本并升级",
])
  assert(!installationIntent(command));
const port = 42973;
if (await live(port)) throw new Error("Isolation port busy");
const home = NodeFS.realpathSync(
  NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sine-native-")),
);
const { fake, testAgy, calls, trace } = providerFixtures(home);
const bundle = NodePath.join(home, "rpc.mjs");
let service, desk, state;
const events = [];
function emit(event, d) {
  if (event === "state") state = JSON.parse(JSON.stringify(d));
  else if (event === "issue") throw Error("unexpected issue " + d.op + " " + d.text);
  else events.push({ event, d });
}
function take(event) {
  const i = events.findIndex((m) => m.event === event);
  if (i === -1) return;
  return events.splice(i, 1)[0].d;
}
async function waitFor(fn, what, timeout = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const result = fn();
    if (result) return result;
    await NodeTimersPromises.setTimeout(100);
  }
  console.log(
    "Timeout",
    what,
    state?.activity,
    state?.models.map((m) => m.model),
    state?.rows.map((r) => [r.role, r.state, r.requests?.length]),
    events.map((e) => e.event),
  );
  throw Error("Timed out waiting for " + what);
}
const act = (a) => handle(desk, a);
const codex = { member: "codex", model: "gpt-test", effort: "high" };
const agy = { member: "antigravity", model: "gemini-test-high" };
async function send(text, fields = {}, confirm = null) {
  const nonce = crypto.randomUUID();
  await act({
    op: "begin",
    nonce,
    id: state.id,
    project: state.project,
    text,
    mode: "direct",
    route: codex,
    ...fields,
  });
  const preview = take("preview");
  if (confirm) {
    assert(preview);
    const picks =
      confirm(preview) ?? Object.fromEntries(preview.cards.map((c) => [c.id, c.selected]));
    await act({ op: "confirm", nonce, token: preview.token, picks });
  } else assert(!preview, "single send has no modal");
  const prepared = take("prepared");
  if (prepared) {
    assert.equal(prepared.nonce, nonce);
    const dispatch = { op: "dispatch", nonce, token: prepared.token };
    await act(dispatch);
    await assert.rejects(act(dispatch));
  }
  assert.equal(take("sent").nonce, nonce);
  return prepared;
}
const done = () => state.rows.at(-1)?.state === "completed";
async function open(connect, quotaSummary) {
  const rpc = await connect(await session(home, port), port, () => {});
  desk = new Workspace({
    home,
    rpc,
    emit,
    summary: quotaSummary,
    lost: () => {},
    read: () => new Map(),
  });
  await desk.open();
  await act({ op: "hello", profiles: [], archive: { enabled: false } });
}
try {
  if (!app) await bundleNative(root, bundle);
  const { connect, quotaSummary } = app
    ? await load("macos/native/rpc.mjs")
    : await import(NodeURL.pathToFileURL(bundle));
  process.env.HOME = home;
  NodeFS.mkdirSync(NodePath.join(home, ".codex"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(home, ".codex/auth.json"), "{}");
  service = await start(home, port, { codex: fake, agy: testAgy });
  await open(connect, quotaSummary);
  await waitFor(() => state.models.some((m) => m.model === codex.model), "Codex fixture");
  assert(state.projects.find((p) => p.scratch));
  await send("第一轮");
  await waitFor(done, "initial reply");
  const first = state.rows.at(-1);
  assert.match(first.body, /隔离回放已完成/u);
  assert(NodeFS.readFileSync(calls + ".inputs", "utf8").includes("先用一句话说结论"));
  assert.match(NodeFS.readFileSync(calls + ".effort", "utf8"), /high/u);
  await send("第二轮");
  await waitFor(done, "follow up");
  assert.equal(state.rows.length, 4);
  assert.equal(state.rows.at(-1).thread, first.thread);
  console.log(
    "PASS native ordinary send, routing, follow-up, concise policy, effort, duplicate prevention",
  );
  await act({ op: "login", member: "antigravity" });
  await waitFor(() => state.models.some((m) => m.model === agy.model), "ACP sign in");
  const direct = state.id;
  await send("第三轮", { route: agy });
  const pending = await waitFor(() => state.rows.at(-1)?.requests?.[0], "approval");
  assert.equal(state.id, direct);
  assert.equal(state.activity, "waiting");
  assert.notEqual(state.rows.at(-1).thread, first.thread);
  assert(pending.options.some((o) => o.id === "accept"));
  assert(pending.text.includes("cat"));
  const decision = {
    op: "response",
    id: state.id,
    message: state.rows.at(-1).id,
    request: pending.id,
    token: pending.token,
    decision: "accept",
  };
  await assert.rejects(act({ ...decision, token: "expired" }));
  // Lose the local transport after saving the answer but before the first
  // byte reaches the server. The read on reopen must not submit anything.
  const request = desk.rpc.request;
  let unsent;
  desk.rpc.request = (method, data) => {
    if (method !== "orchestration.dispatchCommand") return request(method, data);
    unsent = data;
    throw Error("offline fixture");
  };
  await assert.rejects(act(decision), /回执/u);
  await desk.close();
  await open(connect, quotaSummary);
  const refreshed = state.rows.at(-1).requests[0];
  assert(refreshed.retry && refreshed.available && refreshed.token !== pending.token);
  await assert.rejects(act(decision));
  await act({ ...decision, token: refreshed.token });
  await assert.rejects(act(decision));
  await waitFor(done, "ACP answer");
  const lookup = { commandId: unsent.commandId, type: unsent.type };
  const status = async (threadId, check) =>
    (
      await desk.rpc.request("orchestration.getThreadProjection", {
        threadId,
        controlChecks: [check],
      })
    ).controlReceipts[0].status;
  assert.equal(await status(unsent.threadId, lookup), "accepted");
  assert.equal(await status(first.thread, lookup), "unknown");
  assert.equal(await status(unsent.threadId, { ...lookup, type: "run.interrupt" }), "unknown");
  console.log("PASS missing ACP answer reopened once, scoped receipt confirms same command ID");
  assert.equal(state.id, direct);
  assert(state.rows.at(-1).body.trim());
  await send("切回原助手");
  await waitFor(done, "return to original model");
  assert.equal(state.rows.at(-1).thread, first.thread);
  assert.equal(state.rows.length, 8);
  console.log(
    "PASS native ACP approval, stale card refused, answer and model switching in original timeline",
  );
  const count = () => NodeFS.readFileSync(calls, "utf8").split("turn/start").length - 1;
  const beforeContext = count();
  const query = {
    id: direct,
    route: codex,
    assistant: state.primary,
    project: state.project,
    mode: "direct",
    nonce: crypto.randomUUID(),
  };
  await act({ ...query, op: "context" });
  const context = take("context");
  const receipt = context.items.find((i) => i.kind === "reply" && i.anchor === decision.message);
  assert(receipt, "the completed ACP answer must be selectable");
  await act({
    ...query,
    op: "applyContext",
    choice: {
      token: context.token,
      mode: "fresh",
      pins: [{ text: "仅用模拟数据" }],
      items: [{ ...receipt, text: "仅引用此前确认的段落" }],
    },
  });
  const preparedContext = take("contextApplied").choice;
  assert.equal(count(), beforeContext);
  await send("在新分支核实", { contexts: { [state.primary]: preparedContext } }, (preview) => {
    assert.equal(preview.cards.length, 1);
    assert.equal(preview.cards[0].mode, "fresh");
    assert.match(preview.cards[0].body, /仅用模拟数据/u);
  });
  await waitFor(done, "fresh service thread");
  const fork = state.rows.at(-1);
  assert.equal(state.id, direct);
  assert.notEqual(fork.thread, first.thread);
  assert.equal(fork.references[0].anchor, decision.message);
  const contextInput = () =>
    NodeFS.readFileSync(calls + ".inputs", "utf8")
      .trim()
      .split("\n")
      .at(-1);
  assert.match(contextInput(), /仅引用此前确认的段落/u);
  await send("在这条分支持续检查");
  await waitFor(done, "follow up after handoff");
  assert.equal(state.rows.at(-1).thread, fork.thread);
  assert.match(contextInput(), /仅用模拟数据/u);
  assert(!contextInput().includes("仅引用此前确认的段落"));
  assert.equal(count(), beforeContext + 2);
  await act({ op: "export", kind: "room", id: direct });
  const exported = take("export").text;
  assert(!exported.includes("仅引用此前确认的段落") && !exported.includes("仅用模拟数据"));
  console.log(
    "PASS explicit ACP to Codex handoff, new native thread, pinned boundary, one-shot source and export isolation",
  );
  const before = count();
  await desk.close();
  await open(connect, quotaSummary);
  await waitFor(done, "resume");
  assert.equal(state.id, direct);
  assert.equal(state.rows.length, 12);
  assert.equal(state.rows.at(-1).thread, fork.thread);
  assert(state.contexts.some((x) => x.count === 1));
  assert.equal(count(), before);
  console.log("PASS durable histories, reconnect without a second dispatch");
  await waitFor(() => state.models.some((m) => m.model === codex.model), "models");
  await send("检查 Codex 的安装状态");
  const check = state.rows.at(-1);
  assert(check.localCheck.scope);
  await act({
    op: "checkDecision",
    decision: "always",
    id: state.id,
    message: check.id,
    token: check.localCheck.token,
  });
  const read = take("inspect");
  assert.equal(read.target, "codex");
  await act({
    op: "checkResult",
    target: read.target,
    token: read.token,
    result: "已验证",
    ok: true,
  });
  await send("查看 Codex 版本");
  const second = take("inspect");
  assert(second?.token);
  assert.notEqual(second.token, read.token);
  await act({
    op: "checkResult",
    target: second.target,
    token: second.token,
    result: "版本",
    ok: true,
  });
  assert.equal(count(), before);
  assert.equal(state.grants.length, 1);
  await act({ op: "revoke", grant: state.grants[0].id });
  await send("检查 Codex 的安装状态");
  const third = state.rows.at(-1);
  assert(third.localCheck && !take("inspect"));
  await act({
    op: "checkDecision",
    decision: "reject",
    id: state.id,
    message: third.id,
    token: third.localCheck.token,
  });
  console.log(
    "PASS fixed read-only check, repeat without asking, revoke and refuse, no provider turn",
  );
  await act({ op: "select", id: "" });
  const project = NodePath.join(home, "sample");
  NodeFS.mkdirSync(project);
  await act({ op: "folder", path: project });
  const shared = take("folder").id;
  assert(shared !== state.scratch);
  await send("检查 Codex 版本", { project: shared });
  const own = state.rows.at(-1);
  assert(own.localCheck);
  await act({
    op: "checkDecision",
    decision: "always",
    id: state.id,
    message: own.id,
    token: own.localCheck.token,
  });
  const scanned = take("inspect");
  await act({
    op: "checkResult",
    target: scanned.target,
    token: scanned.token,
    result: "本机",
    ok: true,
  });
  await act({ op: "select", id: direct });
  await send("检查 Codex 版本");
  assert(state.rows.at(-1).localCheck && !take("inspect"));
  await act({ op: "select", id: "" });
  await send("检查 Codex 版本", { project: shared });
  const granted = take("inspect");
  assert(granted);
  await act({
    op: "checkResult",
    target: granted.target,
    token: granted.token,
    result: "本机",
    ok: true,
  });
  NodeFS.writeFileSync(NodePath.join(home, ".codex/new-login"), "{}");
  NodeFS.renameSync(
    NodePath.join(home, ".codex/new-login"),
    NodePath.join(home, ".codex/auth.json"),
  );
  await send("检查 Codex 版本");
  assert(state.rows.at(-1).localCheck && !take("inspect"));
  assert.equal(before, count());
  console.log(
    "PASS project selection, grant survives new conversation, project and account changes invalidate it",
  );
  await act({ op: "select", id: "" });
  await act({ op: "memory", owner: state.primary });
  const memory = take("memory");
  await act({
    op: "saveMemory",
    owner: memory.owner,
    note: "",
    text: "仅当前助手可读",
    remember: true,
    route: codex,
    version: memory.version,
  });
  const bound = take("memory");
  assert(bound.notes[0].bound);
  await send("带入记忆");
  await waitFor(done, "remember");
  assert(
    NodeFS.readFileSync(calls + ".inputs", "utf8")
      .split("\n")
      .at(-2)
      .includes("仅当前助手可读"),
  );
  let changed;
  await act({
    op: "hello",
    archive: { enabled: false },
    profiles: [
      {
        id: crypto.randomUUID(),
        model: "api-test",
        name: "Local",
        protocol: "chat",
        base: "http://127.0.0.1",
        levels: [],
      },
    ],
  });
  assert(state.projects.some((p) => p.scratch) && state.projects.some((p) => p.id === shared));
  const api = state.models.find((m) => m.member === "api");
  const prepared = await send("切换连接", { route: api }, (preview) => {
    assert(preview.changing);
    assert.equal(preview.cards[0].selected.length, 0);
    changed = preview;
  });
  assert(!prepared.turns[0].body.includes("仅当前助手可读"));
  const turn = prepared.turns[0];
  const response = {
    op: "apiResult",
    id: state.id,
    message: turn.id,
    thread: turn.threadId,
    ok: true,
    text: "模拟的 API 回复",
  };
  await act(response);
  await assert.rejects(act(response));
  assert.equal(state.rows.at(-1).body, response.text);
  assert(changed);
  await act({ op: "memory", owner: state.primary });
  assert(!take("memory").notes[0].bound);
  const again = await send("同一模型正常发送", { route: api });
  const next = again.turns[0];
  assert(!next.body.includes("仅当前助手可读"));
  await act({ ...response, message: next.id, thread: next.threadId });
  await send("切回前一个模型", {}, (preview) => {
    assert(preview.changing);
    assert.deepEqual(preview.cards[0].selected, []);
  });
  await waitFor(done, "switch after opt-out");
  console.log("PASS no repeated approval after declining memory; switching back asks again");
  console.log(
    "PASS owner-scoped memory, route change review without preselection, API turn receipt and duplicate guard",
  );
  await assert.rejects(act({ op: "dropMemory", owner: state.primary, version: "stale" }));
  await act({ op: "select", id: "" });
  const make = (name) => ({
    id: "",
    name,
    member: "codex",
    model: "gpt-test",
    effort: "medium",
    face: "berry",
    wave: "pulse",
    duty: "只读核对",
  });
  await act({ op: "savePerson", person: make("界面") });
  await act({ op: "savePerson", person: make("测试") });
  const people = state.people;
  await assert.rejects(act({ op: "savePerson", person: { ...people[0], wave: "sine" } }));
  const ids = ["codex", ...people.map((p) => p.id)];
  // Exercise creation and the first real round through the packaged local service.
  // The providers are isolated fixtures. Only the two explicitly picked people should run.
  const fresh = async (fields) => {
    const id = crypto.randomUUID();
    await act({ op: "newTopic", origin: state.id, id, ...fields });
    assert.equal(state.id, id);
    assert.equal(state.provisional, true);
    assert.equal(state.draft, "");
    assert.equal(state.rows.length, 0);
    return id;
  };
  const initialCount = count();
  const firstChat = await fresh({ assistant: ids[1] });
  await act({
    op: "draft",
    id: firstChat,
    text: "保留在单聊",
    route: codex,
    project: shared,
    assistant: ids[1],
  });
  const firstGroup = await fresh({ name: "设计组", members: ids });
  const contact = state.rooms.find((r) => r.id === firstGroup).contact;
  const secondGroup = await fresh({ source: firstGroup, contact });
  assert.equal(state.rooms.find((r) => r.id === secondGroup).contact, contact);
  assert.deepEqual(state.groupMembers, ids);
  assert.equal(count(), initialCount);
  await act({ op: "memory", owner: ids[1] });
  const localMemory = take("memory");
  await act({
    op: "saveMemory",
    owner: ids[1],
    note: "",
    text: "新群不可见的个人记忆",
    remember: true,
    route: codex,
    version: localMemory.version,
  });
  assert(take("memory").notes[0].bound);
  await send("只分给指定两人", { mode: "both", selected: ids.slice(1) }, (preview) => {
    assert.deepEqual(
      preview.cards.map((card) => card.name),
      people.map((p) => p.name),
    );
    assert(preview.cards.every((card) => !card.notes.length));
    assert.equal(count(), initialCount);
  });
  await waitFor(
    () => state.rows.length === 3 && state.rows.slice(1).every((r) => r.state === "completed"),
    "named group replies",
  );
  assert.equal(count(), initialCount + 2);
  assert(!NodeFS.readFileSync(calls + ".inputs", "utf8").includes("新群不可见的个人记忆"));
  assert.equal(state.title, "只分给指定两人");
  assert.equal(state.provisional, false);
  assert.equal(state.id, secondGroup);
  const groupThreads = state.rows.slice(1).map((r) => r.thread);
  assert.equal(new Set(groupThreads).size, 2);
  await act({ op: "select", id: firstChat });
  assert.equal(state.project, shared);
  assert.equal(state.draft, "保留在单聊");
  assert.equal(state.route.effort, "high");
  await send("保留在单聊", { assistant: ids[1] });
  await waitFor(done, "first pre-created private reply");
  assert.equal(state.id, firstChat);
  assert.equal(state.title, "保留在单聊");
  assert(!groupThreads.includes(state.rows.at(-1).thread));
  await act({ op: "memory", owner: ids[1] });
  const cleanupNotes = take("memory");
  await act({
    op: "dropMemory",
    owner: ids[1],
    version: cleanupNotes.version,
    note: cleanupNotes.notes[0].id,
  });
  take("memory");
  await act({ op: "select", id: firstGroup });
  assert.equal(state.rows.length, 0);
  await act({ op: "select", id: "" });
  console.log(
    "PASS named group 2 of 3, no creation calls, private memory and project isolation, first sends and independent threads",
  );
  const assignments = Object.fromEntries(ids.map((key, n) => [key, "任务 " + n]));
  const jobCount = count();
  await send(
    "分工练习",
    { project: shared, mode: "split", selected: ids, roster: ids, assignments },
    (preview) => {
      assert.equal(preview.cards.length, 3);
      assert.equal(count(), jobCount);
      for (const [i, card] of preview.cards.entries()) assert(card.body.includes("任务 " + i));
    },
  );
  await waitFor(
    () => state.rows.length === 4 && state.rows.slice(1).every((r) => r.state === "completed"),
    "three replies",
  );
  assert.equal(count(), jobCount + 3);
  const workers = state.rows.slice(1);
  assert.equal(new Set(workers.map((w) => w.thread)).size, 3);
  const group = state.id;
  await send(
    "复核遗漏",
    {
      mode: "review",
      selected: [ids[1], ids[2]],
      sources: { [ids[1]]: workers[2].id, [ids[2]]: workers[1].id },
    },
    (preview) => {
      assert.equal(preview.cards.length, 2);
      assert(preview.cards[0].body.includes(workers[2].name));
    },
  );
  await waitFor(
    () => state.rows.length === 7 && state.rows.slice(5).every((r) => r.state === "completed"),
    "reviews",
  );
  assert.equal(state.id, group);
  assert.equal(count(), jobCount + 5);
  await send("请给拆分建议", { mode: "outline" }, (preview) => {
    assert.equal(preview.cards.length, 1);
  });
  await waitFor(done, "host");
  assert.equal(count(), jobCount + 6);
  assert(!workers.some((w) => w.thread === state.rows.at(-1).thread));
  await send("", { mode: "digest" }, (preview) => {
    assert.equal(preview.cards.length, 1);
  });
  await waitFor(done, "digest");
  assert.equal(count(), jobCount + 7);
  console.log(
    "PASS shared project, three explicit assistants, reciprocal reviews and two manual host turns",
  );
  await act({ op: "select", id: direct });
  const native = desk.store.room(direct);
  const originalEntries = native.entries.length;
  const migratedHome = NodePath.join(home, "from09");
  const ref = native.environmentId + ":" + first.thread;
  const legacy = new Map([
    ["divano:rooms:v4:" + direct, JSON.stringify(native)],
    ["divano:assistants:v2", JSON.stringify(people)],
    [
      "t3code:composer-drafts:v1",
      JSON.stringify({ state: { draftsByThreadKey: { [ref]: { prompt: "未发出的草稿" } } } }),
    ],
  ]);
  const migration = new DesktopStore(migratedHome, native.environmentId, () => legacy);
  try {
    const drafts = migration.list("oldDraft:");
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0].room, direct);
    assert.equal(migration.room(direct).legacyDraft, true);
    assert.equal(migration.get("assistants")[0].wave, people[0].wave);
    assert.equal(migration.get("migration").drafts, 1);
    assert.equal(migration.get("draft:" + direct), null);
    assert.equal(state.presets.length, 14);
    assert(state.presets.some((x) => x.id === "OpenAI" && x.protocol === "responses"));
    console.log(
      "PASS migrated old draft remains unsent and blocks archival, immutable avatars and API presets",
    );
  } finally {
    migration.close();
  }
  await send("拆分建议", { mode: "outline" }, (preview) => {
    assert.equal(preview.cards.length, 1);
  });
  await waitFor(done, "mixed host");
  const chairman = state.rows.at(-1).thread;
  await send("同一对话补充任务", { mode: "both", selected: [ids[0], ids[1]] }, (preview) => {
    assert.equal(preview.cards.length, 2);
  });
  await waitFor(
    () => state.rows.slice(-2).every((r) => r.state === "completed"),
    "mixed named assistant",
  );
  assert.equal(
    new Set([chairman, first.thread, ...state.rows.slice(-2).map((r) => r.thread)]).size,
    4,
  );
  await act({ op: "export", kind: "room", id: direct });
  const file = take("export").text;
  assert(
    !file.includes("localCheck") && !file.includes("grant:") && !file.includes("仅当前助手可读"),
  );
  assert.throws(() => importRoom(file, native.environmentId, []));
  const loaded = importRoom(file, native.environmentId, [], true).room;
  assert(loaded.imported && loaded.entries.length === originalEntries + 2);
  const forged = JSON.parse(file);
  forged.room.entries[0].packets[0].agentId = ids[1];
  assert.throws(() => importRoom(JSON.stringify(forged), native.environmentId, [], true));
  assert.throws(() => importRoom(file, native.environmentId, [native], true));
  console.log(
    "PASS combined direct, chair and named-assistant references, no grants or memory, forged ID and duplicate refused",
  );
  await act({ op: "quota", member: "codex", enabled: false });
  assert(!state.quotas.find((x) => x.id === "codex").enabled);
  await act({ op: "quota", member: "codex", enabled: true });
  assert(state.quotas.find((x) => x.id === "codex").enabled);
  console.log("PASS account quota toggles and fresh data");
  await act({ op: "select", id: "" });
  const goalText = "核对虚构清单";
  const who = state.primary;
  const beforeGoal = count();
  const raw = (text, route, fields = {}) =>
    act({
      op: "begin",
      id: state.id,
      nonce: crypto.randomUUID(),
      project: state.project,
      assistant: who,
      mode: "direct",
      route,
      text,
      ...fields,
    });
  for (const route of [codex, agy])
    for (const command of [
      "/goal verify local fixture",
      "/goal pause",
      "/goal resume",
      "/goal clear",
    ])
      await assert.rejects(raw(command, route), /持续目标/u);
  await assert.rejects(raw("检查", api, { mode: "goal", goalAction: "set", acceptance: "报告" }));
  await assert.rejects(raw("检查", codex, { mode: "goal", goalAction: "set", acceptance: "" }));
  await assert.rejects(raw("", agy, { mode: "goal", goalAction: "pause" }));
  assert.equal(count(), beforeGoal);
  assert(!take("preview") && !take("prepared"));
  console.log(
    "PASS all eight raw goal inputs, missing criteria, unsupported API and ACP pause blocked",
  );
  await act({
    op: "draft",
    id: "",
    text: "普通草稿，正文引用 /goal clear",
    route: codex,
    assistant: who,
    project: state.project,
  });
  {
    const set = desk.store.set;
    const n = desk.rooms().length;
    desk.store.set = function (key, value) {
      if (key === "selected") throw Error("simulated drive full");
      return set.call(this, key, value);
    };
    try {
      await assert.rejects(
        send(
          goalText,
          { mode: "goal", goalAction: "set", acceptance: "不会发出", assistant: who },
          () => {},
        ),
        /drive full/u,
      );
    } finally {
      desk.store.set = set;
    }
    assert.equal(desk.rooms().length, n);
    assert.equal(desk.store.get("draft:").text, "普通草稿，正文引用 /goal clear");
    assert.equal(desk.active.size, 0);
    assert.equal(count(), beforeGoal);
    assert(!take("sent"));
    console.log(
      "PASS selection write rolls back job, draft and receipt together, zero provider calls",
    );
  }
  await send(
    goalText,
    { mode: "goal", goalAction: "set", acceptance: "交付一项结果", budget: 100, assistant: who },
    (p) => {
      assert.equal(p.cards.length, 1);
      assert.deepEqual(p.cards[0].notes, []);
    },
  );
  await waitFor(() => state.goals[0]?.status === "active", "active goal");
  assert(state.goals[0].canControl);
  assert.equal(state.goals[0].budget, 100);
  assert.equal(state.goals[0].used, 120);
  assert.equal(state.draft, "普通草稿，正文引用 /goal clear");
  await assert.rejects(
    raw("", codex, {
      mode: "goal",
      goalAction: "clear",
      thread: state.goals[0].id,
      goalKey: "stale",
    }),
  );
  await assert.rejects(
    raw("", agy, {
      mode: "goal",
      goalAction: "pause",
      thread: state.goals[0].id,
      goalKey: state.goals[0].key,
    }),
  );
  const control = async (action) => {
    const g = state.goals[0];
    await send(
      "",
      { mode: "goal", assistant: who, goalAction: action, goalKey: g.key, thread: g.id },
      (p) => {
        assert.equal(p.cards.length, 1);
      },
    );
  };
  const pauseWorking = async () => {
    await control("pause");
    await waitFor(
      () => state.goals[0]?.status === "paused" && !state.goals[0].working,
      "paused goal",
    );
  };
  await pauseWorking();
  const afterPause = count();
  assert.equal(afterPause, beforeGoal + 1);
  NodeFS.writeFileSync(NodePath.join(home, ".codex/renewal"), "{}");
  NodeFS.renameSync(NodePath.join(home, ".codex/renewal"), NodePath.join(home, ".codex/auth.json"));
  await act({ op: "reconcile", id: state.id });
  const renewed = state.goals[0];
  const currentLogin = desk.cfg.providers.find((x) => x.instanceId === "codex").auth;
  assert(!currentLogin.email && currentLogin.deskAccountTag);
  assert(renewed.rebindToken && !renewed.canControl);
  await act({ op: "rebindGoal", id: state.id, thread: renewed.id, token: renewed.rebindToken });
  assert(state.goals[0].canControl && state.goals[0].status === "paused");
  assert.equal(count(), afterPause);
  console.log("PASS same-account renewal rechecks the paused goal without executing another turn");
  await control("resume");
  await waitFor(() => state.goals[0]?.status === "active", "resumed goal");
  await pauseWorking();
  await control("clear");
  await waitFor(() => !state.goals.length && done(), "cleared goal");
  const inputs = NodeFS.readFileSync(calls + ".inputs", "utf8");
  assert.equal(count(), beforeGoal + 2);
  assert(
    !inputs.includes("/goal pause") &&
      !inputs.includes("/goal clear") &&
      !inputs.includes("/goal resume"),
  );
  console.log(
    "PASS native goal set, read, pause, resume and clear on the original thread. Only set and resume start a turn",
  );
  await act({ op: "select", id: "" });
  await waitFor(
    () => state.models.some((m) => m.model === agy.model && m.goals),
    "ACP advertises goal",
  );
  await send(
    "只核对本轮虚构记录",
    { mode: "goal", goalAction: "set", acceptance: "提供一项记录", assistant: who, route: agy },
    () => {},
  );
  const ask = await waitFor(() => state.rows.at(-1)?.requests?.[0], "ACP goal approval");
  assert.equal(state.goals[0]?.member, "antigravity");
  assert(!state.goals[0].canControl);
  await act({
    op: "response",
    id: state.id,
    message: state.rows.at(-1).id,
    request: ask.id,
    token: ask.token,
    decision: "accept",
  });
  await waitFor(() => done() && state.goals.length === 0, "ACP goal finished");
  assert.match(NodeFS.readFileSync(trace, "utf8"), /\/goal /u);
  console.log(
    "PASS ACP goal only when advertised, ordinary approval retained and goal ends with its turn",
  );
  // The owner can set a goal for one team member without adding a recipient.
  await act({ op: "select", id: group });
  const originalWorker = workers[1];
  const target = state.goalActors.find((actor) => actor.id === ids[1]);
  assert.equal(target.model, codex.model);
  const groupCount = count();
  const choice = { member: target.member, model: target.model, effort: target.effort };
  await assert.rejects(
    raw("  /goal pause", choice, { mode: "both", selected: [target.id] }),
    /持续目标/u,
  );
  await assert.rejects(
    raw("请分工", choice, {
      mode: "split",
      selected: [target.id],
      assignments: { [target.id]: "\n /goal resume" },
    }),
    /持续目标/u,
  );
  assert.equal(count(), groupCount);
  await send(
    "检查这一项",
    {
      mode: "goal",
      goalAction: "set",
      route: choice,
      assistant: target.id,
      acceptance: "文字一行",
    },
    (preview) => {
      assert.equal(preview.cards.length, 1);
      assert.equal(preview.cards[0].name, target.name);
    },
  );
  await waitFor(() => state.goals[0]?.status === "active", "one team goal");
  assert.equal(state.goals[0].id, originalWorker.thread);
  const elected = state.goals[0];
  await send(
    "",
    {
      mode: "goal",
      goalAction: "clear",
      assistant: target.id,
      route: choice,
      thread: elected.id,
      goalKey: elected.key,
    },
    () => {},
  );
  await waitFor(() => !state.goals.length && done(), "clear only selected goal");
  assert.equal(count(), groupCount + 1);
  console.log("PASS same-account team goal addresses only the selected worker");

  await act({ op: "select", id: "" });
  for (const delivered of [true, false]) {
    await act({ op: "select", id: "" });
    const held = delivered ? "fixture-hold-manual-delivered" : "fixture-hold-manual-dropped";
    const base = count();
    await send(held, { preview: true }, () => {});
    await waitFor(() => state.rows.at(-1)?.state === "running", "manual stop fixture running");
    const delays = [];
    for (let i = 0; i < 40; i++) {
      const started = performance.now();
      await act({ op: "reconcile", id: state.id });
      delays.push(performance.now() - started);
      assert.equal(state.rows.at(-1)?.state, "running");
      assert.equal(state.reading, false);
    }
    const p95 = delays.toSorted((a, b) => a - b)[Math.ceil(delays.length * 0.95) - 1];
    assert(p95 < 5000);
    assert.equal(count(), base + 1);
    console.log(
      "PASS 40 active local service reconciliations without dispatch, p95",
      Math.ceil(p95),
      "ms",
    );
    const progress = state.rows.at(-1);
    const stop = { op: "stop", id: state.id, message: progress.id, runId: progress.runId };
    const sendRequest = desk.rpc.request;
    let dropped;
    desk.rpc.request = (method, data) => {
      if (method !== "orchestration.dispatchCommand") return sendRequest(method, data);
      dropped = data;
      throw Error("offline fixture");
    };
    await assert.rejects(act(stop), /停止/u);
    desk.rpc.request = sendRequest;
    await act({ op: "reconcile", id: state.id });
    const retry = state.rows.at(-1);
    assert(retry.canStop && retry.stopToken);
    await act({ ...stop, stopToken: retry.stopToken });
    await assert.rejects(act(stop));
    await waitFor(() => state.rows.at(-1)?.state === "interrupted", "manual interrupt");
    assert.equal(
      await status(progress.thread, { commandId: dropped.commandId, type: dropped.type }),
      "accepted",
    );
    const task = state.rows.at(-1);
    assert(task.canRepair && task.issueToken);
    await act({
      op: "draft",
      id: state.id,
      text: "本机未发送的草稿",
      route: codex,
      assistant: who,
      project: state.project,
    });
    assert.equal(task.resumable, delivered);
    const strategy = task.resumable ? "resume" : "repair";
    await send(
      "只补剩余一项",
      { mode: strategy, message: task.id, issueToken: task.issueToken },
      (p) => {
        assert.equal(p.cards.length, 1);
        assert.equal(p.cards[0].name, task.name);
        assert(!p.cards[0].body.includes(held));
        assert.equal(count(), base + 1);
      },
    );
    await waitFor(done, "manual follow up");
    assert.equal(state.draft, "本机未发送的草稿");
    assert.equal(state.rows.at(-1).thread, progress.thread);
    assert.equal(NodeFS.readFileSync(calls + ".inputs", "utf8").split(held).length, 2);
    assert.equal(count(), base + 2);
    assert.equal(state.rooms.find((r) => r.id === state.id).unresolved, 1);
    await act({ op: "resolve", id: state.id, message: progress.id, token: task.issueToken });
    assert.equal(state.rooms.find((r) => r.id === state.id).unresolved, 0);
    console.log(
      "PASS local run interruption, manual",
      strategy,
      "no replay, draft retained, explicit closure",
    );
  }
  // Inspect the actual service projection and directory. Checking just the title
  // in a mocked launch request misses names reconstructed from the first message.
  for (const goal of [false, true]) {
    const id = await fresh({ assistant: who, route: codex });
    assert.equal(state.project, state.scratch);
    await act({ op: "flag", id, key: "private", value: true });
    if (goal) {
      await send(
        "example-private-objective",
        { mode: "goal", goalAction: "set", acceptance: "有一条结果", assistant: who },
        () => {},
      );
      await waitFor(() => state.goals[0]?.status === "active", "private goal");
    } else {
      await send("example-private-message", { assistant: who });
      await waitFor(done, "private direct reply");
    }
    const room = desk.store.room(id);
    const packet = room.entries.at(-1).packets[0];
    const { title, worktreePath } = desk.projected.get(packet.threadId).thread;
    assert.equal(title, "私密话题");
    assert.equal(NodePath.dirname(worktreePath), room.workspace);
    assert.match(
      NodePath.basename(worktreePath),
      /^\d{4}-\d{2}-\d{2}-[a-f0-9]{8}(?:[a-f0-9]{24}(?:-[a-f0-9]{8})?)?$/u,
    );
    assert(NodeFS.lstatSync(worktreePath).isDirectory());
  }
  console.log(
    "PASS private direct and goal launches keep the first message out of titles and scratch paths",
  );
} finally {
  await desk?.close();
  if (service?.exitCode === null && !service.killed) {
    service.kill("SIGTERM");
    await new Promise((ok) => service.once("exit", ok));
  }
  NodeFS.rmSync(home, { recursive: true, force: true });
}
