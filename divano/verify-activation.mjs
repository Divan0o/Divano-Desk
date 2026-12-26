import {
  activate,
  requireIdle,
  applicationRequirement,
  requireCompatibleUpdate,
} from "./macos/Packaging/activate.mjs";
import { developmentIdentities, pickIdentity } from "./macos/Packaging/signing.mjs";
import { digest } from "./macos/runtime.mjs";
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
const [CURRENT, CANDIDATE, BACKUPS] = process.argv.slice(2);
NodeAssert.ok(CURRENT && CANDIDATE, "Pass the old and candidate app paths");
const STAGE = NodeFS.realpathSync(NodeOS.tmpdir());
const release = JSON.parse(
  NodeFS.readFileSync(join(CANDIDATE, "Contents/Resources/divano/release.json"), "utf8"),
);
const old = release.previous,
  next = release.version;
NodeAssert.match(old, /^\d+\.\d+\.\d+$/u);
NodeAssert.match(next, /^\d+\.\d+\.\d+$/u);
NodeAssert.equal(await signedBundle(CANDIDATE), next);
// Rebuilding the installed release still needs a real upgrade and downgrade.
// Only the isolated candidate runner supplies the archive root. Authenticate
// the installed receipt with its own signed manifest before using that copy.
let TARGET = CURRENT;
if (BACKUPS && (await signedBundle(CURRENT)) === next) {
  requireCompatibleUpdate(CURRENT, CANDIDATE);
  const installed = JSON.parse(
    NodeFS.readFileSync(join(CURRENT, "Contents/Resources/divano/release.json"), "utf8"),
  );
  NodeAssert.equal(installed.version, next);
  NodeAssert.equal(installed.previous, old);
  const dir = join(BACKUPS, old);
  NodeAssert.ok(
    NodeFS.existsSync(dir) && NodeFS.lstatSync(dir).isDirectory(),
    "Unverified previous release",
  );
  const apps = NodeFS.readdirSync(dir).filter((name) => name.endsWith(".app"));
  NodeAssert.equal(apps.length, 1);
  TARGET = join(dir, apps[0]);
  NodeAssert.ok(NodeFS.lstatSync(TARGET).isDirectory(), "Unverified previous release");
  NodeAssert.ok(recoveryMatches(dir, CURRENT, installed), "Unverified previous release");
  console.log(
    "PASS same-version candidate matches installed signature and verified rollback receipt",
  );
}
NodeAssert.equal(await signedBundle(TARGET), old);
const PRIMARY = join(TARGET, "Contents/Resources");
// Never use a personal keychain for this regression. Exercise the public selection
// rules with synthetic fingerprints, then check the verified candidate's actual DR.
const testIdentity = "A".repeat(40);
const wrongIdentity = "B".repeat(40);
const sample = (id) => "  1) " + id + ' "Apple Development: Example (TEST)"';
const choices = developmentIdentities(
  [
    sample(testIdentity),
    sample(testIdentity),
    sample(wrongIdentity) + " (expired)",
    sample(wrongIdentity).replace("Development", "Distribution"),
  ].join("\n"),
);
NodeAssert.deepEqual(choices, [testIdentity]);
NodeAssert.equal(pickIdentity(digest(testIdentity), [wrongIdentity, ...choices]), testIdentity);
NodeAssert.throws(() => pickIdentity(digest(testIdentity), [wrongIdentity]), /不可用/);
NodeAssert.throws(() => pickIdentity(digest(testIdentity), []), /不可用/);
requireCompatibleUpdate(TARGET, CANDIDATE);
if (applicationRequirement(CANDIDATE)) {
  requireCompatibleUpdate(CANDIDATE, CANDIDATE);
  if (applicationRequirement(TARGET) === null) {
    NodeAssert.throws(() => requireCompatibleUpdate(CANDIDATE, TARGET), /不兼容/);
  }
}
console.log(
  "PASS local signing selection, missing certificate, identity continuity and no silent downgrade",
);
const dir = NodeFS.mkdtempSync(join(STAGE, "lifecycle-"));
let service;
try {
  const target = join(dir, "Applications", NodePath.basename(TARGET)),
    installed = join(dir, "Applications", NodePath.basename(CANDIDATE)),
    repo = join(dir, "source"),
    data = join(dir, "data");
  const db = join(data, "userdata/statev2.sqlite");
  const app0 = join(data, "版本备份", old, NodePath.basename(TARGET)),
    app4 = join(data, "版本备份", next, NodePath.basename(CANDIDATE));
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
  const priorEntry = NodeFS.existsSync(join(PRIMARY, "apps/sine/dist/bin.mjs"))
    ? "apps/sine/dist/bin.mjs"
    : "apps/server/dist/bin.mjs";
  copy(join(PRIMARY, priorEntry), join(repo, priorEntry));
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
  if (target !== installed) {
    NodeFS.mkdirSync(installed);
    await NodeAssert.rejects(() => activate(opts), /未找到唯一的工作台/);
    NodeFS.rmdirSync(installed);
    console.log("PASS a second existing application with the new name blocks migration");
  }
  const cold = release.identity.serverEntry !== digest(NodeFS.readFileSync(join(repo, priorEntry)));
  if (cold) {
    await NodeAssert.rejects(() => activate(opts), /旧启动器正在使用不同版本/);
    await new Promise((resolve) => service.close(resolve));
    service = undefined;
    console.log("PASS new server requires a cold launch without disturbing the active service");
  }
  const dbHash = NodeFS.readFileSync(db);
  NodeFS.appendFileSync(preview, "<!-- local edit -->");
  const edited = NodeFS.readFileSync(preview);
  await NodeAssert.rejects(() => activate(opts), /发现其他前端改动/);
  NodeAssert.deepEqual(NodeFS.readFileSync(preview), edited);
  NodeAssert.equal(await signedBundle(target), old);
  NodeFS.writeFileSync(preview, previewBefore);
  console.log("PASS local edits to the EPUB preview block switching without overwriting the file");
  if (!cold) {
    probes = 0;
    await NodeAssert.rejects(() => activate(opts), /当前服务与应用界面不匹配/);
    NodeAssert.equal(await signedBundle(target), old);
    NodeAssert.deepEqual(NodeFS.readFileSync(front), before);
    NodeAssert.deepEqual(NodeFS.readFileSync(preview), previewBefore);
    console.log("PASS forced post-switch mismatch restores previous bundle and original entry");
    fail = false;
    probes = 0;
    resetOnce = true;
  }
  await activate(opts);
  if (!cold) {
    NodeAssert.equal(resetOnce, false);
    NodeAssert.equal(probes, 3);
    console.log(
      "PASS a reset of the status connection rechecks the interface without rerunning the swap",
    );
  }
  if (target !== installed) NodeAssert.equal(NodeFS.existsSync(target), false);
  NodeAssert.equal(await signedBundle(installed), next);
  for (const file of ["desk.svg", "manifest.webmanifest", "favicon.ico"]) {
    NodeAssert.deepEqual(
      NodeFS.readFileSync(join(client, file)),
      NodeFS.readFileSync(join(installed, "Contents/Resources/apps/web/dist", file)),
    );
  }
  NodeAssert.equal(await signedBundle(app0), old);
  NodeAssert.deepEqual(NodeFS.readFileSync(front), after);
  NodeAssert.deepEqual(NodeFS.readFileSync(preview), previewAfter);
  const archive = NodePath.dirname(app0);
  const restore = join(archive, "恢复旧版.command");
  NodeAssert.equal(recoveryMatches(archive, installed, release), true);
  const helper = join(archive, "activate.mjs");
  const good = NodeFS.readFileSync(helper);
  NodeFS.appendFileSync(helper, "// changed");
  NodeAssert.equal(recoveryMatches(archive, installed, release), false);
  NodeFS.writeFileSync(helper, good);
  NodeAssert.equal(recoveryMatches(archive, installed, release), true);
  console.log("PASS recovery check detects a modified helper even with a valid old app");
  NodeChildProcess.execFileSync("/bin/zsh", ["-n", restore]);
  NodeChildProcess.execFileSync(restore, [], { encoding: "utf8", input: "NO\n" });
  NodeAssert.equal(await signedBundle(installed), next);
  console.log("PASS user can cancel the rollback tool without disk changes");
  const archived = await import(helper);
  await archived.activate({ ...opts, target: installed, source: app0, restore: true });
  if (target !== installed) NodeAssert.equal(NodeFS.existsSync(installed), false);
  NodeAssert.equal(await signedBundle(target), old);
  NodeAssert.equal(await signedBundle(app4), next);
  NodeAssert.deepEqual(NodeFS.readFileSync(front), before);
  NodeAssert.deepEqual(NodeFS.readFileSync(preview), previewBefore);
  console.log(
    "PASS archived recovery helper restored original app, kept the new version available",
  );
  await activate({ ...opts, source: app4, restore: true });
  NodeAssert.equal(await signedBundle(installed), next);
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
