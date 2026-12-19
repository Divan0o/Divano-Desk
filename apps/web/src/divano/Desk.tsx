/* oxlint-disable t3code/no-untranslated-copy -- Personal fork. Keep the desk in Simplified Chinese regardless of the upstream UI locale. */
import { withBusy } from "./withBusy";
import { useState } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  ArrowUpRight,
  Archive,
  ArchiveRestore,
  ChevronRight,
  Folder,
  FolderPlus,
  LayoutDashboard,
  ListChecks,
  Repeat2,
  PencilLine,
  Plus,
  SlidersHorizontal,
  Layers3,
  MessagesSquare,
  UsersRound,
} from "lucide-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ProviderInstanceId } from "@t3tools/contracts";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useProjects } from "../state/entities";
import { getDefaultProviderInstanceModel } from "../providerInstances";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useScratchProject } from "../hooks/useScratchProject";
import { useComposerDraftStore } from "../composerDraftStore";
import { openCommandPalette } from "../commandPaletteBus";
import { SidebarInset, SidebarTrigger, useSidebarVisibility } from "../components/ui/sidebar";
import { Mark, products, type Product } from "./products";
import { TeamPage } from "./TeamPage";
import { useRooms } from "./rooms";
import { roomTitle } from "./team";
import { editWeb, labels, newWeb, useDesk } from "./session";

