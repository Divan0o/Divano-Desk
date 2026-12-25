import rules from "./rules.json" with { type: "json" };
import {
  responseFor,
  targetId,
  names,
  matchesWorkspace,
} from "../../../packages/client-runtime/src/divano/team.ts";
import { computerStep } from "../../../packages/client-runtime/src/divano/computerStep.ts";
import { look, primaryBotId } from "../../../packages/client-runtime/src/divano/profiles.ts";
import { graphemePrefix, graphemeSuffix } from "../../../packages/shared/src/graphemePrefix.ts";
import { digest, need } from "./store.mjs";

export const isReadOnlyRoom = (room, environment) =>
  !!room &&
  Boolean(
    room.readonly ||
    room.historyOnly ||
    room.imported ||
    (environment !== undefined && room.environmentId !== environment),
  );
export const finished = new Set(["completed", "interrupted", "failed", "cancelled", "rolled_back"]);
export const titleOf = (room, maxTitleLength = 64) => {
  const hasTitle = Boolean(room.title);
  return graphemePrefix(
    (hasTitle ? room.title : room.goal).split("\n")[0],
    hasTitle ? Math.min(maxTitleLength, 100) : 64,
  );
};
export const packets = (room) => room.entries.flatMap((e) => e.packets);
export const threads = (room) => [
  ...new Set(
    packets(room)
      .filter((p) => p.to !== "api")
      .map((p) => p.threadId),
  ),
];
export const portrait = (person) =>
  person.id === primaryBotId ? { face: "fern", wave: "sine" } : look(person);
