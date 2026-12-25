import rules from "./rules.json" with { type: "json" };
import { graphemePrefix } from "../../../packages/shared/src/graphemePrefix.ts";
import { digest, need, uuid } from "./store.mjs";
import { isReadOnlyRoom, titleOf } from "./timeline.mjs";

export const retention = 7 * 24 * 60 * 60 * 1000;
export const sensitiveReasons = Object.freeze({ ...rules.archiveReasons });
export const archiveFailureMessages = Object.freeze({ ...rules.archiveErrors });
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
function archiveFailureKey(failure) {
  return typeof failure === "string" && Object.hasOwn(archiveFailureMessages, failure)
    ? failure
    : "other";
}
export function archiveFailureMessage(failure) {
  return archiveFailureMessages[archiveFailureKey(failure)];
}
export const normalizeLines = (text) => text.replace(/\r\n?|\u2028|\u2029/gu, "\n");
const hiddenFillerPattern = /[\u115F\u1160\u3164\uFFA0]/u;
const invisibleDisguisePattern =
  /[\p{Default_Ignorable_Code_Point}\p{Cf}\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u034F\u115F\u1160\u180E\u3164\uFFA0]/gu;
const invisibleDisguiseSplitPattern =
  /[\p{Default_Ignorable_Code_Point}\p{Cf}\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u034F\u115F\u1160\u180E\u3164\uFFA0]+/gu;
const cleanText = (s) =>
  normalizeLines(String(s ?? ""))
    .normalize("NFKC")
    .replace(invisibleDisguisePattern, "");

