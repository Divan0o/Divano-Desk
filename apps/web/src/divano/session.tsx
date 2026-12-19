import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useSyncExternalStore } from "react";
import { validGeminiURL as validUrl } from "./transfer";
import { readRoom, roomForHost, lastRoom, stageSelection, useRooms, visitRoom } from "./rooms";
import { useVisibleThreadShells } from "../state/entities";
import { primaryServerProvidersIgnoringCheckedAtAtom } from "../state/server";

const key = "divano:gemini:v1";
export const labels = {
  ready: "官网会话",
  web: "官网会话",
  working: "回复中",
  finished: "已回复",
  detached: "待打开",
  running: "运行中",
  waiting: "待处理",
  done: "已完成",
  stopped: "已停止",
  // oxlint-disable-next-line t3code/no-untranslated-copy -- local Chinese status label
  error: "需检查",
  idle: "新会话",
};
type Status = keyof typeof labels;
type WebTask = {
  id: string;
  title: string;
  url: string;
  updated: number;
  archived: boolean;
  status: Status;
};
function load(): WebTask[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(raw)
      ? raw.flatMap((row) =>
          typeof row?.id === "string" &&
          /^[a-f0-9-]{36}$/.test(row.id) &&
          typeof row.title === "string" &&
          validUrl(row.url)
            ? [{ ...row, status: "detached" as const }]
            : [],
        )
      : [];
  } catch {
    return [];
  }
}
let snapshot = { connected: false, roomControls: false, rows: load() };
const subscribers = new Set<() => void>();
function subscribe(f: () => void) {
  subscribers.add(f);
  return () => {
    subscribers.delete(f);
  };
}
function update(rows: WebTask[], connected = snapshot.connected) {
  snapshot = { ...snapshot, rows, connected };
  localStorage.setItem(
    key,
    JSON.stringify(
      rows.map(({ id, title, url, archived, updated }) => ({ id, title, url, archived, updated })),
    ),
  );
  for (const listener of subscribers) listener();
}
function send(body: object) {
  window.postMessage({ from: "dvn-app", body }, location.origin);
}
export function editWeb(id: string, change: Partial<Pick<WebTask, "title" | "archived">>) {
  if (change.archived) send({ type: "close", id });
  update(
    snapshot.rows.map((row) =>
      row.id !== id
        ? row
        : {
            ...row,
            ...change,
            status: change.archived ? "detached" : row.status,
            updated: Date.now(),
          },
    ),
  );
}
function openWeb(row: WebTask) {
  if (snapshot.connected) send({ type: "open", id: row.id, url: row.url });
  else window.open(row.url, "_blank", "noopener,noreferrer");
}
export function restoreHost(id: string, title: string, url: string) {
  if (!validUrl(url) || snapshot.rows.some((r) => r.id === id)) return;
  update([
    { id, title, url, updated: Date.now(), archived: false, status: "detached" },
    ...snapshot.rows,
  ]);
}
export function hostChat(id: string, title: string) {
  let host = snapshot.rows.find((row) => row.id === id);
  if (!host) {
    host = {
      id,
      title,
      url: "https://gemini.google.com/app",
      updated: Date.now(),
      archived: false,
      status: "detached",
    };
    update([host, ...snapshot.rows]);
  } else if (host.archived) editWeb(id, { archived: false });
  openWeb(host);
}
export function newWeb() {
  if (!snapshot.connected) {
    window.open("https://gemini.google.com/app", "_blank", "noopener,noreferrer");
    return;
  }
  const row: WebTask = {
    // oxlint-disable-next-line effecttsgo/crypto-random-uuid -- browser-only bookmark, independent of the provider runtime
    id: crypto.randomUUID(),
    title: "Gemini 对话 " + (snapshot.rows.length + 1),
    url: "https://gemini.google.com/app",
    updated: Date.now(),
    archived: false,
    status: "detached",
  };
  update([row, ...snapshot.rows]);
  openWeb(row);
}
export function useDesk() {
  const { connected, roomControls, rows } = useSyncExternalStore(subscribe, () => snapshot);
  const threads = useVisibleThreadShells();
  const providers = useAtomValue(primaryServerProvidersIgnoringCheckedAtAtom);
  const navigate = useNavigate();
  const tasks = [
    ...rows.filter((r) => !r.archived).map((row) => ({ ...row, kind: "gemini" as const })),
    ...threads
      .filter(
        (t) => t.archivedAt === null && ["codex", "antigravity"].includes(t.providerInstanceId),
      )
      .map((t) => {
        const phase = t.runtime?.status ?? t.latestRun?.status ?? "idle";
        const status: Status =
          t.hasPendingApprovals || t.hasPendingUserInput || phase === "waiting"
            ? "waiting"
            : ["starting", "queued", "running", "preparing"].includes(phase)
              ? "running"
              : phase === "failed"
                ? "error"
                : ["interrupted", "cancelled"].includes(phase)
                  ? "stopped"
                  : phase === "completed"
                    ? "done"
                    : "idle";
        return {
          id: "t:" + t.id,
          title: t.title,
          kind: t.providerInstanceId === "codex" ? ("codex" as const) : ("agy" as const),
          status,
          updated: Date.parse(t.updatedAt),
        };
      }),
  ].sort((a, b) => b.updated - a.updated);
  function go(id: string) {
    if (id === "gemini") {
      const current = location.hash.startsWith("#team-")
        ? readRoom(location.hash.slice(6))
        : undefined;
      if (current && !current.archived)
        return hostChat(current.hostId, "主聊 · " + current.goal.slice(0, 44));
      return newWeb();
    }
    if (id.startsWith("host:")) {
      const bound = roomForHost(id.slice(5));
      if (!bound) return;
      id = "team-" + bound.id;
    }
    if (id === "team-library" && document.querySelector("[data-new-team]")) {
      window.dispatchEvent(new Event("divano:open-teams"));
      return;
    }
    if (id === "team-library" || /^team-repeat-[a-f0-9-]{36}$/u.test(id))
      return void navigate({ to: "/", hash: id });
    if (id === "team" || id.startsWith("team-")) {
      const room = id === "team" ? (lastRoom()?.id ?? "new") : id.slice(5);
      if (room !== "new" && !/^[a-f0-9-]{36}$/.test(room)) return;
      if (room !== "new") visitRoom(room);
      return void navigate({ to: "/", hash: "team-" + room });
    }
    if (id === "new" || id === "board") return void navigate({ to: "/" });
    if (id === "settings") return void navigate({ to: "/settings/providers" });
    if (id === "archive") return void navigate({ to: "/settings/archived" });
    const web = rows.find((r) => r.id === id && !r.archived);
    if (web) return openWeb(web);
    const thread = threads.find((t) => "t:" + t.id === id && !t.archivedAt);
    if (thread)
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: thread.environmentId, threadId: thread.id },
      });
  }
  return { connected, roomControls, rows, tasks, providers, go };
}

