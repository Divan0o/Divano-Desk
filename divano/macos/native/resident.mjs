import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import { base, codexBinary, configure, live, localPort, root, serviceEnv } from "../../start.mjs";
import { digest, identityFor, isBundledRoot, probeRuntime, serverEntryFor } from "../runtime.mjs";
import { assertSafeStoreFile, need, localError } from "./store.mjs";

const label = "com.divano.sine.daemon";
const problem = "常驻服务未完成切换，请检查本机应用签名与登录项。";
const domain = "gui/" + process.getuid();
const agents = NodePath.join(NodeOS.homedir(), "Library/LaunchAgents");
const file = NodePath.join(agents, label + ".plist");
const launch = (...args) =>
  NodeChildProcess.execFileSync("/bin/launchctl", args, { stdio: "ignore", timeout: 30000 });
export function agentPlist(resources) {
  need(
    isBundledRoot(resources) &&
      NodePath.isAbsolute(resources) &&
      NodePath.resolve(resources) === resources &&
      !/[\x00-\x1f]/u.test(resources),
    problem,
  );
  const escape = (s) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const args = [
    NodePath.join(resources, "../MacOS/node"),
    NodePath.join(resources, "divano/macos/native/resident.mjs"),
  ];
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>Label</key><string>' +
    label +
    "</string><key>ProgramArguments</key><array>" +
    args.map((x) => "<string>" + escape(x) + "</string>").join("") +
    "</array><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ExitTimeOut</key><integer>30</integer><key>ThrottleInterval</key><integer>10</integer></dict></plist>\n"
  );
}
export function validatePlist(resources, xml) {
  need(xml === agentPlist(resources), problem);
  NodeChildProcess.execFileSync("/usr/bin/plutil", ["-lint", "-"], {
    input: xml,
    stdio: ["pipe", "ignore", "ignore"],
  });
}
function verifyBundle(ownNode = true, resources = root) {
  need(
    isBundledRoot(resources) &&
      NodeFS.realpathSync.native(resources) === resources &&
      (!ownNode || process.execPath === NodePath.join(resources, "../MacOS/node")),
    problem,
  );
  NodeChildProcess.execFileSync(
    "/usr/bin/codesign",
    ["--verify", "--deep", "--strict", NodePath.resolve(resources, "../..")],
    { stdio: "ignore" },
  );
  need(
    digest(NodeFS.readFileSync(serverEntryFor(resources))) === identityFor(resources).serverEntry,
    problem,
  );
}
function eligible(home, port) {
  return home === base && port === localPort && isBundledRoot(root);
}
function parkedRecord() {
  const path = NodePath.join(base, "sine-daemon/resident.paused");
  const info = assertSafeStoreFile(path, problem);
  if (!info) return null;
  need(
    info.uid === process.getuid() && (info.mode & 0o7777) === 0o600 && info.size <= 16384,
    problem,
  );
  const xml = NodeFS.readFileSync(path, "utf8");
  residentPlan(root, xml, null);
  return path;
}
function readRecord() {
  const info = assertSafeStoreFile(file, problem);
  if (!info) return null;
  need(
    info.uid === process.getuid() &&
      (info.mode & 0o7777) === 0o600 &&
      info.size <= 16384 &&
      NodeFS.realpathSync.native(agents) === agents,
    problem,
  );
  return NodeFS.readFileSync(file, "utf8");
}

function registration() {
  const result = NodeChildProcess.spawnSync("/bin/launchctl", ["print", domain + "/" + label], {
    timeout: 5000,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 262144,
  });
  if (result.status === 113 && result.stderr?.includes("Could not find service")) return null;
  need(result.status === 0 && !result.error, problem);
  return result.stdout;
}

function recordSource(xml) {
  const candidate = xml.match(
    /<string>([^<]+)\/divano\/macos\/native\/resident\.mjs<\/string>/u,
  )?.[1];
  need(candidate, problem);
  const source = candidate.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
  validatePlist(source, xml);
  return source;
}

// Only recognize our canonical two-argument form. A different application
// location is repairable; a changed command or foreign job must fail closed.
export function residentPlan(resources, xml, registration) {
  if (xml === null) {
    need(registration === null, problem);
    return { loaded: false, repair: false };
  }
  const source = recordSource(xml);
  const loaded = registration !== null;
  if (loaded) {
    const lines = registration.split("\n").map((line) => line.trim());
    const binary = NodePath.join(source, "../MacOS/node");
    const start = lines.indexOf("arguments = {");
    need(
      lines.includes("path = " + file) &&
        lines.includes("program = " + binary) &&
        start >= 0 &&
        lines[start + 1] === binary &&
        lines[start + 2] === NodePath.join(source, "divano/macos/native/resident.mjs") &&
        lines[start + 3] === "}",
      problem,
    );
  }
  return { loaded, repair: !loaded || source !== resources };
}

export function residentStatus(home, port, ownNode = true) {
  if (!eligible(home, port)) return { loaded: false, repair: false };
  const state = residentPlan(root, readRecord(), registration());
  if (!state.loaded && parkedRecord()) state.repair = true;
  if (state.loaded || state.repair) verifyBundle(ownNode);
  return state;
}

