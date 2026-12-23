import * as NodeAssert from "node:assert";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import { handle } from "./macos/native/actions.mjs";
import { DesktopStore, uuid } from "./macos/native/store.mjs";
import { Workspace } from "./macos/native/workspace.mjs";
import { proposeRound } from "./macos/native/proposal.mjs";
import { primaryBotId } from "../packages/client-runtime/src/divano/profiles.ts";

const assert = NodeAssert.strict;
const { test } = NodeTest;
const route = { member: "codex", model: "test" };
const base = { name: "设计", face: "tide", wave: "pulse", duty: "核对界面", ...route };

function fixture(t) {
  const home = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sine-contacts-")),
  );
  let state;
  const events = [],
    calls = [];
  const c = new Workspace({
    home,
    emit: (key, data) => {
      if (key === "state") state = data;
      else events.push([key, data]);
    },
    rpc: {
      request(name) {
        calls.push(name);
        throw Error("unexpected remote call");
      },
      close() {},
    },
    summary: () => ({ status: "offline", groups: [] }),
  });
  c.cfg = {
    settings: { providerInstances: {} },
    providers: [
      {
        instanceId: "codex",
        driver: "codex",
        installed: true,
        enabled: true,
        auth: { status: "authenticated", type: "chatgpt" },
        models: [{ slug: route.model, name: "Test", options: [] }],
      },
    ],
  };
  c.store = new DesktopStore(home, "test", () => new Map());
  c.scratch = uuid();
  c.projects.set(c.scratch, { id: c.scratch, name: "临时", workspaceRoot: home, scratch: true });
  c.loaded = true;
  c.waitingForHello = false;
  c.publish();
  t.after(async () => {
    await c.close();
    NodeFS.rmSync(home, { recursive: true, force: true });
    assert.deepEqual(calls, []);
    assert.ok(events.every(([e]) => ["saved", "draftFlushed"].includes(e)));
  });
  const act = (op, args = {}) => handle(c, { op, ...args });
  const save = async (person) => {
    const requestId = uuid();
    await act("savePerson", { person, requestId });
    const [, reply] = events.at(-1);
    assert.equal(reply.requestId, requestId);
    return reply.id;
  };
  const create = async (args) => {
    const id = uuid();
    await act("newTopic", { id, origin: c.selected, ...args });
    assert.equal(c.selected, id);
    return id;
  };
  return { c, act, save, create, state: () => state };
}
test("local topics isolate unsent drafts and routes; resume by assistant id without provider calls", async (t) => {
  const { c, act, save, create, state } = fixture(t);
  const id = await save(base);
  await act("draft", { id: "", text: "原来的草稿", assistant: primaryBotId, route });
  const a = await create({ assistant: id });
  assert.equal(state().draft, "");
  assert.equal(state().assistant, id);
  assert.equal(state().provisional, true);
  assert.equal(state().project, c.scratch);
  assert.deepEqual(state().route, route);
  await act("draft", { id: a, text: "甲", route, assistant: id });
  const b = await create({ assistant: id });
  await act("draft", { id: b, text: "乙", route, assistant: id });
  await act("select", { id: a });
  assert.equal(state().draft, "甲");
  assert.equal(state().rooms.filter((r) => r.assistant === id).length, 2);
  const contact = state().contacts.find((p) => p.id === "person:" + id);
  assert.equal(contact.last, a);
  await act("select", { id: "" });
  assert.equal(state().draft, "原来的草稿");
  await act("select", { id: b });
  assert.equal(state().draft, "乙");
  c.unsavedDrafts.add(b);
  await assert.rejects(create({ assistant: id }), /草稿/u);
  assert.equal(c.rooms().length, 2);
  assert.equal(c.selected, b);
});