export function personOf(room, packet) {
  const found = room.agents?.find((p) => p.id === targetId(packet));
  if (found) return { ...found, ...portrait(found) };
  return {
    id: targetId(packet),
    name: (packet.chairModel ? "主持 · " : "") + names[packet.to],
    member: packet.to,
    face: packet.to === "codex" ? "tide" : "ember",
    wave: packet.to === "codex" ? "triangle" : "pulse",
  };
}
export function sameThread(room, p, pr) {
  const t = pr?.thread;
  return (
    !!t &&
    t.id === p.threadId &&
    t.projectId === room.projectId &&
    t.providerInstanceId === p.to &&
    !!t.modelSelection &&
    t.modelSelection.instanceId === p.to &&
    matchesWorkspace(room, t.worktreePath)
  );
}
export function checkResumption(room, p, projection, model) {
  need(sameThread(room, p, projection), "模型会话或项目已变化，请新建对话。");
  const t = projection.thread;
  need(
    !t.deletedAt &&
      !t.archivedAt &&
      t.runtimeMode === "approval-required" &&
      t.modelSelection.model === model,
    "模型、授权或原会话已变化，请新建对话。",
  );
  need(
    !projection.runs.some((r) => !finished.has(r.status)) &&
      !projection.runtimeRequests.some((req) => req.status === "pending"),
    "这位助手仍在工作或等待你的答复。",
  );
  need(
    projection.runs.some((r) => r.userMessageId === p.messageId && r.providerInstanceId === p.to),
    "上一条尚未确认送达，请先核实。",
  );
}
const decisions = {
  accept: "允许一次",
  decline: "拒绝",
  cancel: "取消",
  acceptForSession: "本次会话允许",
  acceptAlways: "始终允许",
};
function approvalChoice(item, provider) {
  const defaults = [{ decision: "accept" }, { decision: "decline" }, { decision: "cancel" }];
  return (item.options ?? defaults)
    .filter((opt) => Object.hasOwn(decisions, opt.decision))
    .map((opt) => {
      const remember = opt.decision === "acceptAlways" || opt.decision === "acceptForSession";
      let label = decisions[opt.decision];
      if (opt.scope === "project") label = "本项目始终允许";
      else if (remember && provider === "antigravity") label = "记住此选择";
      return {
        id: opt.decision,
        label,
        scope: remember ? opt.label || label : "",
        warning: opt.warning ?? "",
      };
    });
}
function requestFor(projection, p, run, item, r) {
  if (
    item.runId !== run.id ||
    item.threadId !== p.threadId ||
    item.requestId !== r.id ||
    item.nodeId !== r.nodeId ||
    r.providerTurnId !== item.providerTurnId ||
    item.status !== "waiting"
  )
    return;
  const input = item.type === "user_input_request";
  if (!input && item.type !== "approval_request") return;
  const capable =
    r.responseCapability?.type === "live" || (input && r.responseCapability?.type === "message");
  const computer = computerStep(projection, p);
  const command = projection.turnItems.findLast(
    (x) =>
      x.runId === run.id &&
      x.type === "command_execution" &&
      x.status !== "completed" &&
      x.providerTurnId === item.providerTurnId,
  );
  const full = [
    item.prompt,
    item.reason,
    command?.command ?? command?.input,
    item.pushHooks ? JSON.stringify(item.pushHooks) : null,
  ]
    .filter((v, i, list) => typeof v === "string" && v.trim() && list.indexOf(v) === i)
    .join("\n");
  const questions = input
    ? item.questions.map((q) => ({
        id: q.id,
        text: q.question,
        header: q.header,
        multiple: q.multiSelect === true,
        required: q.required !== false,
        minimum: q.minSelections ?? 1,
        custom: q.allowCustomAnswer !== false || !q.options.length,
        options: q.options.map((o) => ({
          id: o.value ?? o.label,
          label: o.label,
          detail: o.description ?? "",
        })),
      }))
    : [];
  const options = input ? [] : approvalChoice(item, p.to);
  return {
    id: r.id,
    token: digest(
      JSON.stringify([
        p.threadId,
        p.messageId,
        run.id,
        r.id,
        r.responseCapability,
        item,
        p.answers?.[r.id]?.retryToken,
      ]),
    ),
    available: capable,
    title: input
      ? "需要你答复"
      : computer
        ? "电脑操作审批"
        : item.requestKind === "command"
          ? "命令审批"
          : item.requestKind === "file-change"
            ? "文件变更审批"
            : "工具审批",
    text: computer
      ? [computer.label, computer.target, computer.detail, computer.typed, full]
          .filter(Boolean)
          .join("\n")
      : full,
    options,
    questions,
  };
}
export function requests(pr, p, run) {
  if (!run || finished.has(run.status)) return [];
  return pr.runtimeRequests
    .filter((r) => r.status === "pending")
    .flatMap((r) => {
      const card = pr.turnItems.find(
        (x) =>
          x.requestId === r.id &&
          (x.type === "approval_request" || x.type === "user_input_request"),
      );
      if (!card) return [];
      const result = requestFor(pr, p, run, card, r);
      return result ? [result] : [];
    });
}
export function controlStatus(projection, commandId, type) {
  const entries = projection.controlReceipts?.filter(
    (r) => r.commandId === commandId && r.type === type,
  );
  return entries?.length === 1 ? entries[0].status : "unknown";
}
export function responseCommand(projection, room, packet, action) {
  need(
    sameThread(room, packet, projection) && projection.thread.runtimeMode === "approval-required",
  );
  const run = runFor(packet, projection);
  const req = requests(projection, packet, run).find(
    (r) => r.id === action.request && r.token === action.token,
  );
  need(req?.available, "审批已经失效或处理过，请检查最新状态。");
  const command = { type: "runtime-request.respond", threadId: packet.threadId, requestId: req.id };
  if (req.questions.length) {
    const answers = Object.create(null);
    for (const q of req.questions) {
      const values = action.answers?.[q.id] ?? [];
      need(
        Array.isArray(values) &&
          values.every((v) => typeof v === "string" && v.trim() && v.length <= 12000),
      );
      need(!q.required || values.length >= q.minimum, "请先填写所需的答复。");
      if (values.length === 0) continue;
      need(q.multiple || values.length === 1);
      need(
        q.custom || values.every((v) => q.options.some((o) => o.id === v)),
        "请选择列出的选项。",
      );
      answers[q.id] = q.multiple ? values : values[0];
    }
    return { ...command, answers };
  }
  need(
    req.options.some((o) => o.id === action.decision),
    "已经无法使用这项审批，请重新查看。",
  );
  return { ...command, decision: action.decision };
}
function traceInfo(pr, run) {
  if (!run) return {};
  const actions = [];
  let progress = "",
    error = "";
  for (const item of pr.turnItems) {
    if (item.runId !== run.id) continue;
    if (item.type === "command_execution" && (item.command || item.input))
      actions.push("命令\n" + (item.command || item.input));
    else if (item.type === "file_change")
      actions.push(
        [item.fileName, item.diffStr ? graphemePrefix(item.diffStr, 12000) : ""]
          .filter(Boolean)
          .join("\n"),
      );
    else if (item.type === "mcp_tool_call" && item.tool) actions.push("工具 · " + item.tool);
    else if (
      item.type === "assistant_message" &&
      item.phase === "commentary" &&
      !item.parentItemId &&
      item.delivery !== "async" &&
      (run.providerThreadId
        ? item.providerThreadId === run.providerThreadId
        : !!run.rootNodeId && item.nodeId === run.rootNodeId)
    )
      progress = item.text ?? "";
    else if (item.type === "error") error = item.message ?? item.text ?? "";
  }
  return {
    detail: graphemeSuffix(actions.slice(-20).join("\n\n"), 48000),
    progress: graphemeSuffix(progress, 1600),
    error: error || run.error?.message || "",
  };
}
const attention = new Set(["failed", "cancelled", "interrupted", "rolled_back", "unverified"]);
const problemNames = {
  failed: "失败",
  cancelled: "已取消",
  interrupted: "中断",
  rolled_back: "已回退",
  unverified: "待核实",
};

