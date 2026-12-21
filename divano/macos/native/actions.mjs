import * as NodePath from "node:path";
import * as NodeFS from "node:fs";
import { resolveIssue } from "./timeline.mjs";
import { rebindGoal } from "./goals.mjs";
import { need, uuid, digest } from "./store.mjs";
import { begin, confirm, dispatch, recordAPI, actOnRequest } from "./rounds.mjs";
import { bindNotes, memoryBindings } from "./context.mjs";
import { inspectContext } from "./proposal.mjs";
import { finishCheck, acceptCheck } from "./checks.mjs";
import { peers, selection, resolvedModel } from "./catalog.mjs";
import { primaryBotId, lockedProfiles } from "../../../apps/web/src/divano/profiles.ts";
import {
  templateCopy,
  validChecks,
  exportPlaybook,
  importPlaybook,
} from "../../../apps/web/src/divano/playbooks.ts";
import { importRoom, exportRoom } from "../../../apps/web/src/divano/transfer.ts";
import {
  memoryKey,
  readMemory,
  writeMemory,
  memoryRoute,
} from "../../../apps/web/src/divano/memory.ts";

function visibleModel(route) {
  if (!route) return "";
  try {
    const parsed = JSON.parse(route);
    if (
      Array.isArray(parsed) &&
      parsed.length >= 2 &&
      parsed.slice(0, 2).every((v) => typeof v === "string")
    )
      return parsed.slice(0, 2).join(" · ");
  } catch {
    /* Retain an old unrecognized route without automatically binding it. */
  }
  return "";
}
function memory(c, a) {
  const owner = a.owner;
  need(
    peers.includes(owner) || owner === primaryBotId || c.assistants().some((p) => p.id === owner),
    "请先选择助手。",
  );
  const key = memoryKey(c.store.environment, owner);
  let shelf = readMemory(c.store, key);
  if (a.op === "saveMemory" || a.op === "dropMemory") {
    need(a.version === digest(shelf.snapshot ?? ""), "记忆已更新，请重新查看。");
    const found = shelf.notes.find((n) => n.id === a.note);
    const notes = shelf.notes.filter((n) => n.id !== a.note);
    let profile;
    if (a.op === "saveMemory") {
      if (a.note) need(found);
      let route = null;
      if (a.remember) {
        const selected = selection(c.cfg, c.profiles, resolvedModel(a.route));
        profile = selected.profile;
        route = memoryRoute(a.route.member, a.route.model, profile);
      }
      notes.push({ id: a.note || uuid(), time: Date.now(), text: a.text, route });
    } else need(found);
    c.store.transact(() => {
      writeMemory(c.store, shelf, notes);
      const save = a.op === "saveMemory";
      bindNotes(
        c,
        key,
        [save ? notes.at(-1).id : a.note],
        save && a.remember ? a.route : null,
        profile,
      );
      c.store.removeItem("emptyChoice:" + key);
    });
    shelf = readMemory(c.store, key);
  }
  c.emit("memory", {
    owner,
    version: digest(shelf.snapshot ?? ""),
    notes: shelf.notes.map((n) => ({
      id: n.id,
      time: n.time,
      text: n.text,
      bound: !!n.route,
      model: visibleModel(n.route),
    })),
  });
}
function person(c, a) {
  const saved = c.assistants();
  const id = a.person.id || uuid();
  const exists = saved.some((x) => x.id === id);
  if (a.person.id) need(exists);
  const others = saved.filter((p) => p.id !== id);
  if (a.op === "savePerson") {
    need(a.person.name.trim() !== "小弦", "这个名称已被基础助手使用。");
    const p = { ...a.person, id };
    if (!p.effort) delete p.effort;
    selection(c.cfg, c.profiles, p);
    others.push(p);
  } else need(exists);
  c.store.transact(() => {
    c.store.set("assistants", lockedProfiles(saved, others));
    if (a.op === "deletePerson") {
      c.store.removeItem(memoryKey(c.store.environment, id));
      c.store.removeItem(memoryBindings(memoryKey(c.store.environment, id)));
      c.store.removeItem("emptyChoice:" + memoryKey(c.store.environment, id));
      for (const g of c.store.list("grant:"))
        if (g.owner === id) c.store.removeItem("grant:" + g.id);
    }
  });
  c.emit("saved", { op: a.op, id });
}
function flags(c, a) {
  const r = c.store.room(a.id);
  need(r);
  if (a.op === "restore") {
    need(r.archived);
    r.archived = false;
    r.restored = Date.now();
  } else if (a.op === "rename") {
    need(
      typeof a.title === "string" &&
        a.title.trim() &&
        a.title.length <= 100 &&
        !/[\r\n\0]/u.test(a.title),
      "请输入 1 至 100 字的对话名称。",
    );
    r.title = a.title.trim();
  } else if (a.op === "steps") {
    need(validChecks(r.playbook, a.checked));
    r.checked = a.checked;
  } else {
    need(["pinned", "private", "excluded", "archived"].includes(a.key));
    if (a.key === "archived") {
      const v = c.view(r);
      need(
        a.value && !v.activeCount && !v.pending && !v.unresolved && !v.uncertain && !v.openGoals,
        "请先处理等待中的操作。",
      );
    }
    r[a.key] = a.value === true;
  }
  c.store.save(r);
  if (a.op === "restore") c.select(r.id);
  else if (r.archived && r.id === c.selected) c.select("");
}
async function registerFolder(c, a) {
  need(
    typeof a.path === "string" &&
      NodePath.isAbsolute(a.path) &&
      NodeFS.statSync(a.path).isDirectory(),
  );
  const workspaceRoot = NodeFS.realpathSync(a.path);
  let project = [...c.projects.values()].find((p) => p.workspaceRoot === workspaceRoot);
  if (!project) {
    const title = NodePath.basename(workspaceRoot);
    const projectId = uuid();
    const r = await c.rpc.request("projects.mutate", {
      type: "project.create",
      title,
      projectId,
      commandId: uuid(),
      workspaceRoot,
    });
    if (r.id === projectId) c.project(r);
    project = c.projects.get(projectId);
  }
  need(project, "请核对所选的项目文件夹。");
  c.publish();
  c.emit("folder", { id: project.id });
}
async function quota(c, a) {
  const id = a.member;
  need(peers.includes(id));
  const instance = c.cfg.settings.providerInstances[id];
  need(instance && instance.driver === id);
  await c.rpc.request("server.updateSettings", {
    patch: {},
    providerInstanceMutation: {
      operation: "upsert",
      instanceId: id,
      instance: { ...instance, quotaAccess: a.enabled === true },
    },
  });
  await c.refreshConfig();
  if (a.enabled) await c.refreshModels(id, true);
}
export async function handle(c, a) {
  need(c.loaded && !c.closed);
  switch (a.op) {
    case "hello":
      c.profiles = a.profiles ?? [];
      c.archive = a.archive ?? { enabled: false };
      c.lastSent = "";
      c.later("check", 500, () => c.queue.scan());
      break;
    case "profiles":
      c.profiles = a.profiles;
      c.batch = null;
      break;
    case "select":
      c.select(a.id);
      return;
    case "earlier":
      c.lastCount = (c.lastCount ?? 80) + 80;
      break;
    case "oldDraft": {
      const d = c.store.get("oldDraft:" + a.id);
      need(d && !d.reviewed);
      if (a.reviewed !== true) {
        c.emit("oldDraft", { id: d.id, text: d.prompt });
        return;
      }
      c.store.transact(() => {
        c.store.set("oldDraft:" + d.id, { ...d, reviewed: true });
        const r = d.room ? c.store.room(d.room) : null;
        if (r && !c.store.list("oldDraft:").some((x) => x.room === d.room && !x.reviewed))
          c.store.save({ ...r, legacyDraft: false });
      });
      break;
    }
    case "draft": {
      need(typeof a.text === "string" && a.text.length <= 100000 && (!a.id || c.store.room(a.id)));
      if (a.text.trim())
        c.store.set("draft:" + a.id, {
          text: a.text,
          project: a.project,
          assistant: a.assistant,
          route: a.route,
        });
      else c.store.removeItem("draft:" + a.id);
      c.later("draft", 700, () => c.publish());
      return;
    }
    case "locateContext": {
      const room = c.store.room(a.id);
      need(room && c.selected === a.id);
      const rows = c.view(room).rows;
      const index = rows.findIndex((row) => row.id === a.anchor);
      need(index >= 0, "这条原消息已不存在。");
      c.lastCount = Math.max(c.lastCount ?? 80, rows.length - index);
      c.publish();
      c.emit("contextLocated", { id: a.id, anchor: a.anchor, nonce: a.nonce });
      return;
    }
    case "applyContext":
    case "context":
      return inspectContext(c, a);
    case "begin":
      return begin(c, a);
    case "confirm":
      return confirm(c, a);
    case "dispatch":
      return dispatch(c, a);
    case "abandon":
      if (a.nonce === c.batch?.nonce) c.batch = null;
      return;
    case "apiResult":
      return recordAPI(c, a);
    case "resolve":
      resolveIssue(c, a);
      break;
    case "rebindGoal":
      return rebindGoal(c, a);
    case "response":
    case "stop":
      return actOnRequest(c, a);
    case "checkDecision":
      return acceptCheck(c, a);
    case "checkResult":
      return finishCheck(c, a);
    case "revoke":
      c.store.removeItem("grant:" + a.grant);
      break;
    case "memory":
    case "saveMemory":
    case "dropMemory":
      return memory(c, a);
    case "savePerson":
    case "deletePerson":
      person(c, a);
      break;
    case "flag":
    case "rename":
    case "steps":
    case "restore":
      flags(c, a);
      break;
    case "folder":
      return registerFolder(c, a);
    case "team": {
      const id = a.id || uuid();
      if (a.id) need(c.store.get("team:" + id));
      const book = templateCopy(a.book);
      c.store.set("team:" + id, { id, book });
      c.emit("saved", { op: "team", id });
      break;
    }
    case "deleteTeam":
      c.store.removeItem("team:" + a.id);
      break;
    case "export": {
      const team = a.kind === "team";
      if (!team) need(c.store.room(a.id)?.entries.length, "本机检查没有可导出的任务引用。");
      const text = team
        ? exportPlaybook(c.store.get("team:" + a.id).book)
        : exportRoom(c.store.room(a.id), true);
      c.emit("export", { kind: a.kind, text });
      return;
    }
    case "import": {
      if (a.kind === "team") {
        const id = uuid();
        c.store.set("team:" + id, { id, book: importPlaybook(a.text) });
      } else {
        const { room } = importRoom(a.text, c.store.environment, c.rooms(), true);
        const r = c.store.save({ ...room, imported: true });
        await c.refreshRoom(r).catch(() => {});
        c.select(r.id);
      }
      c.emit("notice", { text: "已导入本机。" });
      break;
    }
    case "quota":
      return quota(c, a);
    case "refreshQuota":
      return c.refreshModels(a.member, true);
    case "login":
      return c.authenticate(a.member);
    case "models":
      return c.refreshModels();
    case "refresh": {
      const r = c.store.room(c.selected);
      if (r) await c.refreshRoom(r);
      await c.refreshConfig();
      c.lastSent = "";
      break;
    }
    case "archive": {
      const set = new Set(a.exclude ?? []);
      c.store.transact(() => {
        for (const room of c.rooms())
          if (set.has(room.id)) c.store.save({ ...room, excluded: true });
      });
      c.archive = a.archive;
      c.publish();
      return c.queue.scan();
    }
    case "archiveAck":
      return c.queue.receipt(a);
    case "scan":
      return c.queue.scan();
    case "reconcile":
      return c.reconcile(a.id);
    case "network":
      c.online = a.online === true;
      if (c.online) c.recover();
      else {
        for (const id of c.checking.keys()) {
          const key = "check-thread:" + id;
          clearTimeout(c.timeouts.get(key));
          c.timeouts.delete(key);
        }
        c.checking.clear();
      }
      return;
    case "wake":
      c.recover();
      c.maintain();
      c.later("resume", 200, () => c.queue.scan());
      return c.refreshConfig();
    default:
      throw new Error("无法识别这项操作。");
  }
  c.publish();
}
