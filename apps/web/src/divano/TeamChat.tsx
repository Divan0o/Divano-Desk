/* oxlint-disable t3code/no-untranslated-copy -- Local Chinese collaboration UI. */
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ProviderInstanceId } from "@t3tools/contracts";
import {
  ArrowUpRight,
  ArrowUp,
  ArrowLeftRight,
  AtSign,
  ClipboardPaste,
  Copy,
  FileText,
  ListChecks,
  BookmarkPlus,
  MessagesSquare,
  Send,
} from "lucide-react";
import ChatMarkdown from "../components/ChatMarkdown";
import { Dialog, DialogPopup, DialogTitle } from "../components/ui/dialog";
import { cn, randomUUID } from "../lib/utils";
import styles from "./team.module.css";
import { observeResize } from "../lib/observeResize";
import { usePrimaryEnvironmentId } from "../state/environments";
import { RunChecklist, TeamEditor } from "./PlaybookLibrary";
import { baseTeam, reviewers, reviewNames, type Playbook } from "./playbooks";
import { Mark } from "./products";
import { hostChat, useDesk } from "./session";
import { addEntry, useSelection, clearSelection } from "./rooms";
import {
  alreadyInRoom,
  assignment,
  hostBrief,
  maxBody,
  members,
  names,
  other,
  packetOf,
  parsePlan,
  planInput,
  recap,
  recipients,
  relay,
  responseFor,
  roomTitle,
  type Entry,
  type Member,
  type Packet,
  type Room,
} from "./team";
import { type Proposal, useRound } from "./useRound";
import { progressFor, receiptFor, retryIndex } from "./progress";

type Panel =
  | { op: "import"; text: string; fromComposer?: boolean }
  | { op: "export"; text: string; title: string }
  | { op: "confirm"; value: Proposal; revision: string };
const replyMarkdown = { inert: true } as const;
const captions = {
  plan: "派单",
  review: "交叉评审",
  ask: "提问",
  answer: "回应",
  follow: "跟进",
  retry: "重发",
};
const clock = (t: number) =>
  new Date(t).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
const iconFor = (id: Member | "gemini") => (id === "antigravity" ? "agy" : id);
const heading = (packet: Packet) => names[packet.from] + " → " + names[packet.to];
function initialPanel(key: string): Panel | null {
  try {
    const saved: Panel | null = JSON.parse(sessionStorage.getItem(key) ?? "null");
    return saved?.op === "confirm" && Array.isArray(saved.value?.messages) ? saved : null;
  } catch {
    return null;
  }
}

