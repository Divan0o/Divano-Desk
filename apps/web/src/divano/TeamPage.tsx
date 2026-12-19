/* oxlint-disable t3code/no-untranslated-copy -- Local Chinese collaboration UI. */
import { useEffect, useRef, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowRight,
  Folder,
  FolderPlus,
  Download,
  FolderInput,
  Lightbulb,
  Layers3,
  ChevronDown,
  MessagesSquare,
  Plus,
  UsersRound,
} from "lucide-react";
import { Button } from "../components/ui/button";
import { SidebarInset, SidebarTrigger, useSidebarVisibility } from "../components/ui/sidebar";
import { useScratchProject } from "../hooks/useScratchProject";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useProjects } from "../state/entities";
import { openCommandPalette } from "../commandPaletteBus";
import { cn, randomUUID } from "../lib/utils";
import styles from "./team.module.css";
import { listenForRoomProject } from "./projectChoice";
import { Mark } from "./products";
import { saveRoom } from "./rooms";
import { restoreHost, useDesk } from "./session";
import { exportRoom, importRoom, transferLimit } from "./transfer";
import { roomTitle, type Room } from "./team";
import { PlaybookLibrary, TeamSpec } from "./PlaybookLibrary";
import { reviewNames, templateCopy, type Playbook } from "./playbooks";
import { TeamChat } from "./TeamChat";
import { withBusy } from "./withBusy";

export function TeamPage({
  selected,
  target,
  rooms,
}: {
  selected: string;
  target: string;
  rooms: Room[];
}) {
  const room = rooms.find((r) => r.id === selected);
  const { go, rows } = useDesk();
  const sidebar = useSidebarVisibility();
  function downloadRoom(r: Room) {
    try {
      const contents = exportRoom(r, rows.find((item) => item.id === r.hostId)?.url);
      if (
        !window.confirm(
          "导出这个群聊？\n文件包含分工、团队流程、转发内容、本机目录、会话编号和 Gemini 地址。请仅在本机使用。开发助手的回复仍保存在原服务上。",
        )
      )
        return;
      const url = URL.createObjectURL(new Blob([contents], { type: "application/octet-stream" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "Divano-" + r.id.slice(0, 8) + ".divanodesk";
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "这次导出未完成。");
    }
  }
  const [error, setError] = useState("");
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden">
      <div className={styles.room}>
        <header className={styles.bar}>
          {!sidebar ? <SidebarTrigger /> : null}
          <button className={styles.plain} onClick={() => go("board")} aria-label="返回任务看板">
            <ArrowLeft size={16} />
            <span className="hidden sm:inline">工作台</span>
          </button>
          <span className={styles.divider} />
          <UsersRound size={17} />
          <h1>协作群聊</h1>
          {!!rooms.length && (
            <select
              aria-label="切换群聊"
              value={room?.id ?? "new"}
              onChange={(e) => {
                setError("");
                go("team-" + e.target.value);
              }}
            >
              <option value="new">新建群聊</option>
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.archived ? "已归档 · " : ""}
                  {roomTitle(r)}
                </option>
              ))}
            </select>
          )}
          <div className="grow" />
          {room && (
            <>
              <Button
                variant="ghost-muted"
                size="sm"
                aria-label="导出群聊"
                title="导出群聊，带到 Mac 应用"
                onClick={() => downloadRoom(room)}
              >
                <Download />
                <span className="hidden lg:inline">导出群聊</span>
              </Button>
              <button
                className={styles.plain}
                aria-label={room.archived ? "恢复群聊" : "归档群聊"}
                onClick={() => {
                  try {
                    if (
                      !room.archived &&
                      !window.confirm("归档这个群聊？原始开发会话仍会保留，运行中的任务不会停止。")
                    )
                      return;
                    saveRoom({ ...room, archived: !room.archived });
                    setError("");
                  } catch {
                    setError("无法归档，请刷新群聊后重试。");
                  }
                }}
              >
                {room.archived ? <ArchiveRestore size={16} /> : <Archive size={16} />}
                <span className="hidden sm:inline">{room.archived ? "恢复" : "归档"}</span>
              </button>
              <button
                className={styles.button}
                aria-label="新建群聊"
                onClick={() => go("team-new")}
              >
                <Plus size={15} />
                <span className="hidden sm:inline">新群聊</span>
              </button>
            </>
          )}
        </header>
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        {room ? (
          <TeamChat key={room.id} room={room} />
        ) : (
          <CreateRoom
            key={selected}
            selected={selected}
            initialProject={selected === "new" ? target : ""}
            rooms={rooms}
          />
        )}
      </div>
    </SidebarInset>
  );
}

