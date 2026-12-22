/* oxlint-disable t3code/no-untranslated-copy -- Local Chinese workspace. */
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent } from "react";
import { operatorHints } from "@t3tools/client-runtime/divano/presence";
import { useActiveApi } from "./apiRuns";
import { hasNativeBridge, manageProfiles } from "./connections";
import { guardDeskThreads } from "@t3tools/client-runtime/operations";
import { lastRoom, visitRoom, useRooms } from "./rooms";
import { useVisibleThreadShells } from "../state/entities";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../state/environments";
import { primaryServerProvidersIgnoringCheckedAtAtom } from "../state/server";

export const labels = {
  running: "进行中",
  waiting: "待你处理",
  done: "已完成",
  stopped: "已停止",
  error: "需检查",
  idle: "新会话",
};
type Status = keyof typeof labels;
export function useDesk() {
  const env = usePrimaryEnvironmentId();
  const connections = useConnectedEnvironmentIds();
  const connected = !!env && connections.includes(env);
  const threads = useVisibleThreadShells().filter(
    (t) =>
      t.environmentId === env &&
      t.archivedAt === null &&
      (t.providerInstanceId === "codex" || t.providerInstanceId === "antigravity"),
  );
  const providers = useAtomValue(primaryServerProvidersIgnoringCheckedAtAtom);
  const navigate = useNavigate();
  const tasks = threads
    .map((t) => {
      const phase =
        t.runtime?.status && t.runtime.status !== "idle"
          ? t.runtime.status
          : (t.latestRun?.status ?? "idle");
      const status: Status =
        t.hasPendingApprovals ||
        t.hasPendingUserInput ||
        t.pendingSubagentRequest ||
        phase === "waiting"
          ? "waiting"
          : ["starting", "queued", "running", "preparing"].includes(phase)
            ? "running"
            : phase === "failed"
              ? "error"
              : ["interrupted", "cancelled", "rolled_back"].includes(phase)
                ? "stopped"
                : phase === "completed"
                  ? "done"
                  : "idle";
      return {
        id: "t:" + t.id,
        title: t.title,
        kind: t.providerInstanceId === "codex" ? ("codex" as const) : ("agy" as const),
        status,
        reason: t.hasPendingApprovals
          ? "等待审批"
          : t.hasPendingUserInput
            ? "等待补充信息"
            : phase === "queued"
              ? "排队中"
              : phase === "preparing" || phase === "starting"
                ? "正在准备"
                : t.latestRun?.turnEnded
                  ? "正在收尾"
                  : undefined,
        updated: Date.parse(t.updatedAt),
      };
    })
    .sort((a, b) => b.updated - a.updated);

  function go(id: string) {
    if (id === "team-new" && document.querySelector("[data-new-team]:not([data-named-bot])")) {
      window.dispatchEvent(new Event("divano:fresh"));
      return;
    }
    if (
      id === "team-assistants" &&
      document.querySelector(
        "[data-new-team], [data-team-discussion]:not([data-team-stage=history]):not([data-team-archived=true])",
      )
    ) {
      window.dispatchEvent(new Event("divano:open-assistants"));
      return;
    }
    if (id === "team-library" && document.querySelector("[data-new-team]")) {
      window.dispatchEvent(new Event("divano:open-teams"));
      return;
    }
    if (
      id === "team-assistants" ||
      id === "team-library" ||
      /^team-(?:repeat|bot)-[a-f0-9-]{36}$/u.test(id)
    )
      return void navigate({ to: "/", hash: id });
    if (id === "team" || id.startsWith("team-")) {
      const room = id === "team" ? (lastRoom()?.id ?? "new") : id.slice(5);
      if (room !== "new" && !/^[a-f0-9-]{36}$/u.test(room)) return;
      if (room !== "new") visitRoom(room);
      return void navigate({ to: "/", hash: "team-" + room });
    }
    if (id === "board" || id === "attention") return void navigate({ to: "/", hash: id });
    if (id === "settings") return void navigate({ to: "/settings/providers" });
    if (id === "archive") return void navigate({ to: "/settings/archived" });
    const thread = threads.find((t) => "t:" + t.id === id);
    if (thread)
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: thread.environmentId, threadId: thread.id },
      });
  }
  return { tasks, providers, go, connected };
}

export type DeskTask = ReturnType<typeof useDesk>["tasks"][number];

// The native menu can only navigate. No transcripts, URLs, or task triggers cross the bridge.
export function DeskBridge() {
  const { go, tasks } = useDesk();
  const env = usePrimaryEnvironmentId();
  const rooms = useRooms();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read the native, key-free connection catalogue on launch
  useEffect(() => {
    if (hasNativeBridge()) void manageProfiles().catch(() => undefined);
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep protected rooms read-only through all T3 turn entry points
  useEffect(() => {
    const blocked = new Map<string, Set<string>>();
    for (const room of rooms) {
      for (const entry of room.entries)
        for (const packet of entry.packets) {
          if (!room.historyOnly && !packet.chairModel) continue;
          const ids = blocked.get(room.environmentId) ?? new Set<string>();
          ids.add(packet.threadId);
          blocked.set(room.environmentId, ids);
        }
    }
    return guardDeskThreads((env, id) => blocked.get(env)?.has(id) ?? false);
  }, [rooms]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- give the native status strip local display names only
  useEffect(() => {
    if (hasNativeBridge())
      window.dispatchEvent(
        new CustomEvent("sine:actors", { detail: env ? operatorHints(rooms, env) : [] }),
      );
  }, [env, rooms]);
  const navigate = useEffectEvent(go);
  const activeApi = useActiveApi();
  const busy =
    activeApi.length + tasks.filter((t) => t.status === "running" || t.status === "waiting").length;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe to the native application menu
  useEffect(() => {
    function receive(event: Event) {
      const id: unknown = (event as CustomEvent).detail;
      if (
        typeof id === "string" &&
        ["team", "team-new", "team-library", "board", "settings"].includes(id)
      )
        navigate(id);
    }
    window.addEventListener("divano:navigate", receive);
    return () => window.removeEventListener("divano:navigate", receive);
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- let macOS warn before quitting with active work
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("divano:activity", { detail: busy }));
  }, [busy]);
  return null;
}
