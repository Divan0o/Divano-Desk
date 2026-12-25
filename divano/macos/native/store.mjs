import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeCrypto from "node:crypto";
import * as NodeSqlite from "node:sqlite";
import { roomRecords, teamRecords } from "../../../packages/client-runtime/src/divano/migration.ts";
import { storedRoom } from "../../../packages/client-runtime/src/divano/transfer.ts";
import {
  copyAssistants,
  primaryBotId,
} from "../../../packages/client-runtime/src/divano/profiles.ts";
import { templateCopy } from "../../../packages/client-runtime/src/divano/playbooks.ts";
import {
  businessNotice,
  legacyMemoryNotices,
} from "../../../packages/client-runtime/src/divano/businessIssue.ts";
import { readMemory } from "../../../packages/client-runtime/src/divano/memory.ts";
import { digest } from "../runtime.mjs";

export { digest };
export const uuid = () => NodeCrypto.randomUUID();
// Module-private registry of trusted, built-in user-facing messages minted by
// localError() / need(). Safe callers must only pass static Chinese copy (or
// fixed templates built from vetted constants / safe integer counts). Reading
// from this WeakMap ensures later mutation of error.message cannot leak text.
const trustedIssues = new WeakMap();
const defaultIssue = "本机操作未完成，请检查连接和可用空间。没有自动重发。";
function isSafeLocalText(text) {
  return (
    typeof text === "string" && text.length > 0 && text.length <= 240 && !/[\r\n\0]/u.test(text)
  );
}
/**
 * Create a local Error whose fixed, built-in visible message is recorded in the
 * internal WeakMap. Only pass static built-in copy; never pass dynamic text,
 * external errors, raw causes, names, paths, URLs, or tokens.
 */
export function localError(reason, options) {
  const text = isSafeLocalText(reason) ? reason : defaultIssue;
  const error =
    options && Object.hasOwn(options, "cause")
      ? new Error(text, { cause: options.cause })
      : new Error(text);
  if (text !== defaultIssue) trustedIssues.set(error, text);
  return error;
}
/**
 * Assert a local invariant. `reason` MUST be a built-in static string literal
 * or vetted constant; never pass dynamic or untrusted text.
 */
export function need(condition, reason = "这项内容已变化，请重新核对。") {
  if (!condition) throw localError(reason);
}
// Only exact legacy messages may be accepted without a trusted error code.
// New notices must use businessError, need or localError.
const knownIssues = new Set(legacyMemoryNotices);
export function safeIssue(error) {
  if (!(error instanceof Error)) return defaultIssue;
  const trusted = trustedIssues.get(error) ?? businessNotice(error);
  if (trusted !== undefined) return trusted;
  try {
    const text = error.message;
    return typeof text === "string" && knownIssues.has(text) ? text : defaultIssue;
  } catch {
    return defaultIssue;
  }
}

const wanted =
  /^(?:divano:(?:(?:rooms|playbook):v[1-4]:[\da-f-]{36}|assistants:v[12]|setting:(?:codex|antigravity))|sine:(?:memory:v1:.+|assistant-pins:v1)|t3code:composer-drafts:v1)$/u;

// The original app used the default WebKit store. Require both serialized origins
// to be the signed app's exact first-party loopback origin before reading any keys.
export function firstParty(bytes, port) {
  const address = Buffer.from([
    4,
    0,
    0,
    0,
    1,
    ...Buffer.from("http"),
    9,
    0,
    0,
    0,
    1,
    ...Buffer.from("127.0.0.1"),
    1,
    port & 255,
    port >> 8,
  ]);
  return bytes.equals(Buffer.concat([address, address]));
}
export const oldRoot = () =>
  NodePath.join(NodeOS.homedir(), "Library/WebKit/com.divano.desk.mac/WebsiteData/Default");
