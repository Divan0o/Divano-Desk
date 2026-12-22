import * as NodeCrypto from "node:crypto";
import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert";
import { titleOf } from "./macos/native/timeline.mjs";
import {
  graphemePrefix,
  graphemePrefixByCodePoints,
  graphemePrefixNonEmpty,
  graphemeSuffix,
} from "../packages/shared/src/graphemePrefix.ts";
import {
  ArchiveQueue,
  archiveFailureMessages,
  eligible,
  noteFor,
  retention,
  sensitive,
  sensitiveReason,
  sensitiveReasons,
} from "./macos/native/archive.mjs";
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
    archive: { enabled: true, root: "vault", summary: false, generation: crypto.randomUUID() },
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
    select(id, change) {
      change?.();
      c.selected = id;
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

test("development text stays eligible, privacy signals inside developer text still block", () => {
  for (const normal of [
    "完成于 2026 年",
    "版本发布年份 2026",
    "发布于 2026",
    "发布于：2026",
    "发布于2026",
    "发布于\u3000２０２６。",
    "更新于 2026",
    "完成于 2026",
    "创建于 2026",
    "归档于 2026",
    "发布于 2026 年",
    "发布于 2026-12-21",
    "2026-12-21",
    "2026-12",
    "2026-12-21 #1234",
    "2026年12月22日",
    "发布于 2026年12月22日",
    "2026年1月5日",
    "2026年01月05日",
    "2026 年 12 月 22 日",
    "２０２６年１２月２２日",
    "2026年12月",
    "2026年1月",
    "2024年2月29日",
    "2000年2月29日",
    "2026年4月30日",
    "2026年12月22日 窗口 1920x1080",
    "2026年12月22日 #1234",
    "buffer size 1024",
    "宽度 1024",
    "1024 字节",
    "build 1024",
    "Build 1024",
    "build: 1024",
    "build：1024",
    "build=1024",
    "ｂｕｉｌｄ\u3000１０２４",
    "构建 1024",
    "构建号：1024",
    "build number 1024",
    "尺寸 1920x1080",
    "尺寸 1920×1080",
    "尺寸：１９２０ｘ１０８０。",
    "尺寸1920x1080",
    "窗口 1366×768",
    "窗口 1366 x 768",
    "窗口：１３６６×７６８；",
    "窗口1366×768",
    "窗口 1366×768px",
    "分辨率 1920x1080",
    "resolution: 1366×768",
    "3000ms",
    "3000 ms",
    "3000毫秒",
    "3000\u3000毫秒",
    "３０００ｍｓ",
    "3000s",
    "3000sec",
    "3000秒",
    "（3000ms）",
    "耗时：3000ms。",
    "超时 3000ms",
    "延迟 3000 ms",
    "#1234",
    "# 1234",
    "＃１２３４",
    "GitHub #1234",
    "GitHub#1234",
    "github #1234",
    "GitHub：#1234",
    "PR #1234",
    "Issue #2345",
    "修复 #1234。",
    "参见 GitHub #1234、PR #2345。",
    "发布于 2026，build 1024，GitHub #1234，#5678，3000ms，尺寸 1920x1080，窗口 1366×768。",
    "pin",
    "pin tab",
    "pin\ntab",
    "pin codec",
    "pin=true",
    "pin 是置顶的意思",
    "pin this note",
    "pinned",
    "unpin",
    "alpine",
    "PR #1234 pin",
    "pin PR #1234",
    "手机端修复 PR #1234",
    "手机页面 3000ms",
    "phone UI issue #1234",
    "电话组件 PR #1234",
    "短信页面 #1234",
    "修复短信 #1234",
    "iphone #1234",
    "127.0.0.1:41873",
    "http://127.0.0.1:8080/a",
    "IP 192.168.1.1",
    "服务端口 8080",
    "localhost:41873",
    "method_prepare_components_for_application",
    "检查\n" + String.fromCharCode(96).repeat(3) + "js\n2+2\n" + String.fromCharCode(96).repeat(3),
  ])
    assert.equal(sensitive(normal), false, normal);
  for (const secret of [
    "2026",
    "1024",
    "12345",
    "123456",
    "123456ms",
    "123456 毫秒",
    "123456s",
    "超时 123456ms",
    "123456 字节",
    "１２３４５６",
    "012 345",
    "验证码 2026",
    "验证码 PR #1234",
    "验证码 #1234",
    "验\u200b证码 #1234",
    "验证码 发布于 2026",
    "PIN #1234",
    "ＰＩＮ\u3000＃１２３４",
    "P\u200bIN #1234",
    "pin #1234",
    "pin: #1234",
    "pin是 #1234",
    "pin为 #1234",
    "pin\n#1234",
    "pin：＃１２３４",
    "pin    #1234",
    "Pin: #1234",
    "pIn = #1234",
    "pin\t#\t1234",
    "pin:#1234",
    "pin=#1234",
    "pin\n1234",
    "pin： 1234",
    "pin＝＃１２３４",
    "pin: 3000ms",
    "pin是 1024字节",
    "pin\n3000ms",
    "pin 2026年12月22日",
    "p\u200bin: #1234",
    "pin 1234",
    "pin: 1234",
    "pin=1234",
    "PIN",
    "PIN码",
    "PIN 码 1024",
    "pin码",
    "pin 码",
    "输入pin码",
    "pin code",
    "pin\ncode",
    "pincode",
    "重置 PIN",
    "2026年0月",
    "2026年00月",
    "2026年13月",
    "2026年 13月",
    "2026年13月22日",
    "2026年02月29日",
    "2026年02月 29日",
    "1900年02月29日",
    "2026年04月31日",
    "2026年12月32日",
    "2026年12月 32日",
    "2026年12月0日",
    "2026年12月00日",
    "2026年12月220日",
    "2026年12月 123日",
    "2026年120月22日",
    "2026年 123月",
    "2026年012月",
    "12026年12月22日",
    "20260年12月22日",
    "2026年12月22日1234",
    "2026年12月12345",
    "2026年12月22日 1920x1080",
    "2026年12月22日 1234",
    "2026年12月22日 13800000000",
    "2026年12月22日-56789",
    "138-2026年12月22日",
    "2026年12月22日 验证码 #1234",
    "2026年12月22日 pin: #1234",
    "安全码 #1234",
    "安全码 3000ms",
    "动态码 #1234",
    "密码 #1234",
    "密码 窗口 1366×768",
    "令牌 #1234",
    "令牌 build 1024",
    "OTP: 8080",
    "手机号 13800000000",
    "手机 #1234",
    "手机：＃１２３４",
    "手机\n#1234",
    "手机\u3000#1234",
    "手机尾号 1234",
    "手机：尾号 #1234",
    "手\u200b机 #1234",
    "电话 #1234",
    "电话：＃１２３４",
    "电话\n#1234",
    "电话尾号 #1234",
    "phone: #1234",
    "ｐｈｏｎｅ：＃１２３４",
    "phone\n#1234",
    "短信码 #1234",
    "短信码：＃１２３４",
    "短信\n码 #1234",
    "短\u200b信码 #1234",
    "登录码 #1234",
    "校验码 #1234",
    "校验码：＃１２３４",
    "请核对 138 0000 0000",
    "1234-56789",
    "１２３４－５６７８９",
    "#1234-56789",
    "1234-#56789",
    "PR #1234-56789",
    "GitHub #1234-56789",
    "1234#5678",
    "1234 #5678",
    "1234   #5678",
    "##1234",
    "#0123",
    "#1234 5678",
    "123 4567ms",
    "123  4567ms",
    "1234-5678ms",
    "1234-5678 3000ms",
    "1234-5678 #1234",
    "123456 3000ms",
    "123456 #1234",
    "build 123456",
    "build 01024",
    "build 1024-56789",
    "3000ms-56789",
    "发布于 20260",
    "发布于 2026-56789",
    "发布于 2026，2026",
    "build 1024\n1024",
    "窗口 1234",
    "窗口1234",
    "分辨率 1920",
    "1920x1080",
    "1366×768",
    "尺寸 1920x123456",
    "尺寸 1920×123456",
    "窗口 1366×123456",
    "窗口 123456×768",
    "尺寸 1920×0123",
    "尺寸 0192×1080",
    "尺寸 1920×1080×2",
    "窗口 1366×768 1234",
    "192.168.100.100123456",
    "127.0.0.1:8181 13800000000",
    "端口 99999",
    "localhost:99999",
    "127.0.0.1:99999",
    "192.168.1.19999",
    "192.168.1.1.2",
    "PR #1234 13800000000",
    "PR #123456",
    "GitHub #123456",
    "#123456",
    "GitHub #1234，1234-56789",
    "build 1024，13800000000",
    "3000ms，aa@example.invalid",
    "窗口 1366×768，![A](url)",
    "尺寸 1920x1080，笔记引用 私人",
    "3000ms，端口 99999",
    "GitHub #1234，192.168.1.1.2",
    "笔记引用 私人",
    "2026-12-21 密码",
    "安全表单",
    "端口 8080 代码 283947",
    "Bearer test-placeholder",
    String.fromCharCode(96).repeat(3) + "js\napi_key = 'placeholder'\n",
    "https://localhost:8080?a=1&token=test",
    "http://127.0.0.1:8080/a?token=test",
    "qP7Ae8RsT3kL9bZm1GdYx4hW5vN2fCu0E",
  ])
    assert.equal(sensitive(secret), true, secret);
  assert.equal(sensitiveReason("令牌 #1234"), sensitiveReasons.credential);
  assert.equal(sensitiveReason("PIN #1234"), sensitiveReasons.code);
  assert.equal(sensitiveReason("pin: #1234"), sensitiveReasons.code);
  assert.equal(sensitiveReason("pin：＃１２３４"), sensitiveReasons.code);
  assert.equal(sensitiveReason("安全码 #1234"), sensitiveReasons.code);
  assert.equal(sensitiveReason("验证码 #1234"), sensitiveReasons.code);
  assert.equal(sensitiveReason("动态码 #1234"), sensitiveReasons.code);
  assert.equal(sensitiveReason("手机 #1234"), sensitiveReasons.contact);
  assert.equal(sensitiveReason("手机：＃１２３４"), sensitiveReasons.contact);
  assert.equal(sensitiveReason("手机尾号 1234"), sensitiveReasons.contact);
  assert.equal(sensitiveReason("电话 #1234"), sensitiveReasons.contact);
  assert.equal(sensitiveReason("phone: #1234"), sensitiveReasons.contact);
  assert.equal(sensitiveReason("短信码 #1234"), sensitiveReasons.code);
  assert.equal(sensitiveReason("登录码 #1234"), sensitiveReasons.code);
  assert.equal(sensitiveReason("校验码 #1234"), sensitiveReasons.code);
  assert.equal(sensitive("手机" + " ".repeat(20000) + "#1234"), true);
  assert.equal(sensitive("手机" + " ".repeat(20000) + "端修复 PR #1234"), false);
  assert.equal(sensitive("phone: #".repeat(5000) + "x"), false);
  assert.equal(sensitive(" ".repeat(20000) + "3000ms"), false);
  assert.equal(sensitive("pin" + " ".repeat(20000)), false);
  assert.equal(sensitive("pin" + " ".repeat(20000) + "this note"), false);
  assert.equal(sensitive("pin" + "\n".repeat(20000) + "#1234"), true);
  assert.equal(sensitive("pin" + " ".repeat(20000) + "#1234"), true);
  assert.equal(sensitive("pin" + " ".repeat(20000) + "code"), true);
  assert.equal(sensitive("pin ".repeat(5000) + "this note"), false);
  assert.equal(sensitive("pin: #".repeat(5000) + "x"), false);
  assert.equal(sensitive("2026年" + " ".repeat(20000) + "12月"), false);
  assert.equal(sensitive("PR ".repeat(10000) + "#1234"), false);
  assert.equal(sensitive("build " + " ".repeat(20000) + "1024"), true);
  assert.equal(sensitive("1".repeat(20000) + "3000ms"), true);
  assert.equal(sensitive("1" + " ".repeat(20000) + "验证码 #1234"), true);
  assert.equal(noteFor({ ...room, restricted: true }, v), undefined);
  assert.equal(
    noteFor(
      { ...room, restricted: true, title: "GitHub #1234" },
      { ...v, rows: [{ role: "user", state: "completed", body: "3000ms，build 1024" }] },
    ),
    undefined,
  );
});

test("temporary editing blocks the scan, write handoff and late success separately", async () => {
  for (const step of ["scan", "write", "ack"]) {
    const f = setup();
    f.c.selected = room.id;
    if (step === "scan") f.c.editing = room.id;
    if (step === "write")
      f.c.refreshRoom = async () => {
        f.c.editing = room.id;
      };
    await f.q.scan();
    if (step === "ack") {
      assert.equal(f.work.length, 1);
      f.c.editing = room.id;
      await f.q.receipt(receipt(f.work[0]));
    } else assert.equal(f.work.length, 0, step);
    assert(!f.read().archived);
    assert.equal(f.c.selected, room.id);
  }
});

test("archive acknowledgement reports a safe reason without exposing a path or moving the conversation", async () => {
  for (const [failure, expected] of [
    ["permissions", /权限/],
    ["missing", /找不到/],
    ["changed", /变|修改|一致/],
    ["raw/path/error", /失败/],
  ]) {
    const f = setup();
    await f.q.scan();
    await f.q.receipt({ ...receipt(f.work[0]), ok: false, failure });
    assert(!f.read().archived);
    assert.equal(f.read().archiveError, failure.startsWith("raw") ? "other" : failure);
    assert.match(archiveFailureMessages[f.read().archiveError], expected);
    assert.doesNotMatch(f.read().archiveError, /raw|path/);
    assert.doesNotMatch(f.read().archiveError, /0600|0400/);
    assert.equal(f.c.store.get("note:" + f.c.archive.root + ":" + f.work[0].contentId), undefined);
  }
  const f = setup();
  await f.q.scan();
  await f.q.receipt({ ...receipt(f.work[0]), ok: false, deferred: true });
  assert(!f.read().archived && !f.read().archiveError);
  assert.equal(f.c.store.get("note:" + f.c.archive.root + ":" + f.work[0].contentId), undefined);
  assert.match(archiveFailureMessages.permissions, /知识库目录授权/);
  assert.match(archiveFailureMessages.permissions, /原归档文件权限/);
  assert.doesNotMatch(archiveFailureMessages.permissions, /0600|0400/);
});
test("deferred post-write receipt persists ledger entry, switches to summary verify, and rejects forged acknowledgements", async () => {
  const f = setup();
  f.c.selected = room.id;
  await f.q.scan();
  assert.equal(f.work.length, 1);
  assert.equal(f.work[0].previous, "");
  const ledgerKey = "note:" + f.c.archive.root + ":" + f.work[0].contentId;
  await f.q.receipt({ ...receipt(f.work[0]), deferred: true });
  assert(!f.read().archived);
  assert.equal(f.c.selected, room.id);
  assert(!f.read().archiveError);
  assert.deepEqual(f.c.store.get(ledgerKey), {
    file: f.work[0].month + "/" + f.work[0].id + "-" + f.work[0].contentId + ".md",
    checksum: f.work[0].checksum,
  });

  // Switching from full to summary-only keeps the same contentId and must verify the old file checksum.
  f.c.archive = { ...f.c.archive, summary: true };
  await f.q.scan();
  assert.equal(f.work.length, 2);
  assert.equal(f.work[1].contentId, f.work[0].contentId);
  assert.notEqual(f.work[1].checksum, f.work[0].checksum);
  assert.equal(f.work[1].previous, f.work[0].checksum);

  // Missing file on the next real read-back blocks archiving and preserves the ledger receipt.
  await f.q.receipt({ ...receipt(f.work[1]), ok: false, failure: "missing" });
  assert(!f.read().archived);
  assert.equal(f.read().archiveError, "missing");
  assert.equal(f.c.store.get(ledgerKey).checksum, f.work[0].checksum);

  // Returning the new summary checksum instead of the real file checksum is rejected without losing the receipt.
  await f.q.scan();
  assert.equal(f.work[2].previous, f.work[0].checksum);
  await f.q.receipt({ ...receipt(f.work[2]), checksum: f.work[2].checksum });
  assert(!f.read().archived);
  assert.equal(f.read().archiveError, "changed");
  assert.equal(f.c.store.get(ledgerKey).checksum, f.work[0].checksum);

  // Only a matching real read-back of the original full file checksum archives the room.
  await f.q.scan();
  assert.equal(f.work[3].previous, f.work[0].checksum);
  await f.q.receipt({ ...receipt(f.work[3]), checksum: f.work[0].checksum });
  assert(f.read().archived);
  assert.equal(f.c.selected, "");
  assert.equal(f.c.store.get(ledgerKey).checksum, f.work[0].checksum);

  // Late editing or draft during receipt still records the real file receipt before deferring.
  for (const mode of ["editing", "draft"]) {
    const s = setup();
    s.c.selected = room.id;
    await s.q.scan();
    if (mode === "editing") s.c.editing = room.id;
    else s.makeDraft();
    await s.q.receipt(receipt(s.work[0]));
    assert(!s.read().archived, mode);
    assert.equal(s.c.selected, room.id, mode);
    const key = "note:" + s.c.archive.root + ":" + s.work[0].contentId;
    assert.equal(s.c.store.get(key).checksum, s.work[0].checksum, mode);
    s.c.archive = { ...s.c.archive, summary: true };
    await s.q.scan();
    assert.equal(s.work.length, 1, mode);
  }

  // Reject forged, replayed, expired, root-mismatched, wrong-path, non-boolean ok, and revoked receipts.
  for (const scenario of [
    "forgedToken",
    "expired",
    "mutatedRoot",
    "payloadRoot",
    "wrongFile",
    "truthyOk",
    "revoked",
  ]) {
    let clock = now;
    const s = setup();
    s.q.now = () => clock;
    await s.q.scan();
    const ack = receipt(s.work[0]);
    const key = "note:" + s.c.archive.root + ":" + s.work[0].contentId;
    if (scenario === "forgedToken") {
      await s.q.receipt({ ...ack, token: "forged-token" });
    } else if (scenario === "expired") {
      clock = now + 90001;
      await s.q.receipt(ack);
    } else if (scenario === "mutatedRoot") {
      s.c.archive.root = "other-vault";
      await s.q.receipt(ack);
    } else if (scenario === "payloadRoot") {
      await s.q.receipt({ ...ack, root: "other-vault" });
    } else if (scenario === "wrongFile") {
      await assert.rejects(() => s.q.receipt({ ...ack, file: "2026-12/wrong.md" }));
    } else if (scenario === "truthyOk") {
      await s.q.receipt({ ...ack, ok: "true" });
    } else if (scenario === "revoked") {
      s.c.archive = { ...s.c.archive, enabled: false };
      await s.q.receipt(ack);
    }
    assert(!s.read().archived, scenario);
    assert.equal(s.c.store.get(key), undefined, scenario);
    assert.equal(s.c.store.get("note:other-vault:" + s.work[0].contentId), undefined, scenario);
  }
});
test("archive block reasons are bounded and never repeat a private value", () => {
  const f = setup();
  const hidden = "098765";
  f.change({ entries: [{ text: "计划", packets: [{ body: "验证码 " + hidden }] }] });
  const item = f.q.candidates()[0];
  assert(item.blocked && item.reason && !item.reason.includes(hidden) && item.reason.length < 100);
  f.change({ entries: [], restricted: true, restrictedReason: hidden });
  const legacy = f.q.candidates()[0];
  assert(legacy.blocked && !legacy.reason.includes(hidden));
});

test("title, progress and summary cuts preserve complete glyphs and archived text is not normalized", () => {
  for (const glyph of ["𠮷", "🌳", "🇨🇳", "🧑‍💻", "👨‍👨‍👧‍👧", "e\u0301", "☃️", "👩🏽‍🔧"]) {
    const head = "字".repeat(63);
    assert.equal(titleOf({ ...room, title: head + glyph }), head);
    for (let i = 1; i < glyph.length; i++) {
      assert.equal(graphemePrefix("甲" + glyph, i + 1), "甲");
      assert.equal(graphemeSuffix(glyph + "乙", i + 1), "乙");
    }
    const body = "文".repeat(239) + glyph;
    const doc = noteFor(room, { ...v, rows: [{ ...v.rows[1], body }] }, true);
    assert(doc.text.includes("\n    " + "文".repeat(239) + "\n"));
  }
  const exact = "x² Ａ Ｆｏｏ e\u0301 👩‍💻 Z\u200cW ☃️";
  for (const summary of [true, false]) {
    const note = (body) => noteFor(room, { ...v, rows: [{ ...v.rows[1], body }] }, summary);
    const out = note(exact + "\r\n下一步 " + exact + "\u202e");
    assert(out.text.includes(exact));
    assert(out.text.includes("下一步 " + exact));
    assert.equal(out.text.includes("## 对话"), !summary);
    assert.doesNotMatch(out.text, /[\r\u202e]/u);
    for (const hidden of [
      "１ ２ ３ ４ ５ ６",
      "密\u2060码",
      "x＠example．org",
      "13\u200d000000000",
      "o\u200btp 1234",
      "a\u200bpi_key",
    ]) {
      assert(!note(hidden));
    }
  }
});
test("dates separate unrelated numbers without relaxing verification code checks", () => {
  for (const word of ["12 2026-12-21 34", "hotpath", "hotpatch", "dotplot"])
    assert(!sensitive(word), word);
  for (const word of [
    "验证码 12 2026-12-21 34",
    "TOTP",
    "2FA",
    "OTP验证",
    "otp123",
    "hotpatch 123456",
    "提示 １２３４",
  ])
    assert(sensitive(word), word);
});

test("a receipt needs the exact approval generation and library even when the token matches", async () => {
  const f = setup();
  await f.q.scan();
  const ack = receipt(f.work[0]);
  for (const replacement of [
    { root: undefined },
    { root: "wrong" },
    { generation: undefined },
    { generation: crypto.randomUUID() },
  ]) {
    await f.q.receipt({ ...ack, ...replacement });
    assert(!f.read().archived && !f.read().archiveError);
  }
  await f.q.receipt(ack);
  assert(f.read().archived);
});

test("suffix boundaries preserve CRLF, dependent vowels and unbounded flag parity", () => {
  assert.equal(graphemeSuffix("ကါabc", 4), "abc");
  assert.equal(graphemeSuffix("ကါါabc", 5), "abc");
  assert.equal(graphemeSuffix("prefix\r\nend", 4), "end");
  assert.equal(graphemeSuffix("prefix\r\nend", 5), "\r\nend");
  assert.equal(graphemeSuffix("prefix" + "🇧".repeat(5001) + "?", 3), "🇧?");
  assert.equal(graphemeSuffix("prefix" + "🇧".repeat(5002) + "?", 3), "?");
  assert.equal(graphemeSuffix("name " + "👩‍".repeat(5000) + "💻!", 3), "!");
  assert.equal(graphemeSuffix("a".repeat(100_000) + "ab👩‍💻x", 6), "👩‍💻x");
});

test("code-point and UTF-16 budgets stay distinct and never emit half a surrogate", () => {
  for (const glyph of ["🇬🇧", "👩🏽‍💻", "e\u0301", "ကါ", "\r\n", "𝄞"]) {
    const points = Array.from(glyph).length;
    const input = "文" + glyph + "末";
    assert.deepEqual(graphemePrefixByCodePoints(input, points), { text: "文", truncated: true });
    assert.deepEqual(graphemePrefixByCodePoints(input, points + 1), {
      text: "文" + glyph,
      truncated: true,
    });
    assert.deepEqual(graphemePrefixByCodePoints(input, points + 2), {
      text: input,
      truncated: false,
    });
    assert.equal(graphemePrefixNonEmpty(input, glyph.length), "文");
  }
  assert.equal(graphemePrefixNonEmpty("😀", 1), "");
  assert.equal(graphemePrefixNonEmpty("👩‍💻", 2), "👩");
  assert.equal(graphemePrefixNonEmpty("👩‍💻", 0), "");
  assert.equal(graphemePrefixNonEmpty("e" + "\u0301".repeat(1000), 80).length, 80);
});

test("legacy lone surrogates cannot break the native archive frame or mutate the source", () => {
  const original = "标题\ud800  A👩🏽‍💻B\udc00  e\u0301";
  const expected = original.toWellFormed();
  const legacy = { ...room, goal: original };
  const display = {
    ...v,
    rows: [
      { ...v.rows[0], body: original },
      { ...v.rows[1], body: original, name: "姓名\udc00", problem: original, handled: true },
    ],
  };
  for (const summary of [true, false]) {
    const doc = noteFor(legacy, display, summary);
    assert.ok(doc);
    assert.ok(doc.text.isWellFormed());
    assert.ok(doc.text.includes(expected));
    assert.ok(doc.text.includes("姓名\ufffd"));
    assert.equal(Buffer.from(doc.text, "utf8").toString("utf8"), doc.text);
    assert.equal(doc.checksum, NodeCrypto.createHash("sha256").update(doc.text).digest("hex"));
    assert.equal(noteFor(legacy, display, summary).contentId, doc.contentId);
  }
  assert.equal(legacy.goal, original);
  assert.equal(display.rows[1].body, original);
  assert.equal(
    noteFor(legacy, { ...v, rows: [{ ...v.rows[1], body: "\ud800需要密码" }] }),
    undefined,
  );
});

test("grapheme budgets are nonnegative integers even for malformed limits", () => {
  const s = "a😀b";
  for (const n of [0, 0.9, Number.NaN, -1, Number.NEGATIVE_INFINITY]) {
    for (const cut of [graphemePrefix, graphemeSuffix, graphemePrefixNonEmpty]) {
      assert.equal(cut(s, n), "");
    }
    assert.deepEqual(graphemePrefixByCodePoints(s, n), { text: "", truncated: true });
    assert.deepEqual(graphemePrefixByCodePoints("", n), { text: "", truncated: false });
  }
  for (const cut of [graphemePrefix, graphemeSuffix, graphemePrefixNonEmpty]) {
    assert.equal(cut(s, Number.POSITIVE_INFINITY), s);
    for (let n = 1; n <= s.length; n++) assert.equal(cut(s, n + 0.9), cut(s, n));
  }
  assert.deepEqual(graphemePrefixByCodePoints(s, 2.8), { text: "a😀", truncated: true });
});
