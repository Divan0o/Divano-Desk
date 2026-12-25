import { contactKey, directory, rememberVisit, resolveDraftProject } from "./contacts.mjs";
import { DesktopStore, safeIssue, need, digest, uuid } from "./store.mjs";
import { catalog, peers, quotas, preferred, authLink } from "./catalog.mjs";
import {
  titleOf,
  threads,
  viewOf,
  packets,
  portrait,
  sameThread,
  controlStatus,
  runFor,
  indexProjection,
  acknowledgedUnverified,
  finished,
} from "./timeline.mjs";
import { primaryBotId } from "../../../packages/client-runtime/src/divano/profiles.ts";
import { chatChoice } from "../../../packages/client-runtime/src/divano/direct.ts";
import { presets } from "../../../packages/client-runtime/src/divano/presets.ts";
import { examples } from "../../../packages/client-runtime/src/divano/playbooks.ts";
import { contextBadges, memberRouteSnapshots } from "./context.mjs";
import { ArchiveQueue } from "./archive.mjs";
import { finishCheck } from "./checks.mjs";
import { goalActors, goalsFor, rememberGoalAccount } from "./goals.mjs";
import { handle } from "./actions.mjs";
import { isUUID, normalizeRoute } from "./proposal.mjs";

function controlChecks(c, threadId) {
  // Normal reads should never rescan the whole history looking for a receipt.
  const id = c.controlRooms.get(threadId);
  const room = id && c.store.room(id);
  if (!room || room.environmentId !== c.store.environment || room.imported || room.historyOnly)
    return [];
  const checks = [];
  function include(control, type) {
    if (!control?.commandId || control.confirmed || control.checking || checks.length >= 16) return;
    checks.push({ commandId: control.commandId, type });
  }
  const projected = c.projected.get(threadId);
  for (const p of packets(room)) {
    if (p.threadId !== threadId || finished.has(p.receipt?.status)) continue;
    include(p.stop ?? p.retryStop, "run.interrupt");
    for (const [request, answer] of Object.entries(p.answers ?? {}).reverse()) {
      if (
        projected &&
        !projected.runtimeRequests.some((r) => r.id === request && r.status === "pending")
      )
        continue;
      include(answer, "runtime-request.respond");
    }
  }
  return checks;
}

function reconcileControls(c, p, run, checks, projection) {
  let changed = false;
  function retry(control, type) {
    if (
      !control?.commandId ||
      control.runId !== run.id ||
      control.confirmed ||
      c.submitting.has(control.commandId)
    )
      return;
    const matches = (r) => r.commandId === control.commandId && r.type === type;
    const status = control.checking
      ? "missing"
      : checks.some(matches)
        ? controlStatus(projection, control.commandId, type)
        : "unknown";
    if (status === "missing" && control.retryToken) return;
    if (control.retryToken) {
      delete control.retryToken;
      changed = true;
    }
    if (status === "accepted") {
      control.confirmed = true;
      changed = true;
    }
    if (status !== "missing" && status !== "rejected") return;
    // Preserve the idempotency key if delivery could race the read. Rejected
    // commands have a terminal receipt, so a new decision needs its own ID.
    changed = true;
    return {
      runId: run.id,
      retryToken: uuid(),
      ...(status === "missing" && !control.checking ? { commandId: control.commandId } : {}),
    };
  }
  const stop = retry(p.stop ?? p.retryStop, "run.interrupt");
  if (stop) {
    p.retryStop = stop;
    delete p.stop;
  } else if (p.retryStop && !p.retryStop.retryToken) {
    p.stop = p.retryStop;
    delete p.retryStop;
  }
  for (const [id, answer] of Object.entries(p.answers ?? {})) {
    const restored = retry(answer, "runtime-request.respond");
    if (restored) p.answers[id] = restored;
  }
  return changed;
}