export async function connectionPlan(home, port) {
  const state = residentStatus(home, port);
  if (state.loaded && state.repair) {
    const xml = readRecord();
    const previous = recordSource(xml);
    const executable = NodePath.join(previous, "../MacOS/node");
    if (NodeFS.lstatSync(executable, { throwIfNoEntry: false })) {
      verifyBundle(false, previous);
      need(identityFor(previous).serverEntry === identityFor(root).serverEntry, problem);
    } else {
      // An exact registration that points at a vanished executable and has
      // no process can be retired. Never stop a live, unverified service.
      need(!(await live(port)), problem);
      const description = registration();
      need(
        readRecord() === xml &&
          residentPlan(root, xml, description).loaded &&
          !/^\s*pid = /mu.test(description),
        problem,
      );
      launch("bootout", domain + "/" + label);
      need(registration() === null, problem);
      return { loaded: false, repair: true };
    }
  }
  return state;
}

export function resident(home, port) {
  if (!eligible(home, port)) return false;
  const xml = readRecord();
  if (!xml) return false;
  validatePlist(root, xml);
  return true;
}

// Leave an opt-in record in place throughout the swap. Only restore a service
// that was actually loaded. An unloaded login item may have been disabled by
// the operator, and must never be bootstrapped as a side effect of opening Sine.
export async function suspendRegistration({ validate, unload, drained, reload }) {
  await validate();
  await unload();
  try {
    await drained();
  } catch {
    await reload();
    throw localError(problem);
  }
  let restored = false;
  return async () => {
    if (restored) return;
    await reload();
    restored = true;
  };
}

function removeRecord(xml) {
  need(xml && readRecord() === xml && registration() === null, problem);
  NodeFS.unlinkSync(file);
}
function pause(home, port, xml) {
  return suspendRegistration({
    async validate() {
      verifyBundle(false);
      need(readRecord() === xml && residentPlan(root, xml, registration()).loaded, problem);
      if (await live(port))
        need((await probeRuntime(port, identityFor(root), true)) === "ok", problem);
    },
    unload: () => launch("bootout", domain + "/" + label),
    async drained() {
      const wal = NodePath.join(home, "sine-daemon/sine-daemon.sqlite-wal");
      for (let i = 0; i < 120; i++) {
        if (
          !(await live(port)) &&
          registration() === null &&
          !assertSafeStoreFile(wal, problem)?.size
        ) {
          need(readRecord() === xml, problem);
          return;
        }
        await NodeTimersPromises.setTimeout(250);
      }
      throw localError(problem);
    },
    async reload() {
      need(readRecord() === xml && registration() === null && !(await live(port)), problem);
      if (!NodeFS.existsSync(NodePath.join(root, "divano/macos/native/resident.mjs"))) {
        // A pre-resident rollback has no matching executable. Keep the
        // preference outside LaunchAgents, never bootstrap the old binary.
        const parked = NodePath.join(home, "sine-daemon/resident.paused");
        need(!assertSafeStoreFile(parked, problem), problem);
        NodeFS.writeFileSync(parked, xml, { flag: "wx", mode: 0o600, flush: true });
        removeRecord(xml);
        return;
      }
      verifyBundle(false);
      validatePlist(root, xml);
      launch("bootstrap", domain, file);
    },
  });
}
export function prepareResidentSwitch(home, port) {
  const state = residentStatus(home, port, false);
  if (!state.loaded) return null;
  need(!state.repair, problem);
  const xml = readRecord();
  return () => pause(home, port, xml);
}

export async function stopResident(home, port) {
  if (!eligible(home, port)) return;
  const xml = readRecord();
  const { loaded, repair } = residentStatus(home, port);
  if (!loaded && !repair) return;
  const resume = loaded ? await pause(home, port, xml) : null;
  try {
    if (xml) removeRecord(xml);
    const parked = parkedRecord();
    if (parked) NodeFS.unlinkSync(parked);
  } catch {
    await resume?.();
    throw localError(problem);
  }
}
export async function installResident(home, port, release) {
  need(eligible(home, port), problem);
  verifyBundle();
  const previous = readRecord();
  need(!residentPlan(root, previous, registration()).loaded, problem);
  const xml = agentPlist(root);
  validatePlist(root, xml);
  NodeFS.mkdirSync(agents, { recursive: true, mode: 0o700 });
  need(
    NodeFS.realpathSync.native(agents) === agents &&
      NodeFS.statSync(agents).uid === process.getuid(),
    problem,
  );
  await release();
  need(!(await live(port)) && registration() === null && readRecord() === previous, problem);
  if (previous) removeRecord(previous);
  try {
    NodeFS.writeFileSync(file, xml, { mode: 0o600, flag: "wx", flush: true });
    launch("bootstrap", domain, file);
    const parked = parkedRecord();
    if (parked) NodeFS.unlinkSync(parked);
  } catch {
    if (registration() === null) {
      if (readRecord() === xml) removeRecord(xml);
      if (previous) NodeFS.writeFileSync(file, previous, { flag: "wx", mode: 0o600, flush: true });
    }
    throw localError(problem);
  }
}
// execve keeps the daemon itself under launchd. SIGTERM reaches the scoped
// Effect runtime directly, including the SQLite checkpoint finalizer.
if (import.meta.main) {
  try {
    process.umask(0o077);
    need(resident(base, localPort) && !(await live(localPort)), problem);
    verifyBundle();
    configure(base);
    process.chdir(NodePath.join(base, "Workspace"));
    process.execve(
      process.execPath,
      [
        process.execPath,
        "--max-semi-space-size=4",
        serverEntryFor(root),
        "--base-dir",
        base,
        "--host",
        "127.0.0.1",
        "--port",
        String(localPort),
        "--no-browser",
      ],
      serviceEnv(base, codexBinary()),
    );
  } catch {
    process.exitCode = 1;
  }
}
