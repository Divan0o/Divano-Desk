/* oxlint-disable t3code/no-untranslated-copy -- Personal Chinese desktop workspace. */
import { useState } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { Archive, ArrowUpRight, ChevronRight, ListChecks, Repeat2, SquarePen } from "lucide-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ProviderInstanceId } from "@t3tools/contracts";
import { usePrimaryEnvironmentId } from "../state/environments";
import { getDefaultProviderInstanceModel } from "../providerInstances";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useComposerDraftStore } from "../composerDraftStore";
import { SidebarInset, useSidebarVisibility } from "../components/ui/sidebar";
import { cn } from "../lib/utils";
import { Mark, products, type Product } from "./products";
import { useRooms } from "./rooms";
import { useDefaults } from "./connections";
import { effortControl } from "@t3tools/client-runtime/divano/effort";
import { labels, useDesk } from "./session";
import { roomTitle } from "@t3tools/client-runtime/divano/team";
import { look } from "@t3tools/client-runtime/divano/profiles";
import { requestReveal } from "./reveal";
import { useActiveApi } from "./apiRuns";
import { roomActivity } from "@t3tools/client-runtime/divano/presence";
import { TeamPage } from "./TeamPage";
import { TeamChat } from "./TeamChat";
import { withBusy } from "./withBusy";
import { ProjectPicker, useWorkspace } from "./Workspace";
import styles from "./team.module.css";

