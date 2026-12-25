// A contact points at independent local rooms. It never owns a provider thread,
// model history, draft, project, memory, grant or send queue.
import {
  copyAssistants,
  primaryBotId,
} from "../../../packages/client-runtime/src/divano/profiles.ts";
import { labelKey } from "../../../packages/client-runtime/src/divano/profileText.ts";
import { primaryBot } from "../../../packages/client-runtime/src/divano/direct.ts";
import { recordId } from "../../../packages/client-runtime/src/divano/migration.ts";
import { peers, titles, selection } from "./catalog.mjs";
import { need, uuid } from "./store.mjs";
import { isReadOnlyRoom, portrait } from "./timeline.mjs";

export function projectFields(project) {
  return {
    projectId: project.id,
    projectName: project.name,
    workspace: project.workspaceRoot,
    scratch: project.scratch,
  };
}
export function canChangeProject(c, room) {
  return (
    !room ||
    (!!room.provisional &&
      !room.archived &&
      !isReadOnlyRoom(room, c.store.environment) &&
      !room.entries?.length &&
      !room.local?.length)
  );
}
// An absent binding belongs to a fresh draft. An empty string is a durable
// request to choose another directory and must never fall through to scratch.
function boundProject(c, room, draft) {
  if (!canChangeProject(c, room)) return room.projectId;
  return draft?.project ?? c.store.get("projectChoice:" + (room?.id ?? "")) ?? room?.projectId;
}

export function resolveDraftProject(c, room, draft) {
  const id = boundProject(c, room, draft) ?? c.scratch;
  return c.projects.has(id) || (room && !room.provisional) ? id : "";
}

export function resolveRequestProject(c, room, requested) {
  const bound = boundProject(c, room, c.draft(room));
  const project = c.projects.get(bound ?? requested ?? c.scratch);
  need(project && (requested == null || requested === project.id), "请选择已连接的工作目录。");
  return project;
}

export function roomBase(c, project, goal) {
  return {
    id: uuid(),
    revision: "",
    entries: [],
    goal,
    ...projectFields(project),
    created: Date.now(),
    archived: false,
    environmentId: c.store.environment,
  };
}

export function contactKey(c, r) {
  if (!r || isReadOnlyRoom(r, c.store.environment)) return "";
  if (r.direct) return r.agents?.[0]?.id ? "person:" + r.agents[0].id : "";
  // Older groups have no shared identity. Never infer one from a name or roster.
  return "group:" + (r.groupId || r.id);
}

export function rememberVisit(c, room) {
  const id = contactKey(c, room);
  if (!id || room.archived) return;
  const key = "contact:" + id;
  c.store.set(key, { ...c.store.get(key), id, last: room.id, visited: Date.now() });
}

function rosterFaces(room) {
  const known = new Map((room.agents ?? []).map((p) => [p.id, p]));
  return (room.groupMembers ?? [...known.keys(), ...peers]).slice(0, 2).map((id) => {
    const p = known.get(id);
    return p
      ? { id, name: p.name, ...portrait(p) }
      : {
          id,
          name: titles[id],
          face: id === "codex" ? "tide" : "ember",
          wave: id === "codex" ? "triangle" : "pulse",
        };
  });
}

export function roomContactMeta(c, room) {
  const id = contactKey(c, room);
  if (!id) return null;
  if (room.direct) {
    const p = room.agents[0];
    // The saved assistant may have been removed. Keep its history accessible.
    return {
      id,
      fields: {
        assistant: p.id,
        name: p.name,
        removed: true,
        members: [{ id: p.id, name: p.name, ...portrait(p) }],
      },
    };
  }
  const members = rosterFaces(room);
  return {
    id,
    fields: {
      group: true,
      name:
        room.groupName || room.playbook?.name || members.map((m) => m.name).join("、") + " 群聊",
      members,
    },
  };
}