// Keep glyphs (superscripts, full/halfwidth, decomposed marks, ZWJ/ZWNJ, variation
// selectors, normal Korean) in archived output while replacing unpaired UTF-16 surrogates,
// normalizing line breaks to LF, and removing dangerous controls, Hangul fillers, bidi
// overrides/isolates, and zero-width disguises.
const displayText = (s) =>
  normalizeLines(String(s ?? ""))
    .toWellFormed()
    .replace(
      /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u034F\u115F\u1160\u180E\u3164\uFFA0]/gu,
      "",
    )
    .replace(/(?![\u200C\u200D])\p{Cf}/gu, "");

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
  /验证码|动态码|安全码|(?:短信|登录|校验)\s*码|一次性(?:口令|密码)|(?<![A-Za-z])(?:OTP|TOTP|2FA)(?![A-Za-z])|(?<![A-Za-z0-9_])pin(?:[\s:=是为#]+\d|\s*(?:码|code(?![A-Za-z0-9_])))/iu;
const separatedCodePatterns = ["2fa", "cvc", "cvv"]
  .filter((word) => rules.privateLabelWords.includes(word))
  .map((word) => {
    const body = [...word].join("[^\\p{L}\\p{N}]*");
    return new RegExp(`(?<![A-Za-z])${body}(?![A-Za-z])`, "iu");
  });
const standalonePin = /(?<![A-Za-z0-9_])PIN(?![A-Za-z0-9_])/u;
const separatedPinOrOtp =
  /(?<![A-Za-z])(?:p[ \t]*[·/|][ \t]*i[ \t]*[·/|][ \t]*n|o[ \t]*[·/|][ \t]*t[ \t]*[·/|][ \t]*p)(?![A-Za-z])/iu;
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

const maskedBoundary = "\u0000";

function maskPort(match, port) {
  const num = Number(port);
  return num >= 1 && num <= 65535 ? maskedBoundary : match;
}

function maskIpv4(match, port) {
  if (port === undefined) return maskedBoundary;
  if (!/^[1-9]\d{0,4}$/u.test(port)) return match;
  return maskPort(match, port);
}

function maskChineseDate(match, year, month, day) {
  if (month === undefined) return maskedBoundary;
  if (!/^\d{1,2}$/u.test(month)) return match;
  const m = Number(month);
  if (m < 1 || m > 12) return match;
  if (day === undefined) return maskedBoundary;
  if (!/^\d{1,2}$/u.test(day)) return match;
  const d = Number(day);
  const maxDay = new Date(Date.UTC(Number(year), m, 0)).getUTCDate();
  return d >= 1 && d <= maxDay ? maskedBoundary : match;
}

function maskSafeDevNumbers(s) {
  return s
    .replace(isoDate, maskedBoundary)
    .replace(isoMonth, maskedBoundary)
    .replace(chineseDate, maskChineseDate)
    .replace(namedYear, maskedBoundary)
    .replace(namedSize, maskedBoundary)
    .replace(unitNumber, maskedBoundary)
    .replace(issueOrPr, maskedBoundary)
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
  {
    reason: sensitiveReasons.code,
    test: (s) =>
      otpKeyword.test(s) ||
      standalonePin.test(s) ||
      separatedPinOrOtp.test(s) ||
      separatedCodePatterns.some((pattern) => pattern.test(s)),
  },
];

const labelReasons = {
  credentials: sensitiveReasons.credential,
  contact: sensitiveReasons.contact,
  codes: sensitiveReasons.code,
};
const wordReasons = {
  token: sensitiveReasons.credential,
  phone: sensitiveReasons.contact,
  pin: sensitiveReasons.code,
  otp: sensitiveReasons.code,
  "2fa": sensitiveReasons.code,
  cvc: sensitiveReasons.code,
  cvv: sensitiveReasons.code,
};
const pluralLabelWords = new Set(["token", "phone", "pin", "otp", "cvc", "cvv"]);
const compoundLabelTerms = new Set(rules.privateLabelCompounds ?? []);
const compoundSep = "[\\s._·-]*";
const compoundSlashSep = "[\\s._·/|-]+";
const compoundPluralSep = "[\\s._·/|-]*";
const escapeRegExp = (ch) => ch.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const buildCompoundMatcher = (term) => {
  const chars = [...term].map(escapeRegExp);
  return new RegExp(
    `(?:${chars.join(compoundSep)}|${chars.join(compoundSlashSep)})(${compoundPluralSep}s)?`,
    "giu",
  );
};
const asciiAlnumPattern = /^[a-z0-9]+$/u;
const asciiLower = (code) => code >= 97 && code <= 122;
const asciiUpper = (code) => code >= 65 && code <= 90;
const isAsciiLetter = (code) => asciiLower(code) || asciiUpper(code);
const asciiLowerCode = (code) => (asciiUpper(code) ? code + 32 : code);
const isCompoundBoundary = (left, right) =>
  !isAsciiLetter(left) || !isAsciiLetter(right) || (asciiLower(left) && asciiUpper(right));
function checkCompoundEnd(text, pos) {
  if (pos >= text.length) return true;
  return isCompoundBoundary(text.charCodeAt(pos - 1), text.charCodeAt(pos));
}
function hasCharsInOrder(text, term) {
  let pos = 0;
  for (const ch of term) {
    const hit = text.indexOf(ch, pos);
    if (hit === -1) return false;
    pos = hit + ch.length;
  }
  return true;
}
function mayContainLabel(entry, text, compact) {
  if (entry.ascii) return compact.includes(entry.term);
  return hasCharsInOrder(text, entry.term);
}
function makeLabelMatcher(term) {
  return {
    term,
    ascii: asciiAlnumPattern.test(term),
    pattern: buildCompoundMatcher(term),
  };
}
function hasCompoundTerm(text, pattern) {
  pattern.lastIndex = 0;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    const leftOk =
      start === 0 || isCompoundBoundary(text.charCodeAt(start - 1), text.charCodeAt(start));
    if (leftOk) {
      let rightOk = checkCompoundEnd(text, end);
      if (!rightOk && match[1] !== undefined) {
        rightOk = checkCompoundEnd(text, end - match[1].length);
      }
      if (rightOk) return true;
    }
    pattern.lastIndex = start + 1;
  }
  return false;
}
function isIPhoneBrand(text, start) {
  if (!text.startsWith("Phone", start) || start < 1 || text.charCodeAt(start - 1) !== 105) {
    return false;
  }
  return start === 1 || !isAsciiLetter(text.charCodeAt(start - 2));
}
function hasCamelWord(text, word, allowsPlural) {
  const len = word.length;
  for (let start = 1; start + len <= text.length; start++) {
    const prev = text.charCodeAt(start - 1);
    if (!asciiLower(prev) || !isCompoundBoundary(prev, text.charCodeAt(start))) continue;
    let matched = true;
    let firstLetterUpper = null;
    for (let i = 0; i < len; i++) {
      const code = text.charCodeAt(start + i);
      if (asciiLowerCode(code) !== word.charCodeAt(i)) {
        matched = false;
        break;
      }
      if (firstLetterUpper === null && isAsciiLetter(code)) {
        firstLetterUpper = asciiUpper(code);
      }
    }
    if (!matched || !firstLetterUpper) continue;
    if (word === "phone" && isIPhoneBrand(text, start)) continue;
    let end = start + len;
    if (allowsPlural && end < text.length && text.charCodeAt(end) === 115) end++;
    if (end === text.length || !asciiLower(text.charCodeAt(end))) return true;
  }
  return false;
}
const camelLabelWords = (rules.privateLabelWords ?? [])
  .filter((word) => Object.hasOwn(wordReasons, word))
  .map((word) => ({ word, reason: wordReasons[word], plural: pluralLabelWords.has(word) }));
const sharedLabels = Object.entries(labelReasons).map(([key, reason]) => {
  const terms = rules.privateLabels[key] ?? [];
  const simple = terms.filter((term) => !compoundLabelTerms.has(term));
  const compounds = terms.filter((term) => compoundLabelTerms.has(term));
  return {
    reason,
    simple,
    matchers: [...simple, ...compounds].map(makeLabelMatcher),
  };
});

const foldPrivacyText = (plain) => plain.normalize("NFKD").replace(/\p{M}/gu, "");

export function sensitiveReason(text) {
  const raw = normalizeLines(String(text ?? "")).normalize("NFKC");
  const plain = raw.replace(invisibleDisguisePattern, "");
  if (!plain) return "";
  const checkText = foldPrivacyText(plain);
  for (const rule of privacyRules) {
    if (rule.test(plain) || (checkText !== plain && rule.test(checkText))) return rule.reason;
  }
  const separatedText = foldPrivacyText(raw.replace(invisibleDisguiseSplitPattern, " "));
  const folded = checkText.toLowerCase().replace(/[\s._-]+/gu, "");
  const compact = checkText
    .toLowerCase()
    .replaceAll("\u017f", "s")
    .replace(/[^a-z0-9]+/gu, "");
  for (const rule of sharedLabels) {
    if (rule.simple.some((term) => folded.includes(term))) return rule.reason;
    if (
      rule.matchers.some(
        (entry) =>
          mayContainLabel(entry, separatedText, compact) &&
          hasCompoundTerm(separatedText, entry.pattern),
      )
    ) {
      return rule.reason;
    }
  }
  for (const entry of camelLabelWords) {
    if (compact.includes(entry.word) && hasCamelWord(checkText, entry.word, entry.plural)) {
      return entry.reason;
    }
  }
  const masked = maskSafeDevNumbers(checkText);
  if (phoneOrLongNumber.test(masked)) return sensitiveReasons.contact;
  if (verificationCode.test(masked)) return sensitiveReasons.code;
  return "";
}

export function sensitive(text) {
  return Boolean(sensitiveReason(text));
}
const indent = (s) =>
  displayText(s)
    .split("\n")
    .map((t) => "    " + t)
    .join("\n");
const firstLine = (s) => {
  const line = displayText(s)
    .split("\n")
    .find((t) => cleanText(t).trim());
  return line ? graphemePrefix(line, 240) : "";
};
const period = (ms) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 7);
function isPreparingOrBatching(c, id) {
  if (!c || !id) return false;
  const p = c.preparing;
  if (p && !(typeof p === "object" && p.abandoned)) {
    const target = typeof p === "object" ? (p.id ?? c.selected) : c.selected;
    if (target === id) return true;
  }
  const b = c.batch;
  if (b) {
    if (b.origin === id || b.room?.id === id) return true;
    if (typeof b !== "object" || (b.origin === undefined && b.room === undefined)) {
      if (c.selected === id) return true;
    }
  }
  return false;
}
export function eligible(room, v, now, draft, ctx) {
  if (
    room.archived ||
    room.skip_seven_day_archive ||
    ctx?.loggedThreads?.has(room.id) ||
    ctx?.loggedThreads?.has(room.threadId) ||
    (ctx?.loggedThreads?.size &&
      room.entries?.some((entry) =>
        entry.packets?.some((p) => ctx.loggedThreads.has(p.threadId)),
      )) ||
    room.pinned ||
    room.private ||
    room.excluded ||
    isReadOnlyRoom(room, ctx?.store?.environment) ||
    isPreparingOrBatching(ctx, room.id) ||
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
  const checked = new Map();
  const check = (value) => {
    const text = typeof value === "string" ? value : String(value ?? "");
    if (!text) return "";
    if (checked.has(text)) return checked.get(text);
    const hit = sensitiveReason(text);
    checked.set(text, hit);
    return hit;
  };
  let reason = "";
  let generic = false;
  const checkField = (value) => {
    const text = typeof value === "string" ? value : String(value ?? "");
    if (!text) return "";
    if (hiddenFillerPattern.test(text)) generic = true;
    return check(text);
  };
  if (room.containsAttachment) reason = mergeSensitiveReason(reason, sensitiveReasons.attachment);
  // Older split rounds show only the shared goal in the timeline. A later
  // reply can echo an excerpt without its original citation marker.
  for (const entry of room.entries ?? []) {
    for (const p of entry.packets ?? []) {
      reason = mergeSensitiveReason(reason, checkField(p.body));
    }
  }
  const title = titleOf(room);
  if (title && !cleanText(title).trim()) generic = true;
  reason = mergeSensitiveReason(reason, checkField(title));
  for (const r of content) {
    if (r.sensitive) generic = true;
    if (r.body && !cleanText(r.body).trim()) generic = true;
    if (r.name && !cleanText(r.name).trim()) generic = true;
    reason = mergeSensitiveReason(reason, checkField(r.name));
    reason = mergeSensitiveReason(reason, checkField(r.body));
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
function buildNote(room, v, summary = false, knownReason) {
  const content = visibleContent(v);
  const title = titleOf(room);
  const reason = knownReason === undefined ? archiveBlockReason(room, v) : knownReason;
  if (!content.length || reason) return;
  const users = [...new Set(content.map((r) => (r.role === "user" ? "我" : r.name)))];
  const answers = content.filter((r) => r.role === "assistant");
  const conclusion = firstLine(answers.at(-1)?.body) || "暂无已完成的回复";
  const todoPattern = /待办|下一步|还需|待确认|尚需|未完成|需要你|需核实/u;
  const todo = answers
    .flatMap((r) =>
      displayText(r.body)
        .split("\n")
        .filter((t) => todoPattern.test(cleanText(t))),
    )
    .slice(-5);
  const closed = v.rows.filter((r) => r.handled && r.problem).map((r) => r.problem + " · 已处理");
  if (
    sensitiveReason(conclusion) ||
    sensitiveReason(todo.join("\n")) ||
    sensitiveReason(users.join("、")) ||
    sensitiveReason(closed.join("\n"))
  )
    return;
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
export function noteFor(room, v, summary = false) {
  return buildNote(room, v, summary);
}
export class ArchiveQueue {
  constructor(ctx, now = Date.now) {
    this.now = now;
    this.ctx = ctx;
    this.pending = new Map();
    this.busy = false;
    this.rescan = false;
    this.pause = null;
  }
  reset(prefs, pause = null) {
    // A new identity also invalidates scans already waiting for a thread read.
    this.ctx.archive = { ...prefs };
    this.pause = pause;
    this.pending.clear();
    this.rescan = false;
  }
  preview(paused) {
    if (this.pause === "preparing") return;
    const next = paused ? "editing" : null;
    if (next !== this.pause) this.reset(this.ctx.archive, next);
  }
  active(prefs) {
    const c = this.ctx;
    return !this.pause && !c.closed && c.loaded && prefs?.enabled && prefs === c.archive;
  }
  editing(id) {
    return (
      this.ctx.editing === id ||
      Boolean(this.ctx.unsavedDrafts?.has(id)) ||
      isPreparingOrBatching(this.ctx, id)
    );
  }
  candidates(now = this.now(), rooms = this.ctx.rooms(), views) {
    const c = this.ctx;
    return rooms.flatMap((room) => {
      if (room.environmentId !== c.store.environment) return [];
      const view = views?.get(room.id) ?? c.view(room);
      if (this.editing(room.id) || !eligible(room, view, now, c.draft(room), c)) return [];
      const reason = archiveBlockReason(room, view);
      const note = reason ? undefined : buildNote(room, view, c.archive?.summary, "");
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
  async scan(explicit = false) {
    const c = this.ctx;
    const prefs = c.archive;
    if (!this.active(prefs)) return;
    if (this.busy) {
      if (explicit) this.rescan = true;
      return;
    }
    this.busy = true;
    try {
      for (const item of this.candidates()) {
        if (!this.active(prefs)) break;
        if (
          item.blocked ||
          [...this.pending.values()].some((p) => p.id === item.id && p.until > this.now())
        )
          continue;
        const room = c.store.room(item.id);
        if (room?.revision !== item.revision) continue;
        try {
          await c.refreshRoom(room);
        } catch {
          continue;
        }
        if (!this.active(prefs)) break;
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
          generation: prefs.generation,
        });
        c.emit("archiveWrite", {
          ...next,
          previous: existing?.checksum ?? "",
          token,
          root: prefs.root,
          summary: prefs.summary,
          revision: item.revision,
          generation: prefs.generation,
        });
      }
      for (const [key, value] of this.pending)
        if (value.until <= this.now()) this.pending.delete(key);
      c.publish();
    } finally {
      this.busy = false;
      if (this.rescan) {
        this.rescan = false;
        c.later("archive-rescan", 0, () => this.scan(true));
      }
    }
  }
  recheck(item) {
    const c = this.ctx;
    const r = c.store.room(item.id);
    if (!r || r.revision !== item.revision || !this.active(c.archive) || this.editing(r.id)) return;
    const view = c.view(r);
    if (!eligible(r, view, this.now(), c.draft(r), c)) return;
    return noteFor(r, view, c.archive.summary);
  }
  mark(item, entry) {
    const c = this.ctx;
    const r = c.store.room(item.id);
    if (
      !r ||
      r.revision !== item.revision ||
      isReadOnlyRoom(r, c.store.environment) ||
      this.editing(r.id) ||
      c.draft(r)
    )
      return;
    const save = () =>
      c.store.save({
        ...r,
        archived: true,
        archiveError: "",
        archiveFile: entry.file,
        archivedAt: this.now(),
      });
    if (c.selected === item.id) c.select("", save);
    else save();
  }
  async receipt(a) {
    if (!a || typeof a !== "object") return;
    const c = this.ctx,
      item = this.pending.get(a.token);
    if (!item) return;
    if (!this.active(item.consent) || item.root !== c.archive.root) {
      this.pending.delete(a.token);
      return;
    }
    if (a.root !== item.root || a.generation !== item.generation) return;
    this.pending.delete(a.token);
    if (item.until <= this.now()) return;
    const room = c.store.room(item.id);
    if (!room) return;
    if (a.ok !== true) {
      if (a.ok === false && a.deferred === true) {
        c.publish();
        return;
      }
      if (room.revision === item.revision)
        c.store.save({ ...room, archiveError: archiveFailureKey(a.failure) });
      c.publish();
      return;
    }
    if (a.checksum !== item.checksum) {
      if (room.revision === item.revision) c.store.save({ ...room, archiveError: "changed" });
      c.publish();
      return;
    }
    need(a.file === item.month + "/" + item.id + "-" + item.contentId + ".md");
    const entry = { file: a.file, checksum: a.checksum };
    c.store.set("note:" + item.root + ":" + item.contentId, entry);
    if (a.deferred === true || this.editing(room.id) || c.draft(room)) {
      c.publish();
      return;
    }
    let refreshed = true;
    try {
      await c.refreshRoom(room);
    } catch {
      refreshed = false;
    }
    if (!this.active(item.consent) || item.root !== c.archive.root) return;
    if (refreshed) {
      const current = this.recheck(item);
      if (current?.contentId === item.contentId) this.mark(item, entry);
    }
    c.publish();
  }
}
