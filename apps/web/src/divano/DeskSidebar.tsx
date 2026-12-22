/* oxlint-disable t3code/no-untranslated-copy -- Chinese desktop navigation. */
import { useState } from "react";
import { useLocation } from "@tanstack/react-router";
import {
  Archive,
  Bell,
  Pin,
  ArrowLeft,
  Columns3,
  MessageSquare,
  MessagesSquare,
  Search,
  Settings2,
  SquarePen,
  UsersRound,
  UserRoundCog,
  X,
} from "lucide-react";
import { SidebarTrigger, useSidebarMobile } from "../components/ui/sidebar";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useActiveApi } from "./apiRuns";
import { useRooms } from "./rooms";
import { roomTitle } from "@t3tools/client-runtime/divano/team";
import {
  presenceLabel,
  roomActivity,
  summarizeActivity,
  type Presence,
} from "@t3tools/client-runtime/divano/presence";
import { requestReveal } from "./reveal";
import { labels, useDesk, type DeskTask } from "./session";
import { Avatar, look } from "./Avatar";
import { primaryBotId } from "@t3tools/client-runtime/divano/profiles";
import { useAssistants, usePins } from "./assistantStore";
import a from "./avatar.module.css";
import { isDeskWindow } from "./window";
import { HintButton } from "./HintButton";
import { QuotaPanel } from "./QuotaPanel";
import styles from "./team.module.css";

export function DeskLinks() {
  return isDeskWindow() ? <BackLinks /> : null;
}
function BackLinks() {
  const { go } = useDesk();
  const { setOpenMobile } = useSidebarMobile();

  return (
    <div className={styles.backLinks}>
      <button
        onClick={() => {
          go("team");
          setOpenMobile(false);
        }}
      >
        <ArrowLeft size={18} />
        返回对话
      </button>
      <HintButton
        aria-label="新对话"
        hint="新对话"
        onClick={() => {
          go("team-new");
          setOpenMobile(false);
        }}
      >
        <SquarePen size={18} />
      </HintButton>
    </div>
  );
}

type Conversation = {
  id: string;
  title: string;
  status?: DeskTask["status"] | undefined;
  updated: number;
  kind?: DeskTask["kind"] | undefined;
  archived?: boolean;
  team?: string | undefined;
  person?: string | undefined;
};