export class Workspace {
  selected = "";
  editing = null;
  unsavedDrafts = new Set();
  closed = false;
  loaded = false;
  waitingForHello = false;
  profiles = [];
  archive = { enabled: false };
  archivePreview = false;
  projects = new Map();
  projected = new Map();
  active = new Set();
  reads = new Map();
  handled = new Set();
  submitting = new Set();
  controlRooms = new Map();
  watched = new Map();
  auth = new Map();
  timeouts = new Map();
  readsInProgress = new Map();
  stale = new Set();
  verifiedAt = new Map();
  hydrating = new Set();
  reading = new Set();
  online = true;
  checking = new Map();
  droppedSubscriptions = new Set();
  extra = new Set();
  constructor({ home, rpc, emit, summary, lost, read }) {
    this.home = home;
    this.rpc = rpc;
    this.summary = summary;
    this.read = read;
    this.emit = (event, data) => {
      if (!this.closed) emit(event, data);
    };
    this.fail = () => {
      this.editing = null;
      if (!this.closed) lost();
    };
    this.queue = new ArchiveQueue(this);
  }
  async open({ waitForHello = false } = {}) {
    this.waitingForHello = waitForHello === true;
    this.cfg = await this.rpc.request("server.getConfig");
    const env = this.cfg.environment.environmentId;
    need(env, "无法确认本机环境。");
    this.scratch = (await this.rpc.request("projects.ensureScratch")).projectId;
    need(!this.closed);
    this.store = new DesktopStore(this.home, env, this.read);
    this.restoreInterrupted();
    this.selected = this.store.get("selected", "");
    if (!this.store.room(this.selected)) this.selected = "";
    await new Promise((ok, reject) => {
      const timer = setTimeout(() => reject(new Error("项目列表未就绪。")), 18000);
      const sub = this.rpc.subscribe(
        "orchestration.subscribeShell",
        {},
        (event) => {
          if (this.closed) return;
          if (event.kind === "snapshot") {
            // Repository metadata enrichment carries a partial set, never replace the catalog with it.
            if (event.resolvedRepositoryIdentityRoots !== undefined) return;
            this.projects.clear();
            for (const p of event.snapshot.projects) this.project(p);
            clearTimeout(timer);
            ok();
          } else if (event.kind === "project.updated") this.project(event.project);
          else if (event.kind === "project.removed") this.projects.delete(event.projectId);
          else if (event.kind === "snapshot-required") {
            this.fail();
            return;
          } else if (event.kind.startsWith("thread.")) {
            const id = event.thread?.id ?? event.threadId;
            if (
              id &&
              (this.projected.has(id) ||
                this.watched.has(id) ||
                this.rooms().some((r) => threads(r).includes(id)))
            )
              this.dirty(id);
            return;
          }
          if (this.loaded) this.publish();
        },
        () => {
          clearTimeout(timer);
          reject(new Error("无法读取项目列表。"));
          this.fail();
        },
      );
      this.extra.add(sub);
    });
    need(!this.closed);
    this.extra.add(
      this.rpc.subscribe(
        "subscribeServerConfig",
        { omitKeybindings: true, workspaceSnapshotsOnDemand: true },
        () => this.later("settings", 230, () => this.refreshConfig()),
        this.fail,
      ),
    );
    const rooms = this.rooms().filter((r) => r.environmentId === env);
    // First paint never waits on a long archive. Prioritize the last task and unfinished receipts.
    const list = [
      ...new Set([
        ...rooms
          .filter((r) => r.id === this.selected)
          .flatMap(threads)
          .reverse(),
        ...rooms
          .filter((r) => !r.archived && !r.historyOnly && !r.imported)
          .flatMap((r) =>
            packets(r)
              .filter(
                (p) =>
                  p.to !== "api" &&
                  (p.state !== "sent" || p.receipt?.status === "active" || p.control),
              )
              .map((p) => p.threadId),
          ),
        ...rooms.flatMap(threads),
      ]),
    ];
    this.hydrating = new Set(list);
    const read = async (id) => {
      try {
        await this.fetchThread(id);
      } catch {
        /* stale markers are rendered instead */
      } finally {
        this.hydrating.delete(id);
      }
    };
    await Promise.all(list.splice(0, 5).map(read));
    need(!this.closed);
    this.loaded = true;
    this.recover(this.pendingThreads(), true);
    if (list.length)
      this.later("history", 0, async () => {
        while (list.length && !this.closed) {
          const group = list.splice(0, 5);
          await Promise.all(group.map(read));
          if (this.closed) return;
          const pending = new Set(this.pendingThreads());
          this.recover(
            group.filter((id) => pending.has(id)),
            true,
          );
          this.publish();
        }
      });
    this.tick = setInterval(() => this.maintain(), 30000);
    this.tick.unref();
    this.publish();
    this.later("boot", 100, () => this.refreshModels());
    return this;
  }
  restoreInterrupted() {
    this.controlRooms.clear();
    for (const r of this.rooms()) {
      let changed = false;
      for (const p of packets(r)) {
        if (
          !r.imported &&
          !r.historyOnly &&
          (p.stop || p.retryStop || p.answers) &&
          !finished.has(p.receipt?.status)
        )
          this.controlRooms.set(p.threadId, r.id);
        if (p.state === "pending" && !r.imported && !r.historyOnly) {
          p.state = "unknown";
          changed = true;
        }
      }
      for (const row of r.local ?? [])
        if (row.localToken) {
          row.state = "failed";
          row.body = "上次检查已中断，需要时请重新检查。";
          delete row.localToken;
          changed = true;
        }
      if (changed) this.store.save(r);
    }
  }
  maintain() {
    if (this.closed) return;
    for (const [token, it] of this.reads)
      if (Date.now() >= it.until) finishCheck(this, { token, target: it.target, ok: false });
    if (this.batch?.expires < Date.now()) this.batch = null;
    if (!this.lastArchive || Date.now() - this.lastArchive >= 15 * 60_000) {
      this.lastArchive = Date.now();
      this.later("archive", 500, () => this.queue.scan());
    }
    if (!this.lastQuota || Date.now() - this.lastQuota >= 5 * 60_000) {
      this.lastQuota = Date.now();
      for (const [i, id] of peers.entries())
        if (this.cfg.settings.providerInstances[id]?.quotaAccess)
          this.later("quota:" + id, 1800 * (i + 1), () => this.refreshModels(id, true));
    }
    this.publish();
  }
  later(key, ms, fn) {
    if (this.closed || this.timeouts.has(key)) return;
    const timer = setTimeout(() => {
      this.timeouts.delete(key);
      if (!this.closed)
        Promise.resolve()
          .then(fn)
          .catch(() => {});
    }, ms);
    timer.unref();
    this.timeouts.set(key, timer);
  }
  async refreshConfig() {
    const cfg = await this.rpc.request("server.getConfig");
    if (this.closed) return;
    if (this.store.environment !== cfg.environment.environmentId) {
      this.fail();
      return;
    }
    this.cfg = cfg;
    this.publish();
  }
  async refreshModels(instanceId, limitsOnly = false) {
    if (instanceId) need(peers.includes(instanceId));
    await this.rpc.request("server.refreshProviders", {
      ...(instanceId ? { instanceId } : {}),
      fresh: true,
      ...(limitsOnly ? { limitsOnly: true } : {}),
    });
    await this.refreshConfig();
  }
  async authenticate(id) {
    need(peers.includes(id));
    this.auth.get(id)?.();
    let opened = false;
    const flow = await this.rpc.request("provider.auth.start", { instanceId: id });
    if (this.closed) return;
    const update = (s) => {
      if (this.closed || (s.flowId && s.flowId !== flow.flowId)) return;
      const url = authLink(s.authorizationUrl);
      if (!opened && url) {
        opened = true;
        this.emit("login", { id, url });
      }
      if (["succeeded", "failed", "cancelled"].includes(s.phase)) {
        this.auth.get(id)?.();
        this.auth.delete(id);
        this.emit("notice", {
          text: s.phase === "succeeded" ? "登录完成，正在更新模型。" : "登录未完成，可重新连接。",
        });
        this.later("login:" + id, 250, () => this.refreshModels(id));
      }
    };
    this.auth.set(
      id,
      this.rpc.subscribe("provider.auth.subscribe", { instanceId: id }, update, () => {}),
    );
    update(flow);
    this.emit("notice", { text: "请在服务商的登录窗口完成验证。" });
  }
  project(p) {
    if (p.archivedAt || !p.workspaceRoot) {
      this.projects.delete(p.id);
      return;
    }
    this.projects.set(p.id, {
      id: p.id,
      name: p.id === this.scratch ? "临时工作区" : p.title,
      workspaceRoot: p.workspaceRoot,
      scratch: p.id === this.scratch,
    });
  }
  checkProject(room) {
    const p = this.projects.get(room.projectId);
    need(
      p &&
        p.workspaceRoot === room.workspace &&
        p.scratch === room.scratch &&
        room.environmentId === this.store.environment,
      "项目位置或连接已变化，请先核对原项目。",
    );
  }
  rooms() {
    return this.store.list("room:");
  }
  assistants() {
    return this.store.get("assistants", []);
  }
  draft(r) {
    return this.store.get("draft:" + (r?.id ?? ""));
  }
  route(r) {
    return this.store.get("route:" + (r?.id ?? ""));
  }
  view(room) {
    const v = viewOf(room, this.projected, this);
    const goals = goalsFor(this, room);
    return { ...v, goals, openGoals: goals.filter((g) => g.status !== "complete").length };
  }
  select(id, change) {
    need(typeof id === "string", "找不到这段对话。");
    need(!this.unsavedDrafts.has(this.selected), "当前草稿尚未保存，请先重试保存后再切换对话。");
    const result = this.store.transact(() => {
      const value = change?.();
      const room = id && this.store.room(id);
      need(!id || room, "找不到这段对话。");
      if (room) rememberVisit(this, room);
      this.store.set("selected", id);
      return value;
    });
    this.showSelected(id);
    return result;
  }
  showSelected(id) {
    this.selected = id || "";
    this.editing = null;
    this.lastCount = 80;
    this.batch = null;
    this.lastSent = "";
    this.publish();
  }
  async refreshRoom(room, strict = true) {
    const ids = threads(room);
    const reads = await Promise.allSettled(ids.map((id) => this.fetchThread(id, true)));
    if (!strict) return;
    const rows = this.view(this.store.room(room.id) ?? room).rows;
    const problem = reads.find(
      (r, i) => r.status === "rejected" && rows.some((row) => row.thread === ids[i] && row.stale),
    );
    if (problem) throw problem.reason;
  }
  async reconcile(id) {
    const room = this.store.room(id);
    need(id && id === this.selected && room && !room.historyOnly && !room.imported);
    if (this.reading.has(id)) return;
    this.reading.add(id);
    for (const thread of threads(room)) this.droppedSubscriptions.delete(thread);
    this.publish();
    try {
      await this.refreshRoom(room, false);
      if (this.closed || this.selected !== id) return;
      const v = this.view(this.store.room(id));
      this.emit("notice", {
        text: v.uncertain
          ? "仍有结果待核实。未重发任何任务。"
          : threads(room).length
            ? "已核对原任务。"
            : "已核对本机记录。",
      });
    } finally {
      this.reading.delete(id);
      this.publish();
    }
  }
  async fetchThread(id, fresh = false) {
    const current = this.readsInProgress.get(id);
    if (current) {
      if (!fresh) return current;
      await current.catch(() => {});
      return this.fetchThread(id);
    }
    const run = this.loadThread(id);
    this.readsInProgress.set(id, run);
    try {
      const pr = await run;
      this.stale.delete(id);
      this.verifiedAt.set(id, Date.now());
      return pr;
    } catch (error) {
      this.stale.add(id);
      throw error;
    } finally {
      this.readsInProgress.delete(id);
    }
  }
  async loadThread(threadId) {
    const checks = controlChecks(this, threadId);
    const projection = await this.rpc.request("orchestration.getThreadProjection", {
      threadId,
      ...(checks.length ? { controlChecks: checks } : {}),
    });
    need(!this.closed && projection.thread?.id === threadId);
    const earlier = this.projected.get(threadId);
    const index = indexProjection(projection);
    const previousIndex = indexProjection(earlier);
    const timestamp = (x) => Date.parse(x?.updatedAt?.toJSON?.() ?? x?.updatedAt ?? "");
    need(!(timestamp(projection) < timestamp(earlier)), "收到较早的回执，已保留最新结果。");
    const changes = [];
    for (const r of this.rooms()) {
      let changed = false;
      for (const p of packets(r)) {
        if (p.threadId !== threadId || p.to === "api") continue;
        if (r.environmentId !== this.store.environment || r.imported || r.historyOnly) continue;
        need(sameThread(r, p, projection), "原任务的连接或项目已变化，已保留上次结果。");
        const run = runFor(p, projection, index);
        if (!run) {
          need(
            !p.receipt && !runFor(p, earlier, previousIndex) && !index.runs.has(p.messageId),
            "原任务暂不可查，已保留上次结果。",
          );
          continue;
        }
        const previous = runFor(p, earlier, previousIndex);
        if (finished.has(previous?.status))
          need(
            run.status === previous.status || run.status === "rolled_back",
            "回执倒退，已保留上次结果。",
          );
        const status = finished.has(run.status) ? run.status : "active";
        if (p.control && rememberGoalAccount(this, p)) changed = true;
        if (
          status === "active" &&
          (p.stop || p.retryStop || p.answers) &&
          reconcileControls(this, p, run, checks, projection)
        )
          changed = true;
        if (p.receipt && finished.has(p.receipt.status)) {
          need(
            status === p.receipt.status || status === "rolled_back",
            "回执状态发生冲突，请核实原任务。",
          );
        }
        // Migrated sends lack command IDs. If a real run appears after a
        // dismissal, keep its receipt even across a subsequent offline start.
        if (
          (p.commandId || p.state !== "sent" || p.receipt || p.resolution) &&
          (!p.receipt || p.receipt.status !== status)
        ) {
          if (acknowledgedUnverified(p)) delete p.resolution;
          p.receipt = { id: run.id, status };
          changed = true;
        }
        if (p.state === "unknown" || p.state === "pending") {
          p.state = "sent";
          changed = true;
        }
        if (
          !r.containsAttachment &&
          index.messages.get(run.id)?.some((m) => m.attachments?.length)
        ) {
          r.containsAttachment = true;
          changed = true;
        }
      }
      if (changed) changes.push(r);
    }
    if (changes.length)
      this.store.transact(() => {
        for (const r of changes) this.store.save(r);
      });
    this.projected.set(threadId, projection);
    if (!projection.runs.some((r) => !finished.has(r.status))) this.controlRooms.delete(threadId);
    return projection;
  }
  pendingThreads() {
    return [
      ...new Set(
        this.rooms()
          .filter(
            (r) =>
              !r.archived &&
              !r.imported &&
              !r.historyOnly &&
              r.environmentId === this.store.environment,
          )
          .flatMap((r) => {
            const v = this.view(r);
            const open = v.goals.filter(
              (g) => g.status !== "complete" && !this.hydrating.has(g.id),
            );
            const rows = v.rows
              .filter(
                (row) =>
                  row.thread &&
                  row.member !== "api" &&
                  !this.hydrating.has(row.thread) &&
                  !row.handled &&
                  (!finished.has(row.state) || row.stale),
              )
              .map((row) => row.thread);
            return [...rows, ...open.map((g) => g.id)];
          }),
      ),
    ];
  }
  recover(ids = this.pendingThreads(), readAlready = false) {
    if (this.closed || !this.online) return;
    for (const id of ids) {
      if (this.checking.has(id)) continue;
      const start = Date.now();
      const cycle = Symbol();
      this.checking.set(id, cycle);
      const steps = [0, 2000, 8000, 30000];
      const next = (index) => {
        if (this.closed || index >= steps.length) {
          this.checking.delete(id);
          return;
        }
        this.later(
          "check-thread:" + id,
          Math.max(0, start + steps[index] - Date.now()),
          async () => {
            if (this.checking.get(id) !== cycle) return;
            if (this.closed || !this.online) {
              this.checking.delete(id);
              return;
            }
            try {
              await this.fetchThread(id);
            } catch {
              /* retain the last known projection */
            }
            if (this.closed || !this.online || this.checking.get(id) !== cycle) return;
            if (this.pendingThreads().includes(id)) {
              if (index < steps.length - 1) this.droppedSubscriptions.delete(id);
              else if (this.droppedSubscriptions.has(id)) this.stale.add(id);
              next(index + 1);
            } else {
              this.droppedSubscriptions.delete(id);
              this.checking.delete(id);
            }
            this.publish();
          },
        );
      };
      next(readAlready ? 1 : 0);
    }
  }
  dirty(id) {
    this.later("thread:" + id, 125, async () => {
      try {
        await this.fetchThread(id, true);
      } catch {
        this.recover([id], true);
      }
      this.publish();
    });
  }
  watch(ids) {
    for (const [id, unsubscribe] of this.watched)
      if (!ids.has(id)) {
        unsubscribe();
        this.watched.delete(id);
      }
    for (const id of ids)
      if (!this.watched.has(id) && !this.droppedSubscriptions.has(id)) {
        const sub = this.rpc.subscribe(
          "orchestration.subscribeThread",
          { threadId: id },
          (event) => {
            if (event.kind !== "snapshot" || !this.projected.has(id)) this.dirty(id);
          },
          () => {
            if (this.closed || this.watched.get(id) !== sub) return;
            this.watched.delete(id);
            this.droppedSubscriptions.add(id);
            this.stale.add(id);
            // A broken stream must not create a publish -> subscribe -> failure loop.
            this.recover([id]);
            this.publish();
          },
        );
        this.watched.set(id, sub);
      }
  }
  publish() {
    if (!this.loaded || this.waitingForHello || this.closed) return;
    const rooms = this.rooms();
    const owners = [],
      watch = new Set();
    let current;
    const views = new Map();
    const summaries = rooms
      .map((r) => {
        const v = this.view(r),
          id = r.id;
        views.set(id, v);
        if (id === this.selected) current = { room: r, view: v };
        if (
          !r.archived &&
          !r.historyOnly &&
          !r.imported &&
          r.environmentId === this.store.environment
        )
          for (const goal of v.goals) if (goal.status !== "complete") watch.add(goal.id);
        for (const o of v.owners) {
          owners.push(o);
          if (o.product !== "api" && this.projected.has(o.thread)) watch.add(o.thread);
        }
        const person = r.direct ? r.agents[0] : null;
        return {
          id,
          title: titleOf(r),
          time: v.time,
          archived: r.archived,
          pinned: !!r.pinned,
          private: !!r.private,
          excluded: !!r.excluded,
          state: v.state,
          pending: v.pending,
          active: v.activeCount,
          openGoals: v.openGoals,
          unresolved: v.unresolved,
          uncertain: v.uncertain,
          summary: v.summary,
          draft: !!this.draft(r) || r.legacyDraft === true,
          project: r.projectName,
          group: !r.direct,
          contact: contactKey(this, r),
          provisional: !!r.provisional,
          assistant: person?.id ?? "",
          ...(person ? portrait(person) : {}),
        };
      })
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.time - a.time);
    this.watch(watch);
    const all = catalog(this.cfg, this.profiles);
    const room = current?.room;
    const view = current?.view;
    const rows = view?.rows ?? [];
    const limit = this.lastCount ?? 80;
    let start = Math.max(0, rows.length - limit);
    const busyIndex = rows.findIndex(
      (r) =>
        r.localCheck ||
        r.requests?.length ||
        r.canStop ||
        (r.problem && !r.handled) ||
        r.state === "stopping",
    );
    if (busyIndex !== -1) start = Math.min(start, busyIndex);
    const currentPerson = room?.direct ? room.agents[0] : undefined;
    const draft = this.draft(room);
    // lastChoice in older versions could belong to any custom assistant.
    // Only use a verified primary conversation or a primary-only preference.
    const primaryKey = "person:" + primaryBotId;
    const lastID = this.store.get("contact:" + primaryKey)?.last;
    const lastPrimary =
      lastID && rooms.find((r) => r.id === lastID && contactKey(this, r) === primaryKey);
    const primaryRoute = [
      lastPrimary &&
        (normalizeRoute(this.route(lastPrimary)) ?? chatChoice(lastPrimary.agents[0], lastPrimary)),
      normalizeRoute(this.store.get("primaryChoice")),
      preferred(all, "codex", this.store.get("divano:setting:codex")),
      preferred(all, "antigravity", this.store.get("divano:setting:antigravity")),
      preferred(all, "codex"),
      preferred(all, "antigravity"),
    ].find(
      (p) =>
        p &&
        all.some(
          (m) =>
            m.member === p.member &&
            m.model === p.model &&
            (!p.effort || m.levels.some((l) => l.id === p.effort)),
        ),
    );
    const savedRoute = normalizeRoute(this.route(room));
    const draftRoute = normalizeRoute(draft?.route);
    const route =
      normalizeRoute(draft?.pendingRoute) ??
      savedRoute ??
      draftRoute ??
      (currentPerson ? chatChoice(currentPerson, room) : (room?.chair ?? primaryRoute));
    const validDraftAssistant =
      draft?.assistant &&
      (draft.assistant === primaryBotId || this.assistants().some((p) => p.id === draft.assistant))
        ? draft.assistant
        : undefined;
    const memberRoutes = memberRouteSnapshots(this, room);
    const data = {
      id: this.selected,
      primary: primaryBotId,
      primaryRoute,
      ready: true,
      rooms: summaries,
      contacts: directory(this, rooms),
      blankDraft: !!this.draft(),
      blankAssistant: this.draft()?.assistant ?? primaryBotId,
      unbound: this.store.get("unbound", []),
      provisional: !!room?.provisional,
      groupMembers: room?.groupMembers ?? [],
      models: all,
      presets: presets
        .filter(([, base]) => base)
        .map(([name, base, protocol, thinking]) => ({ id: name, name, base, protocol, thinking })),
      owners,
      projects: [...this.projects.values()],
      scratch: this.scratch,
      people: this.assistants().map((p) => ({ ...p, ...portrait(p) })),
      teams: this.store.list("team:"),
      examples,
      quotas: quotas(this.cfg, this.summary),
      grants: this.store.list("grant:"),
      draft: draft?.text ?? "",
      draftRevision: draft?.draftRevision ?? "",
      route: route ?? preferred(all, "codex", this.store.get("divano:setting:codex")) ?? all[0],
      project: resolveDraftProject(this, room, draft),
      title: room ? titleOf(room) : "",
      group: !!room && !room.direct,
      person: currentPerson,
      roster: room?.agents ?? [],
      reading: this.reading.has(this.selected),
      goalActors: goalActors(room, memberRoutes),
      assistant: currentPerson?.id ?? validDraftAssistant ?? primaryBotId,
      archived: !!room?.archived,
      readonly:
        !!room &&
        (room.historyOnly || room.imported || room.environmentId !== this.store.environment),
      book: room?.playbook,
      bookVersion: room?.playbook ? digest(JSON.stringify(room.playbook)) : undefined,
      replyToCard: draft?.replyToCard,
      checked: room?.checked,
      archiveFile: room?.archiveFile,
      earlier: start,
      rows: rows.slice(start),
      memberRoutes,
      contexts: contextBadges(this, room),
      activity: view?.state ?? "idle",
      goals: view?.goals ?? [],
      summary: view?.summary ?? "",
      candidates: this.archivePreview ? this.queue.candidates(undefined, rooms, views) : [],
      oldDrafts: this.store
        .list("oldDraft:")
        .filter((d) => !d.reviewed)
        .map((d) => {
          const linked = summaries.find((r) => r.id === d.room);
          return {
            id: d.id,
            title: linked ? (linked.private ? "私密话题" : linked.title) : "旧版草稿",
            attachment: d.attachment,
          };
        }),
      migration: this.store.get("migration"),
    };
    const hash = digest(JSON.stringify(data));
    if (this.lastSent === hash) return;
    this.lastSent = hash;
    this.emit("state", data);
  }
  async receive(a) {
    if (this.closed) return;
    try {
      await handle(this, a);
    } catch (error) {
      const issue = {
        nonce: typeof a?.nonce === "string" ? a.nonce : "",
        op: a?.op,
        ...(isUUID(a?.requestId) ? { requestId: a.requestId } : {}),
        text: safeIssue(error),
      };
      if (["memory", "saveMemory", "dropMemory"].includes(a?.op) && typeof a.owner === "string") {
        issue.owner = a.owner;
      }
      if (typeof a?.id === "string") issue.id = a.id;
      else if (a?.op === "draft" && (a?.id === undefined || a?.id === null)) issue.id = "";
      if (a?.op === "draft" && isUUID(a?.draftRevision)) issue.draftRevision = a.draftRevision;
      this.emit("issue", issue);
      this.publish();
    }
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    this.editing = null;
    clearInterval(this.tick);
    for (const t of this.timeouts.values()) clearTimeout(t);
    for (const off of [...this.extra, ...this.watched.values(), ...this.auth.values()]) off();
    this.store?.close();
    await this.rpc.close();
  }
}
