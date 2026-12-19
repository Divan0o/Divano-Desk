import { activate, requireIdle } from "./macos/Packaging/activate.mjs";
import { signedBundle, recoveryMatches } from "./macos/maintenance.mjs";
import * as NodeEvents from "node:events";
import * as NodeHttp from "node:http";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodeAssert from "node:assert/strict";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
const { join } = NodePath;
// Disposable signed copies and a synthetic task database. Never point this test at live userdata.
const [TARGET, CANDIDATE] = process.argv.slice(2);
NodeAssert.ok(TARGET && CANDIDATE, "Pass the old and candidate app paths");
const PRIMARY = join(TARGET, "Contents/Resources");
const STAGE = NodeFS.realpathSync(NodeOS.tmpdir());
const release = JSON.parse(
  NodeFS.readFileSync(join(CANDIDATE, "Contents/Resources/divano/release.json"), "utf8"),
);
const old = release.previous,
  next = release.version;
NodeAssert.match(old, /^\d+\.\d+\.\d+$/u);
NodeAssert.match(next, /^\d+\.\d+\.\d+$/u);
NodeAssert.equal(await signedBundle(TARGET), old);
NodeAssert.equal(await signedBundle(CANDIDATE), next);
const dir = NodeFS.mkdtempSync(join(STAGE, "lifecycle-"));
let service;
try {
  const target = join(dir, "Applications/Divano Desk.app"),
    repo = join(dir, "source"),
    data = join(dir, "data");
  const db = join(data, "userdata/statev2.sqlite");
  const app0 = join(data, "版本备份", old, "Divano Desk.app"),
    app4 = join(data, "版本备份", next, "Divano Desk.app");
  NodeFS.mkdirSync(join(data, "userdata"), { recursive: true });
  const sql = (s) => NodeChildProcess.execFileSync("/usr/bin/sqlite3", [db, s]);
  sql(
    "CREATE TABLE orchestration_v2_projection_runs (status TEXT);CREATE TABLE orchestration_v2_projection_runtime_requests(status TEXT);CREATE TABLE workflow_runs(status TEXT);",
  );
  for (const value of ["queued", "waiting", "running", "starting", "preparing"]) {
    sql("INSERT INTO orchestration_v2_projection_runs VALUES ('" + value + "');");
    NodeAssert.throws(() => requireIdle(data, target), /仍有任务/);
    sql("DELETE FROM orchestration_v2_projection_runs");
  }
  sql("INSERT INTO orchestration_v2_projection_runtime_requests VALUES('pending')");
  NodeAssert.throws(() => requireIdle(data, target), /仍有任务/);
  sql(
    "UPDATE orchestration_v2_projection_runtime_requests SET status='resolved';INSERT INTO workflow_runs VALUES('paused')",
  );
  NodeAssert.throws(() => requireIdle(data, target), /仍有任务/);
  sql("UPDATE workflow_runs SET status='completed'");
  requireIdle(data, target);
  // Exercise the macOS file-open semantics before and after a real WAL checkpoint.
  const writer = new NodeSqlite.DatabaseSync(db);
  try {
    writer.exec(
      "PRAGMA journal_mode=WAL;PRAGMA wal_autocheckpoint=0;UPDATE orchestration_v2_projection_runtime_requests SET status='pending'",
    );
    NodeAssert.ok(NodeFS.existsSync(db + "-wal"));
    NodeAssert.throws(() => requireIdle(data, target), /仍有任务/);
  } finally {
    writer.close();
  }
  NodeAssert.ok(!NodeFS.existsSync(db + "-wal") && !NodeFS.existsSync(db + "-shm"));
  NodeAssert.throws(() => requireIdle(data, target), /仍有任务/);
  // macOS' standalone sqlite3 can leave a persistent WAL. Reopen and
  // checkpoint through the same Node SQLite runtime as the app server.
  const finishing = new NodeSqlite.DatabaseSync(db);
  try {
    finishing.exec(
      "UPDATE orchestration_v2_projection_runtime_requests SET status='resolved';PRAGMA wal_checkpoint(TRUNCATE)",
    );
  } finally {
    finishing.close();
  }
  NodeAssert.ok(!NodeFS.existsSync(db + "-wal") && !NodeFS.existsSync(db + "-shm"));
  const checkpoint = NodeFS.readFileSync(db);
  requireIdle(data, target);
  NodeAssert.deepEqual(NodeFS.readFileSync(db), checkpoint);
  NodeAssert.ok(!NodeFS.existsSync(db + "-wal") && !NodeFS.existsSync(db + "-shm"));
  console.log(
    "PASS live WAL and checkpointed pending approvals both block, clean idle WAL remains byte-identical with no sidecars",
  );
  console.log(
    "PASS five busy run states, pending confirmation and paused workflow block activation",
  );
  function copy(src, to) {
    NodeFS.mkdirSync(join(to, ".."), { recursive: true });
    NodeChildProcess.execFileSync("/bin/cp", ["-cR", src, to]);
  }
  copy(TARGET, target);
  const client = join(repo, "apps/web/dist");
  copy(join(PRIMARY, "apps/web/dist"), client);
  copy(join(PRIMARY, "apps/server/dist/bin.mjs"), join(repo, "apps/server/dist/bin.mjs"));
  const front = join(client, "index.html");
  const preview = join(client, "epub-preview.html");
  const previewBefore = NodeFS.readFileSync(preview);
  const previewAfter = NodeFS.readFileSync(
    join(CANDIDATE, "Contents/Resources/apps/web/dist/epub-preview.html"),
  );
  const before = NodeFS.readFileSync(front);
  const after = NodeFS.readFileSync(join(CANDIDATE, "Contents/Resources/apps/web/dist/index.html"));
  let probes = 0;
  let fail = true;
  let resetOnce = false;
  service = NodeHttp.createServer((req, res) => {
    NodeAssert.equal(req.url, "/");
    const client = NodeFS.readFileSync(front);
    probes++;
    if (resetOnce && probes === 2) {
      resetOnce = false;
      req.socket.destroy();
      return;
    }
    res.end(fail && probes === 2 ? Buffer.from("incompatible") : client);
  });
  service.listen(0, "127.0.0.1");
  await NodeEvents.once(service, "listening");
  const opts = { source: CANDIDATE, target, data, repo, port: service.address().port };
  if (
    release.identity.serverEntry !==
    (await import("./macos/runtime.mjs")).digest(
      NodeFS.readFileSync(join(repo, "apps/server/dist/bin.mjs")),
    )
  )
    throw new Error("本轮变更涉及服务端，需使用冷启动演练");
  const dbHash = NodeFS.readFileSync(db);
  NodeFS.appendFileSync(preview, "<!-- local edit -->");
  const edited = NodeFS.readFileSync(preview);
  await NodeAssert.rejects(() => activate(opts), /发现其他前端改动/);
  NodeAssert.deepEqual(NodeFS.readFileSync(preview), edited);
  NodeAssert.equal(await signedBundle(target), old);
  NodeFS.writeFileSync(preview, previewBefore);
  console.log("PASS local edits to the EPUB preview block switching without overwriting the file");
  probes = 0;
  await NodeAssert.rejects(() => activate(opts), /当前服务与应用界面不匹配/);
  NodeAssert.equal(await signedBundle(target), old);
  NodeAssert.deepEqual(NodeFS.readFileSync(front), before);
  NodeAssert.deepEqual(NodeFS.readFileSync(preview), previewBefore);
  console.log("PASS forced post-switch mismatch restores previous bundle and original entry");
  fail = false;
  probes = 0;
  resetOnce = true;
  await activate(opts);
  NodeAssert.equal(resetOnce, false);
  NodeAssert.equal(probes, 3);
  console.log(
    "PASS a reset of the status connection rechecks the interface without rerunning the swap",
  );
  NodeAssert.equal(await signedBundle(target), next);
  NodeAssert.equal(await signedBundle(app0), old);
  NodeAssert.deepEqual(NodeFS.readFileSync(front), after);
  NodeAssert.deepEqual(NodeFS.readFileSync(preview), previewAfter);
  const archive = NodePath.dirname(app0);
  const restore = join(archive, "恢复旧版.command");
  NodeAssert.equal(recoveryMatches(archive, target, release), true);
  const helper = join(archive, "activate.mjs");
  const good = NodeFS.readFileSync(helper);
  NodeFS.appendFileSync(helper, "// changed");
  NodeAssert.equal(recoveryMatches(archive, target, release), false);
  NodeFS.writeFileSync(helper, good);
  NodeAssert.equal(recoveryMatches(archive, target, release), true);
  console.log("PASS recovery check detects a modified helper even with a valid old app");
  NodeChildProcess.execFileSync("/bin/zsh", ["-n", restore]);
  NodeChildProcess.execFileSync(restore, [], { encoding: "utf8", input: "NO\n" });
  NodeAssert.equal(await signedBundle(target), next);
  console.log("PASS user can cancel the rollback tool without disk changes");
  const archived = await import(helper);
  await archived.activate({ ...opts, source: app0, restore: true });
  NodeAssert.equal(await signedBundle(target), old);
  NodeAssert.equal(await signedBundle(app4), next);
  NodeAssert.deepEqual(NodeFS.readFileSync(front), before);
  NodeAssert.deepEqual(NodeFS.readFileSync(preview), previewBefore);
  console.log(
    "PASS archived recovery helper restored original app, kept the new version available",
  );
  await activate({ ...opts, source: app4, restore: true });
  NodeAssert.equal(await signedBundle(target), next);
  NodeAssert.deepEqual(NodeFS.readFileSync(front), after);
  NodeAssert.deepEqual(NodeFS.readFileSync(preview), previewAfter);
  NodeAssert.deepEqual(NodeFS.readFileSync(db), dbHash);
  console.log(
    "PASS primary and EPUB entry points agree with each release on failure, rollback and reactivation",
  );
  console.log("PASS reactivation after rollback changed neither database nor receipts");
} finally {
  service?.close();
  if (dir.startsWith(join(STAGE, "lifecycle-")))
    NodeFS.rmSync(dir, { recursive: true, force: true });
}
