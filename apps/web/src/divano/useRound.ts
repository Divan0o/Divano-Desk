/* oxlint-disable t3code/no-untranslated-copy -- Simplified Chinese personal workspace. */
import { useRef, useState } from "react";
import { useMessages } from "gt-react";
import { scopeThreadRef, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { confirmDeskRound, type StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import { ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { newMessageId, newThreadId, randomUUID } from "../lib/utils";
import { usePrimaryEnvironmentId } from "../state/environments";
import { readProject, useThreadProjection, useThreadShell } from "../state/entities";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { getDefaultProviderInstanceModel } from "../providerInstances";
import {
  type Member,
  type Action,
  type Room,
  type Packet,
  type Entry,
  names,
  maxBody,
  roomTitle,
  packetOf,
  matchesWorkspace,
} from "./team";
import { addEntry, saveRoom, readRoom } from "./rooms";
import { useDesk } from "./session";

import { retryIndex } from "./progress";
import { withBusy } from "./withBusy";

export type Message = Pick<Packet, "to" | "from" | "body" | "retryOf">;
export type Proposal = { kind: Action; text: string; messages: Message[] };
function useMember(room: Room, id: Member, providers: ReturnType<typeof useDesk>["providers"]) {
  const env = usePrimaryEnvironmentId();
  const previous = packetOf(room, id);
  const ref =
    previous && env === room.environmentId
      ? scopeThreadRef(env, ThreadId.make(previous.threadId))
      : null;
  const shell = useThreadShell(ref);
  const projection = useThreadProjection(ref)?.projection ?? null;
  const provider = providers.find((p) => p.instanceId === id);
  const model =
    shell?.modelSelection.model ??
    getDefaultProviderInstanceModel(providers, ProviderInstanceId.make(id));
  const ready =
    provider?.enabled &&
    provider.installed &&
    provider.status !== "error" &&
    provider.auth.status === "authenticated" &&
    (id !== "codex" || provider.auth.type === "chatgpt") &&
    provider.models.length > 0 &&
    !!model;
  const phase = shell?.runtime?.status ?? shell?.latestRun?.status ?? "idle";
  const waiting = shell?.hasPendingApprovals || shell?.hasPendingUserInput || phase === "waiting";
  const busy = ["starting", "preparing", "queued", "running"].includes(phase);
  const mismatch = !previous
    ? ""
    : !shell
      ? "正在核对会话"
      : shell.providerInstanceId !== id
        ? "助手已切换"
        : shell.projectId !== room.projectId
          ? "项目已移动"
          : !matchesWorkspace(room, shell.worktreePath)
            ? "会话目录已改变"
            : shell.runtimeMode !== "approval-required"
              ? "请恢复审批模式"
              : shell.archivedAt !== null
                ? "请恢复会话"
                : "";
  const status = !ready
    ? id === "codex"
      ? "连接 ChatGPT"
      : "登录 Google"
    : mismatch
      ? mismatch
      : waiting
        ? "待你审批"
        : busy
          ? "工作中"
          : phase === "completed"
            ? "已回复"
            : phase === "failed"
              ? "执行失败"
              : "已就绪";
  return {
    shell,
    projection: mismatch ? null : projection,
    ready,
    model,
    waiting,
    busy,
    status,
    available: ready && !mismatch && !waiting && !busy,
  };
}

export function useRound(room: Room) {
  const env = usePrimaryEnvironmentId();
  const { providers } = useDesk();
  const agy = useMember(room, "antigravity", providers);
  const codex = useMember(room, "codex", providers);
  const crew = { antigravity: agy, codex };
  const projections = { antigravity: agy.projection, codex: codex.projection };
  const start = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const m = useMessages();
  const [pending, setPending] = useState(false);
  const busyRef = useRef(false);
  async function send(proposal: Proposal) {
    if (busyRef.current || !env || env !== room.environmentId || room.archived) return false;
    return withBusy(
      (active) => {
        busyRef.current = active;
        setPending(active);
      },
      () =>
        navigator.locks.request(
          "divano:dispatch:" + room.id,
          { ifAvailable: true },
          async (lock) => {
            if (!lock || readRoom(room.id)?.revision !== room.revision) {
              throw new Error("群聊内容已更新或另一窗口正在发送，请核对最新分工。");
            }
            if (proposal.kind === "retry") {
              const item = proposal.messages[0];
              const attempt = item?.retryOf && retryIndex(room.entries).available.get(item.retryOf);
              if (
                proposal.messages.length !== 1 ||
                !attempt ||
                attempt.to !== item?.to ||
                attempt.from !== item.from
              )
                throw new Error("这条消息已重发，或送达状态尚未确认。请先核对原会话。");
            } else if (proposal.messages.some((item) => item.retryOf !== undefined)) {
              throw new Error("消息引用已过期，请重新预览。");
            }
            const projectId = ProjectId.make(room.projectId);
            const project = readProject(scopeProjectRef(env, projectId));
            if (
              !project ||
              project.archivedAt ||
              project.workspaceRoot !== room.workspace ||
              (project.isScratch === true) !== room.scratch
            )
              throw new Error("项目已移动、归档或尚未连接。请核对目录后重试。");
            const timestamp = new Date().toISOString();
            const turns: StartThreadTurnInput[] = proposal.messages.map(({ to, body }) => {
              const member = crew[to];
              if (!member.available || !member.model)
                throw new Error(names[to] + " · " + member.status + "，本轮尚未发送。");
              if (!body.trim() || body.length > maxBody)
                throw new Error("每条消息须有内容，且不超过 24,000 字。");
              const modelSelection = {
                instanceId: ProviderInstanceId.make(to),
                model: member.model,
              };
              const title = "协作 · " + names[to] + " · " + roomTitle(room);
              return {
                threadId: member.shell?.id ?? newThreadId(),
                message: {
                  messageId: newMessageId(),
                  role: "user",
                  text: body.trim(),
                  attachments: [],
                },
                modelSelection,
                createdAt: timestamp,
                runtimeMode: "approval-required",
                interactionMode: "default",
                creationSource: "web",
                dispatchMode: "start",
                resendAfterSocketLoss: false,
                ...(!member.shell
                  ? {
                      bootstrap: {
                        createThread: {
                          projectId,
                          title,
                          modelSelection,
                          createdAt: timestamp,
                          runtimeMode: "approval-required",
                          interactionMode: "default",
                          branch: null,
                          worktreePath: null,
                        },
                      },
                    }
                  : {}),
              };
            });
            if (
              !confirmDeskRound(
                env,
                room.workspace + (room.scratch ? "（每位助手独立目录）" : ""),
                turns,
              )
            )
              return false;
            // Persist immutable IDs before dispatch, never replay an unfinished record on mount.
            const entry: Entry = {
              id: randomUUID(),
              time: Date.now(),
              kind: proposal.kind,
              text: proposal.text,
              packets: turns.map((turn, i) => ({
                ...proposal.messages[i]!,
                threadId: turn.threadId,
                body: turn.message.text,
                messageId: turn.message.messageId,
                state: "pending",
              })),
            };
            addEntry(room, entry);
            const outcomes = await Promise.all(
              turns.map(async (input, i): Promise<Packet> => {
                const packet = entry.packets[i]!;
                try {
                  const result = await start({ environmentId: env, input });
                  if (result._tag === "Success") return { ...packet, state: "sent" };
                  const unknown =
                    isAtomCommandInterrupted(result) || isAtomCommandOutcomeUnknown(result);
                  return {
                    ...packet,
                    state: unknown ? "unknown" : "failed",
                    error:
                      thrownErrorMessage(squashAtomCommandFailure(result), m) ??
                      "请在原会话确认执行情况。",
                  };
                } catch {
                  return {
                    ...packet,
                    state: "unknown",
                    error: "发送结果尚未确认，请先检查原会话。",
                  };
                }
              }),
            );
            const latest = readRoom(room.id);
            if (!latest)
              throw new Error("已尝试发送。群聊记录不可用，请从任务看板确认，勿重复提交。");
            saveRoom({
              ...latest,
              entries: latest.entries.map((e) =>
                e.id === entry.id ? { ...e, packets: outcomes } : e,
              ),
            });
            return true;
          },
        ),
    );
  }
  return { crew, projections, pending, send };
}
