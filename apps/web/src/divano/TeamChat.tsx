/* oxlint-disable t3code/no-untranslated-copy -- Personal Chinese conversations. */
import { useEffect, useRef, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  ArrowLeftRight,
  ArrowUpRight,
  Check,
  Bookmark,
  Copy,
  Download,
  FileText,
  ListChecks,
  MessagesSquare,
  MessageSquareReply,
  Repeat2,
  SendHorizontal,
} from "lucide-react";
import { cn } from "../lib/utils";
import { displayModel, nativeRequest } from "./connections";
import { levelName } from "@t3tools/client-runtime/divano/effort";
import { finishApi, useActiveApi } from "./apiRuns";
import { observeResize } from "../lib/observeResize";
import ChatMarkdown from "../components/ChatMarkdown";
import { useSidebarVisibility } from "../components/ui/sidebar";
import { Dialog, DialogPopup, DialogTitle } from "../components/ui/dialog";
import { computerStep } from "@t3tools/client-runtime/divano/computerStep";
import { ComputerStepPanel } from "./ComputerStepPanel";
import { MemoryButton, MemoryLibrary, type MemoryFocus } from "./MemoryLibrary";
import { useAssistants } from "./assistantStore";
import { memoryOwner } from "@t3tools/client-runtime/divano/memory";
import { DirectComposer } from "./DirectComposer";
import { chatChoice, directProposal } from "@t3tools/client-runtime/divano/direct";
import { look } from "./Avatar";
import { Composer, useWriting } from "./Composer";
import {
  emptyDraft,
  preferredDraft,
  proposalFor,
  fromDuties,
  people,
  selection,
  taskOf,
  withTask,
} from "@t3tools/client-runtime/divano/compose";
import { RunChecklist, TeamEditor } from "./PlaybookLibrary";
import { Mark, iconFor } from "./products";
import { type Playbook } from "@t3tools/client-runtime/divano/playbooks";
import { progressFor, receiptFor, retryIndex } from "@t3tools/client-runtime/divano/progress";
import { saveRoom } from "./rooms";
import { SendPanel, type Preview } from "./SendPanel";
import { useDesk } from "./session";
import { revealPacket } from "./reveal";
import {
  packetOf,
  conversationFor,
  names,
  recap,
  responseFor,
  roomTitle,
  targetId,
  workerName,
  type Room,
  type Entry,
  type Packet,
  type Chair,
} from "@t3tools/client-runtime/divano/team";
import { exportRoom } from "@t3tools/client-runtime/divano/transfer";
import { AssistantLibrary, ChairPicker } from "./Roster";
import { HandOff, Suggestions, type Sharing } from "./HandOff";
import { outlineFor, digestFor } from "@t3tools/client-runtime/divano/chair";
import { useRoomState, type Proposal } from "./useRound";
import { HintButton } from "./HintButton";
import styles from "./team.module.css";

const inertMarkdown = { inert: true } as const;
const clock = (t: number) =>
  new Date(t).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
const actions = {
  plan: "分工",
  follow: "消息",
  review: "评审",
  ask: "转问",
  answer: "答复",
  retry: "重新发送",
  outline: "拆分建议",
  digest: "主持汇总",
};

