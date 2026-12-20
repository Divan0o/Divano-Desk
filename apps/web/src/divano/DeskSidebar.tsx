/* oxlint-disable t3code/no-untranslated-copy -- Chinese desktop navigation. */
import { useState } from "react";
import { useLocation } from "@tanstack/react-router";
import {
  Archive,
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
import { roomTitle } from "./team";
import { labels, useDesk, type DeskTask } from "./session";
import { Mark } from "./products";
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
};

export function DeskSidebar() {
  const { go, tasks } = useDesk();
  const env = usePrimaryEnvironmentId();
  const rooms = useRooms();
  const pending = useActiveApi();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const hash = useLocation({ select: (state) => state.hash.replace(/^#/u, "") });
  const [archived, setArchived] = useState(false);
  const [query, setQuery] = useState("");
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const bound = new Set<string>();
  const conversations: Conversation[] = rooms
    .filter((room) => room.environmentId === env)
    .map((room) => {
      const ids = new Set(room.entries.flatMap((e) => e.packets.map((p) => "t:" + p.threadId)));
      const related = [...ids].flatMap((id) => {
        bound.add(id);
        return taskById.get(id) ?? [];
      });
      const active = ["waiting", "error", "running"].find((status) =>
        related.some((t) => t.status === status),
      );
      return {
        id: "team-" + room.id,
        title: roomTitle(room),
        archived: room.archived,
        team: room.playbook?.name,
        updated: Math.max(
          room.entries.at(-1)?.time ?? room.created,
          ...related.map((t) => t.updated),
        ),
        status:
          related.find((t) => t.status === active)?.status ??
          (pending.some((item) => item.room === room.id) ? ("running" as const) : undefined),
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
  const active = tasks.filter((t) => t.status === "running" || t.status === "waiting").length;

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
            {item.kind ? (
              <Mark kind={item.kind} bare />
            ) : item.team ? (
              <MessagesSquare size={17} />
            ) : (
              <MessageSquare size={17} />
            )}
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