test("group keys are independent of names and membership; only roster can receive", async (t) => {
  const { c, act, save, create, state } = fixture(t);
  const id = await save(base);
  const other = await save({ ...base, name: "复核" });
  const members = ["codex", id];
  const a = await create({ name: "发布", members });
  const contact = state().rooms.find((r) => r.id === a).contact;
  assert.deepEqual(state().groupMembers, members);
  await act("draft", { id: a, text: "只留在第一个话题" });
  const b = await create({ name: "发布", members });
  const second = state().rooms.find((r) => r.id === b).contact;
  assert.notEqual(contact, second);
  assert.equal(state().draft, "");
  await assert.rejects(create({ source: a, contact: second }));
  const d = await create({ source: a, contact });
  assert.deepEqual(state().groupMembers, members);
  assert.equal(state().draft, "");
  assert.equal(state().rooms.find((r) => r.id === d).contact, contact);
  assert.equal(state().roster[0].id, id);
  assert.equal(state().contacts.find((x) => x.id === contact).last, d);
  await assert.rejects(create({ name: "错误", members: [id, id] }));
  await assert.rejects(create({ name: "错误", members: ["codex", uuid()] }));
  const data = { id: d, text: "核验", mode: "both", selected: [other], routes: {} };
  for (const recipient of [other, "antigravity"]) {
    assert.throws(
      () => proposeRound(c, { ...data, selected: [recipient] }, c.projects.get(c.scratch)),
      /本群成员/u,
    );
  }
  await act("contact", { contact, key: "pinned", value: true });
  assert.equal(state().contacts.find((x) => x.id === contact).pinned, true);
  await act("contact", { contact, key: "section", value: "开发" });
  assert.equal(state().contacts.find((x) => x.id === contact).section, "开发");
  assert.equal(state().contacts.find((x) => x.id === contact).pinned, false);
  assert.equal(state().contacts.find((x) => x.id === second).section, "");
  await act("contact", { contact, key: "hidden", value: true });
  const before = c.view.bind(c);
  c.view = (r) => ({ ...before(r), pending: r.id === a ? 1 : 0 });
  await assert.rejects(act("contact", { contact, key: "hidden", value: true }), /暂不能隐藏/u);
  await act("contact", { contact, key: "hidden", value: false });
  assert.equal(state().contacts.find((x) => x.id === contact).hidden, false);
  assert.equal(c.store.room(d).entries.length, 0);
  assert.equal(c.store.get("draft:" + a).text, "只留在第一个话题");
});

test("copies get a fresh owner; local unbound profiles cannot dispatch or enter groups", async (t) => {
  const { c, act, save, create, state } = fixture(t);
  const original = await save(base);
  const copy = await save({
    ...base,
    name: "另一位",
    workspace: "forbidden",
    secrets: "forbidden",
    grant: "forbidden",
  });
  assert.notEqual(original, copy);
  const person = state().people.find((p) => p.id === copy);
  assert.deepEqual(person, { ...base, id: copy, name: "另一位" });
  await assert.rejects(save({ ...base, name: "小弦" }));
  await assert.rejects(save({ ...base, name: "设计 " }));
  const id = await save({ unbound: true, face: "iris", wave: "square", name: "待定", duty: "" });
  assert.equal(
    state().people.some((p) => p.id === id),
    false,
  );
  assert.equal(state().unbound[0].id, id);
  await assert.rejects(create({ assistant: id }));
  await assert.rejects(create({ name: "内部", members: [id, original] }));
  await assert.rejects(save({ ...base, name: "待定" }));
  await assert.rejects(save({ ...base, id, name: "待定" }), /头像/u);
  await save({ ...base, id, name: "待定", face: "iris", wave: "square" });
  assert.deepEqual(state().unbound, []);
  await create({ assistant: id });
  assert.equal(state().assistant, id);
  await act("deletePerson", { person: { id } });
  assert.equal(state().contacts.find((p) => p.assistant === id).removed, true);
  await assert.rejects(create({ assistant: id }));
  assert.ok(c.store.room(c.selected));
});

