import { DesktopStore, safeIssue, need, digest } from "./store.mjs";
import { catalog, peers, quotas, preferred, authLink } from "./catalog.mjs";
import { titleOf, threads, viewOf, packets, portrait, sameThread } from "./timeline.mjs";
import { primaryBotId } from "../../../apps/web/src/divano/profiles.ts";
import { chatChoice } from "../../../apps/web/src/divano/direct.ts";
import { presets } from "../../../apps/web/src/divano/presets.ts";
import { examples } from "../../../apps/web/src/divano/playbooks.ts";
import { ArchiveQueue } from "./archive.mjs";
import { finishCheck } from "./checks.mjs";
import { handle } from "./actions.mjs";

export class Workspace {
  selected = "";
  closed = false;
  loaded = false;
  profiles = [];
  archive = { enabled: false };
  projects = new Map();
  projected = new Map();
  active = new Set();
  reads = new Map();
  handled = new Set();
  watched = new Map();
  auth = new Map();
  timeouts = new Map();
  readsInProgress = new Map();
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
      if (!this.closed) lost();
    };
    this.queue = new ArchiveQueue(this);
  }
  async open() {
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
    const list = [
      ...new Set(
        this.rooms()
          .filter((r) => r.environmentId === env)
          .flatMap(threads),
      ),
    ];
    for (let i = 0; i < list.length; i += 5)
      await Promise.all(list.slice(i, i + 5).map((id) => this.fetchThread(id).catch(() => null)));
    need(!this.closed);
    this.loaded = true;
    this.tick = setInterval(() => this.maintain(), 30000);
    this.tick.unref();
    this.publish();
    this.later("boot", 100, () => this.refreshModels());
    return this;
  }
  restoreInterrupted() {
    for (const r of this.rooms()) {
      let changed = false;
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
  view(room) {
    return viewOf(room, this.projected, this);
  }
  select(id) {
    need(!id || this.store.room(id), "找不到这段对话。");
    this.selected = id || "";
    this.store.set("selected", this.selected);
    this.lastCount = 80;
    this.batch = null;
    this.lastSent = "";
    this.publish();
  }
  async refreshRoom(room) {
    for (const id of threads(room)) await this.fetchThread(id, true);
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
      return await run;
    } finally {
      this.readsInProgress.delete(id);
    }
  }
  async loadThread(threadId) {
    const projection = await this.rpc.request("orchestration.getThreadProjection", { threadId });
    need(!this.closed && projection.thread?.id === threadId);
    this.projected.set(threadId, projection);
    for (const r of this.rooms()) {
      let changed = false;
      for (const p of packets(r)) {
        if (p.threadId !== threadId || p.to === "api" || !sameThread(r, p, projection)) continue;
        const run = projection.runs.find(
          (x) => x.userMessageId === p.messageId && x.providerInstanceId === p.to,
        );
        if (!run) continue;
        if (p.state === "unknown" || p.state === "pending") {
          p.state = "sent";
          changed = true;
        }
        if (
          !r.containsAttachment &&
          projection.messages.some((m) => m.runId === run.id && m.attachments?.length)
        ) {
          r.containsAttachment = true;
          changed = true;
        }
      }
      if (changed) this.store.save(r);
    }
    return projection;
  }
  dirty(id) {
    this.later("thread:" + id, 125, async () => {
      try {
        await this.fetchThread(id, true);
      } catch {
        this.projected.delete(id);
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
      if (!this.watched.has(id)) {
        const sub = this.rpc.subscribe(
          "orchestration.subscribeThread",
          { threadId: id },
          (event) => {
            if (event.kind !== "snapshot" || !this.projected.has(id)) this.dirty(id);
          },
          () => {
            this.watched.delete(id);
            this.dirty(id);
          },
        );
        this.watched.set(id, sub);
      }
  }
  publish() {
    if (!this.loaded || this.closed) return;
    const rooms = this.rooms();
    const owners = [],
      watch = new Set();
    let current;
    const summaries = rooms
      .map((r) => {
        const v = this.view(r),
          id = r.id;
        if (id === this.selected) current = { room: r, view: v };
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
          draft: !!this.draft(r) || r.legacyDraft === true,
          project: r.projectName,
          group: !r.direct,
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
    const busyIndex = rows.findIndex((r) => r.localCheck || r.requests?.length || r.canStop);
    if (busyIndex !== -1) start = Math.min(start, busyIndex);
    const currentPerson = room?.direct ? room.agents[0] : undefined;
    const draft = this.draft(room);
    const route =
      draft?.route ??
      (currentPerson
        ? chatChoice(currentPerson, room)
        : (room?.chair ?? this.store.get("lastChoice")));
    const data = {
      id: this.selected,
      primary: primaryBotId,
      ready: true,
      rooms: summaries,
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
      route: route ?? preferred(all, "codex", this.store.get("divano:setting:codex")) ?? all[0],
      project: room?.projectId ?? draft?.project ?? this.scratch,
      title: room ? titleOf(room) : "",
      group: !!room && !room.direct,
      person: currentPerson,
      roster: room?.agents ?? [],
      assistant: currentPerson?.id ?? draft?.assistant ?? primaryBotId,
      archived: !!room?.archived,
      readonly:
        !!room &&
        (room.historyOnly || room.imported || room.environmentId !== this.store.environment),
      book: room?.playbook,
      checked: room?.checked,
      archiveFile: room?.archiveFile,
      earlier: start,
      rows: rows.slice(start),
      activity: view?.state ?? "idle",
      candidates: this.queue.candidates(),
      oldDrafts: this.store
        .list("oldDraft:")
        .filter((d) => !d.reviewed)
        .map((d) => ({
          id: d.id,
          title: summaries.find((r) => r.id === d.room)?.title ?? "旧版草稿",
          attachment: d.attachment,
        })),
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
      this.emit("issue", { nonce: a.nonce ?? "", op: a.op, text: safeIssue(error) });
      this.publish();
    }
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.tick);
    for (const t of this.timeouts.values()) clearTimeout(t);
    for (const off of [...this.extra, ...this.watched.values(), ...this.auth.values()]) off();
    this.store?.close();
    await this.rpc.close();
  }
}