const apiRule = (kind) =>
  typeof kind === "string" && Object.hasOwn(rules.api, kind) ? rules.api[kind] : undefined;
export const API_FAILED_KINDS = new Set(
  Object.entries(rules.api)
    .filter(([, rule]) => rule.state === "failed")
    .map(([kind]) => kind),
);
const API_UNKNOWN_KINDS = new Set(
  Object.entries(rules.api)
    .filter(([, rule]) => rule.state === "unknown")
    .map(([kind]) => kind),
);

export function isAllowedAPIStatus(kind, status) {
  if (!Number.isInteger(status)) return false;
  const rule = apiRule(kind);
  if (!rule) return false;
  return rule.ranges.some(([lo, hi]) => status >= lo && status <= hi);
}

export function normalizeAPIFailure(failure, status) {
  const raw = typeof failure === "string" ? failure : "";
  const knownFailed = API_FAILED_KINDS.has(raw);
  const knownUnknown = API_UNKNOWN_KINDS.has(raw);
  if (!knownFailed && !knownUnknown) {
    return { kind: "unknown", status: undefined, state: "unknown" };
  }
  if (status !== undefined && !isAllowedAPIStatus(raw, status)) {
    return { kind: "unknown", status: undefined, state: "unknown" };
  }
  return {
    kind: raw,
    status,
    state: knownFailed ? "failed" : "unknown",
  };
}

export function apiFailureMessage(failure, status) {
  const { kind, status: code } = normalizeAPIFailure(failure, status);
  const rule = apiRule(kind) ?? rules.api.unknown;
  const http = code === undefined ? "" : `（HTTP ${code}）`;
  return rule.message.replace("{http}", http);
}

// A projection can change in place between reads. Share the indexes only within
// this render or receipt reconciliation, never across snapshots.
export function indexProjection(pr) {
  if (!pr) return;
  return {
    runs: Map.groupBy(pr.runs, (r) => r.userMessageId),
    items: Map.groupBy(pr.turnItems, (i) => i.runId),
    messages: Map.groupBy(pr.messages ?? [], (m) => m.runId),
  };
}

export function runFor(p, pr, index) {
  if (!pr) return;
  const matches = index ? (index.runs.get(p.messageId) ?? []) : pr.runs;
  const runs = matches.filter(
    (r) => r.userMessageId === p.messageId && r.providerInstanceId === p.to,
  );
  if (runs.length !== 1) return;
  const [r] = runs;
  if (
    (r.threadId && r.threadId !== p.threadId) ||
    (p.receipt && p.receipt.id !== r.id) ||
    (p.model && r.modelSelection?.model && p.model !== r.modelSelection.model)
  )
    return;
  return r;
}

// A disposition acknowledges precisely one outcome. Later evidence can reopen it.
function resolution(p, state, run) {
  if (!attention.has(state)) return {};
  const token = digest(
    JSON.stringify([p.messageId, p.threadId, p.to, run?.id, state, p.commandId]),
  );
  // A receipt or a stop in flight still needs reconciliation, even if an
  // old snapshot also recorded a dismissal of the earlier missing delivery.
  const needsVerification = state === "unverified" && (p.receipt || (p.stop && p.to !== "api"));
  const handled = !needsVerification && p.resolution === token;
  return {
    handled,
    problem: problemNames[state],
    issueToken: handled || needsVerification ? "" : token,
  };
}
// A migrated interruption may have a resolution but no persisted receipt.
// Only an acknowledgement of this exact missing delivery can be skipped.
// New service evidence always supersedes a local acknowledgement.
export function acknowledgedUnverified(p) {
  return !!p.resolution && resolution(p, "unverified").handled;
}

