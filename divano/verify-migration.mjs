// Explicit read-only pre/post flight. Print counts and an aggregate digest, never bodies or identifiers.
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";
import {
  DesktopStore,
  legacyValues,
  need,
  migrationReport,
  digest,
} from "./macos/native/store.mjs";
import { packets, threads, viewOf, sameThread } from "./macos/native/timeline.mjs";

const mode = process.argv[2];
need(mode === "--preflight" || mode === "--installed", "选择安装前或安装后核验。");
const home = NodePath.join(NodeOS.homedir(), "Library/Application Support/Divano Desk T3");
const state = new NodeSqlite.DatabaseSync(NodePath.join(home, "userdata/statev2.sqlite"), {
  readOnly: true,
});
state.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=4000;BEGIN");
const scratch = NodeFS.mkdtempSync(
  NodePath.join(NodeFS.realpathSync(NodeOS.tmpdir()), "sine-verify-"),
);
const records = legacyValues();
const report = migrationReport(records);
let expected, actual;
const canonical = (obj) => digest(JSON.stringify(obj));
try {
  expected = new DesktopStore(scratch, "verification", () => records);
  if (mode === "--installed") {
    actual = new NodeSqlite.DatabaseSync(NodePath.join(home, "sine-native/conversations.sqlite"), {
      readOnly: true,
    });
    actual.exec("PRAGMA query_only=ON;PRAGMA busy_timeout=4000;BEGIN");
    for (const [key, value] of records) {
      const row = actual.prepare("SELECT data,checksum FROM originals WHERE key=?").get(key);
      need(row?.data === value && row.checksum === digest(value), "旧版原文快照不一致。");
    }
    const read = actual.prepare("SELECT data FROM native WHERE key=?");
    for (const { key, data } of expected.db.prepare("SELECT key,data FROM native").all()) {
      if (key === "migration") continue;
      const next = read.get(key);
      need(next, "缺少旧版记录。");
      if (!key.startsWith("room:")) need(next.data === data, "旧版配置、记忆或模板不符。");
      else {
        const room = JSON.parse(data),
          copy = JSON.parse(next.data);
        for (const field of [
          "id",
          "goal",
          "created",
          "environmentId",
          "projectId",
          "workspace",
          "agents",
          "entries",
          "playbook",
          "historyOnly",
          "direct",
        ]) {
          need(JSON.stringify(room[field]) === JSON.stringify(copy[field]), "会话校验出现差异。");
        }
      }
    }
  }
  const rooms = expected.list("room:");
  const ids = new Set(rooms.flatMap(threads));
  const projected = new Map(),
    hashes = [];
  const query = (kind, id) =>
    state
      .prepare(
        "SELECT payload_json FROM orchestration_v2_projection_" +
          kind +
          " WHERE thread_id=? ORDER BY rowid",
      )
      .all(id)
      .map((r) => JSON.parse(r.payload_json));
  let attachments = 0,
    messages = 0,
    complete = 0,
    empty = 0;
  for (const id of ids) {
    const [thread] = query("threads", id);
    need(thread?.id === id, "任务引用未找到。");
    const detail = {
      thread,
      runs: query("runs", id),
      messages: query("messages", id),
      turnItems: query("turn_items", id),
      runtimeRequests: query("runtime_requests", id),
    };
    for (const m of detail.messages) {
      messages++;
      attachments += m.attachments?.length ?? 0;
      hashes.push(canonical([id, m.id, m.role, m.text, m.attachments]));
    }
    projected.set(id, detail);
  }
  for (const r of rooms) {
    const view = viewOf(r, projected, { loaded: true });
    for (const p of packets(r)) {
      if (p.historical || p.state === "failed") continue;
      if (p.to !== "api") {
        const pr = projected.get(p.threadId);
        need(sameThread(r, p, pr), "会话归属不符。");
        need(
          pr.messages.some((m) => m.id === p.messageId && m.role === "user"),
          "原始用户消息无法匹配。",
        );
      }
      const result = view.rows.find((m) => m.id === p.messageId);
      need(result && result.state === "completed", "存在待确认的历史任务。");
      complete++;
      if (!result.body) empty++;
      hashes.push(canonical([p.threadId, p.messageId, p.body, result.body]));
    }
  }
  const config = NodePath.join(home, "api-connections.json");
  const connections = NodeFS.existsSync(config) ? NodeFS.readFileSync(config) : Buffer.alloc(0);
  const agy = NodePath.join(home, "runtime/agy");
  const cli = NodePath.join(home, "runtime/codex-cli/node_modules/@openai/codex/package.json");
  hashes.push(
    digest(connections),
    digest(NodeFS.readFileSync(cli)),
    String(NodeFS.statSync(agy).ino),
  );
  for (const [k, v] of records) hashes.push(canonical([k, v]));
  const aggregate = digest(hashes.sort().join("\n"));
  console.log(
    JSON.stringify({
      ...report,
      threads: ids.size,
      messages,
      complete,
      empty,
      attachments,
      aggregate,
    }),
  );
  need(!empty, "部分已完成的任务缺少可展示的回复。");
} finally {
  actual?.close();
  expected?.close();
  state.close();
  NodeFS.rmSync(scratch, { recursive: true, force: true });
}
