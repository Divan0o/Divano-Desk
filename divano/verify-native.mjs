import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeURL from "node:url";
import * as NodeAssert from "node:assert";
import * as NodeTimersPromises from "node:timers/promises";
import { Workspace } from "./macos/native/workspace.mjs";
import { DesktopStore } from "./macos/native/store.mjs";
import { bundleNative } from "./macos/Packaging/bundle-native.mjs";
import { providerFixtures } from "./verify-providers.mjs";
import { root, start, session, live } from "./start.mjs";
import { handle } from "./macos/native/actions.mjs";
import { importRoom } from "../apps/web/src/divano/transfer.ts";
import { installationIntent } from "./macos/native/checks.mjs";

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
const { fake, testAgy, calls } = providerFixtures(home);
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
  await bundleNative(root, bundle);
  const { connect, quotaSummary } = await import(NodeURL.pathToFileURL(bundle));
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
  await act(decision);
  await assert.rejects(act(decision));
  await waitFor(done, "ACP answer");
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
  const before = count();
  await desk.close();
  await open(connect, quotaSummary);
  await waitFor(done, "resume");
  assert.equal(state.id, direct);
  assert.equal(state.rows.length, 8);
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
} finally {
  await desk?.close();
  if (service?.exitCode === null && !service.killed) {
    service.kill("SIGTERM");
    await new Promise((ok) => service.once("exit", ok));
  }
  NodeFS.rmSync(home, { recursive: true, force: true });
}