export function directory(c, rooms, options = {}) {
  const readPrefs = options.readPrefs ?? ((id) => c.store.get("contact:" + id));
  const assistants = options.assistants ?? c.assistants();
  const unbound = options.unbound ?? c.store.get("unbound", []);
  const index = new Map();
  function add(id, fields) {
    const prefs = readPrefs(id);
    index.set(id, {
      id,
      ...fields,
      last: prefs?.last ?? "",
      visited: prefs?.visited ?? 0,
      pinned: prefs?.pinned === true,
      hidden: prefs?.hidden === true,
      section: prefs?.section ?? "",
    });
  }
  add("person:" + primaryBotId, { assistant: primaryBotId, name: "小弦" });
  for (const p of [...assistants, ...unbound])
    add("person:" + p.id, { assistant: p.id, name: p.name });
  for (const room of rooms) {
    const meta = options.meta ? room : roomContactMeta(c, room);
    if (!meta || index.has(meta.id)) continue;
    add(meta.id, meta.fields);
  }
  return [...index.values()];
}

const labelBidi = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;
const labelControl = /[\p{Cc}\u000B\u000C\u0085]/u;
const labelInvisible =
  /[\p{Default_Ignorable_Code_Point}\p{Cf}\u034F\u115F\u1160\u180E\u3164\uFFA0]/u;
const labelVariation = /\p{Variation_Selector}/u;
const labelCombining = /\p{M}/u;
const labelVisible = (ch) =>
  !/\s/u.test(ch) &&
  !labelControl.test(ch) &&
  !labelInvisible.test(ch) &&
  !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Zs}\p{Mn}\p{Me}]/u.test(ch);

export function validateLabelText(value, { max, allowEmpty = false, name }) {
  if (typeof value !== "string") return `${name}无效。`;
  if (value.length === 0) return allowEmpty ? "" : `请输入 1 至 ${max} 字的${name}。`;
  if (!value.isWellFormed()) return `${name}包含无效字符。`;
  const chars = [...value];
  let hasVisible = false;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const code = ch.codePointAt(0);
    if (labelBidi.test(ch)) return `${name}不能包含双向控制字符。`;
    if (ch === "\u2028" || ch === "\u2029") return `${name}不能包含行或段落分隔符。`;
    if (labelControl.test(ch)) return `${name}不能包含换行或控制字符。`;
    if (ch === "\u200C" || ch === "\u200D") {
      const prev = chars[i - 1];
      const next = chars[i + 1];
      if (
        !prev ||
        !next ||
        prev === "\u200C" ||
        prev === "\u200D" ||
        next === "\u200C" ||
        next === "\u200D" ||
        /\s/u.test(prev) ||
        /\s/u.test(next)
      ) {
        return `${name}不能包含无效的隐藏连接或变体字符。`;
      }
      continue;
    }
    if (labelVariation.test(ch)) {
      const prev = chars[i - 1];
      const next = chars[i + 1];
      const prevCode = prev?.codePointAt(0) ?? -1;
      const isAscii = prevCode >= 0 && prevCode <= 0x7f;
      const isAsciiKeycap =
        (code === 0xfe0e || code === 0xfe0f) &&
        (prev === "#" || prev === "*" || (prevCode >= 0x30 && prevCode <= 0x39)) &&
        next === "\u20e3";
      if (
        !prev ||
        /\s/u.test(prev) ||
        labelInvisible.test(prev) ||
        labelControl.test(prev) ||
        labelVariation.test(prev) ||
        labelCombining.test(prev) ||
        (isAscii && !isAsciiKeycap)
      ) {
        return `${name}不能包含无效的隐藏连接或变体字符。`;
      }
      continue;
    }
    if (labelInvisible.test(ch)) return `${name}不能包含不可见或隐藏填充字符。`;
    if (labelVisible(ch)) hasVisible = true;
  }
  if (!hasVisible || !value.trim()) return `${name}不能全是空白或不可见字符。`;
  if (value.length > max) return `${name}过长（最多 ${max} 个字符单元）。`;
  return "";
}

