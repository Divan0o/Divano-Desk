/* oxlint-disable t3code/no-untranslated-copy -- Personal Chinese desktop. */
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ArrowRight, Bookmark, ChevronDown, FolderInput, Layers3, X } from "lucide-react";
import { randomUUID, cn } from "../lib/utils";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useSidebarVisibility } from "../components/ui/sidebar";
import { copyThinking } from "@t3tools/client-runtime/divano/effort";
import { Composer, useWriting } from "./Composer";
import {
  emptyDraft,
  draftTitle,
  hasWriting,
  proposalFor,
  fromDuties,
} from "@t3tools/client-runtime/divano/compose";
import { PlaybookLibrary, TeamEditor, TeamSpec } from "./PlaybookLibrary";
import { templateCopy, type Playbook } from "@t3tools/client-runtime/divano/playbooks";
import { usePlaybooks } from "./playbookStore";
import { ProjectPicker, useWorkspace } from "./Workspace";
import { SendPanel, type Preview } from "./SendPanel";
import { Avatar, look } from "./Avatar";
import a from "./avatar.module.css";
import { MemoryLibrary, MemoryButton } from "./MemoryLibrary";
import { useAssistants } from "./assistantStore";
import { useDefaults } from "./connections";
import { primaryBot, chatChoice, directProposal } from "@t3tools/client-runtime/divano/direct";
import { DirectComposer } from "./DirectComposer";
import { saveRoom } from "./rooms";
import { useDesk } from "./session";
import { outlineFor } from "@t3tools/client-runtime/divano/chair";
import { AssistantLibrary, ChairPicker, useCatalog } from "./Roster";
import { type Assistant, copyAssistants } from "@t3tools/client-runtime/divano/profiles";
import { isChair, roomTitle, type Room, type Chair } from "@t3tools/client-runtime/divano/team";
import { importRoom, transferLimit } from "@t3tools/client-runtime/divano/transfer";
import { withBusy } from "./withBusy";
import { HintButton } from "./HintButton";
import styles from "./team.module.css";

type DraftContext = { book?: Playbook; chair?: Chair; agents: Assistant[]; target: string };
function readContext(key: string, source?: Playbook): DraftContext {
  try {
    const raw = sessionStorage.getItem(key);
    if (raw) {
      const parsed: DraftContext = JSON.parse(raw);
      const agents = copyAssistants(parsed.agents);
      if (typeof parsed.target === "string" && (!parsed.chair || isChair(parsed.chair))) {
        return {
          agents,
          target: parsed.target,
          ...(parsed.book ? { book: templateCopy(parsed.book) } : {}),
          ...(parsed.chair
            ? {
                chair: {
                  member: parsed.chair.member,
                  model: parsed.chair.model,
                  ...copyThinking(parsed.chair),
                },
              }
            : {}),
        };
      }
    }
  } catch {
    // An unreadable setup can never select an account or a folder.
  }
  return {
    target: "",
    agents: copyAssistants(source?.agents ?? []),
    ...(source ? { book: templateCopy(source) } : {}),
  };
}