export function resolveIssue(c, a) {
  const room = c.store.room(a.id);
  need(
    room && a.id === c.selected && !room.archived && !isReadOnlyRoom(room, c.store.environment),
    "这段对话仅供查阅。",
  );
  c.checkProject(room);
  const p = packets(room).find((p) => p.messageId === a.message);
  const row = c.view(room).rows.find((r) => r.id === a.message);
  need(
    p && row?.issueToken && row.issueToken === a.token && !c.active.has(a.message),
    "结果有变化，请重新查看。",
  );
  p.resolution = a.token;
  c.store.save(room);
}
function summaryOf(rows) {
  const counts = new Map();
  for (const r of rows) {
    const type = r.handled
      ? "已处理"
      : r.state === "completed"
        ? "完成"
        : r.state === "stopping"
          ? "停止待确认"
          : r.state === "waiting"
            ? "待答复"
            : (problemNames[r.state] ?? (r.state === "loading" ? "核对中" : "执行中"));
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return [
    "待答复",
    "停止待确认",
    "待核实",
    "失败",
    "中断",
    "已取消",
    "已回退",
    "执行中",
    "核对中",
    "完成",
    "已处理",
  ]
    .filter((t) => counts.has(t))
    .map((t) => counts.get(t) + " " + t)
    .join(" · ");
}
export function canContinue(p, pr, run) {
  if (
    !run ||
    p.control ||
    run.status !== "interrupted" ||
    pr.runs.at(-1)?.id !== run.id ||
    pr.runtimeRequests.some((r) => r.status === "pending") ||
    pr.runs.some((r) => !finished.has(r.status))
  )
    return false;
  const thread = pr.providerThreads?.find(
    (t) => t.id === run.providerThreadId && t.providerInstanceId === p.to,
  );
  const session = pr.providerSessions?.find(
    (s) => s.id === thread?.providerSessionId && s.providerInstanceId === p.to,
  );
  // A manual continuation of an *undelivered* attempt may resend its prompt in T3.
  // Offer native continuation only after an explicit delivery receipt for the latest attempt.
  const attempt = pr.attempts
    ?.filter((a) => a.runId === run.id)
    .sort((a, b) => b.attemptOrdinal - a.attemptOrdinal)[0];
  return (
    !!attempt &&
    !!pr.providerTurns?.some((t) => t.runAttemptId === attempt.id && t.promptDropped !== true) &&
    !!thread &&
    thread.id === pr.thread.activeProviderThreadId &&
    session?.capabilities?.turns?.supportsNativeResume === true &&
    !thread.goal &&
    !pr.turnItems.some(
      (it) =>
        it.runId === run.id && ["mcp_tool_call", "dynamic_tool", "computer_use"].includes(it.type),
    )
  );
}
function evidenceFor(pr, run) {
  if (!run) return;
  const files = new Set();
  const checks = [];
  let unavailable = 0;
  for (const it of pr.turnItems) {
    if (it.runId !== run.id) continue;
    if (it.type === "file_change" && it.status === "completed" && it.fileName)
      files.add(it.fileName);
    if (it.type !== "command_execution") continue;
    if (!Number.isInteger(it.exitCode)) {
      unavailable++;
      continue;
    }
    checks.push({
      id: it.id,
      name: graphemePrefix(String(it.command || it.input || "命令").split("\n")[0], 190),
      code: it.exitCode,
      ok: it.exitCode === 0 && !it.outputIndicatesFailure,
    });
  }
  if (!files.size && !checks.length && !unavailable) return;
  return {
    files: [...files].slice(0, 60),
    changed: files.size,
    checks: checks.slice(-20),
    total: checks.length,
    failed: checks.filter((x) => !x.ok).length,
    unavailable,
  };
}
export function viewOf(
  room,
  projected,
  {
    active = new Set(),
    loaded = false,
    stale = new Set(),
    verifiedAt = new Map(),
    hydrating = new Set(),
    environment,
  } = {},
) {
  const readOnly = isReadOnlyRoom(
    room,
    typeof environment === "string" && environment.length > 0 ? environment : undefined,
  );
  const rows = [];
  const indexes = new Map();
  function indexOf(pr) {
    if (!pr) return;
    if (!indexes.has(pr)) indexes.set(pr, indexProjection(pr));
    return indexes.get(pr);
  }
  const intentionallyPaused = new Set(
    packets(room).flatMap((p) => {
      if (!p.control?.stops) return [];
      const pr = projected.get(p.threadId);
      return sameThread(room, p, pr) && runFor(p, pr, indexOf(pr))?.status === "completed"
        ? [p.control.stops]
        : [];
    }),
  );
  let time = room.created,
    activeCount = 0,
    pending = 0,
    uncertain = false;
  const owners = [];
  let latest = [];
  let checking = false;
  for (const entry of room.entries) {
    time = Math.max(time, entry.time);
    latest = [];
    rows.push({ id: entry.id, role: "user", body: entry.text, time: entry.time, kind: entry.kind });
    for (const p of entry.packets) {
      const person = personOf(room, p);
      const api = p.to === "api";
      const raw = projected.get(p.threadId);
      const pr = sameThread(room, p, raw) ? raw : null;
      const index = indexOf(pr);
      const run = runFor(p, pr, index);
      // Display needs just this run. Approval and continuation checks below
      // must still see the whole thread, including other pending requests.
      const slice = run
        ? {
            thread: pr.thread,
            runs: [run],
            turnItems: index.items.get(run.id) ?? [],
            messages: index.messages.get(run.id) ?? [],
          }
        : undefined;
      const resp = responseFor(p, slice);
      const stopped = !!p.stop && (api ? active.has(p.messageId) : !finished.has(run?.status));
      const cards =
        readOnly || stopped || stale.has(p.threadId)
          ? []
          : requests(pr, p, run).map((card) => {
              const answer = p.answers?.[card.id];
              if (answer?.retryToken) return { ...card, retry: true };
              return answer
                ? { ...card, available: false, submitted: true, confirmed: !!answer.confirmed }
                : card;
            });
      const trace = traceInfo(slice, run);
      let state =
        resp?.status ??
        (p.state === "failed"
          ? api
            ? p.apiFailure === undefined && p.apiStatus === undefined
              ? "failed"
              : normalizeAPIFailure(p.apiFailure, p.apiStatus).state === "failed"
                ? "failed"
                : "unverified"
            : "failed"
          : active.has(p.messageId)
            ? "sending"
            : (!loaded || hydrating.has(p.threadId)) && !api
              ? "loading"
              : "unverified");
      if (cards.length) state = "waiting";
      if (stopped) state = "stopping";
      const byRequest = state === "interrupted" && intentionallyPaused.has(p.messageId);
      const issue = byRequest ? {} : resolution(p, state, run);
      if ((state === "unverified" && !issue.handled) || state === "loading" || state === "stopping")
        uncertain = true;
      const staleRow = stale.has(p.threadId) && !(issue.handled && !p.receipt && !run);
      if (staleRow) {
        checking = true;
        uncertain = true;
      }
      const isBusy = !finished.has(state) && state !== "loading" && state !== "unverified";
      if (!readOnly && isBusy) activeCount++;
      if (!readOnly && (cards.length || state === "waiting")) pending++;
      if (!readOnly && isBusy)
        owners.push({
          thread: p.threadId,
          product: p.to,
          alias: person.name,
          run: api ? p.messageId : run?.id,
        });
      const partial = state !== "completed" && finished.has(state);
      const reply = resp?.text || (isBusy || partial ? trace.progress : "") || "";
      const followUp = finished.has(state)
        ? [
            ...new Set(
              graphemeSuffix(reply, 6000)
                .split(/\r?\n/u)
                .map((t) => t.trim())
                .filter((t) =>
                  /^(?:[*#>\s•-]|\d+[.)、]|\[ \])*(?:待办|待验收|下一步|还需|尚需|待确认|未完成|需核实|需要你|TODO\b|Next steps\b|Remaining\b)/iu.test(
                    t,
                  ),
                )
                .map((t) => graphemePrefix(t, 240)),
            ),
          ].slice(-4)
        : [];
      const completed =
        Date.parse(run?.completedAt?.toJSON?.() ?? run?.completedAt ?? "") ||
        p.completedAt ||
        entry.time;
      time = Math.max(time, completed);
      const failure =
        state === "stopping"
          ? p.stop.checking
            ? "已保存停止请求，正在核对原任务。"
            : p.stop.confirmed
              ? "服务已受理停止请求，等待原任务结束。"
              : "停止请求送达待核实，不会自动重发。"
          : p.retryStop && isBusy
            ? "上次停止未生效，请核对任务后再次停止。"
            : byRequest
              ? "已按要求中断本轮。"
              : state === "rolled_back"
                ? "本轮已回退。"
                : state === "failed"
                  ? p.to === "api"
                    ? p.apiFailure === undefined && p.apiStatus === undefined
                      ? "API 请求未完成，请核对服务商记录与计费，未自动重发。"
                      : apiFailureMessage(p.apiFailure, p.apiStatus)
                    : p.error || trace.error || "执行未完成，可核对后重新发送。"
                  : state === "unverified"
                    ? p.to === "api"
                      ? apiFailureMessage(p.apiFailure, p.apiStatus)
                      : "暂时无法核实原任务。没有自动重发。"
                    : state === "interrupted"
                      ? "已停止本轮。"
                      : state === "cancelled"
                        ? "本轮已取消。"
                        : "";
      rows.push({
        id: p.messageId,
        role: "assistant",
        kind: entry.kind,
        expanded: entry.expanded === true,
        owner: person.id,
        name: person.name,
        face: person.face,
        wave: person.wave,
        member: p.to,
        model:
          p.chatModel ??
          p.chairModel ??
          p.model ??
          pr?.thread.modelSelection.model ??
          person.model ??
          "",
        state,
        ...issue,
        stale: staleRow,
        checkedAt: run ? verifiedAt.get(p.threadId) : p.to === "api" ? p.completedAt : undefined,
        batch: entry.id,
        control: p.control?.type,
        ...(p.branch ? { branch: p.branch } : {}),
        ...(p.references ? { references: p.references } : {}),
        evidence: evidenceFor(slice, run),
        effort: p.effort,
        resumable: !readOnly && !!p.connection && !staleRow && canContinue(p, pr, run),
        canRepair:
          !readOnly &&
          !!issue.issueToken &&
          !staleRow &&
          finished.has(state) &&
          !p.control &&
          !p.chairModel &&
          !p.historical,
        ...(p.replyCard === 1 &&
        !p.control &&
        !p.stop &&
        !p.chairModel &&
        !staleRow &&
        !partial &&
        state === "completed" &&
        !cards.length &&
        !failure &&
        reply?.includes("```a2ui")
          ? p.historical || room.archived || readOnly
            ? { cardSummary: true }
            : { replyCard: true, previousCard: entry !== room.entries.at(-1) }
          : {}),
        partial: partial && !!reply,
        followUp,
        stopNote: p.stop && state === "completed" ? "停止前已完成，已保留结果。" : "",
        time: completed,
        body:
          reply ||
          (state === "completed" && ["pause", "clear"].includes(p.control?.type)
            ? "已收到控制回执，请以目标栏状态为准。"
            : ""),
        error: failure,
        detail: trace.detail ?? "",
        task: p.chatModel ? "" : p.body,
        requests: cards,
        thread: p.threadId,
        canStop: !readOnly && !stopped && isBusy && !!(api || run),
        stopToken: p.retryStop?.retryToken,
        runId: run?.id,
      });
      latest.push(rows.at(-1));
    }
  }
  for (const row of room.local ?? []) {
    if (readOnly) {
      const { localCheck: _, localToken: __, ...displayRow } = row;
      rows.push(displayRow);
    } else {
      rows.push(row);
      if (row.localCheck) pending++;
      if (row.localToken) activeCount++;
    }
    time = Math.max(time, row.time);
  }
  if (room.local?.length) rows.sort((a, b) => a.time - b.time);
  const problems = rows.filter((r) => r.problem && !r.handled);
  const unresolved = problems.length;
  const previous = problems.filter((r) => !latest.includes(r)).length;
  const state = pending
    ? "waiting"
    : activeCount
      ? "running"
      : uncertain
        ? "unverified"
        : unresolved > 0
          ? "failed"
          : "idle";
  const activeEarlier = readOnly
    ? []
    : rows.filter(
        (r) =>
          r.role === "assistant" &&
          !latest.includes(r) &&
          (r.canStop || r.state === "waiting" || r.state === "stopping"),
      );
  const summary = [
    activeEarlier.length > 0 ||
    pending > 0 ||
    latest.length > 1 ||
    latest.some((r) => (r.problem && !r.handled) || r.state === "stopping")
      ? summaryOf([...activeEarlier, ...latest])
      : "",
    previous ? "此前 " + previous + " 项待处理" : "",
    checking ? "连接待核实" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    rows,
    time,
    state,
    activeCount,
    pending,
    uncertain,
    owners,
    unresolved,
    summary,
    checking,
  };
}