test("legacy groups don't coalesce, imports stay unassigned, last visit survives reopen", async (t) => {
  const { c, act, create, state } = fixture(t);
  const original = await create({ members: ["codex", "antigravity"], name: "临时" });
  const room = c.store.room(original);
  delete room.groupId;
  delete room.groupName;
  delete room.groupMembers;
  c.store.save(room);
  const other = c.store.save({ ...room, id: uuid(), revision: "" });
  const imported = c.store.save({ ...room, id: uuid(), revision: "", imported: true });
  await act("select", { id: original });
  const key = "group:" + original;
  const next = await create({ source: original, contact: key });
  await act("select", { id: original });
  await act("select", { id: other.id });
  c.store.close();
  c.store = new DesktopStore(c.home, "test", () => {
    throw Error("unexpected migration");
  });
  await act("select", { id: imported.id });
  assert.equal(state().rooms.find((r) => r.id === imported.id).contact, "");
  assert.equal(state().contacts.filter((p) => p.group).length, 2);
  assert.equal(state().contacts.find((p) => p.id === key).last, original);
  assert.equal(state().rooms.find((r) => r.id === next).contact, key);
  await assert.rejects(create({ source: imported.id, contact: "group:" + imported.id }));
});

test("provisional topic locks its own project and refuses stale commands", async (t) => {
  const { c, act, create, state } = fixture(t);
  const a = await create({ assistant: primaryBotId, route });
  const project = uuid();
  c.projects.set(project, {
    id: project,
    name: "工程",
    workspaceRoot: c.home + "/project",
    scratch: false,
  });
  await act("draft", { id: a, project, text: "工程草稿", route });
  await assert.rejects(act("newTopic", { id: uuid(), origin: "", assistant: primaryBotId, route }));
  const b = await create({ assistant: primaryBotId, route });
  assert.equal(state().project, c.scratch);
  await act("select", { id: a });
  assert.equal(state().project, project);
  assert.equal(state().draft, "工程草稿");
  await act("draft", { id: b, text: "迟到的草稿", project });
  assert.equal(c.store.room(b).projectId, c.scratch);
  await assert.rejects(act("newTopic", { id: b, origin: a, assistant: primaryBotId, route }));
  await assert.rejects(act("draft", { id: a, text: "", project: uuid() }));
  assert.equal(c.store.room(a).projectId, project);
  assert.equal(c.store.get("draft:" + a).text, "工程草稿");
});

test("rejected project change never poisons navigation; real storage faults still block it", async (t) => {
  const { c, act, create } = fixture(t);
  const a = await create({ assistant: primaryBotId, route });
  const b = await create({ assistant: primaryBotId, route });
  await act("draft", { id: b, text: "原样保留", route });
  await assert.rejects(
    act("draft", { id: b, project: uuid(), text: "不能写到错误的目录" }),
    /项目/u,
  );
  assert.equal(c.unsavedDrafts.has(b), false);
  assert.equal(c.store.get("draft:" + b).text, "原样保留");
  await act("select", { id: a });
  const set = c.store.set.bind(c.store);
  c.store.set = (key, value) => {
    if (key === "draft:" + a) throw Error("simulated disk failure");
    set(key, value);
  };
  await assert.rejects(act("draft", { id: a, text: "保存失败", project: c.scratch }));
  c.store.set = set;
  assert.equal(c.unsavedDrafts.has(a), true);
  await assert.rejects(act("draft", { id: a, project: uuid(), text: "无效项目" }));
  await assert.rejects(act("select", { id: b }), /草稿/u);
  await act("draft", { id: a, text: "重试成功", project: c.scratch });
  await act("select", { id: b });
});

test("valid emoji clusters work in all directory labels, while invisible controls and normalized duplicates fail", async (t) => {
  const { c, act, create, save, state } = fixture(t);
  const id = await save({ ...base, name: "🧑🏽‍💻 开发" });
  const designer = await save({ ...base, name: "👩‍🎨 设计" });
  const members = [id, designer];
  const group = await create({ name: "🏳️‍🌈 视觉", members });
  const contact = "group:" + c.store.room(group).groupId;
  await act("contact", { contact, key: "section", value: "👩‍💻 研发" });
  assert.equal(state().contacts.find((x) => x.id === contact).section, "👩‍💻 研发");
  assert.deepEqual(
    state().roster.map((p) => p.name),
    ["🧑🏽‍💻 开发", "👩‍🎨 设计"],
  );
  for (const name of [
    "小\u200D弦",
    "小\u200C弦",
    "\u202E测试",
    "测试\u200B",
    "游离\u200D",
    "ab\uFEFFc",
  ]) {
    await assert.rejects(save({ ...base, name }));
    await assert.rejects(create({ name, members }));
    await assert.rejects(act("contact", { contact, key: "section", value: name }));
  }
  await save({ ...base, name: "设计1" });
  await assert.rejects(save({ ...base, name: "设计①" }));
  await create({ assistant: id });
  assert.equal(state().assistant, id);
});

