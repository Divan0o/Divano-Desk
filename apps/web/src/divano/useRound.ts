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
import {
  consumeDeskConsent,
  confirmDeskRound,
  type StartThreadTurnInput,
} from "@t3tools/client-runtime/operations";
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
  conversationFor,
  matchesWorkspace,
} from "./team";
import { addEntry, saveRoom, readRoom } from "./rooms";
import { useDesk } from "./session";
import { people } from "./compose";

import { apiEntry, useApiProfiles, useDefaults, nativeRequest, type ApiTurn } from "./connections";
import { apiHistory, runApi, useActiveApi } from "./apiRuns";
import { effortControl } from "./effort";
import { retryIndex } from "./progress";
import type { MemoryPlan } from "./memory";
import { deliveryText, commitChoices } from "./memoryStore";
import { withBusy } from "./withBusy";

export type Message = Pick<
  Packet,
  | "to"
  | "from"
  | "body"
  | "retryOf"
  | "agentId"
  | "fromAgentId"
  | "chairModel"
  | "chatModel"
  | "effort"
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
  const defaults = useDefaults();
  const apiModels = useApiProfiles().map(apiEntry);
  const activeApi = useActiveApi();
  const ids =
    env === room.environmentId
      ? [
          ...new Set(
            room.entries.flatMap((e) =>
              e.packets
                .filter((p) => p.state !== "failed" && p.to !== "api")
                .map((p) => p.threadId),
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
    const direct = room.direct === true;
    const previous = existing ?? (chair ? undefined : conversationFor(room, message));
    const data = previous ? threads.get(previous.threadId) : undefined;
    const shell = data?.shell ?? null;
    const projection = data?.projection ?? null;
    const provider = providers.find((p) => p.instanceId === id);
    const setting = id !== "api" && !message.agentId && !chair ? defaults[id] : undefined;
    const model =
      message.chatModel ??
      message.chairModel ??
      person?.model ??
      shell?.modelSelection.model ??
      setting?.model ??
      getDefaultProviderInstanceModel(providers, ProviderInstanceId.make(id));
    const api = id === "api" ? apiModels.find((value) => value.slug === model) : undefined;
    const currentModel =
      api ?? provider?.models.find((value) => !value.isCustom && value.slug === model);
    const modelReady = !!model && !!currentModel;
    const effort = existing
      ? existing.effort
      : direct
        ? message.effort
        : chair
          ? room.chair?.effort
          : (person?.effort ?? (setting?.model === model ? setting?.effort : undefined));
    const control = effortControl(currentModel, effort);
    const account =
      id === "api"
        ? !!api
        : !!provider?.enabled &&
          provider.installed &&
          provider.status !== "error" &&
          provider.auth.status === "authenticated" &&
          (id !== "codex" || provider.auth.type === "chatgpt");
    const ready = !!(
      account &&
      modelReady &&
      control.available &&
      (direct
        ? !chair &&
          !!message.chatModel &&
          !!message.agentId &&
          !!person &&
          room.agents?.[0]?.id === key &&
          message.from === "me"
        : message.chatModel === undefined && (chair || person?.member === id))
    );
    const phase =
      shell?.runtime?.status && shell.runtime.status !== "idle"
        ? shell.runtime.status
        : (shell?.latestRun?.status ?? "idle");
    const waiting = shell?.hasPendingApprovals || shell?.hasPendingUserInput || phase === "waiting";
    const sending = ["starting", "preparing", "queued", "running"].includes(phase);
    const unconfirmed =
      id !== "api" &&
      previous &&
      (previous.state === "unknown" || previous.state === "pending") &&
      !projection?.runs.some(
        (r) => r.userMessageId === previous.messageId && r.providerInstanceId === id,
      );
    const busy =
      !!unconfirmed ||
      sending ||
      (!!previous && activeApi.some((item) => item.thread === previous.threadId));
    const mismatch =
      !previous || id === "api"
        ? ""
        : !shell
          ? "正在核对会话"
          : shell.providerInstanceId !== id
            ? "助手已切换"
            : (message.chatModel || person?.model) && shell.modelSelection.model !== model && !chair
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
      id === "api" && !api
        ? "请检查 API 连接"
        : modelReady && !control.available
          ? "思考档位不可用"
          : account && !modelReady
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
      mismatch,
      projection: mismatch ? null : projection,
      ready,
      model,
      effort,
      api,
      options: control.options,
      detail: (api?.name ?? model ?? "未连接") + (effort ? " · " + control.label : ""),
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
  async function send(proposal: Proposal, plans: readonly (MemoryPlan | undefined)[]) {
    if (plans.length !== proposal.messages.length)
      throw new Error("本轮接收人已变化，请重新预览。");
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
            if (
              room.direct &&
              (proposal.messages.length !== 1 ||
                (proposal.kind !== "follow" && proposal.kind !== "retry"))
            ) {
              throw new Error("单聊每次只能发给当前助手。");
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
                attempt.chatModel !== item.chatModel ||
                (room.direct && attempt.effort !== item.effort) ||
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
            const turns: StartThreadTurnInput[] = proposal.messages.map((item, index) => {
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
                ...(member.options ? { options: member.options } : {}),
              };
              const title =
                (room.direct ? "" : "协作 · ") +
                member.name +
                " · " +
                (room.entries.length && !member.shell ? room.projectName : roomTitle(room));
              const apiThread =
                to === "api" && !item.chairModel ? conversationFor(room, item) : undefined;
              return {
                threadId:
                  member.shell?.id ??
                  (apiThread ? ThreadId.make(apiThread.threadId) : newThreadId()),
                message: {
                  messageId: newMessageId(),
                  role: "user",
                  text: deliveryText(room, item, member.model, plans[index]),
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
            const verifyMemories = () => {
              for (const [i, input] of turns.entries()) {
                const message = proposal.messages[i]!;
                const model = lookup(message).model;
                if (!model || deliveryText(room, message, model, plans[i]) !== input.message.text)
                  throw new Error("记忆已更新，请重新预览。");
              }
            };
            const external: ApiTurn[] = [];
            for (const [index, turn] of turns.entries()) {
              const item = proposal.messages[index]!;
              if (item.to !== "api") continue;
              const member = lookup(item);
              if (!member.api) throw new Error("API 连接已变化，请重新选择。");
              external.push({
                id: turn.message.messageId,
                threadId: turn.threadId,
                profile: member.api.profile.id,
                body: turn.message.text,
                effort: member.effort,
                history: item.chairModel ? [] : apiHistory(room, turn.threadId),
                chair: !!item.chairModel,
              });
            }
            const ticket = external.length
              ? (await nativeRequest("prepare", { turns: external })).ticket
              : undefined;
            if ((readRoom(room.id)?.revision ?? "") !== room.revision)
              throw new Error("对话已更新，请重新预览。");
            verifyMemories();
            if (
              !confirmDeskRound(
                env,
                room.workspace + (room.scratch ? "（每位助手独立目录）" : ""),
                turns,
                proposal.messages.map((item, i) => ({
                  id: targetId(item),
                  member: item.to,
                  name: lookup(item).name,
                  detail:
                    lookup(item).detail +
                    (plans[i]?.selected.length
                      ? " · 带入 " + plans[i]!.selected.length + " 条记忆"
                      : ""),
                })),
                ticket,
              )
            )
              return false;
            verifyMemories();
            // Consent follows an explicit confirmation. Neither a preview nor a cancelled
            // round can change which model receives an assistant's notes by default.
            commitChoices(plans);
            // Persist immutable IDs before dispatch, never replay an unfinished record on mount.
            const entry: Entry = {
              id: randomUUID(),
              time: Date.now(),
              kind: proposal.kind,
              text: proposal.text,
              packets: turns.map((turn, i) => ({
                ...proposal.messages[i]!,
                threadId: turn.threadId,
                // Keep the delivery attachment out of retries, exports and API history.
                body: proposal.messages[i]!.body.trim(),
                messageId: turn.message.messageId,
                ...(lookup(proposal.messages[i]!).effort
                  ? { effort: lookup(proposal.messages[i]!).effort! }
                  : {}),
                state: "pending",
              })),
            };
            addEntry(room, entry);
            const outcomes = await Promise.all(
              turns.map(async (input, i): Promise<Packet> => {
                const packet = entry.packets[i]!;
                try {
                  if (packet.to === "api") {
                    if (!ticket || consumeDeskConsent(input, env) !== true)
                      return { ...packet, state: "failed", error: "本轮授权已失效。" };
                    void runApi(room.id, packet, ticket);
                    return packet;
                  }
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
                e.id === entry.id
                  ? {
                      ...e,
                      packets: outcomes.map((outcome, i) =>
                        outcome.to === "api" && outcome.state === "pending"
                          ? e.packets[i]!
                          : outcome,
                      ),
                    }
                  : e,
              ),
            });
            return true;
          },
        ),
    );
  }
  return { lookup, pending, send };
}