function openImportedRoom(
  room: Room,
  url: string | null | undefined,
  go: ReturnType<typeof useDesk>["go"],
) {
  saveRoom(room);
  try {
    if (url) restoreHost(room.hostId, "主聊 · " + roomTitle(room), url);
  } finally {
    go("team-" + room.id);
  }
}

function CreateRoom({
  selected,
  initialProject,
  rooms,
}: {
  initialProject: string;
  rooms: Room[];
  selected: string;
}) {
  const [target, onTarget] = useState(initialProject);
  const [library, setLibrary] = useState(selected === "library");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a native menu command may reopen the library without discarding the current goal
  useEffect(() => {
    const open = () => setLibrary(true);
    window.addEventListener("divano:open-teams", open);
    return () => window.removeEventListener("divano:open-teams", open);
  }, []);
  const [book, setBook] = useState<Playbook | undefined>(() => {
    const copy = selected.startsWith("repeat-")
      ? rooms.find((r) => r.id === selected.slice(7))?.playbook
      : undefined;
    return copy ? templateCopy(copy) : undefined;
  });
  const env = usePrimaryEnvironmentId();
  const allProjects = useProjects();
  const picker = useRef<HTMLInputElement>(null);
  const projects = allProjects.filter(
    (p) => p.environmentId === env && !p.archivedAt && !p.isScratch,
  );
  const scratch = useScratchProject();
  const { go, rows } = useDesk();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bind the native project picker only while the room form is mounted
  useEffect(() => listenForRoomProject(env, onTarget), [env, onTarget]);
  const [goal, setGoal] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function restore(file: File) {
    if (!env || busy) return;
    try {
      await withBusy(setBusy, async () => {
        if (file.size > transferLimit) throw new Error("请选择小于 4 MB 的群聊文件。");
        const { room, url } = importRoom(await file.text(), env, rooms);
        const project = allProjects.find((p) => p.environmentId === env && p.id === room.projectId);
        if (
          !project ||
          project.archivedAt ||
          project.workspaceRoot !== room.workspace ||
          (project.isScratch === true) !== room.scratch
        )
          throw new Error("找不到原来的开发目录，请先检查项目和当前连接。");
        if (rows.some((r) => r.id === room.hostId))
          throw new Error("这份文件的 Gemini 会话已在本机使用，未覆盖。");
        if (
          !window.confirm(
            "导入群聊「" +
              roomTitle(room) +
              "」？\n" +
              room.workspace +
              "\n只从你自己的工作台导入。不会发送消息。导入后请在这里继续，两个窗口的群聊记录不会同步。",
          )
        )
          return;
        openImportedRoom(room, url, go);
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法读取群聊文件。");
    }
  }
  async function create() {
    if (busy || !env || !goal.trim()) return;
    try {
      await withBusy(setBusy, async () => {
        const project = target
          ? projects.find((p) => p.id === target)
          : await scratch.openScratchProject(env);
        if (!project) throw new Error("未找到开发目录，请重新选择项目。");
        const room = saveRoom({
          id: randomUUID(),
          revision: "",
          created: new Date().getTime(),
          goal: goal.trim(),
          ...(book ? { playbook: templateCopy(book), checked: [] } : {}),
          environmentId: env,
          projectId: project.id,
          projectName: target ? project.title : "临时工作区",
          workspace: project.workspaceRoot,
          scratch: project.isScratch === true,
          hostId: randomUUID(),
          archived: false,
          entries: [],
        });
        go("team-" + room.id);
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "群聊创建失败，请稍后重试。");
    }
  }
  return (
    <div className={cn(styles.newScroll, "scrollbar-gutter-both")}>
      <div data-new-team className={styles.welcome}>
        <div className={styles.faces}>
          {(["gemini", "agy", "codex"] as const).map((k) => (
            <Mark key={k} kind={k} />
          ))}
        </div>
        <h2>{book ? "给团队一个新目标" : "让三个助手一起工作"}</h2>
        <p>在 Gemini 官网讨论目标，确认分工后同时派给 Antigravity 和 Codex。</p>
        <div className="mt-5 flex flex-wrap items-center gap-2 rounded-xl border border-border/70 bg-muted/20 px-3 py-2.5">
          <Layers3 className="size-4 shrink-0 text-success-foreground" />
          <div className="min-w-0 grow">
            <b className="block max-w-[min(310px,62cqw)] truncate text-sm">
              {book?.name ?? "本次单独分工"}
            </b>
            <small>
              {book
                ? book.steps.length + " 个步骤 · " + reviewNames[book.review]
                : "也可以选一套保存好的分工"}
            </small>
          </div>
          {book && (
            <Button
              type="button"
              variant="ghost-muted"
              size="sm"
              disabled={busy}
              onClick={() => setBook(undefined)}
            >
              取消套用
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => setLibrary(true)}
          >
            {book ? "切换团队" : "团队与流程"}
            <ChevronDown />
          </Button>
        </div>
        {book && (
          <details className="mt-2">
            <summary>查看分工和验收标准</summary>
            <div className="p-4 text-foreground">
              <TeamSpec book={book} />
            </div>
          </details>
        )}
        {library && (
          <PlaybookLibrary
            close={() => setLibrary(false)}
            pick={(value) => {
              setBook(value);
              setLibrary(false);
            }}
          />
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <label htmlFor="team-goal">这次要一起完成什么？</label>
          <textarea
            id="team-goal"
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            maxLength={4000}
            rows={5}
            placeholder="例如，给个人网站加一个搜索框。一个助手负责界面，另一个负责检索和测试，最后互相评审。"
          />
          <div className={styles.row}>
            <Folder size={16} />
            <select
              aria-label="群聊开发项目"
              value={target}
              onChange={(e) => onTarget(e.target.value)}
            >
              <option value="">临时工作区</option>
              {target && !projects.some((p) => p.id === target) && (
                <option value={target}>正在核对项目…</option>
              )}
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
            <button
              type="button"
              className={styles.plain}
              onClick={() => openCommandPalette({ open: "add-project" })}
            >
              <FolderPlus size={15} />
              添加项目
            </button>
            <div className="grow" />
            <button
              className={cn(styles.button, styles.primary)}
              disabled={
                !goal.trim() || busy || !env || (!!target && !projects.some((p) => p.id === target))
              }
            >
              {busy ? "创建中…" : "创建群聊"}
              <ArrowRight size={15} />
            </button>
          </div>
          {target && (
            <p className={cn(styles.hint, "mt-3")}>
              {projects.find((p) => p.id === target)?.workspaceRoot}
            </p>
          )}
          {error && (
            <p className={styles.error} role="alert">
              {error}
            </p>
          )}
        </form>
        <p className={styles.hint}>
          {book ? "沿用分工，不带入旧任务或对话。" : "创建只会保存到本机。"}
          {target
            ? "两个助手共用项目目录，请划分各自要修改的文件。"
            : "临时工作区按助手分开目录。需要一起改代码时，请先选择同一个项目。"}
          {document.documentElement.dataset.divanoMac && "按 ⇧⌘K 查阅本地笔记，按需复制摘录。"}
        </p>
        <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
          <Button
            variant="ghost-muted"
            size="sm"
            disabled={busy || !!goal.trim() || !!target}
            onClick={() =>
              setGoal(
                "为 Divano Desk 的 Mac 应用设计首次协作体验。请把界面流程和异常验收分给两位助手，明确各自的产出与互评问题。只用文字回答，每人不超过 200 字，不读写文件、不运行命令、不调用其他助手。信息已足够，请直接给两份分工。",
              )
            }
          >
            <Lightbulb />
            填入演练目标
          </Button>
          <Button
            variant="ghost-muted"
            size="sm"
            disabled={!env || busy}
            onClick={() => picker.current?.click()}
          >
            <FolderInput />
            导入群聊
          </Button>
          <input
            ref={picker}
            type="file"
            accept=".divanodesk"
            className="hidden"
            aria-label="选择本机群聊文件"
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (file) void restore(file);
            }}
          />
        </div>
        {rooms.length > 0 && (
          <div className={styles.recent}>
            <h3>最近的群聊</h3>
            {rooms.slice(0, 6).map((r) => (
              <button key={r.id} onClick={() => go("team-" + r.id)}>
                <MessagesSquare size={16} />
                <span className="truncate">{roomTitle(r)}</span>
                <small>{r.archived ? "已归档" : r.projectName}</small>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
