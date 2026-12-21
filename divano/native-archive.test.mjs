import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert";
import { ArchiveQueue, eligible, noteFor, retention, sensitive } from "./macos/native/archive.mjs";
const { strict: assert } = NodeAssert;
const { test } = NodeTest;
const t = 1713794800123;
const now = t + retention + 1;
const room = {
  id: crypto.randomUUID(),
  revision: crypto.randomUUID(),
  goal: "项目调整",
  environmentId: "local",
};
const v = {
  rows: [
    { id: "x", role: "user", time: t - 500, body: "能做什么？" },
    {
      id: "y",
      role: "assistant",
      time: t,
      name: "助手",
      state: "completed",
      body: "已经完成。\n下一步再检查。",
      detail: "RAW TOOL TRACE",
    },
    { localOnly: true, role: "assistant", state: "completed", body: "PRIVATE FORM" },
  ],
  time: t,
};
test("archive uses strict inactivity, not browsing or pin time", () => {
  assert(!eligible(room, v, t + retention, false));
  assert(eligible(room, v, t + retention + 1, false));
  for (const key of [
    "pinned",
    "private",
    "archived",
    "imported",
    "excluded",
    "historyOnly",
    "legacyDraft",
  ])
    assert(!eligible({ ...room, [key]: true }, v, now, false), key);
  for (const key of ["pending", "uncertain", "activeCount"])
    assert(!eligible(room, { ...v, [key]: 1 }, now, false));
  assert(!eligible(room, v, now, true));
  assert(!eligible({ ...room, restored: now }, v, now, false));
  assert(!eligible(room, { ...v, rows: [{ localCheck: true }] }, now, false));
});
test("notes exclude private content and tool events and do not run embedded markup", () => {
  const full = noteFor(room, v),
    brief = noteFor(room, v, true);
  assert.equal(full.contentId, brief.contentId);
  assert.notEqual(full.checksum, brief.checksum);
  assert.match(full.text, /能做什么/u);
  assert.doesNotMatch(brief.text, /能做什么/u);
  assert.doesNotMatch(full.text, /PRIVATE|TRACE/u);
  assert.match(full.text, /下一步再检查/u);
  for (const word of [
    "+86 131 0000 0000",
    "１２３４５６",
    "验证码",
    "aa@example.invalid",
    "sk-abcdefg",
    "Authorization = example",
    "密码",
    "012 345",
    "![A](url)",
    "138\u200b00000000",
  ]) {
    assert(sensitive(word), word);
    assert(!noteFor({ ...room, title: word }, v));
    assert(!noteFor(room, { ...v, rows: [{ role: "user", body: word }] }, true));
  }
  assert(!noteFor({ ...room, containsAttachment: true }, v));
});
function setup() {
  let r = { ...room },
    draft = false;
  const work = [],
    ledger = new Map();
  const c = {
    archive: { enabled: true, root: "vault", summary: false },
    loaded: true,
    rooms: () => [r],
    view: () => v,
    draft: () => draft,
    store: {
      room: () => r,
      get: (k) => ledger.get(k),
      set: (k, x) => ledger.set(k, x),
      environment: "local",
      save: (next) => {
        r = { ...next, revision: crypto.randomUUID() };
      },
    },
    refreshRoom: async () => {},
    publish: () => {},
    emit: (_, x) => work.push(x),
  };
  return {
    q: new ArchiveQueue(c, () => now),
    c,
    work,
    read: () => r,
    change: (values) => c.store.save({ ...r, ...values }),
    makeDraft: () => {
      draft = true;
    },
  };
}
const receipt = (x) => ({ ...x, file: x.month + "/" + x.id + "-" + x.contentId + ".md", ok: true });
test("private assignments block both archive formats even if the visible reply omits the citation", async () => {
  for (const summary of [false, true]) {
    const { q, c, change, work } = setup();
    c.archive.summary = summary;
    const entries = [
      {
        text: "共同目标",
        packets: [
          { body: "普通任务" },
          { body: "核对资料\n笔记引用　演示.md · 第 3 行\n> 已经完成。" },
        ],
      },
      { text: "下一步", packets: [{ body: "汇总" }] },
    ];
    // Previously saved conversations have no room-level restriction flag.
    change({ entries });
    await q.scan();
    assert.equal(work.length, 0);
    assert.equal(q.candidates()[0]?.blocked, true);
    entries[0].packets[1].body = "验证码";
    await q.scan();
    assert.equal(work.length, 0);
    entries[0].packets[1].body = "核对普通资料";
    await q.scan();
    assert.equal(work.length, 1);
  }
});
test("no move before verified receipt, failed writes may be retried", async () => {
  const { q, read, work, change } = setup();
  await q.scan();
  await q.scan();
  assert.equal(work.length, 1);
  assert(!read().archived);
  await q.receipt({ ...receipt(work[0]), checksum: "bad" });
  assert(read().archiveError);
  assert(!read().archived);
  await q.scan();
  assert.equal(work.length, 2);
  await q.receipt(receipt(work[1]));
  assert(read().archived);
  change({ archived: false, restored: now });
  await q.scan();
  assert(!read().archived);
  change({ restored: t });
  await q.scan();
  assert(!read().archived);
  assert.equal(work.length, 3);
  assert.equal(work[2].previous, work[1].checksum);
  await q.receipt({ ...receipt(work[2]), ok: false });
  assert(!read().archived);
  await q.scan();
  assert.equal(work[3].contentId, work[1].contentId);
  await q.receipt(receipt(work[3]));
  assert(read().archived);
});
test("a late acknowledgement after consent changes cannot archive or create a receipt", async () => {
  const s = setup();
  await s.q.scan();
  s.c.archive = { ...s.c.archive, enabled: false };
  await s.q.receipt(receipt(s.work[0]));
  assert(!s.read().archived);
  s.c.archive = { ...s.c.archive, enabled: true };
  await s.q.scan();
  assert.equal(s.work[1].previous, "");
});
test("writes cannot hide a new message, draft or a newly private room", async () => {
  for (const apply of [
    (s) => s.change({ private: true }),
    (s) => s.change({ goal: "有新消息" }),
    (s) => s.makeDraft(),
  ]) {
    const s = setup();
    await s.q.scan();
    apply(s);
    await s.q.receipt(receipt(s.work[0]));
    assert(!s.read().archived);
  }
});

test("unbroken prose, line breaks and a trailing private address keep the same archive boundary", () => {
  const prose = "测".repeat(56000);
  assert.equal(sensitive(prose), false);
  assert.ok(sensitive(prose + "@example.test"));
  assert.ok(sensitive(" ".repeat(1000) + "\n  $ command"));
  assert.ok(!sensitive(" @example.test"));
});
