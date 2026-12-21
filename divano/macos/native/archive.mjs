import { digest, need, uuid } from "./store.mjs";
import { titleOf } from "./timeline.mjs";

export const retention = 7 * 24 * 60 * 60 * 1000;
const cleanText = (s) =>
  String(s ?? "")
    .normalize("NFKC")
    .replace(/\r\n?/gu, "\n")
    .replace(/[\p{Cf}\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu, "");
// Only the non-space character immediately before @ is relevant to this
// boolean check. Matching every possible prefix is quadratic on long CJK lines.
const never =
  /笔记引用\s|安全表单|验证码|动态码|一次性(?:口令|密码)|手机号码?|密码|口令|密钥|私钥|银行卡|身份证|(?:password|passcode|secret|authorization|bearer|cookie|one[- ]time|api[ _-]?key|access[ _-]?token|refresh[ _-]?token|OTP|TOTP|2FA|BEGIN [A-Z ]*PRIVATE KEY|otpauth:|ssh-(?:rsa|ed25519))|(?:^|\W)(?:sk-|rk-|gh[pousr]_|github_pat_|AIza|AKIA|xox[baprs]-)[\w-]{5,}|(?:\d[ ()+.-]*){7,}|[^\s@]@[^\s@]+\.[a-z]{2,}|data:[\w/+.-]+;base64|!\[|<img\b|file:\/\/|\/Users\/|[A-Za-z\d_-]{32,}|[?&][\w-]*(?:token|auth|key)=|^[^\S\r\n\u2028\u2029]*(?:\$\s|sudo\s|\x60{3}|-----BEGIN)/imu;
export function sensitive(text) {
  const plain = cleanText(text);
  return (
    never.test(plain) ||
    /(?:^|\D)(?:\d[ \t-]*){4,6}(?!\d)/u.test(plain.replace(/\b20\d\d-\d\d-\d\d\b/gu, ""))
  );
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
// Only finished, visible messages. Never read raw RPC, form or computer transcripts here.
export function noteFor(room, v, summary = false) {
  const content = v.rows.filter(
    (r) =>
      !r.localOnly &&
      r.body?.trim() &&
      (r.role === "user" || (r.role === "assistant" && r.state === "completed")),
  );
  const title = titleOf(room);
  if (
    !content.length ||
    room.containsAttachment ||
    room.restricted ||
    // Older split rounds show only the shared goal in the timeline. A later
    // reply can echo an excerpt without its original citation marker.
    room.entries?.some((entry) => entry.packets?.some((p) => sensitive(p.body))) ||
    content.some((r) => r.sensitive || sensitive(r.name) || sensitive(r.body)) ||
    sensitive(title)
  )
    return;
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
      if (!eligible(room, view, now, c.draft(room))) return [];
      const note = noteFor(room, view, c.archive?.summary);
      return [
        {
          id: room.id,
          title: titleOf(room),
          time: view.time,
          blocked: !note,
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
    const view = c.view(r);
    if (!eligible(r, view, this.now(), c.draft(r))) return;
    return noteFor(r, view, c.archive.summary);
  }
  mark(item, entry) {
    const c = this.ctx;
    const r = c.store.room(item.id);
    if (r.revision !== item.revision) return;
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
    const c = this.ctx,
      item = this.pending.get(a.token);
    this.pending.delete(a.token);
    if (!item || item.until <= this.now() || item.consent !== c.archive || !c.archive?.enabled)
      return;
    const room = c.store.room(item.id);
    if (!room) return;
    if (!a.ok || a.checksum !== item.checksum) {
      if (room.revision === item.revision)
        c.store.save({ ...room, archiveError: "写入或核对失败，原对话已保留。" });
      c.publish();
      return;
    }
    need(a.file === item.month + "/" + item.id + "-" + item.contentId + ".md");
    const entry = { file: a.file, checksum: a.checksum };
    c.store.set("note:" + item.root + ":" + item.contentId, entry);
    await c.refreshRoom(room);
    if (c.closed) return;
    const current = this.recheck(item);
    if (current?.contentId === item.contentId && c.archive === item.consent) this.mark(item, entry);
    c.publish();
  }
}