export function TeamPage({ selected, rooms }: { selected: string; rooms: Room[] }) {
  const env = usePrimaryEnvironmentId();
  const repeat = selected.startsWith("repeat-");
  const named = selected.startsWith("bot-");
  const draftKey = String(env) + ":new:" + (repeat || named ? selected : "default");
  const defaults = useDefaults();
  const catalog = useCatalog();
  const principal = primaryBot(
    defaults.codex ?? { member: "codex", model: catalog("codex").first },
  );
  const savedPeople = useAssistants();
  const person = named
    ? savedPeople.items.find((item) => item.id === selected.slice(4))
    : principal;
  const setupKey = "divano:draftContext:v2:" + draftKey;
  const [initial] = useState(() =>
    readContext(
      setupKey,
      repeat ? rooms.find((r) => r.id === selected.slice(7))?.playbook : undefined,
    ),
  );
  const workspace = useWorkspace(initial.target);
  const { all, target } = workspace;
  const { go } = useDesk();
  const sidebar = useSidebarVisibility();
  const saved = usePlaybooks();
  const picker = useRef<HTMLInputElement>(null);
  const [library, setLibrary] = useState(selected === "library");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [editor, setEditor] = useState<Playbook | null>(null);
  const [book, setBook] = useState(initial.book);
  const [memory, setMemory] = useState(false);
  const [managing, setManaging] = useState(selected === "assistants");
  const [chair, setChair] = useState(initial.chair);
  const [agents, setAgents] = useState(initial.agents);
  const { writing, change } = useWriting(
    draftKey,
    initial.book ? { ...emptyDraft("both"), selected: [] } : emptyDraft(),
  );
  const drafting = hasWriting(writing);
  const direct =
    !chair &&
    !book &&
    !agents.length &&
    !writing.team &&
    writing.mode === "codex" &&
    !writing.selected;
  const choice = writing.choice ?? chatChoice(person ?? principal);
  function toDirect() {
    if (
      book ||
      chair ||
      agents.length ||
      writing.mode === "split" ||
      writing.codex ||
      writing.antigravity ||
      writing.common ||
      Object.values(writing.assignments ?? {}).some(Boolean)
    ) {
      if (!window.confirm("切回单聊？保留共同消息，清除本轮分工、团队和主持选择。")) return;
    }
    clear();
    setAgents([]);
    setBook(undefined);
    setChair(undefined);
    change({
      ...emptyDraft(),
      text: writing.mode === "split" ? writing.common : writing.text,
      ...(writing.choice ? { choice: writing.choice } : {}),
    });
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restore each tab's unsent recipients, model, template and folder with its text
  useEffect(() => {
    try {
      if (drafting)
        sessionStorage.setItem(setupKey, JSON.stringify({ book, chair, agents, target }));
      else sessionStorage.removeItem(setupKey);
    } catch {
      // The active tab remains editable even if session storage is full.
    }
  }, [drafting, setupKey, book, chair, agents, target]);
  function clear() {
    setError("");
    setNotice("");
  }
  function pick(value: Playbook) {
    setLibrary(false);
    setBook(templateCopy(value));
    clear();
    setAgents(copyAssistants(value.agents ?? []));
    change({ ...writing, selected: [] });
  }
  function unpick() {
    setAgents(agents.filter((agent) => !book?.agents?.some((a) => a.id === agent.id)));
    setBook(undefined);
    change({ ...writing, selected: [] });
    clear();
  }
  const fresh = useEffectEvent(() => {
    if (busy || preview || editor || library || managing) return;
    if (hasWriting(writing) && !window.confirm("清空当前草稿并开始新对话？")) return;
    clear();
    setBook(undefined);
    setAgents([]);
    setChair(undefined);
    change(emptyDraft());
    workspace.select("");
    document.querySelector<HTMLTextAreaElement>("[data-desk-input]")?.focus();
  });
  const returnToChat = useEffectEvent(() => {
    if (busy || preview || editor || library || managing) return;
    if (!direct) toDirect();
    else document.querySelector<HTMLTextAreaElement>("[data-desk-input]")?.focus();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- preserve the current input while opening the library from the native menu
  useEffect(() => {
    const open = () => setLibrary(true);
    const reset = () => fresh();
    const directChat = () => returnToChat();
    const manage = () => setManaging(true);
    window.addEventListener("divano:open-assistants", manage);
    window.addEventListener("divano:open-teams", open);
    window.addEventListener("divano:fresh", reset);
    window.addEventListener("divano:single", directChat);
    return () => {
      window.removeEventListener("divano:open-teams", open);
      window.removeEventListener("divano:fresh", reset);
      window.removeEventListener("divano:single", directChat);
      window.removeEventListener("divano:open-assistants", manage);
    };
  }, []);
  async function prepare(asChair = false) {
    if (!env || busy || preview) return;
    clear();
    if (direct && !person) {
      setError("当前助手不存在，请重新选择。");
      return;
    }
    try {
      const proposal =
        asChair && chair
          ? outlineFor(writing.mode === "split" ? writing.common : writing.text, chair, book)
          : direct && person
            ? directProposal(writing.text, person, choice)
            : proposalFor(writing, book, agents);
      await withBusy(setBusy, async () => {
        const project = await workspace.resolve();
        const room: Room = {
          id: randomUUID(),
          revision: "",
          created: new Date().getTime(),
          goal: draftTitle(writing, book),
          ...(book ? { playbook: templateCopy(book), checked: [] } : {}),
          ...(chair ? { chair } : {}),
          ...(direct && person
            ? {
                direct: true as const,
                agents: copyAssistants([person.id === principal.id ? primaryBot(choice) : person]),
              }
            : { agents: copyAssistants(agents) }),
          environmentId: env,
          projectId: project.id,
          projectName: project.isScratch ? "临时工作区" : project.title,
          workspace: project.workspaceRoot,
          scratch: project.isScratch === true,
          archived: false,
          entries: [],
        };
        setPreview({ room, proposal });
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "无法准备发送，请检查项目。");
    }
  }
  async function restore(file: File) {
    if (!env || busy) return;
    clear();
    try {
      await withBusy(setBusy, async () => {
        if (file.size > transferLimit) throw new Error("请选择不超过 4 MB 的 .divanodesk 文件。");
        const { room } = importRoom(await file.text(), env, rooms);
        const project = all.find((p) => p.id === room.projectId);
        if (
          !project ||
          project.workspaceRoot !== room.workspace ||
          (project.isScratch === true) !== room.scratch
        )
          throw new Error("找不到原来的开发目录，请检查项目与连接。");
        if (
          !window.confirm(
            "导入对话「" +
              roomTitle(room) +
              "」？\n" +
              room.workspace +
              "\n仅恢复本机记录，不会发送消息。",
          )
        )
          return;
        saveRoom(room);
        go("team-" + room.id);
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "无法导入对话。");
    }
  }
  return (
    <section data-new-team data-named-bot={named ? selected : undefined} className={styles.newPage}>
      <header className={cn(styles.top, !sidebar && styles.inset)}>
        <ProjectPicker workspace={workspace} disabled={busy} />
        <div className={styles.tools}>
          <MemoryButton open={() => setMemory(true)} />
          <ChairPicker choice={chair} save={setChair} disabled={busy} />
          <HintButton
            className={styles.plain}
            disabled={!env || busy}
            onClick={() => picker.current?.click()}
            aria-label="导入对话"
            hint="导入本机对话"
          >
            <FolderInput size={19} />
            <span className={styles.wideText}>导入对话</span>
          </HintButton>
        </div>
        <input
          type="file"
          hidden
          accept=".divanodesk"
          ref={picker}
          aria-label="选择本机对话文件"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void restore(file);
          }}
        />
      </header>
      {memory && (
        <MemoryLibrary
          focus={direct && person ? { id: person.id, choice } : undefined}
          close={() => setMemory(false)}
        />
      )}
      <div className={styles.newScroll}>
        <div className={styles.welcome} data-split={writing.mode === "split"}>
          <div className={a.hero} data-small={writing.mode === "split"}>
            <Avatar face={direct && person ? look(person) : "fern"} size={110} />
          </div>
          <h1>
            {direct && named
              ? person
                ? "与" + person.name + "对话"
                : "这位助手已被移除"
              : book
                ? "这次想完成什么？"
                : direct
                  ? "今天想做什么？"
                  : "一起做点什么？"}
          </h1>
          {book && (
            <div className={styles.picked}>
              <details>
                <summary>
                  <Layers3 size={17} />
                  <strong>{book.name}</strong>
                  <ChevronDown size={16} />
                </summary>
                <div>
                  <TeamSpec book={book} />
                </div>
              </details>
              <HintButton aria-label="取消套用" hint="取消套用" onClick={unpick}>
                <X size={17} />
              </HintButton>
            </div>
          )}
          {direct ? (
            person ? (
              <DirectComposer
                person={person}
                choice={choice}
                value={writing}
                change={change}
                preview={() => void prepare()}
                disabled={!env || busy}
                problem={error}
                clearProblem={clear}
                group={(v) => {
                  clear();
                  if (named && v.mode !== "split") {
                    setAgents([person]);
                    change({ ...v, mode: person.member, selected: [person.id], team: true });
                  } else change({ ...v, team: true });
                }}
                manage={() => setManaging(true)}
              />
            ) : (
              <button className={styles.plain} onClick={() => go("team-new")}>
                返回新对话
              </button>
            )
          ) : (
            <Composer
              value={writing}
              change={change}
              preview={() => void prepare()}
              disabled={!env || busy}
              problem={error}
              clearProblem={clear}
              saveTeam={(v) => setEditor(fromDuties(v, book, agents))}
              agents={agents}
              manage={() => setManaging(true)}
              chair={chair}
              outline={() => void prepare(true)}
            />
          )}
          <div className={styles.quick}>
            {!direct && <button onClick={toDirect}>返回单聊</button>}
            <button onClick={() => setLibrary(true)}>
              <Layers3 size={18} />
              {book ? "切换团队" : "使用团队"}
            </button>
            {!book &&
              saved.slice(0, 2).map((team) => (
                <button key={team.id} onClick={() => pick(team.book)}>
                  <Bookmark size={17} />
                  <span>{team.book.name}</span>
                  <ArrowRight size={16} />
                </button>
              ))}
          </div>
          {notice && (
            <p className={styles.notice} role="status">
              {notice}
            </p>
          )}
        </div>
      </div>
      {managing && (
        <AssistantLibrary
          agents={agents}
          join={(agent) => {
            setAgents(copyAssistants([...agents, agent]));
            clear();
            setNotice("已加入 " + agent.name + "，在输入框下方勾选本轮收件人。");
          }}
          close={() => setManaging(false)}
        />
      )}
      {library && <PlaybookLibrary pick={pick} close={() => setLibrary(false)} />}
      {editor && (
        <TeamEditor
          fromPlan
          initial={editor}
          close={() => setEditor(null)}
          saved={() => {
            setEditor(null);
            setNotice("已保存分工，可在「团队与流程」中复用。");
          }}
        />
      )}
      {preview && (
        <SendPanel
          preview={preview}
          close={() => setPreview(null)}
          done={() => {
            if (preview.proposal.kind === "outline" && writing.mode === "split") {
              try {
                sessionStorage.setItem(
                  "divano:draft:v2:" + preview.room.id,
                  JSON.stringify(writing),
                );
              } catch {
                /* Preview was explicit. */
              }
            }
            change(emptyDraft());
            try {
              sessionStorage.removeItem(setupKey);
            } catch {
              // Storage may be disabled.
            }
            setPreview(null);
            go("team-" + preview.room.id);
          }}
        />
      )}
    </section>
  );
}