// Mounted beside the router so changing projects never drops the extension channel.
export function DeskBridge() {
  const { connected, go, tasks } = useDesk();
  const rooms = useRooms();
  const navigate = useEffectEvent(go);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listen for the extension and same-origin windows
  useEffect(() => {
    function receive(e: MessageEvent) {
      if (e.source !== window || e.origin !== location.origin || e.data?.from !== "dvn-plugin")
        return;
      const body = e.data.body;
      if (
        body?.type === "ready" &&
        (!snapshot.connected || snapshot.roomControls !== (body.roomControls === true))
      ) {
        snapshot = { ...snapshot, connected: true, roomControls: body.roomControls === true };
        for (const listener of subscribers) listener();
      }
      if (body?.type === "go" && typeof body.id === "string") navigate(body.id);
      if (
        body?.type === "selection" &&
        typeof body.text === "string" &&
        typeof body.id === "string"
      ) {
        const roomId = stageSelection(body.id, body.text);
        if (roomId) navigate("team-" + roomId);
      }
      if (
        body?.type !== "status" ||
        !["detached", "web", "working", "finished"].includes(body.status)
      )
        return;
      const item = snapshot.rows.find((row) => row.id === body.id && !row.archived);
      if (!item) return;
      const url = validUrl(body.url) ? body.url : item.url;
      if (item.status === body.status && item.url === url) return;
      update(
        snapshot.rows.map((r) =>
          r !== item ? r : { ...r, url, status: body.status, updated: Date.now() },
        ),
      );
    }
    window.addEventListener("message", receive);
    function sync() {
      send({ type: "hello" });
    }
    // An additional launcher window shares bookmarks, but never rewrites them on mount.
    function syncBookmarks(event: StorageEvent) {
      if (event.key !== key) return;
      const rows = load();
      const previous = new Map(snapshot.rows.map((row) => [row.id, row]));
      for (const row of rows) {
        const old = previous.get(row.id);
        if (!row.archived && old && old.url === row.url) row.status = old.status;
      }
      snapshot = { ...snapshot, rows };
      for (const listener of subscribers) listener();
      if (document.visibilityState === "visible") sync();
    }
    sync();
    let attempts = 0;
    const timer = setInterval(() => {
      attempts += 1;
      if (snapshot.connected || attempts > 8) clearInterval(timer);
      else sync();
    }, 800);
    window.addEventListener("storage", syncBookmarks);
    window.addEventListener("focus", sync);
    return () => {
      clearInterval(timer);
      window.removeEventListener("message", receive);
      window.removeEventListener("storage", syncBookmarks);
      window.removeEventListener("focus", sync);
    };
  }, []);
  // Never transmit transcripts, file paths, account details or local URLs to a website.
  const summary = JSON.stringify({
    tasks: tasks.map(({ id, title, kind, status }) => ({ id, title, kind, status })),
    hosts: rooms.filter((r) => !r.archived).map((r) => r.hostId),
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publish navigation changes to the Chrome extension
  useEffect(() => {
    if (connected) send({ type: "view", view: JSON.parse(summary) });
  }, [connected, summary]);
  return null;
}