export function Desk() {
  const env = usePrimaryEnvironmentId();
  const hash = useLocation({ select: (location) => location.hash.replace(/^#/u, "") });
  const selected = hash.startsWith("team-") ? hash.slice(5) : "new";
  const rooms = useRooms();
  const room = rooms.find((r) => r.id === selected && r.environmentId === env);
  return (
    <SidebarInset data-desk-home lang="zh-CN">
      <div className={styles.desk}>
        {!env ? (
          <p role="status" className={styles.loading}>
            正在连接本机工作台…
          </p>
        ) : hash === "board" || hash === "attention" ? (
          <Board key={hash} attention={hash === "attention"} />
        ) : room ? (
          <TeamChat room={room} key={room.id} />
        ) : (
          <TeamPage
            key={env + selected}
            rooms={rooms.filter((r) => r.environmentId === env)}
            selected={selected}
          />
        )}
      </div>
    </SidebarInset>
  );
}

function Board({ attention }: { attention: boolean }) {
  const { tasks: threads, providers, go, connected } = useDesk();
  const activeIds = new Set(useActiveApi().map((run) => run.id));
  const workspace = useWorkspace();
  const { env } = workspace;
  const sidebar = useSidebarVisibility();
  const [filter, setFilter] = useState(attention ? "待处理" : "全部");
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const navigate = useNavigate();
  const start = useNewThreadHandler();
  const rooms = useRooms().filter((r) => r.environmentId === env);
  const runs = rooms.flatMap((room) =>
    room.playbook && !room.archived && !room.historyOnly ? [{ room, book: room.playbook }] : [],
  );
  const bound = new Map(
    rooms.flatMap((room) =>
      room.entries.flatMap((entry) =>
        entry.packets.map((p) => ["t:" + p.threadId, { room, packet: p }] as const),
      ),
    ),
  );
  // API conversations have local receipts, no server thread shell. Use the
  // sidebar's receipt rules and show only the latest task per thread.
  const taskById = new Map(threads.map((task) => [task.id, task]));
  const apiTasks = rooms.flatMap((room) =>
    roomActivity(room, taskById, activeIds, connected).flatMap((event) => {
      const id = "t:" + event.threadId;
      if (bound.get(id)?.packet.to !== "api") return [];
      return [
        {
          id,
          kind: "api" as const,
          title: event.title,
          status: event.status,
          updated: event.updated,
        },
      ];
    }),
  );
  const tasks = [...threads, ...apiTasks].sort((a, b) => b.updated - a.updated);
  const defaults = useDefaults();
  function connection(kind: Product) {
    const p = providers.find((provider) => provider.instanceId === products[kind].member);
    if (!p) return providers.length ? "配置连接" : "检查连接中";
    if (!p.enabled || !p.installed || p.status === "error") return "检查连接";
    if (kind === "agy" && p.auth.status !== "authenticated") return "登录 Google";
    if (kind === "codex" && p.auth.type !== "chatgpt") return "登录 ChatGPT";
    return p.auth.status === "authenticated" && p.models.length ? "已连接" : "检查连接";
  }
  async function begin(kind: Product) {
    setError("");
    const instanceId = ProviderInstanceId.make(products[kind].member);
    const preference = kind === "api" ? undefined : defaults[kind === "agy" ? "antigravity" : kind];
    const model = preference?.model ?? getDefaultProviderInstanceModel(providers, instanceId);
    const entry = providers
      .find((p) => p.instanceId === instanceId)
      ?.models.find((m) => m.slug === model && !m.isCustom);
    const thinking = effortControl(entry, preference?.effort);
    if (preference && (!entry || !thinking.available)) {
      setError("默认模型或思考档位已变化，请在我的助手中重新设置。");
      return;
    }
    const selected = thinking.options ? { options: thinking.options } : {};
    if (!model || connection(kind) !== "已连接") {
      return void navigate({
        to: "/settings/providers",
        search: { instanceId, ...(env ? { environmentId: env } : {}) },
      });
    }
    try {
      await withBusy(setOpening, async () => {
        if (!env) throw new Error("本机服务还在连接，请稍后重试。");
        const project = await workspace.resolve();
        const draft = await start(scopeProjectRef(env, project.id), {
          divanoSelection: { instanceId, model, ...selected },
        });
        if (!draft) throw new Error("无法新建会话，请检查连接。");
        useComposerDraftStore
          .getState()
          .setModelSelection(
            draft.draftId,
            { instanceId, model, ...selected },
            { explicit: true, replaceOptions: true },
          );
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "未能打开项目。");
    }
  }
  const sections = [
    { title: "全部", rows: tasks },
    { title: "进行中", rows: tasks.filter((t) => t.status === "running") },
    { title: "待处理", rows: tasks.filter((t) => t.status === "error" || t.status === "waiting") },
  ];
  const list = sections.find((f) => f.title === filter)?.rows ?? [];
  return (
    <div data-desk-board className={styles.board}>
      <header className={cn(styles.top, !sidebar && styles.inset)}>
        <ProjectPicker workspace={workspace} disabled={opening} />
        <button className={styles.plain} data-team-entry onClick={() => go("team-new")}>
          <SquarePen size={18} />
          新对话
        </button>
      </header>
      <div className={styles.boardPage}>
        <h1>任务看板</h1>
        {filter !== "待处理" && (
          <>
            <div className={styles.sectionTitle}>
              <h2>独立开发会话</h2>
            </div>
            <div className={styles.products}>
              {(["codex", "agy"] as const).map((kind) => {
                const status = connection(kind);
                return (
                  <button
                    key={kind}
                    disabled={opening}
                    data-product={kind}
                    onClick={() => void begin(kind)}
                  >
                    <Mark kind={kind} />
                    <span>
                      <strong>{products[kind].name}</strong>
                      <span data-ready={status === "已连接"}>{status}</span>
                    </span>
                    <ArrowUpRight size={19} />
                  </button>
                );
              })}
            </div>
            {error && (
              <p role="alert" className={styles.error}>
                {error}
              </p>
            )}
            {!!runs.length && (
              <section data-team-runs>
                <div className={styles.sectionTitle}>
                  <h2>团队进度</h2>
                </div>
                {runs.map(({ room, book }) => {
                  const checked = room.checked ?? [];
                  const next = book.steps.find((_, i) => !checked.includes(i));
                  return (
                    <div key={room.id} className={styles.taskRow}>
                      <button onClick={() => go("team-" + room.id)}>
                        <ListChecks size={19} />
                        <span>
                          <strong>{roomTitle(room)}</strong>
                          <span>
                            {book.name} · {next ?? "已完成"}
                          </span>
                        </span>
                        <em>
                          {checked.length}/{book.steps.length}
                        </em>
                      </button>
                      <button
                        className={styles.plain}
                        aria-label={"复用团队 " + book.name + " · " + roomTitle(room)}
                        onClick={() => go("team-repeat-" + room.id)}
                      >
                        <Repeat2 size={17} />
                        复用
                      </button>
                    </div>
                  );
                })}
              </section>
            )}
          </>
        )}
        <div className={styles.sectionTitle}>
          <h2>开发任务</h2>
          <button className={styles.plain} onClick={() => go("archive")}>
            <Archive size={17} />
            已归档
          </button>
        </div>
        <div className={styles.filters}>
          {sections.map((group) => (
            <button
              key={group.title}
              aria-pressed={filter === group.title}
              onClick={() => setFilter(group.title)}
            >
              {group.title} {group.rows.length}
            </button>
          ))}
        </div>
        {list.map((task) => {
          const { room, packet } = bound.get(task.id) ?? {};
          const person = room?.agents?.find((a) => a.id === packet?.agentId);
          return (
            <div key={task.id} className={styles.taskRow}>
              <button
                onClick={() => {
                  if (!room || !packet || task.status === "waiting") return go(task.id);
                  requestReveal({ roomId: room.id, messageId: packet.messageId });
                  go("team-" + room.id);
                }}
              >
                <Mark
                  kind={task.kind}
                  small
                  face={person ? look(person) : undefined}
                  mood={task.status}
                  thread={task.id.slice(2)}
                />
                <span>
                  <strong>{room ? roomTitle(room) : task.title}</strong>
                  <span>
                    {person ? person.name + " · " : packet?.chairModel ? "主持 · " : ""}
                    {products[task.kind].name}
                    {room?.historyOnly ? " · 历史任务" : ""}
                  </span>
                </span>
                <em data-state={task.status}>{labels[task.status]}</em>
                <ChevronRight size={17} />
              </button>
            </div>
          );
        })}
        {!list.length && (
          <p className={styles.empty}>
            {filter === "全部" ? "还没有开发任务" : "暂无" + filter + "的任务"}
          </p>
        )}
      </div>
    </div>
  );
}