export function legacyValues(folder = oldRoot(), port = 41873) {
  const records = new Map();
  if (!NodeFS.existsSync(folder)) return records;
  need(NodeFS.realpathSync(folder) === folder, "旧版目录发生变化，无法安全导入。");
  for (const top of NodeFS.readdirSync(folder, { withFileTypes: true })) {
    if (!top.isDirectory()) continue;
    const site = NodePath.join(folder, top.name, top.name);
    const file = NodePath.join(site, "LocalStorage/localstorage.sqlite3");
    if (!NodeFS.existsSync(file)) continue;
    const mark = NodePath.join(site, "origin");
    need(
      NodeFS.realpathSync(file) === file && NodeFS.realpathSync(mark) === mark,
      "旧版存储包含链接，已停止迁移。",
    );
    if (!firstParty(NodeFS.readFileSync(mark), port)) continue;
    const db = new NodeSqlite.DatabaseSync(file, { readOnly: true });
    try {
      db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=4000; BEGIN");
      const select = db.prepare(
        "SELECT key,value FROM ItemTable WHERE key GLOB 'divano:*' OR key GLOB 'sine:*' OR key='t3code:composer-drafts:v1'",
      );
      for (const { key, value } of select.iterate()) {
        if (!wanted.test(key)) continue;
        need(!records.has(key), "检测到重复的本机记录，请先核对旧版。");
        records.set(
          key,
          typeof value === "string" ? value : Buffer.from(value).toString("utf16le"),
        );
      }
      db.exec("COMMIT");
    } finally {
      db.close();
    }
  }
  return records;
}
function decodeLegacy(items) {
  const storage = Object.assign(Object.create(null), Object.fromEntries(items));
  Object.defineProperty(storage, "getItem", { value: (key) => items.get(key) ?? null });
  const entries = [];
  for (const id of roomRecords.ids(storage)) {
    const item = roomRecords.read(storage, id);
    if (!item || item.value === null) continue;
    const room = storedRoom(item.value, item.legacy);
    need(room.id === id);
    entries.push(["room:" + id, room]);
  }
  for (const id of teamRecords.ids(storage)) {
    const item = teamRecords.read(storage, id);
    if (!item || item.value === null) continue;
    need(item.value.id === id);
    entries.push(["team:" + id, { id, book: templateCopy(item.value.book, item.legacy) }]);
  }
  const assistants = copyAssistants(
    JSON.parse(items.get("divano:assistants:v2") ?? items.get("divano:assistants:v1") ?? "[]"),
  );
  need(!assistants.some((a) => a.id === primaryBotId));
  entries.push(["assistants", assistants]);
  for (const [key, raw] of items) {
    if (key.startsWith("sine:memory:")) {
      readMemory(storage, key);
      entries.push([key, JSON.parse(raw)]);
    } else if (key.startsWith("divano:setting:") || key === "sine:assistant-pins:v1") {
      entries.push([key, JSON.parse(raw)]);
    } else if (key === "t3code:composer-drafts:v1") {
      const drafts = JSON.parse(raw).state?.draftsByThreadKey ?? {};
      for (const [ref, draft] of Object.entries(drafts)) {
        if (
          !(typeof draft?.prompt === "string" && draft.prompt.trim()) &&
          !draft?.attachments?.length
        )
          continue;
        const linked = entries.find(
          ([key, room]) =>
            key.startsWith("room:") &&
            room.entries.some((entry) =>
              entry.packets.some((p) => ref === room.environmentId + ":" + p.threadId),
            ),
        )?.[1];
        const id = digest(ref);
        if (linked) linked.legacyDraft = true;
        entries.push([
          "oldDraft:" + id,
          {
            id,
            room: linked?.id,
            prompt: draft.prompt ?? "",
            attachment: !!draft.attachments?.length,
          },
        ]);
      }
    }
  }
  return entries;
}
export function migrationReport(items) {
  const entries = decodeLegacy(items);
  const rooms = entries.filter(([k]) => k.startsWith("room:")).map(([, r]) => r);
  const packets = rooms.flatMap((r) => r.entries.flatMap((e) => e.packets));
  return {
    records: items.size,
    rooms: rooms.length,
    packets: packets.length,
    apiReplies: packets.filter((p) => p.apiReply).length,
    teams: entries.filter(([k]) => k.startsWith("team:")).length,
    shelves: entries.filter(([k]) => k.startsWith("sine:memory:")).length,
    assistants: entries.find(([k]) => k === "assistants")[1].length,
    drafts: entries.filter(([k]) => k.startsWith("oldDraft:")).length,
  };
}

export function assertSafeStoreFile(filePath, reason = "对话目录已更改。") {
  const stat = NodeFS.lstatSync(filePath, { throwIfNoEntry: false });
  if (!stat) return null;
  need(
    !stat.isSymbolicLink() &&
      stat.isFile() &&
      stat.nlink === 1 &&
      NodeFS.realpathSync(filePath) === filePath,
    reason,
  );
  return stat;
}