export function updateContact(c, a) {
  const rooms = c.rooms();
  need(
    directory(c, rooms).some((p) => p.id === a.contact),
    "此助手或群聊已变化，请重新选择。",
  );
  const key = "contact:" + a.contact;
  const prefs = { ...c.store.get(key), id: a.contact };
  if (a.key === "section") {
    need(
      typeof a.value === "string" && a.value.length <= 24 && (!a.value.trim() || labelKey(a.value)),
      "分区名最多 24 字，不可换行。",
    );
    const section = labelKey(a.value);
    need(section !== "置顶", "「置顶」是内置分区，请换一个名称。");
    prefs.section = section === "最近" ? "" : a.value.trim();
    prefs.pinned = false;
  } else {
    need(["hidden", "pinned"].includes(a.key) && typeof a.value === "boolean");
    if (a.key === "hidden" && a.value) {
      for (const room of rooms)
        if (contactKey(c, room) === a.contact && !room.archived) {
          const v = c.view(room);
          need(
            !v.activeCount && !v.pending && !v.unresolved && !v.uncertain && !v.openGoals,
            "还有进行中的任务或待确认事项，暂不能隐藏。",
          );
        }
    }
    prefs[a.key] = a.value;
    if (a.key === "pinned" && a.value) prefs.hidden = false;
  }
  c.store.set(key, prefs);
}

const groupJoiner = /[\u200C\u200D]/gu;
const validGroupJoiner =
  /\p{Extended_Pictographic}[\u{FE0F}\u{1F3FB}-\u{1F3FF}]?\u200D(?=\p{Extended_Pictographic})|(?!\P{L})\p{Script=Arabic}\p{M}*\u200C(?=(?!\P{L})\p{Script=Arabic})/gu;

function newGroup(c, a) {
  const reason = validateLabelText(a.name, { max: 60, allowEmpty: false, name: "群聊名称" });
  need(!reason, reason);
  const totalJoiners = a.name.match(groupJoiner)?.length ?? 0;
  need(
    !totalJoiners || (a.name.match(validGroupJoiner)?.length ?? 0) === totalJoiners,
    "群聊名称不能包含无效的隐藏连接或变体字符。",
  );
  const name = a.name.trim();
  const book = a.team ? c.store.get("team:" + a.team)?.book : undefined;
  if (a.team) need(book, "原团队已经变更，请重新选择。");
  const ids = book ? [...peers, ...(book.agents ?? []).map((p) => p.id)] : a.members;
  need(
    Array.isArray(ids) && ids.length >= 2 && ids.length === new Set(ids).size,
    "请至少选择两位不同的助手。",
  );
  const profiles = new Map((book?.agents ?? c.assistants()).map((p) => [p.id, p]));
  if (ids.includes(primaryBotId) && !profiles.has(primaryBotId)) {
    need(a.route?.model, "请先为小弦选择模型。");
    selection(c.cfg, c.profiles, a.route);
    profiles.set(primaryBotId, primaryBot(a.route));
  }
  const agents = ids
    .filter((id) => !peers.includes(id))
    .map((id) => {
      const p = profiles.get(id);
      need(p, "群成员已变化，请重新选择。");
      return p;
    });
  return {
    groupId: uuid(),
    groupMembers: ids,
    groupName: name,
    agents: copyAssistants(agents),
    ...(book ? { playbook: book, checked: [] } : {}),
  };
}

export function createTopic(c, a) {
  need(a.origin === c.selected && !c.batch && !c.preparing, "当前对话已变化，请重新创建话题。");
  need(recordId(a.id) && !c.store.room(a.id), "话题已创建，请从列表打开。");
  const project = c.projects.get(c.scratch);
  need(project, "请先连接临时工作区。");
  let fields;
  if (a.source) {
    const r = c.store.room(a.source);
    need(r && !r.direct && contactKey(c, r) && contactKey(c, r) === a.contact, "找不到原群聊。");
    fields = {
      groupId: r.groupId || r.id,
      groupName: r.groupName,
      groupMembers: r.groupMembers,
      agents: copyAssistants(r.agents ?? []),
      ...(r.playbook ? { playbook: r.playbook, checked: [] } : {}),
    };
  } else if (a.assistant) {
    let person = c.assistants().find((p) => p.id === a.assistant);
    if (a.assistant === primaryBotId) {
      need(a.route?.model, "请先为小弦选择模型。");
      selection(c.cfg, c.profiles, a.route);
      person = primaryBot(a.route);
    }
    need(person, "请先在助手设置中选择模型。");
    fields = { direct: true, agents: copyAssistants([person]) };
  } else fields = newGroup(c, a);
  const room = { ...roomBase(c, project, "新话题"), ...fields, id: a.id, provisional: true };
  c.select(room.id, () => c.store.save(room));
}