test("primary assistant never borrows a custom model or a stale provider from another contact", async (t) => {
  const { c, act, save, create, state } = fixture(t);
  c.cfg.providers[0].models.push({ slug: "second", name: "second", options: [] });
  c.store.set("lastChoice", { member: "api", model: uuid() + "/retired" });
  const a = await create({ assistant: primaryBotId, route });
  await act("draft", { id: a, text: "A", route: { member: "codex", model: "second" } });
  const id = await save(base);
  await create({ assistant: id });
  assert.equal(state().route.model, "test");
  assert.equal(state().primaryRoute.model, "second");
  await assert.rejects(create({ name: "没选模型", members: [primaryBotId, id] }));
  await create({ name: "显式指定", members: [primaryBotId, id], route });
  assert.equal(state().roster.find((p) => p.id === primaryBotId).model, "test");
  c.cfg.providers[0].models.pop();
  c.publish();
  assert.equal(state().primaryRoute.model, "test");
});

test("built-in section names cannot become duplicate groups and edits are acknowledged", async (t) => {
  const { act, save, state } = fixture(t);
  const contact = "person:" + (await save(base));
  const edit = (value) => act("contact", { key: "section", contact, value, requestId: uuid() });
  await edit("自选");
  await assert.rejects(edit(" 置顶 "));
  assert.equal(state().contacts.find((p) => p.id === contact).section, "自选");
  await edit("最近");
  assert.equal(state().contacts.find((p) => p.id === contact).section, "");
});

test("unavailable blank or provisional project survives edits and blocks send and context until reselected", async (t) => {
  const { c, act, create, state } = fixture(t);
  for (const id of ["", await create({ assistant: primaryBotId, route })]) {
    await act("select", { id });
    const project = uuid();
    c.projects.set(project, {
      id: project,
      name: "工程",
      workspaceRoot: c.home + "/gone",
      scratch: false,
    });
    await act("draft", { id, project, text: "工程草稿", route });
    c.projects.delete(project);
    c.publish();
    assert.equal(state().project, "");
    assert.equal(state().draft, "工程草稿");
    await act("draft", { id, project: "", text: "失效后保存", route, flushToken: uuid() });
    const next = await create({ assistant: primaryBotId, route });
    await act("select", { id });
    assert.equal(state().project, "");
    assert.equal(state().draft, "失效后保存");
    for (const op of ["begin", "context"]) {
      for (const requestProject of ["", c.scratch, undefined]) {
        await assert.rejects(
          act(op, {
            id,
            mode: "direct",
            project: requestProject,
            text: "禁止发送",
            route,
            nonce: uuid(),
            assistant: primaryBotId,
          }),
          /工作目录/u,
        );
        assert.ok(!c.preparing && !c.batch);
      }
    }
    await act("draft", { id, text: "改选成功", project: c.scratch, route });
    await act("select", { id: next });
    await act("select", { id });
    assert.equal(state().project, c.scratch);
    assert.equal(state().draft, "改选成功");
  }
});

test("offline provisional choice cannot fall back to the previous still-connected folder", async (t) => {
  const { c, act, create, state } = fixture(t);
  const id = await create({ assistant: primaryBotId, route });
  await act("draft", { id, project: "", text: "离线新稿", route });
  c.publish();
  assert.equal(c.store.room(id).projectId, c.scratch);
  assert.equal(state().project, "");
  assert.equal(state().draft, "离线新稿");
  await act("draft", { id, text: "继续编辑" });
  c.publish();
  assert.equal(state().project, "");
  await act("draft", { id, text: "明确选择", project: c.scratch });
  c.publish();
  assert.equal(state().project, c.scratch);
});