function Sent({ entry, room }: { entry: Entry; room: Room }) {
  const together = entry.packets.every((p) => p.body === entry.text);
  const historical = entry.packets.some((p) => p.historical);
  const to = entry.packets.map((p) => workerName(room, targetId(p))).join("、");
  return (
    <div className={styles.sent}>
      <div className={styles.bubble}>{entry.text}</div>
      <div className={styles.stamp}>
        <span>
          {historical ? "历史分工" : actions[entry.kind]} · {to}
        </span>
        <time>{clock(entry.time)}</time>
      </div>
      {!together && !historical && (
        <details className={styles.original}>
          <summary>查看发送原文</summary>
          {entry.packets.map((packet) => (
            <div key={packet.messageId}>
              <b>给 {workerName(room, targetId(packet))}</b>
              <p>{packet.body}</p>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}

function CopyText({ value, label = "复制" }: { value: string; label?: string }) {
  const [state, setState] = useState("");
  return (
    <button
      onClick={() => {
        if (!navigator.clipboard) {
          setState("请手动复制");
          return;
        }
        void navigator.clipboard.writeText(value).then(
          () => setState("已复制"),
          () => setState("请手动复制"),
        );
      }}
    >
      {state === "已复制" ? <Check size={16} /> : <Copy size={16} />}
      {state || label}
    </button>
  );
}

export function TeamChat({ room }: { room: Room }) {
  const { go, connected } = useDesk();
  const sidebar = useSidebarVisibility();
  const activeApi = useActiveApi();
  const { lookup, projections } = useRoomState(room);
  const [memory, setMemory] = useState<MemoryFocus | "library" | null>(null);
  const savedPeople = useAssistants();
  const [managing, setManaging] = useState(false);
  const [sharing, setSharing] = useState<Sharing | null>(null);
  const roster = people(room.agents);
  const { writing, change } = useWriting(room.id, preferredDraft(room));
  const person = room.direct ? room.agents?.[0] : undefined;
  const choice = person ? (writing.choice ?? chatChoice(person, room)) : undefined;
  const [preview, setPreview] = useState<Preview | null>(null);
  const [editor, setEditor] = useState<Playbook | null>(null);
  const [checklist, setChecklist] = useState(false);
  const [summary, setSummary] = useState("");
  const [notice, setNotice] = useState("");
  const [problem, setProblem] = useState("");
  const feed = useRef<HTMLDivElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const locked = room.archived || !!room.historyOnly;
  const book = room.playbook;
  const retries = retryIndex(room.entries);
  const packets = room.entries.flatMap((e) => e.packets);
  const workers = packets.filter((p) => !p.chairModel);
  const active = new Map(roster.map((person) => [person.id, packetOf(room, person.id)]));
  const results = new Map(packets.map((p) => [p, responseFor(p, lookup(p, p).projection)]));
  const currentPacket = (p: Packet) =>
    !!p.chairModel || (room.direct ? conversationFor(room, p) : active.get(targetId(p))) === p;
  function receipt(p: Packet) {
    const result = results.get(p);
    return receiptFor(
      p,
      result?.status,
      !!result?.text,
      currentPacket(p) && !!lookup(p, p).waiting,
      !!preview || activeApi.some((item) => item.id === p.messageId),
    );
  }
  const progress = progressFor(room.entries, receipt, room.archived, retries);
  const hasReport = !room.direct && workers.some((p) => receipt(p) === "done");
  const completed = new Map<string, string>();
  for (const person of roster) {
    const last = workers.findLast((p) => targetId(p) === person.id);
    if (last && receipt(last) === "done") completed.set(person.id, results.get(last)!.text);
  }
  const canReview = completed.size >= 2;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- receive the sidebar manage command only in the current editable chat
  useEffect(() => {
    if (locked) return;
    const manage = () => setManaging(true);
    window.addEventListener("divano:open-assistants", manage);
    return () => window.removeEventListener("divano:open-assistants", manage);
  }, [locked]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follow streaming text only while the reader is near the end
  useEffect(() => {
    const viewport = feed.current;
    const content = transcript.current;
    if (!viewport || !content) return;
    let following = true;
    function scroll() {
      if (viewport)
        following = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 52;
    }
    const stop = observeResize([content, viewport], () => {
      if (following) viewport.scrollTop = viewport.scrollHeight;
    });
    viewport.addEventListener("scroll", scroll, { passive: true });
    return () => {
      stop();
      viewport.removeEventListener("scroll", scroll);
    };
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveal new rounds after an explicit send
  useEffect(() => {
    if (room.entries.length && feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [room.entries.length]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fulfill explicit jumps to a specific assistant reply, including on first mount
  useEffect(() => {
    const reveal = () => revealPacket(room.id);
    reveal();
    window.addEventListener("sine:reveal", reveal);
    return () => window.removeEventListener("sine:reveal", reveal);
  }, [room.id]);
  function clear() {
    setProblem("");
    setNotice("");
  }
  function propose(proposal: Proposal) {
    if (locked || preview) return;
    clear();
    setPreview({ room, proposal });
  }
  function compose(kind: "work" | "outline" | "digest" = "work") {
    try {
      if (kind !== "work") {
        if (!room.chair) {
          setProblem("请先选择主持。");
          return;
        }
        propose(
          kind === "outline"
            ? outlineFor(writing.mode === "split" ? writing.common : writing.text, room.chair, book)
            : digestFor(room, projections, room.chair),
        );
        return;
      }
      propose(
        person && choice
          ? directProposal(writing.text, person, choice)
          : proposalFor(writing, book, room.agents),
      );
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "请检查发送内容。");
    }
  }
  function chair(choice?: Chair) {
    try {
      const next = { ...room };
      if (choice) next.chair = choice;
      else delete next.chair;
      saveRoom(next);
      clear();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "无法更换主持。");
    }
  }
  function assign(id: string, task: string) {
    const before = taskOf(writing, id).trim();
    if (before && !window.confirm("追加到 " + workerName(room, id) + " 的现有分工草稿？")) return;
    const chosen = writing.mode === "split" ? selection(writing) : [];
    const text = before ? before + "\n\n" + task : task;
    change(
      withTask({ ...writing, mode: "split", selected: [...new Set([...chosen, id])] }, id, text),
    );
    setSharing(null);
    clear();
  }
  function archive() {
    if (!room.archived && !window.confirm("归档这个对话？\n保留全部记录，进行中的任务不会停止。"))
      return;
    try {
      saveRoom({ ...room, archived: !room.archived });
      clear();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "未能更改对话归档状态。");
    }
  }
  function download() {
    try {
      const contents = exportRoom(room);
      if (
        !window.confirm(
          "导出这个对话？\n包含分工、团队、转发内容、本机目录和会话编号。助手的原始回复保留在本机服务中。",
        )
      )
        return;
      const url = URL.createObjectURL(new Blob([contents], { type: "application/octet-stream" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "Sine-" + room.id.slice(0, 8) + ".divanodesk";
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
      clear();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "导出未完成。");
    }
  }
  function reply(p: Packet, entry: Entry) {
    const member = lookup(p, p);
    const id = targetId(p);
    const result = results.get(p);
    const body = result?.text ?? "";
    const complete = result?.status === "completed" && !!body;
    const current = currentPacket(p);
    const waiting = !!member.waiting && current;
    const step = !locked && !preview && waiting ? computerStep(member.projection, p) : undefined;
    const retried = retries.replacements.has(p.messageId);
    const check = receipt(p) === "check" && !retried;
    const status = retried
      ? "已重新发送"
      : waiting
        ? "等待你在原会话审批"
        : result?.status === "completed"
          ? body
            ? "已回复"
            : "这一轮没有文字回复"
          : result?.status === "failed"
            ? "执行失败"
            : p.to === "api" && p.state === "sent" && !p.apiReply
              ? "原 API 回复未随文件导入"
              : p.state === "failed"
                ? "未能送达"
                : check
                  ? "请先核对原会话，工作台不会自动重发。"
                  : current
                    ? member.status
                    : "正在读取回复…";
    const owner = memoryOwner(room, p, savedPeople.items);
    const identity = room.agents?.find((a) => a.id === id);
    const running =
      current &&
      (p.to === "api"
        ? activeApi.some((item) => item.id === p.messageId)
        : member.busy && !member.mismatch && p.state === "sent");
    const disconnected = !connected && p.to !== "api" && (running || waiting);
    const mood = disconnected
      ? "error"
      : waiting
        ? "waiting"
        : complete
          ? "done"
          : check || p.state === "failed"
            ? "error"
            : running
              ? "running"
              : "idle";
    const source = roster.find((person) => person.id === id)!;
    return (
      <section
        key={p.messageId}
        id={"sine-reply-" + p.messageId}
        tabIndex={-1}
        aria-label={member.name + "的任务"}
        data-recipient={id}
        data-hosting={!!p.chairModel}
        data-complete={complete}
        data-waiting={waiting}
        data-stop={check}
        className={styles.reply}
      >
        <Mark
          kind={iconFor(p.to)}
          small
          mood={mood}
          beat={body.length}
          thread={p.threadId}
          face={identity ? look(identity) : undefined}
        />
        <div className={styles.response}>
          <div className={styles.byline}>
            <strong>{member.name}</strong>
            {p.chatModel && (
              <span className={styles.model} data-chat-model={p.chatModel}>
                {names[p.to]} · {displayModel(p.chatModel)}
              </span>
            )}
            {p.chairModel && <span className={styles.model}>{displayModel(p.chairModel)}</span>}
            {p.effort && <span className={styles.model}>思考 · {levelName(p.effort)}</span>}
            {p.to === "api" &&
              p.state === "pending" &&
              (activeApi.some((item) => item.id === p.messageId) ? (
                <button
                  className={styles.textLink}
                  onClick={() =>
                    void nativeRequest("cancel", { id: p.messageId }).catch(() =>
                      setProblem("停止请求失败，请先核对该连接。"),
                    )
                  }
                >
                  停止请求
                </button>
              ) : (
                <button
                  className={styles.textLink}
                  onClick={() => {
                    if (window.confirm("标记为中断？\n请先核对服务商记录。此操作不会重新发送。"))
                      finishApi(room.id, p.messageId, {
                        state: "failed",
                        error: "请求已中断，请先核对服务商记录。",
                      });
                  }}
                >
                  标记中断
                </button>
              ))}
            {member.shell && (!room.historyOnly || waiting) && (
              <button
                className={cn(styles.textLink, waiting && styles.attention)}
                onClick={() => go("t:" + p.threadId)}
              >
                {waiting && !step ? "前往审批" : "原会话"}
                <ArrowUpRight size={15} />
              </button>
            )}
          </div>
          {body && (
            <div className={styles.answer} data-answer={id}>
              <ChatMarkdown
                text={body}
                cwd={undefined}
                parseRawHtml={false}
                renderInsights={false}
                extensions={inertMarkdown}
                lineBreaks
              />
            </div>
          )}
          {step && <ComputerStepPanel key={step.requestId} step={step} packet={p} />}
          {!step && (!complete || waiting) && (
            <p className={check ? styles.error : styles.lineStatus} role="status">
              {disconnected ? "连接中断，请核对进度" : (!retried && p.error) || status}
            </p>
          )}
          {complete && (
            <div className={styles.actions}>
              <CopyText value={body} />
              {owner && !locked && member.model && (
                <button
                  aria-label={"存为" + member.name + "的记忆"}
                  onClick={() => {
                    if (!member.model) return;
                    setMemory({
                      id: owner,
                      choice: { member: p.to, model: member.model },
                      draft: { text: body, source: { room: room.id, message: p.messageId } },
                    });
                  }}
                >
                  <Bookmark size={16} />
                  存为记忆
                </button>
              )}
              {!locked && !p.chairModel && !room.direct && (
                <>
                  <button onClick={() => setSharing({ kind: "ask", source, body })}>
                    <MessagesSquare size={16} />
                    转问
                  </button>
                  <button onClick={() => setSharing({ kind: "review", source, body })}>
                    <MessageSquareReply size={16} />
                    请人评审
                  </button>
                  {(entry.kind === "ask" || entry.kind === "review") && (
                    <button onClick={() => setSharing({ kind: "answer", source, body })}>
                      <SendHorizontal size={16} />
                      转交答复
                    </button>
                  )}
                </>
              )}
            </div>
          )}
          {complete && !locked && entry.kind === "outline" && (
            <Suggestions text={body} pick={(task) => setSharing({ kind: "assign", task })} />
          )}
          {!locked && retries.available.has(p.messageId) && !result && (
            <button
              className={styles.textLink}
              onClick={() =>
                propose({
                  kind: "retry",
                  text: "仅重发失败的一条",
                  messages: [
                    {
                      to: p.to,
                      from: p.from,
                      body: p.body,
                      retryOf: p.messageId,
                      ...(p.chatModel
                        ? { chatModel: p.chatModel, ...(p.effort ? { effort: p.effort } : {}) }
                        : {}),
                      ...(p.agentId ? { agentId: p.agentId } : {}),
                      ...(p.fromAgentId ? { fromAgentId: p.fromAgentId } : {}),
                    },
                  ],
                })
              }
            >
              仅重发给 {member.name}
            </button>
          )}
        </div>
      </section>
    );
  }
  return (
    <section
      className={styles.chat}
      data-team-discussion
      data-direct-chat={person?.id}
      data-team-stage={room.historyOnly ? "history" : progress.stage}
      data-team-archived={room.archived}
      data-team-complete={progress.complete}
      data-team-expected={progress.expected}
    >
      {memory && (
        <MemoryLibrary
          focus={memory === "library" ? undefined : memory}
          close={() => setMemory(null)}
        />
      )}
      <header className={cn(styles.top, !sidebar && styles.inset)}>
        <div className={styles.title}>
          <h1 aria-description={room.goal}>
            {person ? person.name + " · " + roomTitle(room) : roomTitle(room)}
          </h1>
          <span aria-description={room.workspace}>{room.projectName}</span>
        </div>
        <div className={styles.tools}>
          {!locked && !room.imported && (
            <MemoryButton
              open={() => setMemory(person && choice ? { id: person.id, choice } : "library")}
            />
          )}
          {!locked && person && (
            <HintButton
              aria-label="新建多人对话"
              hint="在新对话中选择团队"
              onClick={() => go("team-library")}
            >
              <MessagesSquare size={18} />
              <span className={styles.wideText}>团队</span>
            </HintButton>
          )}
          {!locked && !room.direct && <ChairPicker choice={room.chair} save={chair} />}
          {book && (
            <HintButton hint={book.name} aria-label="本轮流程" onClick={() => setChecklist(true)}>
              <ListChecks size={19} />
              {room.checked?.length ?? 0}/{book.steps.length}
            </HintButton>
          )}
          {hasReport && (
            <HintButton
              hint="汇总结果"
              aria-label="汇总结果"
              onClick={() => setSummary(recap(room, projections))}
            >
              <FileText size={19} />
              <span className={styles.wideText}>汇总</span>
            </HintButton>
          )}
          <HintButton hint="导出对话" aria-label="导出对话" onClick={download}>
            <Download size={19} />
          </HintButton>
          <HintButton
            hint={room.archived ? "恢复对话" : "归档对话"}
            aria-label={room.archived ? "恢复对话" : "归档对话"}
            onClick={archive}
          >
            {room.archived ? <ArchiveRestore size={19} /> : <Archive size={19} />}
          </HintButton>
        </div>
      </header>
      <div ref={feed} data-team-feed className={styles.feed}>
        <div className={styles.transcript} ref={transcript}>
          {room.historyOnly && <p className={styles.historyTitle}>{room.goal}</p>}
          {room.entries.map((entry) => (
            <article key={entry.id} data-round={entry.kind}>
              <Sent entry={entry} room={room} />
              {entry.packets.map((p) => reply(p, entry))}
            </article>
          ))}
          {!room.entries.length && <p className={styles.notice}>这个对话还没有发送过消息。</p>}
        </div>
      </div>
      <div className={styles.dock}>
        {notice && (
          <p role="status" className={styles.notice}>
            {notice}
          </p>
        )}
        {locked ? (
          <>
            <div className={styles.readOnly}>
              <span>{room.archived ? "对话已归档" : "旧版对话只读，新任务使用独立上下文"}</span>
              {room.archived ? (
                <button className={styles.plain} onClick={archive}>
                  恢复对话
                </button>
              ) : (
                <button
                  className={styles.plain}
                  onClick={() => go(book ? "team-repeat-" + room.id : "team-new")}
                >
                  <Repeat2 size={17} />
                  {book ? "复用团队" : "新对话"}
                </button>
              )}
            </div>
            {problem && (
              <p role="alert" className={styles.error}>
                {problem}
              </p>
            )}
          </>
        ) : (
          <>
            {canReview && (
              <div className={styles.reviewActions}>
                <button
                  className={styles.pill}
                  onClick={() => setSharing({ kind: "cross", replies: completed })}
                  data-cross-review
                >
                  <ArrowLeftRight size={17} />
                  交叉评审
                </button>
              </div>
            )}
            {person && choice ? (
              <DirectComposer
                person={person}
                choice={choice}
                value={writing}
                change={change}
                disabled={!!preview}
                preview={() => compose()}
                problem={problem}
                clearProblem={clear}
              />
            ) : (
              <Composer
                value={writing}
                change={change}
                disabled={!!preview}
                preview={() => compose()}
                saveTeam={(v) => setEditor(fromDuties(v, book, room.agents))}
                problem={problem}
                clearProblem={clear}
                agents={room.agents}
                manage={() => setManaging(true)}
                chair={room.chair}
                outline={() => compose("outline")}
                digest={hasReport ? () => compose("digest") : undefined}
              />
            )}
          </>
        )}
      </div>
      {managing && !locked && (
        <AssistantLibrary
          agents={room.direct ? [] : (room.agents ?? [])}
          direct={!!room.direct}
          close={() => setManaging(false)}
          join={(agent) => {
            if (room.direct) {
              go("team-bot-" + agent.id);
              return;
            }
            saveRoom({ ...room, agents: [...(room.agents ?? []), agent] });
            clear();
            setNotice("已加入 " + agent.name + "，请勾选本轮收件人。");
          }}
        />
      )}
      {sharing && !locked && (
        <HandOff
          room={room}
          sharing={sharing}
          close={() => setSharing(null)}
          propose={propose}
          assign={assign}
        />
      )}
      {preview && (
        <SendPanel
          preview={preview}
          close={() => setPreview(null)}
          done={() => {
            if (preview.proposal.kind === "follow" || preview.proposal.kind === "plan")
              change({
                ...emptyDraft(
                  preview.proposal.messages.length === 1
                    ? preview.proposal.messages[0]!.to
                    : "both",
                ),
                selected: selection(writing),
                ...(choice ? { choice } : {}),
              });
            if (preview.proposal.kind === "outline" && writing.mode !== "split")
              change({ ...writing, text: "", mode: "both", selected: [] });
            setPreview(null);
          }}
        />
      )}
      {checklist && (
        <RunChecklist
          locked={locked}
          close={() => setChecklist(false)}
          room={room}
          repeat={() => go("team-repeat-" + room.id)}
        />
      )}
      {editor && (
        <TeamEditor
          fromPlan
          initial={editor}
          close={() => setEditor(null)}
          saved={() => {
            setEditor(null);
            setNotice("分工已保存到团队与流程。");
          }}
        />
      )}
      {summary && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setSummary("");
          }}
        >
          <DialogPopup className="max-w-2xl">
            <div className={styles.panel}>
              <div data-team-panel="summary" className={styles.preview}>
                <DialogTitle>本机汇总</DialogTitle>
                <textarea rows={14} aria-label="汇总结果" value={summary} readOnly />
                <div className={styles.modalFooter}>
                  <span>仅包含已完成的文字回复</span>
                  <CopyText label="复制汇总" value={summary} />
                </div>
              </div>
            </div>
          </DialogPopup>
        </Dialog>
      )}
    </section>
  );
}