export function TeamChat({ room }: { room: Room }) {
  const { go, connected, roomControls } = useDesk();
  const env = usePrimaryEnvironmentId();
  const navigate = useNavigate();
  const { crew, projections, pending, send } = useRound(room);
  const key = "divano:edit:" + room.id;
  const [saved, setSaved] = useState<Panel | null>(() => initialPanel(key));
  const [line, setLine] = useState("");
  const [checklist, setChecklist] = useState(false);
  const [template, setTemplate] = useState<Playbook | null>(null);
  const book = room.playbook;
  const reviewMode = book?.review ?? "both";
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const staged = useSelection(room.id);
  const expired = saved?.op === "confirm" && saved.revision !== room.revision && !pending;
  const panel: Panel | null = room.archived
    ? null
    : staged
      ? { op: "import", text: staged.text }
      : expired
        ? null
        : saved;
  const feed = useRef<HTMLDivElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const to = recipients(line);
  const brief = planInput(line);
  const firstHost = room.entries.some((e) => e.kind === "host");
  const sent = room.entries.some((e) => e.packets.length > 0);
  const retries = retryIndex(room.entries);
  const packets = room.entries.flatMap((e) => e.packets);
  const activeByMember = {
    antigravity: packetOf(room, "antigravity"),
    codex: packetOf(room, "codex"),
  };
  const results = new Map(packets.map((p) => [p, responseFor(p, projections[p.to])]));
  const receipt = (p: Packet) => {
    const result = results.get(p);
    return receiptFor(
      p,
      result?.status,
      !!result?.text,
      crew[p.to].waiting && activeByMember[p.to] === p,
      pending,
    );
  };
  const progress = progressFor(room.entries, receipt, room.archived, retries);
  const stage =
    progress.stage === "review" && reviewMode === "none"
      ? "report"
      : progress.stage === "review" && reviewMode !== "both"
        ? "one-review"
        : progress.stage;
  const latest = (id: Member) => {
    // Do not silently fall back to a previous reply when the newest request failed.
    const pkt = packets.findLast((p) => p.to === id);
    if (!pkt || receipt(pkt) !== "done") return "";
    const result = results.get(pkt);
    return result?.status === "completed" ? result.text : "";
  };
  const canReview = !!latest("antigravity") && !!latest("codex");
  const canReport = room.entries.some((e) =>
    e.packets.some((p) => {
      const response = results.get(p);
      return response?.status === "completed" && !!response.text;
    }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follow the end while replies load, leaving a reader who scrolled up in place
  useEffect(() => {
    const viewport = feed.current;
    const content = transcript.current;
    if (!viewport || !content) return;
    let following = true;
    const scrolled = () => {
      following = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop < 52;
    };
    const stop = observeResize([content, viewport], () => {
      if (following) viewport.scrollTop = viewport.scrollHeight;
    });
    viewport.addEventListener("scroll", scrolled, { passive: true });
    return () => {
      stop();
      viewport.removeEventListener("scroll", scrolled);
    };
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveal each newly appended round
  useEffect(() => {
    if (room.entries.length > 0 && feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [room.entries.length]);
  function show(next: Panel | null) {
    if (staged) clearSelection(room.id);
    setSaved(next);
    setError("");
    setNotice("");
    try {
      if (next?.op === "confirm") sessionStorage.setItem(key, JSON.stringify(next));
      else sessionStorage.removeItem(key);
    } catch {
      setError("草稿只在当前页面保留。");
    }
  }
  function propose(value: Proposal, revision?: string) {
    show({ op: "confirm", value, revision: revision ?? room.revision });
  }
  function review() {
    propose({
      kind: "review",
      text: reviewNames[reviewMode],
      messages: reviewers(reviewMode).map((id) => ({
        to: id,
        from: other(id),
        body: relay("review", other(id), latest(other(id)), book),
      })),
    });
  }
  function plan(text: string, revision?: string) {
    const parsed = parsePlan(text);
    propose(
      {
        kind: "plan",
        text: "Gemini 的分工",
        messages: members.map((id) => ({
          to: id,
          from: "gemini",
          body: parsed ? assignment(room.goal, parsed[id], other(id), book) : "",
        })),
      },
      revision,
    );
  }
  function share(id: Member, body: string, kind: "review" | "ask" | "answer") {
    propose({
      kind,
      text: names[id] + " → " + names[other(id)],
      messages: [{ to: other(id), from: id, body: relay(kind, id, body, book) }],
    });
  }
  function openHost() {
    hostChat(room.hostId, "主聊 · " + roomTitle(room));
  }
  function invite() {
    show({
      op: "export",
      title: "请 Gemini 主持分工",
      text: hostBrief(room.goal, room.scratch, book),
    });
  }
  function asTemplate(text: string) {
    const tasks = parsePlan(text);
    if (!tasks) return;
    setTemplate({ ...(book ?? baseTeam), ...tasks, name: "" });
  }
  function saveDraftDuties(proposal: Proposal) {
    if (proposal.kind !== "plan" || pending) return;
    const draft = { ...(book ?? baseTeam), name: "" };
    for (const message of proposal.messages) {
      const body = message.body.trim();
      const boundary = body.lastIndexOf("\n\n共同目标\n" + room.goal + "\n\n");
      draft[message.to] =
        body.startsWith("任务\n") && boundary > 0 ? body.slice(3, boundary).trim() : body;
    }
    setTemplate(draft);
  }
  function prepareSavedDuties() {
    if (!book || sent || firstHost || room.archived) return;
    propose({
      kind: "plan",
      text: "团队分工 · " + book.name,
      messages: members.map((id) => ({
        to: id,
        from: "me",
        body: assignment(room.goal, book[id], other(id)) + "\n\n验收标准\n" + book.acceptance,
      })),
    });
  }
  function toHost() {
    show({ op: "export", title: "向 Gemini 汇报", text: recap(room, projections) });
  }
  function openSettings(id: Member) {
    void navigate({
      to: "/settings/providers",
      search: { instanceId: ProviderInstanceId.make(id), ...(env ? { environmentId: env } : {}) },
    });
  }
  function submitLine() {
    if (!line.trim()) return;
    if (brief) {
      show({ op: "import", text: line.trim(), fromComposer: true });
      return;
    }
    if (to.includes("gemini") && to.length > 1) {
      setError("Gemini 通过官网接收消息，请单独发给主持人。");
      return;
    }
    if (!to.length || to.includes("gemini")) {
      show({ op: "export", title: "向 Gemini 提问", text: line.trim() });
      return;
    }
    propose({
      kind: "follow",
      text: "我的跟进",
      messages: to.flatMap((id) =>
        id === "gemini" ? [] : [{ to: id, from: "me" as const, body: line.trim() }],
      ),
    });
  }
  async function submitPanel(active: Panel) {
    setError("");
    try {
      if (active.op === "import") {
        const text = active.text.trim();
        if (!text) return;
        if (alreadyInRoom(room, text)) {
          setError("这段回复已在群聊中。请回到原消息查看分工，避免重复派单。");
          return;
        }
        const updated = addEntry(room, {
          id: randomUUID(),
          kind: "host",
          text,
          time: Date.now(),
          packets: [],
        });
        if (active.fromComposer) setLine("");
        if (parsePlan(text)) plan(text, updated.revision);
        else show(null);
      } else if (active.op === "export") {
        // Write-only clipboard. The website gets the text only when the user pastes it.
        try {
          await navigator.clipboard.writeText(active.text);
        } catch {
          setError("浏览器未允许复制。请全选上面的内容，手动复制后打开 Gemini。");
          return;
        }
        addEntry(room, {
          id: randomUUID(),
          kind: "copied",
          text: active.text,
          time: Date.now(),
          packets: [],
        });
        show(null);
        if (active.title === "向 Gemini 提问") setLine("");
        setNotice("已复制，请在 Gemini 官网粘贴并发送。回来后点「导入 Gemini 回复」。");
        openHost();
      } else if (active.revision !== room.revision) {
        setError("群聊已发生变化，请重新预览任务。");
      } else if (await send(active.value)) {
        if (active.value.kind === "follow") setLine("");
        show(null);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "未能完成操作，请检查本机连接。");
    }
  }
  function renderPacket(p: Packet, entry: Entry) {
    const result = results.get(p);
    const member = crew[p.to];
    const done = result?.status === "completed";
    const reply = result?.text ?? "";
    const active = activeByMember[p.to] === p;
    const incomplete = !result && (p.state === "unknown" || p.state === "pending");
    const status = retries.replacements.has(p.messageId)
      ? "已重发 · 见后续记录"
      : done
        ? reply
          ? "已回复"
          : "未收到有效回复"
        : result?.status === "failed"
          ? "执行失败"
          : result?.status === "interrupted" ||
              result?.status === "cancelled" ||
              result?.status === "rolled_back"
            ? "已停止"
            : p.state === "failed"
              ? "派单失败"
              : incomplete
                ? pending
                  ? "正在发出"
                  : "待核对"
                : active
                  ? member.status
                  : "读取记录中";
    const asked = recipients(reply).includes(other(p.to));
    return (
      <section
        className={styles.delivery}
        data-recipient={p.to}
        data-complete={done && !!reply}
        data-waiting={member.waiting && active}
        data-stop={receipt(p) === "check" && !retries.replacements.has(p.messageId)}
        key={p.messageId}
      >
        <details>
          <summary>
            <span>{heading(p)}</span>
            <small>{status}</small>
          </summary>
          <p className={styles.copy}>{p.body}</p>
        </details>
        <div className={styles.response}>
          <Mark small kind={iconFor(p.to)} />
          <div className="min-w-0 flex-1">
            <div className={styles.byline}>
              <b>{names[p.to]}</b>
              {member.shell && (
                <button className={styles.link} onClick={() => go("t:" + p.threadId)}>
                  {member.waiting && active ? "前往审批" : "原会话"}
                  <ArrowUpRight size={13} />
                </button>
              )}
            </div>
            {reply ? (
              <div
                className="min-w-0 select-text text-sm leading-6 wrap-anywhere"
                data-answer={p.to}
              >
                <ChatMarkdown
                  text={reply}
                  cwd={undefined}
                  parseRawHtml={false}
                  renderInsights={false}
                  extensions={replyMarkdown}
                  lineBreaks
                />
              </div>
            ) : (
              <p className={styles.hint}>
                {p.error ||
                  (member.waiting && active
                    ? "等待你在原会话处理审批。"
                    : done
                      ? "本轮没有可转发的文字，请查看原会话。"
                      : incomplete && !pending
                        ? "请先核对原会话，工作台不会自动重发。"
                        : status)}
              </p>
            )}
            {!room.archived && done && reply && (
              <div className={styles.actions}>
                <button className={styles.chip} onClick={() => share(p.to, reply, "ask")}>
                  {asked ? "转交问题给" : "转问 "}
                  {names[other(p.to)]}
                </button>
                <button className={styles.chip} onClick={() => share(p.to, reply, "review")}>
                  请 {names[other(p.to)]} 评审
                </button>
                {(entry.kind === "ask" || entry.kind === "review") && (
                  <button className={styles.chip} onClick={() => share(p.to, reply, "answer")}>
                    把答复转给 {names[other(p.to)]}
                  </button>
                )}
              </div>
            )}
            {!room.archived && retries.available.has(p.messageId) && !result && (
              <button
                className={styles.link}
                onClick={() =>
                  propose({
                    kind: "retry",
                    text: "仅重发失败的一条",
                    messages: [{ to: p.to, from: p.from, body: p.body, retryOf: p.messageId }],
                  })
                }
              >
                仅重发给 {names[p.to]}
              </button>
            )}
          </div>
        </div>
      </section>
    );
  }
  const menu = (
    <div className={styles.actions}>
      <button className={styles.chip} onClick={() => show({ op: "import", text: "" })}>
        <ClipboardPaste size={14} />
        导入 Gemini 回复
      </button>
      {reviewMode !== "none" && (
        <button className={styles.chip} onClick={review} disabled={!canReview || pending}>
          <ArrowLeftRight size={14} />
          {reviewMode === "both" ? "交叉评审" : reviewNames[reviewMode]}
        </button>
      )}
      <button className={styles.chip} onClick={toHost} disabled={!canReport}>
        <FileText size={14} />
        汇报给 Gemini
      </button>
    </div>
  );
  const title =
    panel?.op === "confirm"
      ? panel.value.kind === "plan"
        ? "核对整份计划"
        : panel.value.kind === "review" && panel.value.messages.length === 1
          ? "单人评审"
          : captions[panel.value.kind]
      : panel?.op === "export"
        ? panel.title
        : "导入 Gemini 回复";
  return (
    <div className={styles.layout}>
      <div
        data-team-discussion
        data-team-host={room.hostId}
        data-team-archived={room.archived}
        data-team-stage={stage}
        data-team-complete={progress.complete}
        data-team-expected={progress.expected}
        className={styles.discussion}
      >
        <div className={styles.channel}>
          <h2>{roomTitle(room)}</h2>
          {book && (
            <button
              className={styles.chip}
              disabled={!!panel || pending}
              onClick={() => setChecklist(true)}
              aria-label="查看本轮流程"
            >
              <ListChecks size={15} />
              <span className="max-w-32 truncate">{book.name}</span> {room.checked?.length ?? 0}/
              {book.steps.length}
            </button>
          )}
          <button className={styles.link} disabled={room.archived} onClick={openHost}>
            <Mark small kind="gemini" />
            Gemini 主聊
            <ArrowUpRight size={14} />
          </button>
        </div>
        <div
          data-team-feed
          className={cn(styles.feed, "scrollbar-gutter-both")}
          ref={feed}
          aria-label="群聊记录"
        >
          <div ref={transcript}>
            <article className={styles.goal}>
              <div className={styles.byline}>
                <b>我</b>
                <small>{clock(room.created)}</small>
              </div>
              <p className={styles.copy}>{room.goal}</p>
            </article>
            {!room.archived && !firstHost && !sent && (
              <div className={styles.guide}>
                <Mark kind="gemini" small />
                <div>
                  <strong>请 Gemini 制定分工</strong>
                  <p>
                    复制提示到官网输入框，亲自发送。
                    {roomControls
                      ? "收到回复后，在官网选中分工带回群聊，或手动粘贴。"
                      : "收到回复后，复制分工并在这里点「导入 Gemini 回复」。"}
                  </p>
                  <div className={styles.actions}>
                    <button className={cn(styles.button, styles.primary)} onClick={invite}>
                      <Copy size={15} />
                      准备分工提示
                    </button>
                    {book && (
                      <button className={styles.button} onClick={prepareSavedDuties}>
                        按已存分工预览
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
            {room.entries.map((entry, i) => (
              <article key={entry.id} data-round={entry.kind}>
                {entry.kind === "host" ? (
                  <div className={styles.host}>
                    <Mark small kind="gemini" />
                    <div className="min-w-0 flex-1">
                      <div className={styles.byline}>
                        <b>Gemini</b>
                        <span className={styles.pill}>主持 · 已导入</span>
                        <small>{clock(entry.time)}</small>
                      </div>
                      <p className={styles.copy}>{entry.text}</p>
                      {parsePlan(entry.text) && (
                        <button
                          className={cn(styles.chip, "mt-3 mr-2")}
                          onClick={() => asTemplate(entry.text)}
                        >
                          <BookmarkPlus size={14} />
                          将分工存为团队
                        </button>
                      )}
                      {!room.archived &&
                        i === room.entries.findLastIndex((e) => e.kind === "host") &&
                        !room.entries.slice(i + 1).some((e) => e.kind === "plan") && (
                          <button
                            onClick={() => plan(entry.text)}
                            className={cn(styles.chip, "mt-3")}
                          >
                            {parsePlan(entry.text) ? "查看分工并派单" : "手动划分任务"}
                          </button>
                        )}
                    </div>
                  </div>
                ) : entry.kind === "copied" ? (
                  <details className={styles.exported}>
                    <summary>
                      我 → Gemini · 已复制，官网手动发送 <small>{clock(entry.time)}</small>
                    </summary>
                    <p className={styles.copy}>{entry.text}</p>
                  </details>
                ) : (
                  <>
                    <div className={styles.round}>
                      <b>
                        {entry.kind === "review" && entry.packets.length === 1
                          ? "单人评审"
                          : captions[entry.kind]}
                      </b>
                      <span>{entry.packets.length} 条</span>
                      <small>{clock(entry.time)}</small>
                    </div>
                    {entry.packets.map((p) => renderPacket(p, entry))}
                  </>
                )}
              </article>
            ))}
            <div ref={bottom} />
          </div>
        </div>
        {room.archived ? (
          <p className={cn(styles.hint, "p-5")}>已归档。恢复群聊后可继续协作。</p>
        ) : (
          <div className={styles.compose}>
            {notice && (
              <p className={styles.hint} role="status">
                {notice}
              </p>
            )}
            {expired && !panel && (
              <p className={styles.hint} role="status">
                其他窗口已更新群聊，旧预览已失效。请核对最新进展。
              </p>
            )}
            {!panel && error && (
              <p className={styles.error} role="alert">
                {error}
              </p>
            )}
            {menu}
            {brief && (
              <p className={styles.hint} role="status">
                {brief === "split"
                  ? "已识别两份分工。导入后分开预览，每位助手只收自己的任务。"
                  : "识别到两位助手的段落。请先核对分工标签，避免把全文发给两人。"}
              </p>
            )}
            <div className={styles.field}>
              <textarea
                ref={input}
                value={line}
                onChange={(e) => {
                  setLine(e.target.value);
                  setError("");
                }}
                onPaste={(event) => {
                  if (line.trim() || pending) return;
                  const value = event.clipboardData?.getData("text/plain")?.trim();
                  if (!value || !planInput(value)) return;
                  event.preventDefault();
                  if (value.length <= maxBody) setLine(value);
                  show({ op: "import", text: value, fromComposer: true });
                }}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing &&
                    event.keyCode !== 229
                  ) {
                    event.preventDefault();
                    if (!pending && !event.repeat) submitLine();
                  }
                }}
                aria-label="群聊消息"
                maxLength={maxBody}
                rows={2}
                placeholder="粘贴 Gemini 分工，或 @ 助手跟进。回车先预览"
              />
              <div className={styles.row}>
                {members.map((id) => (
                  <button
                    key={id}
                    className={styles.plain}
                    onClick={() => {
                      setLine((previous) => "@" + names[id] + " " + previous);
                      input.current?.focus();
                    }}
                  >
                    <AtSign size={13} />
                    {names[id]}
                  </button>
                ))}
                <div className="grow" />
                <button
                  aria-label={brief ? "导入分工" : "预览群聊消息"}
                  disabled={!line.trim() || pending}
                  className={cn(styles.button, styles.primary)}
                  onClick={submitLine}
                >
                  <span>
                    {brief
                      ? "导入分工"
                      : to.length
                        ? to.map((id) => names[id]).join(" + ")
                        : "Gemini"}
                  </span>
                  <ArrowUp size={15} />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
      <aside className={styles.members}>
        <h3>
          群聊成员 <small>3</small>
        </h3>
        <button className={styles.person} onClick={openHost} disabled={room.archived}>
          <Mark kind="gemini" small />
          <span>
            <b>Gemini</b>
            <small>主持 · 官网手动发送</small>
          </span>
          <ArrowUpRight size={14} />
        </button>
        {members.map((id) => {
          const person = crew[id];
          return (
            <button
              className={styles.person}
              key={id}
              data-member={id}
              disabled={person.ready && !person.shell}
              onClick={() =>
                !person.ready ? openSettings(id) : person.shell && go("t:" + person.shell.id)
              }
            >
              <Mark small kind={iconFor(id)} />
              <span>
                <b>{names[id]}</b>
                <small className={!person.ready || person.waiting ? styles.warn : ""}>
                  {person.status}
                </small>
              </span>
              {(!person.ready || person.shell) && <ArrowUpRight size={14} />}
            </button>
          );
        })}
        {book && (
          <section>
            <h3>
              团队与流程 <small>{reviewNames[reviewMode]}</small>
            </h3>
            <p>{book.name}</p>
            <button
              className={styles.link}
              onClick={() => setChecklist(true)}
              disabled={!!panel || pending}
            >
              <ListChecks size={14} />
              流程清单 · {room.checked?.length ?? 0}/{book.steps.length}
            </button>
          </section>
        )}
        <section>
          <h3>开发项目</h3>
          <b>{room.projectName}</b>
          <p>{room.workspace}</p>
          <p>{room.scratch ? "每位助手使用独立子目录" : "两位助手共用项目目录"}</p>
        </section>
        <section>
          <h3>协作方式</h3>
          <p>计划一次确认，工具分开审批。助手只能收到你确认转给它的消息。</p>
          {!connected && <p>当前浏览器未连接侧栏，请手动粘贴 Gemini 的回复。</p>}
          {connected && !roomControls && (
            <p>当前侧栏可切换会话。重启独立浏览器或重载扩展后，可从官网带回选中文字。</p>
          )}
          {sent && (
            <button
              className={styles.link}
              onClick={() => bottom.current?.scrollIntoView({ block: "nearest" })}
            >
              <MessagesSquare size={14} />
              查看最新进展
            </button>
          )}
          <a
            className={styles.credit}
            href="/divano-credits/NOTICE.txt"
            target="_blank"
            rel="noreferrer"
          >
            点名识别 · OpenMausBot
          </a>
        </section>
      </aside>
      {checklist && !panel && (
        <RunChecklist
          room={room}
          locked={pending}
          close={() => setChecklist(false)}
          repeat={() => go("team-repeat-" + room.id)}
        />
      )}
      {template && (
        <TeamEditor
          initial={template}
          fromPlan
          close={() => setTemplate(null)}
          saved={(item) => {
            setNotice("已保存团队「" + item.book.name + "」，可在「团队与流程」中复用。");
            setTemplate(null);
          }}
        />
      )}
      <Dialog
        open={!!panel && !template}
        onOpenChange={(open) => {
          if (!open && !pending && !template) show(null);
        }}
      >
        {panel && !template && (
          <DialogPopup
            showCloseButton={!pending}
            className="max-w-3xl overflow-y-auto"
            initialFocus={false}
          >
            <div
              data-team-panel={
                panel.op === "confirm"
                  ? panel.value.kind === "review" && panel.value.messages.length === 1
                    ? "single-review"
                    : panel.value.kind
                  : panel.op
              }
              className={cn(styles.room, styles.review)}
            >
              <DialogTitle>{title}</DialogTitle>
              {panel.op === "confirm" ? (
                <>
                  <p className={styles.hint}>
                    {room.projectName} · {room.workspace}
                  </p>
                  <p className={styles.hint}>
                    {panel.value.kind === "follow" && panel.value.messages.length === 2
                      ? "这是共同跟进，两位助手将收到同一段原文。分工请使用「导入 Gemini 回复」。"
                      : "请检查收件人和全文。"}
                    {room.scratch
                      ? "临时工作区按助手分开目录，需要共享代码时请在同一项目新建群聊。"
                      : "两位助手共用项目目录，请确保修改范围不重叠。"}
                  </p>
                  <div
                    className={cn(styles.drafts, panel.value.messages.length === 2 && styles.pair)}
                  >
                    {panel.value.messages.map((item, i) => {
                      const member = crew[item.to];
                      return (
                        <div className={styles.draft} key={item.to}>
                          <label htmlFor={"dv-" + item.to}>
                            <Mark small kind={iconFor(item.to)} />
                            {heading({ ...item, messageId: "", threadId: "", state: "pending" })}
                          </label>
                          <small>
                            {member.model || "未选择模型"} · {member.status}
                          </small>
                          <textarea
                            id={"dv-" + item.to}
                            aria-label={"发给 " + names[item.to]}
                            rows={11}
                            value={item.body}
                            disabled={pending}
                            placeholder="填写这位助手的任务、边界和验收标准"
                            onChange={(e) =>
                              show({
                                ...panel,
                                value: {
                                  ...panel.value,
                                  messages: panel.value.messages.map((p, j) =>
                                    i === j ? { ...p, body: e.target.value } : p,
                                  ),
                                },
                              })
                            }
                          />
                          {item.body.length > maxBody && (
                            <p className={styles.error}>请缩短到 24,000 字以内。</p>
                          )}
                          {!member.ready && (
                            <button className={styles.link} onClick={() => openSettings(item.to)}>
                              去连接 {names[item.to]}
                              <ArrowUpRight size={13} />
                            </button>
                          )}
                          {member.waiting && member.shell && (
                            <button
                              className={styles.link}
                              onClick={() => go("t:" + member.shell?.id)}
                            >
                              前往审批
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              ) : (
                <>
                  <p className={styles.hint}>
                    {panel.op === "import"
                      ? "只导入你选中的内容。分工使用单独一行的 @Antigravity 和 @Codex 标记，普通回复也可以带回群聊。"
                      : "可先删去不想分享的内容。复制后在 Gemini 官网粘贴并发送，工作台不会代发。"}
                  </p>
                  <textarea
                    aria-label={panel.op === "import" ? "Gemini 回复" : "给 Gemini 的内容"}
                    value={panel.text}
                    onChange={(e) => show({ ...panel, text: e.target.value })}
                    placeholder={
                      panel.op === "import"
                        ? "在此粘贴 Gemini 的回复"
                        : "编辑准备发给 Gemini 的内容"
                    }
                    rows={12}
                  />
                  {panel.text.length > 96000 && (
                    <p className={styles.error}>请缩短至 96,000 字以内。</p>
                  )}
                  {panel.op === "import" && panel.text.trim() && (
                    <p className={styles.hint}>
                      {parsePlan(panel.text)
                        ? "已识别两份任务，导入后会先显示预览。"
                        : "将作为普通发言导入，你也可以随后手动划分任务。"}
                    </p>
                  )}
                </>
              )}
              {error && (
                <p className={styles.error} role="alert">
                  {error}
                </p>
              )}
              <div className={styles.footer}>
                {panel.op === "confirm" && panel.value.kind === "plan" && (
                  <button
                    className={styles.plain}
                    disabled={pending}
                    onClick={() => saveDraftDuties(panel.value)}
                  >
                    <BookmarkPlus size={15} />
                    保存分工
                  </button>
                )}
                <button className={styles.plain} disabled={pending} onClick={() => show(null)}>
                  取消
                </button>
                <button
                  className={cn(styles.button, styles.primary)}
                  disabled={
                    pending ||
                    (panel.op === "confirm"
                      ? panel.value.messages.some(
                          (p) => !p.body.trim() || p.body.length > maxBody || !crew[p.to].available,
                        )
                      : !panel.text.trim() || panel.text.length > 96000)
                  }
                  onClick={(e) => {
                    if (e.isTrusted) void submitPanel(panel);
                  }}
                >
                  {panel.op === "export" ? <Copy size={15} /> : <Send size={15} />}
                  {pending
                    ? "正在发送…"
                    : panel.op === "import"
                      ? "确认导入"
                      : panel.op === "export"
                        ? "复制并打开 Gemini"
                        : panel.value.messages.length === 2
                          ? "整单发送"
                          : "发送给 " + names[panel.value.messages[0]!.to]}
                </button>
              </div>
            </div>
          </DialogPopup>
        )}
      </Dialog>
    </div>
  );
}