test("legacy draft list masks a newly private topic without overwriting the original title", async (t) => {
  const { c, create, state } = fixture(t);
  const id = await create({ assistant: primaryBotId, route });
  const draft = uuid();
  c.store.set("oldDraft:" + draft, { id: draft, room: id, prompt: "只在点击后查看" });
  c.store.save({ ...c.store.room(id), title: "不显示的私密题目", private: true });
  c.publish();
  assert.equal(state().oldDrafts[0].title, "私密话题");
  assert.equal(c.store.room(id).title, "不显示的私密题目");
  c.store.save({ ...c.store.room(id), private: false });
  c.publish();
  assert.equal(state().oldDrafts[0].title, "不显示的私密题目");
});

test("template save and import reject hidden controls before creating a team", async (t) => {
  const { c, act } = fixture(t);
  const book = {
    name: "组\u202e一",
    codex: "开发",
    antigravity: "复核",
    acceptance: "核对",
    steps: ["检查"],
    review: "both",
  };
  await assert.rejects(act("team", { book }));
  for (const version of [1, 2]) {
    await assert.rejects(
      act("import", {
        kind: "team",
        text: JSON.stringify({ format: "divano-desk/team/" + version, book }),
      }),
    );
  }
  assert.equal(c.store.list("team:").length, 0);
  await act("team", { book: { ...book, name: "👩🏽‍💻研发组" } });
  assert.equal(c.store.list("team:").length, 1);
});

test("native namespace lookups preserve insertion order and literal prefix semantics", (t) => {
  const { c } = fixture(t);
  const prefix = "test:v1:项目_%:";
  const keys = [
    prefix + "3",
    prefix + "1",
    prefix + "2",
    "test:v1:项目abc:",
    prefix.slice(0, -1) + ";other",
    prefix,
    prefix + "𐀀",
    "test:unrelated",
  ];
  for (const [i, k] of keys.entries()) c.store.set(k, { id: i });
  c.store.set(keys[1], { id: 20 });
  assert.deepEqual(
    c.store.list(prefix).map((v) => v.id),
    [0, 2, 5, 6, 20],
  );
  for (const query of ["", "test", "test:", prefix, prefix.slice(0, -1), "notfound:"]) {
    const old = c.store.db
      .prepare("SELECT data FROM native WHERE substr(key,1,length(?))=? ORDER BY rowid")
      .all(query, query);
    assert.deepEqual(
      c.store.list(query),
      old.map((v) => JSON.parse(v.data)),
    );
  }
});

test("empty project binding survives an empty draft, a flush and SQLite reopen", async (t) => {
  const { c, act, create, state } = fixture(t);
  for (const id of ["", await create({ assistant: primaryBotId, route })]) {
    await act("select", { id });
    const project = uuid();
    c.projects.set(project, {
      id: project,
      name: "工程",
      workspaceRoot: c.home + "/gone",
      scratch: false,
    });
    await act("draft", { id, text: "", project, route });
    c.projects.delete(project);
    c.publish();
    assert.equal(state().project, "");
    await act("draft", { id, text: "", project: "", route, flushToken: uuid() });
    c.store.close();
    c.store = new DesktopStore(c.home, "test", () => new Map());
    await act("select", { id });
    assert.equal(state().draft, "");
    assert.equal(state().project, "");
    for (const op of ["begin", "context"]) {
      await assert.rejects(
        act(op, {
          id,
          mode: "direct",
          project: c.scratch,
          text: "核对",
          route,
          nonce: uuid(),
          assistant: primaryBotId,
        }),
        /工作目录/u,
      );
      assert.ok(!c.preparing && !c.batch);
    }
    await act("draft", { id, text: "", project: c.scratch, route });
    c.publish();
    assert.equal(state().project, c.scratch);
  }
});
