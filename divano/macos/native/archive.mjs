import { digest, need, uuid } from "./store.mjs";
import { titleOf } from "./timeline.mjs";

export const retention = 7 * 24 * 60 * 60 * 1000;
export const sensitiveReasons = Object.freeze({
  citation: "含笔记引用或安全表单",
  credential: "含凭据或密钥特征",
  command: "含命令行或证书头",
  attachment: "含附件或内嵌资源",
  localFile: "含本机文件路径",
  contact: "含电话、号码或邮箱",
  code: "含验证码特征",
});
export const archiveFailureMessages = Object.freeze({
  permissions:
    "无法访问归档目录或文件，请先检查知识库目录授权，再检查原归档文件权限（仅本人可访问，目录保留进入权限）。原对话已保留。",
  missing: "找不到原归档文件或目录，请检查本地知识库位置后重试。原对话已保留。",
  changed: "知识库目录或归档文件已变化，或与记录不一致，已停止覆盖。原对话已保留。",
  other: "写入或核对失败，原对话已保留。",
});
const reasonWhitelist = new Set(Object.values(sensitiveReasons));
const genericBlockReason = "可能含敏感信息或附件，保留在本机。";
const reasonRank = new Map(
  [
    sensitiveReasons.citation,
    sensitiveReasons.credential,
    sensitiveReasons.command,
    sensitiveReasons.attachment,
    sensitiveReasons.localFile,
    sensitiveReasons.contact,
    sensitiveReasons.code,
  ].map((value, index) => [value, index]),
);
export function mergeSensitiveReason(current, next) {
  const a = typeof current === "string" && reasonWhitelist.has(current) ? current : "";
  const b = typeof next === "string" && reasonWhitelist.has(next) ? next : "";
  if (!a) return b;
  if (!b) return a;
  return (reasonRank.get(b) ?? Infinity) < (reasonRank.get(a) ?? Infinity) ? b : a;
}
export function archiveFailureMessage(failure) {
  if (typeof failure === "string" && Object.hasOwn(archiveFailureMessages, failure))
    return archiveFailureMessages[failure];
  return archiveFailureMessages.other;
}
const cleanText = (s) =>
  String(s ?? "")
    .normalize("NFKC")
    .replace(/\r\n?/gu, "\n")
    .replace(/[\p{Cf}\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu, "");

const citationPattern = /笔记引用\s|安全表单/u;
const credentialPrefix =
  /(?:^|\W)(?:sk-|rk-|gh[pousr]_|github_pat_|AIza|AKIA|xox[baprs]-)[\w-]{5,}/iu;
const credentialKeyword =
  /密码|口令|密钥|私钥|令牌|(?:password|passcode|secret|authorization|bearer|cookie|one[- ]time|api[ _-]?key|access[ _-]?token|refresh[ _-]?token|BEGIN [A-Z ]*PRIVATE KEY|otpauth:|ssh-(?:rsa|ed25519))/iu;
const commandStart = /^[^\S\r\n\u2028\u2029]*(?:\$\s|sudo\s|-----BEGIN)/mu;
const attachmentPattern = /data:[\w/+.-]+;base64|!\[|<img\b/iu;
const localFilePattern = /file:\/\/|\/Users\//iu;
const contactKeyword =
  /(?:手机|电话)(?:号码?|[\s:=是为]*尾号|[\s:=是为#]+\d)|银行卡|身份证|(?<![A-Za-z0-9_])phone[\s:=是为#]+\d/iu;
const otpKeyword =
  /验证码|动态码|安全码|(?:短信|登录|校验)\s*码|一次性(?:口令|密码)|(?:OTP|TOTP|2FA)|(?<![A-Za-z0-9_])pin(?:[\s:=是为#]+\d|\s*(?:码|code(?![A-Za-z0-9_])))/iu;
const standalonePin = /(?<![A-Za-z0-9_])PIN(?![A-Za-z0-9_])/u;
const querySecretSuffix = /(?:token|auth|key)$/iu;
const longTokenPattern = /[A-Za-z0-9_-]{32,}/gu;
const plainSnakeCase = /^[a-z]{2,}(?:_[a-z]{2,})+$/u;
const emailDomain = /[^\s@]+\.[a-z]{2,}/iuy;
const isoDate = /(?<![\d-])(?:19|20)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?![\d-])/gu;
const isoMonth = /(?<![\d-])(?:19|20)\d{2}-(?:0[1-9]|1[0-2])(?![\d-])/gu;
const chineseDate =
  /(?<![\d-])((?:19|20)\d{2})[ \t]*年(?:[ \t]*(\d+)[ \t]*月(?:[ \t]*(\d+)[ \t]*日)?)?(?!\d)/gu;
const namedYear =
  /(?<![A-Za-z0-9_])(?:(?:(?:版本)?发布年份|(?:发布|更新|完成|创建|归档)于|年份)[ \t]{0,2}(?:[:=][ \t]{0,2})?|year(?:[ \t]{0,2}[:=][ \t]{0,2}|[ \t]{1,2}))(?:19|20)\d{2}(?!\d|[ \t-]\d)/giu;
const sizeValue = "([1-9]\\d{0,4})";
const sizeSep = "(?:[ \\t]{0,2}[:=][ \\t]{0,2}|[ \\t]{1,2})";
const sizePair = `${sizeValue}[ \\t]{0,2}[xX×][ \\t]{0,2}${sizeValue}`;
const chineseSizeSep = "[ \\t]{0,2}(?:[:=][ \\t]{0,2})?";
const namedSize = new RegExp(
  `(?<![A-Za-z0-9_])(?:(?:buffer[ \\t]{1,2}size|缓冲区大小|宽度|高度|长度|大小|尺寸|width|height|length|size|build(?:[ \\t]{1,2}number)?|构建(?:号|版本)?)${sizeSep}${sizeValue}(?:[ \\t]{0,2}[xX×][ \\t]{0,2}${sizeValue})?|(?:窗口|分辨率|尺寸)${chineseSizeSep}${sizePair}|resolution${sizeSep}${sizePair})(?:[ \\t]{0,2}(?:字节|bytes?|KiB|MiB|GiB|KB|MB|GB|px))?(?![A-Za-z0-9_×]|[ \\t-]\\d)`,
  "giu",
);
const unitNumber =
  /(?<![\d.A-Za-z_])(?<!\d[ \t-]{1,4})([1-9]\d{0,4})[ \t]{0,2}(?:字节|bytes?|KiB|MiB|GiB|KB|MB|GB|px|ms|毫秒|sec|秒|s)(?![A-Za-z0-9_]|[ \t-]\d)/giu;
const issueOrPr =
  /(?<![\d.A-Za-z_#])(?<!\d[ \t-]{1,4})(?:(?:PR|Issue|GitHub)[ \t]{0,2})?#[ \t]?([1-9]\d{0,4})(?![A-Za-z0-9_]|[ \t-]\d)/giu;
const ipv4Octet = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const ipv4WithPort = new RegExp(
  `(?<![\\d.])(?<!\\d[ \\t-])${ipv4Octet}(?:\\.${ipv4Octet}){3}(?::(\\d{1,6}))?(?![:\\d]|[ \\t-]\\d|\\.\\d)`,
  "gu",
);
const localhostPort =
  /(?<![A-Za-z0-9._-])(?:https?:\/\/)?localhost:([1-9]\d{1,4})(?!\d|[ \t-]\d)/giu;
const namedPort = /(?<![A-Za-z])(?:端口|port)[ \t]*[:：=]?[ \t]*([1-9]\d{1,4})(?!\d|[ \t-]\d)/giu;
const phoneOrLongNumber = /(?:\d[ ()+.-]*){7,}/u;
const verificationCode = /(?:^|\D)(?:\d[ \t-]*){4,6}(?!\d)/u;

const isQueryKeyChar = (code) =>
  (code >= 48 && code <= 57) ||
  (code >= 65 && code <= 90) ||
  (code >= 97 && code <= 122) ||
  code === 95 ||
  code === 45;

function hasQuerySecret(s) {
  let eq = s.indexOf("=");
  while (eq !== -1) {
    let start = eq;
    while (start > 0 && isQueryKeyChar(s.charCodeAt(start - 1))) start--;
    if (start > 0) {
      const sep = s.charCodeAt(start - 1);
      if ((sep === 63 || sep === 38) && querySecretSuffix.test(s.slice(start, eq))) return true;
    }
    eq = s.indexOf("=", eq + 1);
  }
  return false;
}

function hasLongRandomSecret(s) {
  longTokenPattern.lastIndex = 0;
  let match;
  while ((match = longTokenPattern.exec(s)) !== null) {
    if (!plainSnakeCase.test(match[0])) return true;
  }
  return false;
}

// Only the non-space character immediately before @ is relevant to this check.
// Scanning around @ with a sticky domain match guarantees linear time on long CJK lines.
function hasEmail(s) {
  let at = s.indexOf("@");
  while (at !== -1) {
    const prev = at > 0 ? s[at - 1] : "";
    if (prev && prev !== "@" && !/\s/u.test(prev)) {
      emailDomain.lastIndex = at + 1;
      if (emailDomain.test(s)) return true;
    }
    at = s.indexOf("@", at + 1);
  }
  return false;
}

function maskPort(match, port) {
  const num = Number(port);
  return num >= 1 && num <= 65535 ? " " : match;
}

function maskIpv4(match, port) {
  if (port === undefined) return " ";
  if (!/^[1-9]\d{0,4}$/u.test(port)) return match;
  return maskPort(match, port);
}

function maskChineseDate(match, year, month, day) {
  if (month === undefined) return " ";
  if (!/^\d{1,2}$/u.test(month)) return match;
  const m = Number(month);
  if (m < 1 || m > 12) return match;
  if (day === undefined) return " ";
  if (!/^\d{1,2}$/u.test(day)) return match;
  const d = Number(day);
  const maxDay = new Date(Date.UTC(Number(year), m, 0)).getUTCDate();
  return d >= 1 && d <= maxDay ? " " : match;
}

function maskSafeDevNumbers(s) {
  return s
    .replace(isoDate, " ")
    .replace(isoMonth, " ")
    .replace(chineseDate, maskChineseDate)
    .replace(namedYear, " ")
    .replace(namedSize, " ")
    .replace(unitNumber, " ")
    .replace(issueOrPr, " ")
    .replace(ipv4WithPort, maskIpv4)
    .replace(localhostPort, maskPort)
    .replace(namedPort, maskPort);
}

const privacyRules = [
  { reason: sensitiveReasons.citation, test: (s) => citationPattern.test(s) },
  { reason: sensitiveReasons.credential, test: (s) => credentialPrefix.test(s) },
  { reason: sensitiveReasons.credential, test: (s) => credentialKeyword.test(s) },
  { reason: sensitiveReasons.credential, test: hasQuerySecret },
  { reason: sensitiveReasons.credential, test: hasLongRandomSecret },
  { reason: sensitiveReasons.command, test: (s) => commandStart.test(s) },
  { reason: sensitiveReasons.attachment, test: (s) => attachmentPattern.test(s) },
  { reason: sensitiveReasons.localFile, test: (s) => localFilePattern.test(s) },
  { reason: sensitiveReasons.contact, test: (s) => contactKeyword.test(s) },
  { reason: sensitiveReasons.contact, test: hasEmail },
  { reason: sensitiveReasons.code, test: (s) => otpKeyword.test(s) || standalonePin.test(s) },
];

export function sensitiveReason(text) {
  const plain = cleanText(text);
  if (!plain) return "";
  for (const rule of privacyRules) {
    if (rule.test(plain)) return rule.reason;
  }
  const masked = maskSafeDevNumbers(plain);
  if (phoneOrLongNumber.test(masked)) return sensitiveReasons.contact;
  if (verificationCode.test(masked)) return sensitiveReasons.code;
  return "";
}

export function sensitive(text) {
  return Boolean(sensitiveReason(text));
}
const indent = (s) =>
  cleanText(s)
    .split("\n")
    .map((t) => "    " + t)
    .join("\n");
const firstLine = (s) =>
  cleanText(s)
    .split("\n")
    .find((t) => t.trim())
    ?.slice(0, 240) ?? "";
const period = (ms) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 7);
export function eligible(room, v, now, draft) {
  if (
    room.archived ||
    room.pinned ||
    room.private ||
    room.excluded ||
    room.historyOnly ||
    room.imported ||
    v.uncertain ||
    v.unresolved ||
    v.openGoals ||
    v.pending ||
    v.activeCount ||
    draft ||
    room.legacyDraft ||
    !v.rows.length ||
    v.rows.some((r) => r.localCheck || r.requests?.length || r.state === "waiting")
  )
    return false;
  return (
    Number.isSafeInteger(v.time) &&
    v.time > 0 &&
    now - Math.max(v.time, room.restored || 0) > retention
  );
}
function visibleContent(v) {
  return v.rows.filter(
    (r) =>
      !r.localOnly &&
      r.body?.trim() &&
      (r.role === "user" || (r.role === "assistant" && r.state === "completed")),
  );
}
export function archiveBlockReason(room, v) {
  const content = visibleContent(v);
  if (!content.length) return genericBlockReason;
  let reason = "";
  if (room.containsAttachment) reason = mergeSensitiveReason(reason, sensitiveReasons.attachment);
  // Older split rounds show only the shared goal in the timeline. A later
  // reply can echo an excerpt without its original citation marker.
  for (const entry of room.entries ?? []) {
    for (const p of entry.packets ?? []) {
      reason = mergeSensitiveReason(reason, sensitiveReason(p.body));
    }
  }
  reason = mergeSensitiveReason(reason, sensitiveReason(titleOf(room)));
  let generic = false;
  for (const r of content) {
    if (r.sensitive) generic = true;
    reason = mergeSensitiveReason(reason, sensitiveReason(r.name));
    reason = mergeSensitiveReason(reason, sensitiveReason(r.body));
  }
  if (room.restricted) {
    const stored = mergeSensitiveReason("", room.restrictedReason);
    reason = mergeSensitiveReason(reason, stored);
    if (!stored) generic = true;
  }
  if (reason) return reason;
  return generic ? genericBlockReason : "";
}
// Only finished, visible messages. Never read raw RPC, form or computer transcripts here.
export function noteFor(room, v, summary = false) {
  const content = visibleContent(v);
  const title = titleOf(room);
  if (!content.length || archiveBlockReason(room, v)) return;
  const users = [...new Set(content.map((r) => (r.role === "user" ? "我" : r.name)))];
  const answers = content.filter((r) => r.role === "assistant");
  const conclusion = firstLine(answers.at(-1)?.body) || "暂无已完成的回复";
  const todo = answers
    .flatMap((r) =>
      cleanText(r.body)
        .split("\n")
        .filter((t) => /待办|下一步|还需|待确认|尚需|未完成|需要你|需核实/u.test(t)),
    )
    .slice(-5);
  const lines = [
    "# Sine 对话存档",
    "",
    "## 标题",
    "",
    indent(title),
    "",
    "最后更新 " + new Date(v.time).toISOString(),
    "",
    "参与者",
    "",
    indent(users.join("、")),
    "",
    "## 结论摘录",
    "",
    indent(conclusion),
    "",
    "## 待办摘录",
    "",
    indent(todo.join("\n") || "未提及"),
  ];
  const closed = v.rows.filter((r) => r.handled && r.problem).map((r) => r.problem + " · 已处理");
  if (closed.length) lines.push("", "## 已关闭的异常", "", indent(closed.join("\n")));
  if (!summary) {
    lines.push("", "## 对话");
    for (const r of content)
      lines.push(
        "",
        indent(
          (r.role === "user" ? "我" : r.name) +
            " · " +
            new Date(r.time).toISOString() +
            "\n" +
            r.body,
        ),
      );
  }
  const text = lines.join("\n") + "\n";
  if (Buffer.byteLength(text) > 3_000_000) return;
  const contentId = digest(
    JSON.stringify([
      room.id,
      title,
      v.time,
      content.map((r) => [r.id, r.body, r.name]),
      ...(closed.length ? [closed] : []),
    ]),
  );
  return { id: room.id, month: period(v.time), contentId, checksum: digest(text), text };
}
export class ArchiveQueue {
  constructor(ctx, now = Date.now) {
    this.now = now;
    this.ctx = ctx;
    this.pending = new Map();
    this.busy = false;
  }
  candidates(now = this.now(), rooms = this.ctx.rooms(), views) {
    const c = this.ctx;
    return rooms.flatMap((room) => {
      if (room.environmentId !== c.store.environment) return [];
      const view = views?.get(room.id) ?? c.view(room);
      if (c.editing === room.id || !eligible(room, view, now, c.draft(room))) return [];
      const reason = archiveBlockReason(room, view);
      const note = reason ? undefined : noteFor(room, view, c.archive?.summary);
      return [
        {
          id: room.id,
          title: titleOf(room),
          time: view.time,
          blocked: !note,
          reason: !note ? reason || genericBlockReason : "",
          error: room.archiveError || "",
          revision: room.revision,
        },
      ];
    });
  }
  async scan() {
    const c = this.ctx;
    if (this.busy || !c.archive?.enabled || !c.loaded || c.closed) return;
    this.busy = true;
    try {
      const prefs = c.archive;
      for (const item of this.candidates()) {
        if (c.closed || c.archive !== prefs) break;
        if (
          item.blocked ||
          [...this.pending.values()].some((p) => p.id === item.id && p.until > this.now())
        )
          continue;
        const room = c.store.room(item.id);
        if (room?.revision !== item.revision) continue;
        await c.refreshRoom(room);
        if (c.closed || c.archive !== prefs) break;
        const next = this.recheck(item);
        if (!next) continue;
        const existing = c.store.get("note:" + prefs.root + ":" + next.contentId);
        // A ledger entry is not proof the file still exists. Restores use
        // a read-only verification of the original document, including when
        // the user's summary preference has since changed.
        const token = uuid();
        this.pending.set(token, {
          ...item,
          contentId: next.contentId,
          month: next.month,
          checksum: existing?.checksum ?? next.checksum,
          consent: prefs,
          until: this.now() + 90000,
          root: prefs.root,
        });
        c.emit("archiveWrite", {
          ...next,
          previous: existing?.checksum ?? "",
          token,
          root: prefs.root,
          summary: prefs.summary,
          revision: item.revision,
        });
      }
      for (const [key, value] of this.pending)
        if (value.until <= this.now()) this.pending.delete(key);
      c.publish();
    } finally {
      this.busy = false;
    }
  }
  recheck(item) {
    const c = this.ctx;
    const r = c.store.room(item.id);
    if (!r || r.revision !== item.revision || !c.archive?.enabled || c.closed) return;
    if (c.editing === r.id) return;
    const view = c.view(r);
    if (!eligible(r, view, this.now(), c.draft(r))) return;
    return noteFor(r, view, c.archive.summary);
  }
  mark(item, entry) {
    const c = this.ctx;
    const r = c.store.room(item.id);
    if (!r || r.revision !== item.revision || c.editing === r.id || c.draft(r)) return;
    c.store.save({
      ...r,
      archived: true,
      archiveError: "",
      archiveFile: entry.file,
      archivedAt: this.now(),
    });
    if (c.selected === item.id) c.select("");
  }
  async receipt(a) {
    if (!a || typeof a !== "object") return;
    const c = this.ctx,
      item = this.pending.get(a.token);
    this.pending.delete(a.token);
    if (
      !item ||
      item.until <= this.now() ||
      item.consent !== c.archive ||
      !c.archive?.enabled ||
      item.root !== c.archive.root
    )
      return;
    if (a.root !== undefined && a.root !== item.root) return;
    const room = c.store.room(item.id);
    if (!room) return;
    if (a.ok !== true) {
      if (a.ok === false && a.deferred === true) {
        c.publish();
        return;
      }
      if (room.revision === item.revision)
        c.store.save({ ...room, archiveError: archiveFailureMessage(a.failure) });
      c.publish();
      return;
    }
    if (a.checksum !== item.checksum) {
      if (room.revision === item.revision)
        c.store.save({ ...room, archiveError: archiveFailureMessages.changed });
      c.publish();
      return;
    }
    need(a.file === item.month + "/" + item.id + "-" + item.contentId + ".md");
    const entry = { file: a.file, checksum: a.checksum };
    c.store.set("note:" + item.root + ":" + item.contentId, entry);
    if (a.deferred === true || c.editing === room.id || c.draft(room)) {
      c.publish();
      return;
    }
    await c.refreshRoom(room);
    if (c.closed) return;
    const current = this.recheck(item);
    if (current?.contentId === item.contentId && c.archive === item.consent) this.mark(item, entry);
    c.publish();
  }
}