export function DeskSidebar() {
  const { go, tasks, connected } = useDesk();
  const env = usePrimaryEnvironmentId();
  const rooms = useRooms();
  const saved = useAssistants();
  const pins = usePins().ids;
  const rank = (id: string) => (pins.includes(id) ? pins.indexOf(id) : pins.length);
  const assistants = [
    { id: primaryBotId, name: "小弦", face: "fern" as const },
    ...saved.items,
  ].sort((a, b) => rank(a.id) - rank(b.id));
  const pending = useActiveApi();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const hash = useLocation({ select: (state) => state.hash.replace(/^#/u, "") });
  const [archived, setArchived] = useState(false);
  const [query, setQuery] = useState("");
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const bound = new Set<string>();
  const byAssistant = new Map<string, Presence[]>();
  const activeIds = new Set(pending.map((item) => item.id));
  const conversations: Conversation[] = rooms
    .filter((room) => room.environmentId === env)
    .map((room) => {
      const ids = new Set(room.entries.flatMap((e) => e.packets.map((p) => "t:" + p.threadId)));
      const related = [...ids].flatMap((id) => {
        bound.add(id);
        return taskById.get(id) ?? [];
      });
      const activity = roomActivity(room, taskById, activeIds, connected);
      for (const item of activity) {
        if (!item.assistant) continue;
        const previous = byAssistant.get(item.assistant);
        if (previous) previous.push(item);
        else byAssistant.set(item.assistant, [item]);
      }
      return {
        id: "team-" + room.id,
        title: roomTitle(room),
        archived: room.archived,
        team: room.playbook?.name,
        person: room.direct ? room.agents?.[0]?.id : undefined,
        updated: Math.max(
          room.entries.at(-1)?.time ?? room.created,
          ...related.map((t) => t.updated),
        ),
        status: summarizeActivity(activity).top?.status,
      };
    });
  conversations.push(...tasks.filter((t) => !bound.has(t.id)));
  const term = query.trim().toLowerCase();
  const rows = conversations
    .filter(
      (c) =>
        !!c.archived === archived &&
        (!term || c.title.toLowerCase().includes(term) || c.team?.toLowerCase().includes(term)),
    )
    .sort((a, b) => b.updated - a.updated);
  const waiting = tasks.filter((t) => t.status === "waiting").length;
  const active =
    pending.length + tasks.filter((t) => t.status === "running" || t.status === "waiting").length;

  function open(id: string) {
    if (id === "team-new") {
      setArchived(false);
      setQuery("");
    }
    go(id);
    setOpenMobile(false);
  }
  return (
    <section className={styles.side} data-desk-sidebar lang="zh-CN">
      <div className={styles.brand}>
        {isMobile ? <SidebarTrigger aria-label="收起会话列表" /> : null}
        <img src="/desk.svg" alt="" width={34} height={34} /> <strong>Sine</strong>
      </div>
      <div className={styles.sideMenu}>
        <button className={styles.newButton} onClick={() => open("team-new")}>
          <SquarePen size={19} />
          新对话{!isMobile && <kbd>⌘ N</kbd>}
        </button>
        <button onClick={() => open("team-assistants")}>
          <UserRoundCog size={20} />
          我的助手
        </button>
        <button data-playbooks-entry onClick={() => open("team-library")}>
          <UsersRound size={20} />
          团队与流程
        </button>
        <button aria-current={hash === "board" ? "page" : undefined} onClick={() => open("board")}>
          <Columns3 size={19} />
          任务看板{active > 0 && <span className={styles.count}>{active}</span>}
        </button>
        {waiting > 0 && (
          <button
            data-attention
            aria-current={hash === "attention" ? "page" : undefined}
            onClick={() => open("attention")}
          >
            <Bell size={19} />
            待你处理<span className={styles.count}>{waiting}</span>
          </button>
        )}
      </div>
      <div className={a.roster} role="group" aria-label="和助手对话">
        {assistants.map((person) => {
          const recent = conversations
            .filter((c) => !c.archived && c.person === person.id)
            .sort((x, y) => y.updated - x.updated);
          const start = person.id === primaryBotId ? "team-new" : "team-bot-" + person.id;
          const current =
            hash === start || (!hash && start === "team-new") || recent.some((c) => c.id === hash);
          const { top, live, running } = summarizeActivity(byAssistant.get(person.id) ?? []);
          const mood = top?.status ?? "idle";
          const destination = recent[0]?.id ?? start;
          const summary =
            live > 1
              ? " · " +
                (live - running > 0 ? live - running + " 待处理，" : "") +
                running +
                " 进行中"
              : "";
          const detail = top ? top.detail + summary + " · " + top.title : person.name + " · 空闲";
          function talk() {
            if (destination === start && (hash === start || (!hash && start === "team-new"))) {
              window.dispatchEvent(new Event("divano:single"));
              setOpenMobile(false);
            } else if (hash !== destination) open(destination);
            else document.querySelector<HTMLTextAreaElement>("[data-desk-input]")?.focus();
          }
          function locate() {
            if (!top) return talk();
            requestReveal(top);
            if (hash !== "team-" + top.roomId) open("team-" + top.roomId);
            else setOpenMobile(false);
          }
          return (
            <div key={person.id} className={a.bot} data-bot={person.id} data-current={current}>
              <HintButton
                className={a.signalLink}
                hint={detail}
                aria-label={"查看" + person.name + "的状态"}
                onClick={locate}
              >
                <Avatar face={look(person)} size={35} mood={mood} thread={top?.threadId} />
              </HintButton>
              <HintButton
                className={a.botName}
                hint={"与" + person.name + "对话"}
                aria-description={detail}
                aria-current={current ? "page" : undefined}
                aria-label={"与" + person.name + "对话"}
                onClick={talk}
              >
                <span>{person.name}</span>
                {pins.includes(person.id) && <Pin size={12} aria-hidden="true" />}
              </HintButton>
              {top && mood !== "idle" && (
                <HintButton
                  className={a.badge}
                  hint={detail}
                  data-presence={mood}
                  aria-label={"定位" + person.name + "的任务 · " + presenceLabel[mood]}
                  onClick={locate}
                >
                  {presenceLabel[mood]}
                  {live > 1
                    ? mood === "waiting" && running > 0
                      ? " +" + running
                      : " · " + live
                    : ""}
                </HintButton>
              )}
              {recent.length > 0 && (
                <HintButton
                  className={a.start}
                  aria-label={"新建与" + person.name + "的对话"}
                  hint="新对话"
                  onClick={() => open(start)}
                >
                  <SquarePen size={15} />
                </HintButton>
              )}
            </div>
          );
        })}
      </div>
      <div className={styles.query}>
        <Search size={17} />
        <input
          type="text"
          aria-label="搜索对话"
          placeholder="搜索对话"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setQuery("");
          }}
        />
        {query && (
          <button aria-label="清空搜索" onClick={() => setQuery("")}>
            <X size={17} />
          </button>
        )}
      </div>
      <div className={styles.recent}>
        <span>{archived ? "已归档" : "最近对话"}</span>
        {archived && <button onClick={() => setArchived(false)}>返回</button>}
      </div>
      <div className={styles.history}>
        {rows.map((item) => (
          <HintButton
            key={item.id}
            data-conversation={item.id}
            aria-current={item.id === hash ? "page" : undefined}
            hint={item.title}
            onClick={() => open(item.id)}
          >
            {item.team ? <MessagesSquare size={17} /> : <MessageSquare size={17} />}
            <span>{item.title}</span>
            {item.status && ["running", "waiting", "error"].includes(item.status) && (
              <i
                className={styles.dot}
                data-state={item.status}
                role="img"
                aria-label={labels[item.status]}
              />
            )}
          </HintButton>
        ))}
        {rows.length === 0 && (
          <p>
            {term ? "没有找到匹配的对话" : archived ? "还没有归档对话" : "发送后，对话会保存在这里"}
          </p>
        )}
        {archived && (
          <button onClick={() => open("archive")}>
            <Archive size={17} />
            已归档的开发任务
          </button>
        )}
      </div>
      {env && <QuotaPanel key={env} environmentId={env} />}
      <div className={styles.sideBottom}>
        <button
          aria-pressed={archived}
          onClick={() => {
            setArchived(!archived);
            setQuery("");
          }}
        >
          <Archive size={18} />
          归档
        </button>
        <button onClick={() => open("settings")}>
          <Settings2 size={18} />
          设置
        </button>
      </div>
    </section>
  );
}