export function DeskLinks() {
  const { tasks, go } = useDesk();
  const recent = tasks.filter((t) => t.kind === "gemini").slice(0, 3);
  const active = tasks.filter((t) => ["running", "waiting", "working"].includes(t.status)).length;
  const cls =
    "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-foreground/5";
  return (
    <section className="shrink-0 border-b border-border/60 px-2.5 pb-2">
      <button className={cls} onClick={() => go("board")}>
        <LayoutDashboard className="size-4" />
        任务看板
        {active > 0 ? (
          <small className="ml-auto rounded-sm bg-success/15 px-1.5">{active}</small>
        ) : null}
      </button>
      <button className={cls} onClick={() => go("team")}>
        <UsersRound className="size-4" />
        协作群聊
      </button>
      <button className={cls} onClick={() => go("team-library")}>
        <Layers3 className="size-4" />
        团队与流程
      </button>
      <button className={cls} onClick={newWeb}>
        <span className="text-base text-info">✦</span>Gemini 官网聊天
        <Plus className="ml-auto size-4 text-muted-foreground" />
      </button>
      {recent.map((row) => (
        <button
          key={row.id}
          className={cls + " pl-8 text-xs text-muted-foreground"}
          onClick={() => go(row.id)}
        >
          <span className="truncate">{row.title}</span>
          <span className="ml-auto shrink-0 text-xs">{labels[row.status]}</span>
        </button>
      ))}
    </section>
  );
}
const tools =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground";
export function Desk() {
  const { connected, rows, tasks, providers, go } = useDesk();
  const sidebarShown = useSidebarVisibility();
  const [filter, setFilter] = useState("全部");
  const [target, setTarget] = useState("");
  const hash = useLocation({ select: (location) => location.hash.replace(/^#/, "") });
  const rooms = useRooms();
  const activeRooms = rooms.filter((room) => !room.archived);
  const runs = activeRooms.flatMap((room) =>
    room.playbook ? [{ room, book: room.playbook }] : [],
  );
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState("");
  const navigate = useNavigate();
  const scratch = useScratchProject();
  const env = usePrimaryEnvironmentId();
  const projects = useProjects().filter(
    (p) => p.environmentId === env && !p.archivedAt && !p.isScratch,
  );
  const start = useNewThreadHandler();
  function providerFor(kind: Product) {
    return providers.find((p) => p.instanceId === (kind === "agy" ? "antigravity" : kind));
  }
  function connection(kind: Product) {
    if (kind === "gemini")
      return connected
        ? document.documentElement.dataset.divanoMac
          ? "应用内打开官网"
          : "官网侧栏已连接"
        : "打开官网";
    const p = providerFor(kind);
    if (!p) return providers.length ? "配置连接" : "检查连接中";
    if (!p.enabled || !p.installed) return "配置连接";
    if (kind === "agy" && p.auth.status !== "authenticated" && p.status !== "error")
      return "登录 Google";
    if (kind === "codex" && p.auth.type !== "chatgpt") return "登录 ChatGPT";
    if (p.auth.status === "unauthenticated") return "登录账号";
    if (p.status === "error") return "检查连接";
    return p.auth.status === "authenticated" && p.models.length ? "已连接" : "检查连接";
  }
  async function begin(kind: Product) {
    setError("");
    if (kind === "gemini") return newWeb();
    const instanceId = ProviderInstanceId.make(kind === "agy" ? "antigravity" : "codex");
    const model = getDefaultProviderInstanceModel(providers, instanceId);
    if (!model || connection(kind) !== "已连接") {
      return void navigate({
        to: "/settings/providers",
        search: { instanceId, ...(env ? { environmentId: env } : {}) },
      });
    }
    try {
      await withBusy(setOpening, async () => {
        if (!env) throw new Error("本机服务还在连接，请稍后重试。");
        const project = target
          ? projects.find((p) => p.id === target)
          : await scratch.openScratchProject(env);
        if (!project) throw new Error("无法打开目录，请重新选择项目。");
        const draft = await start(scopeProjectRef(env, project.id), {
          divanoSelection: { instanceId, model },
        });
        if (!draft) throw new Error("无法新建会话，请检查连接。");
        useComposerDraftStore
          .getState()
          .setModelSelection(
            draft.draftId,
            { instanceId, model },
            { explicit: true, replaceOptions: true },
          );
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "未能打开项目。");
    }
  }
  if (hash.startsWith("team-"))
    return <TeamPage selected={hash.slice(5)} target={target} rooms={rooms} />;
  const waiting = tasks.filter((t) => ["error", "waiting"].includes(t.status));
  const busy = tasks.filter((t) => ["running", "working"].includes(t.status));
  const archive = rows
    .filter((t) => t.archived)
    .map((row) => ({ ...row, kind: "gemini" as const }));
  const list =
    filter === "待处理"
      ? waiting
      : filter === "进行中"
        ? busy
        : filter === "已归档"
          ? archive
          : tasks;
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-y-auto scrollbar-gutter-both">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-border/60 px-4 md:px-7">
        {!sidebarShown ? <SidebarTrigger className="shrink-0" /> : null}
        <span className="text-sm font-medium">个人工作台</span>
        <span className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
          <i className={"size-1.5 rounded-full " + (env ? "bg-success" : "bg-warning")} />
          {env ? "仅本机" : "连接中"}
        </span>
        <button onClick={() => go("settings")} className={tools}>
          <SlidersHorizontal className="size-4" />
          连接设置
        </button>
      </header>
      <div className="mx-auto w-full max-w-5xl px-5 py-8 sm:px-10 md:py-14">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h1 className="flex items-center gap-3 text-3xl font-semibold tracking-tight">
            <span className="grid size-10 place-items-center rounded-xl bg-success-foreground text-background">
              <Layers3 className="size-6" />
            </span>
            Divano Desk
          </h1>
          <div className="flex max-w-full items-center gap-2">
            <label className="inline-flex h-9 max-w-full min-w-0 items-center gap-2 rounded-xl border bg-background px-3 text-xs">
              <Folder className="size-4 shrink-0 text-muted-foreground" />
              <select
                aria-label="开发项目"
                className="max-w-48 min-w-0 truncate bg-background"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
              >
                <option value="">临时工作区</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            </label>
            <button
              className={tools + " shrink-0"}
              onClick={() => openCommandPalette({ open: "add-project" })}
            >
              <FolderPlus className="size-4" />
              添加项目
            </button>
          </div>
        </div>
        <div className="mt-7 grid gap-3 sm:grid-cols-3">
          {(["gemini", "agy", "codex"] as const).map((kind) => {
            const info = products[kind],
              status = connection(kind);
            const ready = kind === "gemini" ? connected : status.includes("已连接");
            return (
              <button
                key={kind}
                data-product={kind}
                disabled={opening}
                onClick={() => void begin(kind)}
                className="group flex min-w-0 items-center gap-4 rounded-2xl border border-border bg-background p-4 text-left shadow-xs transition hover:border-success/50 hover:shadow-sm sm:flex-col sm:items-start sm:p-5"
              >
                <div className="flex items-center justify-between sm:w-full">
                  <Mark kind={kind} />
                  <ArrowUpRight className="hidden size-4 text-muted-foreground group-hover:text-foreground sm:inline-block" />
                </div>
                <div>
                  <h2 className="text-base font-semibold tracking-tight sm:text-lg">{info.name}</h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">{info.purpose}</p>
                </div>
                <span className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground sm:ml-0">
                  <i className={"size-1.5 rounded-full " + (ready ? "bg-success" : "bg-warning")} />
                  {status}
                  <ChevronRight className="size-3" />
                </span>
              </button>
            );
          })}
        </div>
        {error ? (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {!connected ? (
          <p className="mt-3 text-xs leading-5 text-muted-foreground">
            Gemini 可直接打开官网。在 Chrome 加载 divano/extension 后，侧栏会跟随官网会话。
          </p>
        ) : null}
        <div className="mt-3 grid gap-3 md:grid-cols-[1.45fr_1fr]">
          <button
            data-team-entry
            className="flex w-full items-center gap-3 rounded-2xl border border-success/20 bg-success/5 px-4 py-4 text-left transition hover:bg-success/10 sm:px-5"
            onClick={() => go("team")}
          >
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-success/10 text-success-foreground">
              <UsersRound className="size-5" />
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-sm font-semibold">协作群聊</span>
              <span className="text-xs leading-5 text-muted-foreground">
                Gemini 主持，Antigravity 和 Codex 分工、提问和互评
              </span>
            </span>
            <span className="hidden text-xs text-success-foreground sm:inline">
              {activeRooms.length ? "继续群聊" : "新建群聊"}
            </span>
            <ChevronRight className="size-4 shrink-0 text-success-foreground" />
          </button>
          <button
            data-playbooks-entry
            className="flex w-full items-center gap-3 rounded-2xl border bg-background px-4 py-4 text-left transition hover:bg-muted/60 sm:px-5"
            onClick={() => go("team-library")}
          >
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-muted text-muted-foreground">
              <Layers3 className="size-5" />
            </span>
            <span className="flex min-w-0 grow flex-col gap-1">
              <span className="text-sm font-semibold">团队与流程</span>
              <span className="text-xs leading-5 text-muted-foreground">
                保存分工，复用步骤和验收标准
              </span>
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
          </button>
        </div>
        {runs.length > 0 && (
          <section data-team-runs className="mt-6">
            <div className="mb-3 flex items-center gap-2">
              <h2 className="text-base font-semibold">团队进度</h2>
              <span className="text-xs text-muted-foreground">按本轮清单手动记录</span>
            </div>
            <div className="max-h-56 divide-y overflow-auto rounded-xl border">
              {runs.map(({ room, book }) => {
                const done = room.checked ?? [];
                const next = book.steps.find((_, index) => !done.includes(index));
                return (
                  <div
                    key={room.id}
                    className="flex items-center gap-2 px-3 py-2 hover:bg-muted/40"
                  >
                    <button
                      className="flex min-w-0 grow items-center gap-3 py-1 text-left"
                      onClick={() => go("team-" + room.id)}
                    >
                      <ListChecks className="size-4 shrink-0 text-success-foreground" />
                      <span className="flex min-w-0 grow flex-col gap-1">
                        <span className="truncate text-sm font-medium">{roomTitle(room)}</span>
                        <span className="truncate text-xs text-muted-foreground">
                          {book.name} · {next ? "下一步　" + next : "清单已完成"}
                        </span>
                      </span>
                      <span className="shrink-0 text-xs font-medium text-success-foreground tabular-nums">
                        {done.length} / {book.steps.length}
                      </span>
                    </button>
                    <button
                      className={tools}
                      aria-label={"复用团队 " + book.name + " · " + roomTitle(room)}
                      onClick={() => go("team-repeat-" + room.id)}
                    >
                      <Repeat2 className="size-4" />
                      复用
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        )}
        <section className="mt-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold">任务看板</h2>
            <div className="flex flex-wrap items-center gap-1">
              {["全部", "进行中", "待处理", "已归档"].map((f, i) => (
                <button
                  key={f}
                  aria-pressed={filter === f}
                  className={tools + (filter === f ? " bg-muted font-medium text-foreground" : "")}
                  onClick={() => setFilter(f)}
                >
                  {f}
                  {i < 3 ? (
                    <span className="tabular-nums">{[tasks, busy, waiting][i]?.length}</span>
                  ) : null}
                </button>
              ))}
            </div>
          </div>
          <div className="mt-4 divide-y rounded-2xl border px-4">
            {filter === "已归档" ? (
              <button className={tools + " my-2"} onClick={() => go("archive")}>
                <Archive className="size-4" />
                查看已归档的开发任务
                <ChevronRight className="size-3" />
              </button>
            ) : null}
            {list.map((t) => (
              <div key={t.id} className="flex min-h-16 items-center gap-2 py-2">
                {editing === t.id ? (
                  <form
                    className="flex w-full items-center gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const value = String(new FormData(e.currentTarget).get("title") ?? "").trim();
                      if (value) {
                        editWeb(t.id, { title: value });
                        setEditing("");
                      }
                    }}
                  >
                    <input
                      autoFocus
                      required
                      maxLength={72}
                      className="h-9 min-w-0 flex-1 rounded-lg border px-3 text-sm"
                      name="title"
                      aria-label="会话名称"
                      defaultValue={t.title}
                    />
                    <button className={tools}>保存</button>
                    <button type="button" className={tools} onClick={() => setEditing("")}>
                      取消
                    </button>
                  </form>
                ) : (
                  <>
                    <button
                      disabled={filter === "已归档"}
                      className="flex min-w-0 flex-1 items-center gap-3 text-left"
                      onClick={() => go(t.id)}
                    >
                      <Mark small kind={t.kind} />
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="truncate text-sm font-medium">{t.title}</span>
                        <span className="text-xs text-muted-foreground">
                          {products[t.kind].name} ·{" "}
                          {new Date(t.updated).toLocaleString("zh-CN", {
                            month: "numeric",
                            day: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                      </span>
                      <span
                        className={
                          "shrink-0 text-xs " +
                          (["working", "running"].includes(t.status)
                            ? "text-success-foreground"
                            : ["error", "waiting"].includes(t.status)
                              ? "text-warning-foreground"
                              : "text-muted-foreground")
                        }
                      >
                        {labels[t.status]}
                      </span>
                    </button>
                    {t.kind === "gemini" ? (
                      filter === "已归档" ? (
                        <button
                          className={tools}
                          aria-label="恢复"
                          onClick={() => editWeb(t.id, { archived: false })}
                        >
                          <ArchiveRestore className="size-4" />
                          <span className="hidden md:inline">恢复</span>
                        </button>
                      ) : (
                        <div className="flex">
                          <button
                            className={tools}
                            aria-label="重命名"
                            onClick={() => setEditing(t.id)}
                          >
                            <PencilLine className="size-3.5" />
                            <span className="hidden md:inline">重命名</span>
                          </button>
                          <button
                            className={tools}
                            aria-label="归档"
                            onClick={() => editWeb(t.id, { archived: true })}
                          >
                            <Archive className="size-3.5" />
                            <span className="hidden md:inline">归档</span>
                          </button>
                        </div>
                      )
                    ) : (
                      <ChevronRight className="size-4 text-muted-foreground" />
                    )}
                  </>
                )}
              </div>
            ))}
            {!list.length ? (
              <div className="flex flex-col items-center gap-2 py-12 text-center">
                <MessagesSquare
                  className="mb-1 size-7 text-muted-foreground/60"
                  strokeWidth={1.4}
                />
                <h3 className="text-sm font-medium">
                  {filter === "全部"
                    ? "还没有会话"
                    : "暂无" + filter + "的" + (filter === "已归档" ? "官网会话" : "任务")}
                </h3>
                {filter === "全部" ? (
                  <p className="text-xs text-muted-foreground">
                    选择上方的产品开始，回复进度和审批请求会显示在这里。
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        </section>
        <p className="mt-5 text-center text-xs leading-5 text-muted-foreground">
          独立会话 · 协作需确认 · 基于 T3 Code 的非官方个人版
        </p>
      </div>
    </SidebarInset>
  );
}