export class DesktopStore {
  constructor(home, environment, read = legacyValues) {
    need(typeof home === "string" && NodePath.isAbsolute(home), "对话目录已更改。");
    const folder = NodePath.join(home, "sine-native");
    const parent = NodePath.dirname(folder);
    const parentStat = NodeFS.lstatSync(parent, { throwIfNoEntry: false });
    if (parentStat) {
      need(
        !parentStat.isSymbolicLink() &&
          parentStat.isDirectory() &&
          NodeFS.realpathSync(parent) === parent,
        "对话目录已更改。",
      );
    }
    let folderStat = NodeFS.lstatSync(folder, { throwIfNoEntry: false });
    if (!folderStat) {
      NodeFS.mkdirSync(folder, { recursive: true, mode: 0o700 });
      folderStat = NodeFS.lstatSync(folder, { throwIfNoEntry: false });
    }
    need(
      folderStat &&
        !folderStat.isSymbolicLink() &&
        folderStat.isDirectory() &&
        NodeFS.realpathSync(folder) === folder,
      "对话目录已更改。",
    );
    if ((folderStat.mode & 0o7777 & ~0o700) !== 0) {
      NodeFS.chmodSync(folder, folderStat.mode & 0o700);
    }
    const path = NodePath.join(folder, "conversations.sqlite");
    for (const file of [path, `${path}-wal`, `${path}-shm`, `${path}-journal`]) {
      assertSafeStoreFile(file);
    }
    const db = (this.db = new NodeSqlite.DatabaseSync(path));
    try {
      const dbStat = assertSafeStoreFile(path);
      if (dbStat && (dbStat.mode & 0o7777) !== 0o600) NodeFS.chmodSync(path, 0o600);
      db.exec(
        "PRAGMA busy_timeout=4000; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS native(key TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS originals(key TEXT PRIMARY KEY,data TEXT NOT NULL,checksum TEXT NOT NULL)",
      );
      this.getRaw = db.prepare("SELECT data FROM native WHERE key=?");
      this.putRaw = db.prepare("INSERT OR REPLACE INTO native(key,data) VALUES(?,?)");
      this.dropRaw = db.prepare("DELETE FROM native WHERE key=?");
      this.listRaw = db.prepare(
        "SELECT data FROM native WHERE substr(key,1,length(?))=? ORDER BY rowid",
      );
      this.listRange = db.prepare("SELECT data FROM native WHERE key>=? AND key<? ORDER BY rowid");
      this.listRangeEntries = db.prepare(
        "SELECT key, data FROM native WHERE key>=? AND key<? ORDER BY rowid",
      );
      this.listRoomKeysStmt = db.prepare(
        "SELECT key FROM native WHERE key>='room:' AND key<'room;' ORDER BY rowid",
      );
      this.listDraftFlagsStmt = db.prepare(
        "SELECT key, CASE WHEN length(data) <= 16 THEN data ELSE '1' END AS sample FROM native WHERE key>='draft:' AND key<'draft;'",
      );
      this.dataVersionStmt = db.prepare("PRAGMA data_version");
      this.totalChangesStmt = db.prepare("SELECT total_changes() AS n");
      this._seq = 0;
      this._fullSeq = 0;
      this._log = [];
      this._txDepth = 0;
      this._txDirty = [];
      this._lastDataVersion = this._readDataVersion();
      this._lastTotalChanges = this._readTotalChanges();
      this.environment = environment;
      this.transact(() => {
        if (this.get("migration")) {
          need(
            this.get("migration").environment === environment,
            "本机服务身份发生变化。请先核对数据目录。",
          );
          return;
        }
        const records = read();
        const derived = decodeLegacy(records);
        const raw = db.prepare("INSERT INTO originals(key,data,checksum) VALUES (?,?,?)");
        const check = db.prepare("SELECT data,checksum FROM originals WHERE key=?");
        for (const [key, value] of records) {
          raw.run(key, value, digest(value));
          const saved = check.get(key);
          need(
            saved.data === value && digest(saved.data) === saved.checksum,
            "原有记录校验不符，迁移已回滚。",
          );
        }
        for (const [key, value] of derived) {
          this.set(key, value);
          need(this.getItem(key) === JSON.stringify(value), "导入核对未通过，旧数据仍然保留。");
        }
        this.set("migration", { environment, version: 1, ...migrationReport(records) });
      });
    } catch (error) {
      db.close();
      throw error;
    }
  }
  _readDataVersion() {
    const value = this.dataVersionStmt.get()?.data_version;
    return typeof value === "number" ? value : -1;
  }
  _readTotalChanges() {
    const value = this.totalChangesStmt.get()?.n;
    return typeof value === "number" ? value : -1;
  }
  _markFull() {
    this._seq++;
    this._fullSeq = this._seq;
    this._log.length = 0;
  }
  _markKey(key) {
    this._seq++;
    this._log.push([this._seq, key]);
    if (this._log.length > 1024) {
      this._fullSeq = this._seq;
      this._log.length = 0;
    }
  }
  _runWrite(key, fn) {
    const outside = this._txDepth === 0;
    const beforeData = outside ? this._readDataVersion() : this._lastDataVersion;
    const beforeChanges = this._readTotalChanges();
    const untracked =
      beforeData < 0 ||
      beforeChanges < 0 ||
      beforeData !== this._lastDataVersion ||
      beforeChanges !== this._lastTotalChanges;
    try {
      fn();
    } catch (error) {
      this._markFull();
      if (outside) {
        this._lastDataVersion = this._readDataVersion();
        this._lastTotalChanges = this._readTotalChanges();
      }
      throw error;
    }
    const afterData = outside ? this._readDataVersion() : beforeData;
    const afterChanges = this._readTotalChanges();
    if (untracked || afterData < 0 || afterChanges < 0 || afterData !== beforeData) {
      this._markFull();
    } else if (this._txDepth > 0) {
      this._txDirty.push(key);
    } else {
      this._markKey(key);
    }
    this._lastDataVersion = afterData;
    this._lastTotalChanges = afterChanges;
  }
  syncChanges(cursor) {
    if (this._txDepth > 0) {
      return { full: true, keys: null, cursor: null };
    }
    const dv = this._readDataVersion();
    const tc = this._readTotalChanges();
    if (dv < 0 || tc < 0 || dv !== this._lastDataVersion || tc !== this._lastTotalChanges) {
      this._markFull();
      this._lastDataVersion = dv;
      this._lastTotalChanges = tc;
    }
    if (!cursor || cursor.fullSeq !== this._fullSeq) {
      return {
        full: true,
        keys: null,
        cursor: { seq: this._seq, fullSeq: this._fullSeq },
      };
    }
    if (cursor.seq === this._seq) {
      return { full: false, keys: null, cursor };
    }
    const keys = [];
    for (let i = this._log.length - 1; i >= 0; i--) {
      const [seq, key] = this._log[i];
      if (seq <= cursor.seq) break;
      keys.push(key);
    }
    return {
      full: false,
      keys,
      cursor: { seq: this._seq, fullSeq: this._fullSeq },
    };
  }
  listRoomKeys() {
    return this.listRoomKeysStmt.all().map((r) => r.key.slice(5));
  }
  listDraftFlags() {
    const flags = new Set();
    for (const row of this.listDraftFlagsStmt.all()) {
      const id = row.key.slice(6);
      if (id === "") continue;
      if (row.sample === "1" || Boolean(JSON.parse(row.sample))) flags.add(id);
    }
    return flags;
  }
  listEntries(prefix) {
    const upper = prefix.slice(0, -1) + ";";
    return this.listRangeEntries
      .all(prefix, upper)
      .map((r) => [r.key.slice(prefix.length), JSON.parse(r.data)]);
  }
  transact(change) {
    const beforeData = this._readDataVersion();
    const beforeChanges = this._readTotalChanges();
    if (
      beforeData < 0 ||
      beforeChanges < 0 ||
      beforeData !== this._lastDataVersion ||
      beforeChanges !== this._lastTotalChanges
    ) {
      this._markFull();
    }
    this.db.exec("BEGIN IMMEDIATE");
    this._txDepth++;
    this._txDirty = [];
    try {
      const result = change();
      this.db.exec("COMMIT");
      const afterData = this._readDataVersion();
      const afterChanges = this._readTotalChanges();
      if (
        afterData < 0 ||
        afterChanges < 0 ||
        afterData !== beforeData ||
        afterChanges !== this._lastTotalChanges
      ) {
        this._markFull();
      } else {
        for (const key of this._txDirty) this._markKey(key);
      }
      this._lastDataVersion = afterData;
      this._lastTotalChanges = afterChanges;
      return result;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } finally {
        this._markFull();
        this._lastDataVersion = this._readDataVersion();
        this._lastTotalChanges = this._readTotalChanges();
      }
      throw error;
    } finally {
      this._txDepth--;
      this._txDirty = [];
    }
  }
  close() {
    this.db.close();
  }
  getItem(key) {
    return this.getRaw.get(key)?.data ?? null;
  }
  setItem(key, value) {
    this._runWrite(key, () => this.putRaw.run(key, value));
  }
  removeItem(key) {
    this._runWrite(key, () => this.dropRaw.run(key));
  }
  get(key, fallback = null) {
    const raw = this.getItem(key);
    return raw === null ? fallback : JSON.parse(raw);
  }
  set(key, value) {
    this.setItem(key, JSON.stringify(value));
  }
  list(prefix) {
    if (typeof prefix === "string" && prefix.endsWith(":")) {
      // Under SQLite's default binary collation, ';' is the next byte after ':'.
      const upper = prefix.slice(0, -1) + ";";
      return this.listRange.all(prefix, upper).map((r) => JSON.parse(r.data));
    }
    return this.listRaw.all(prefix, prefix).map((r) => JSON.parse(r.data));
  }
  room(id) {
    return this.get("room:" + id);
  }
  save(room) {
    need((this.room(room.id)?.revision ?? "") === room.revision, "对话已经更新，请刷新后再试。");
    const changed = { ...room, revision: uuid() };
    this.set("room:" + room.id, changed);
    return changed;
  }
}
