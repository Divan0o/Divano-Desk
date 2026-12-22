// Exercise the production bootstrap and private pipe with isolated HOME and offline peers.
// No application launch, production pairing, live token or installed provider access.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeFS from "node:fs";
import * as NodeReadline from "node:readline";
import * as NodeNet from "node:net";
import * as NodeEvents from "node:events";
import * as NodeAssert from "node:assert";
import { providerFixtures } from "./verify-providers.mjs";

const { strict: assert } = NodeAssert;
const app = process.argv[2];
assert(app && NodePath.isAbsolute(app) && app.endsWith(".app"));
NodeChildProcess.execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
const dir = NodePath.join(app, "Contents/Resources");
const runtime = NodePath.join(app, "Contents/MacOS/node");
const output = NodeChildProcess.execFileSync(
  "/usr/bin/otool",
  ["-L", NodePath.join(app, "Contents/MacOS/DivanoDesk")],
  { encoding: "utf8" },
);
assert(!output.includes("WebKit.framework"));
const assets = NodePath.join(dir, "apps/web/dist");
assert(
  !NodeFS.readdirSync(assets, { recursive: true }).some(
    (file) => file.endsWith(".js") || file.endsWith(".mjs"),
  ),
);
assert(!NodeFS.existsSync(NodePath.join(dir, "divano/macos/bridge.js")));
const marker = NodeFS.readFileSync(NodePath.join(assets, "index.html"), "utf8");
assert(marker.includes("sine-native") && !marker.includes("<script"));
console.log("PASS signed native client without WebKit linkage or web renderer assets");
const reservation = NodeNet.createServer();
reservation.listen(0, "127.0.0.1");
await NodeEvents.once(reservation, "listening");
const port = reservation.address().port;
const home = NodeFS.mkdtempSync(NodePath.join(NodeFS.realpathSync(NodeOS.tmpdir()), "sine-pipe-"));
const { fake, testAgy, calls } = providerFixtures(home);
let child, end;
try {
  reservation.close();
  await NodeEvents.once(reservation, "close");
  const boot =
    'import {serveDesktop} from "./divano/macos/host.mjs"; await serveDesktop(process.env.HOME,' +
    port +
    "," +
    JSON.stringify({ codex: fake, agy: testAgy }) +
    ");";
  // Release the host stdin in the launch gap, then immediately reuse the exact same port.
  // The child belongs to this test and starts with a throwaway HOME, including the CLI fixtures.
  for (const delay of [0, 70, 260, 750]) {
    const probe = NodeChildProcess.spawn(runtime, ["--input-type=module", "-e", boot], {
      cwd: dir,
      env: { HOME: home, TMPDIR: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    probe.stderr.resume();
    probe.stdout.resume();
    probe.stdin.on("error", () => {});
    const closed = NodeEvents.once(probe, "exit");
    const timeout = setTimeout(() => {
      if (probe.exitCode === null) probe.kill("SIGTERM");
    }, 12000);
    try {
      await new Promise((ok) => setTimeout(ok, delay));
      probe.stdin.end();
      const [code, signal] = await closed;
      assert.equal(signal, null);
      assert.equal(code, 0);
    } finally {
      clearTimeout(timeout);
    }
    const free = NodeNet.createServer();
    free.listen(port, "127.0.0.1");
    await NodeEvents.once(free, "listening");
    await new Promise((ok) => free.close(ok));
  }
  console.log("PASS 4 mid-start host EOFs release the same loopback port before relaunch");
  child = NodeChildProcess.spawn(runtime, ["--input-type=module", "-e", boot], {
    cwd: dir,
    env: { HOME: home, TMPDIR: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  end = NodeEvents.once(child, "exit");
  child.stderr.on("data", (d) => process.stderr.write(String(d).slice(0, 390)));
  const input = NodeReadline.createInterface({ input: child.stdout });
  let state,
    ready = false,
    nonce = crypto.randomUUID(),
    started = false,
    readContext = false,
    flushToken = crypto.randomUUID(),
    flushRevision = crypto.randomUUID(),
    flushSent = false,
    flushConfirmed = false,
    finished = false;
  const profile = {
    id: crypto.randomUUID(),
    name: "Local fixture",
    model: "offline-only",
    base: "http://127.0.0.1:1",
    protocol: "chat",
    levels: ["high"],
  };
  const post = (action) => child.stdin.write(JSON.stringify({ type: "native", action }) + "\n");
  const timeout = setTimeout(() => child.stdin.end(), 45_000);
  timeout.unref();
  for await (const line of input) {
    const packet = JSON.parse(line);
    assert(!line.includes("/pair#token=") && !line.includes("wsTicket="));
    if (packet.type === "error" || packet.event === "issue")
      throw Error(packet.reason || packet.data.text);
    if (packet.type === "open") {
      assert(packet.owned);
      ready = true;
      post({ op: "hello", profiles: [profile], archive: { enabled: false } });
    }
    if (packet.event === "state") {
      assert(ready, "a pre-open snapshot could consume a reconnecting draft");
      assert(
        packet.data.models.some((model) => model.id === "api:" + profile.id + "/" + profile.model),
        "the first and subsequent snapshots must include the profiles from hello",
      );
      state = packet.data;
      if (ready && !started && state.models.some((m) => m.model === "gpt-test")) {
        started = true;
        const html = await (await fetch("http://127.0.0.1:" + port + "/")).text();
        assert.equal(html, marker);
        post({
          op: "begin",
          id: "",
          nonce,
          text: "离线模拟",
          project: state.scratch,
          mode: "direct",
          route: { member: "codex", model: "gpt-test" },
        });
      }
      if (started && !readContext && state.rows.at(-1)?.state === "completed") {
        assert.equal(state.rows.length, 2);
        assert.match(state.rows[1].body, /隔离回放已完成/u);
        readContext = true;
        post({
          op: "context",
          id: state.id,
          mode: "direct",
          project: state.project,
          route: { member: "codex", model: "gpt-test" },
          assistant: state.primary,
          nonce,
        });
      }
    }
    if (packet.event === "context") {
      const report = packet.data;
      assert.equal(report.id, state.id);
      assert(report.items.some((i) => i.kind === "reply" && i.anchor === state.rows[1].id));
      assert(report.token);
      post({
        op: "applyContext",
        id: state.id,
        mode: "direct",
        project: state.project,
        route: { member: "codex", model: "gpt-test" },
        assistant: state.primary,
        nonce,
        choice: { token: report.token, mode: "empty", pins: [], items: [] },
      });
    }
    if (packet.event === "contextApplied") {
      assert.equal(packet.data.choice.mode, "empty");
      flushSent = true;
      post({
        op: "draft",
        id: state.id,
        text: "验收退出前草稿",
        project: state.project,
        assistant: state.primary,
        draftRevision: flushRevision,
        flushToken,
      });
    }
    if (packet.event === "draftFlushed") {
      assert(flushSent);
      assert.equal(packet.data.flushToken, flushToken);
      assert.equal(packet.data.id, state.id);
      assert.equal(packet.data.draftRevision, flushRevision);
      assert.equal("text" in packet.data, false);
      assert(!line.includes("验收退出前草稿"));
      flushConfirmed = true;
      finished = true;
      break;
    }
    if (packet.event === "prepared") {
      assert.equal(packet.data.nonce, nonce);
      post({ op: "dispatch", nonce, token: packet.data.token });
    }
  }
  clearTimeout(timeout);
  assert(finished && flushConfirmed, "No signed round trip or draft flush confirmation");
  assert.equal(NodeFS.readFileSync(calls, "utf8").split("turn/start").length, 2);
  console.log(
    "PASS cold boot + hello profiles before broadcast + private pipe + signed runtime + isolated Codex mock + inline reply + context preview and draft + draftFlushed receipt + exactly one dispatch",
  );
} finally {
  if (child?.exitCode === null) {
    child.stdin.end();
    const timer = setTimeout(() => {
      if (child.exitCode === null) child.kill("SIGTERM");
    }, 8000);
    timer.unref();
    await end;
    clearTimeout(timer);
  }
  NodeFS.rmSync(home, { recursive: true, force: true });
}
