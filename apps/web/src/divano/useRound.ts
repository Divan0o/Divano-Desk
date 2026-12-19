/* oxlint-disable t3code/no-untranslated-copy -- Simplified Chinese personal workspace. */
import { useRef, useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { useMessages } from "gt-react";
import { scopeThreadRef, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { confirmDeskRound, type StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { newMessageId, newThreadId, randomUUID } from "../lib/utils";
import { usePrimaryEnvironmentId } from "../state/environments";
import { readProject } from "../state/entities";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { getDefaultProviderInstanceModel } from "../providerInstances";
import {
  type Projections,
  targetId,
  workerName,
  isChairAction,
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
import { people } from "./compose";

import { retryIndex } from "./progress";
import { withBusy } from "./withBusy";

export type Message = Pick<
  Packet,
  "to" | "from" | "body" | "retryOf" | "agentId" | "fromAgentId" | "chairModel"
>;
export type Proposal = { kind: Action; text: string; messages: Message[] };

// One dynamic subscription per set of thread IDs. Same-account workers still
// have distinct shell, projection, approval and run histories.
const roomThreads = Atom.family((key: string) => {
  const [env, ids] = JSON.parse(key) as [string, string[]];
  const refs = ids.map((id) => scopeThreadRef(EnvironmentId.make(env), ThreadId.make(id)));
  return Atom.make(
    (get) =>
      new Map(
        refs.map(
          (ref) =>
            [
              String(ref.threadId),
              {
                shell: get(environmentThreadShells.threadShellAtom(ref)),
                projection: get(environmentThreadDetails.threadAtom(ref))?.projection ?? null,
              },
            ] as const,
        ),
      ),
  );
});

export function useRoomState(room: Room) {
  const env = usePrimaryEnvironmentId();
  const { providers } = useDesk();
  const ids =
    env === room.environmentId
      ? [
          ...new Set(
            room.entries.flatMap((e) =>
              e.packets.filter((p) => p.state !== "failed").map((p) => p.threadId),
            ),
          ),
        ]
      : [];
  const threads = useAtomValue(roomThreads(JSON.stringify([room.environmentId, ids])));
  const roster = new Map(people(room.agents).map((p) => [p.id, p]));

  function lookup(message: Message, existing?: Packet) {
    const id = message.to;
    const key = targetId(message);
    const person = roster.get(key);
    const chair = message.chairModel !== undefined;
    const previous = existing ?? (chair ? undefined : packetOf(room, key));
    const data = previous ? threads.get(previous.threadId) : undefined;
    const shell = data?.shell ?? null;
    const projection = data?.projection ?? null;
    const provider = providers.find((p) => p.instanceId === id);
    const model =
      message.chairModel ??
      person?.model ??
      shell?.modelSelection.model ??
      getDefaultProviderInstanceModel(providers, ProviderInstanceId.make(id));
    const modelReady =
      !!model && provider?.models.some((value) => !value.isCustom && value.slug === model);
    const account =
      !!provider?.enabled &&
      provider.installed &&
      provider.status !== "error" &&
      provider.auth.status === "authenticated" &&
      (id !== "codex" || provider.auth.type === "chatgpt");
    const ready = !!(account && modelReady && person?.member === id);
    const phase = shell?.runtime?.status ?? shell?.latestRun?.status ?? "idle";
    const waiting = shell?.hasPendingApprovals || shell?.hasPendingUserInput || phase === "waiting";
    const sending = ["starting", "preparing", "queued", "running"].includes(phase);
    const unconfirmed =
      previous &&
      (previous.state === "unknown" || previous.state === "pending") &&
      !projection?.runs.some(
        (r) => r.userMessageId === previous.messageId && r.providerInstanceId === id,
      );
    const busy = !!unconfirmed || sending;
    const mismatch = !previous
      ? ""
      : !shell
        ? "正在核对会话"
        : shell.providerInstanceId !== id
          ? "助手已切换"
          : person?.model && shell.modelSelection.model !== person.model && !chair
            ? "模型已更换，请核对原会话"
            : shell.projectId !== room.projectId
              ? "项目已移动"
              : !matchesWorkspace(room, shell.worktreePath)
                ? "会话目录已改变"
                : shell.runtimeMode !== "approval-required"
                  ? "请恢复审批模式"
                  : shell.archivedAt !== null
                    ? "请恢复会话"
                    : "";
    const status =
      account && !modelReady
        ? "此模型当前不可用"
        : !ready
          ? id === "codex"
            ? "连接 ChatGPT"
            : "登录 Google"
          : mismatch
            ? mismatch
            : waiting
              ? "待你审批"
              : unconfirmed
                ? "请核对送达情况"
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
      name: chair ? "主持 · " + names[id] : workerName(room, key),
    };
  }
  const projections: Projections = {};
  for (const person of roster.values()) {
    const packet = packetOf(room, person.id);
    if (packet) projections[person.id] = lookup(packet, packet).projection;
  }
  return { env, lookup, projections };
}

export function useRound(room: Room) {
  const { env, lookup } = useRoomState(room);
  const start = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const m = useMessages();
  const [pending, setPending] = useState(false);
  const busyRef = useRef(false);
  async function send(proposal: Proposal) {
    if (busyRef.current || !env || env !== room.environmentId || room.archived || room.historyOnly)
      return false;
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
            if (!lock || (readRoom(room.id)?.revision ?? "") !== room.revision) {
              throw new Error("对话已更新或正在发送，请核对最新内容。");
            }
            if (proposal.kind === "retry") {
              const item = proposal.messages[0];
              const attempt = item?.retryOf && retryIndex(room.entries).available.get(item.retryOf);
              if (
                proposal.messages.length !== 1 ||
                !attempt ||
                attempt.to !== item?.to ||
                attempt.from !== item.from ||
                attempt.agentId !== item.agentId ||
                attempt.fromAgentId !== item.fromAgentId ||
                attempt.body !== item.body ||
                attempt.historical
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
            const turns: StartThreadTurnInput[] = proposal.messages.map((item) => {
              const { to, body } = item;
              if (
                isChairAction(proposal.kind) !== (item.chairModel !== undefined) ||
                (item.chairModel !== undefined &&
                  (proposal.messages.length !== 1 ||
                    !!item.agentId ||
                    room.chair?.member !== to ||
                    room.chair.model !== item.chairModel))
              )
                throw new Error("主持选择已更改，请重新预览。");
              const member = lookup(item);
              if (!member.available || !member.model)
                throw new Error(member.name + " · " + member.status + "，本轮尚未发送。");
              if (!body.trim() || body.length > maxBody)
                throw new Error("每条消息须有内容，且不超过 24,000 字。");
              const modelSelection = {
                instanceId: ProviderInstanceId.make(to),
                model: member.model,
              };
              const title =
                "协作 · " +
                member.name +
                " · " +
                (room.entries.length && !member.shell ? room.projectName : roomTitle(room));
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
                proposal.messages.map((item) => ({
                  id: targetId(item),
                  member: item.to,
                  name: lookup(item).name,
                })),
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
              throw new Error("已尝试发送。对话记录不可用，请从任务看板确认，勿重复提交。");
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
  return { lookup, pending, send };
}
