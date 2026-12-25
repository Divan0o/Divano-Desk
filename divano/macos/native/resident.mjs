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
function verifyBundle(ownNode = true) {
  need(
    isBundledRoot(root) &&
      NodeFS.realpathSync.native(root) === root &&
      (!ownNode || process.execPath === NodePath.join(root, "../MacOS/node")),
    problem,
  );
  NodeChildProcess.execFileSync(
    "/usr/bin/codesign",
    ["--verify", "--deep", "--strict", NodePath.resolve(root, "../..")],
    { stdio: "ignore" },
  );
  need(
    digest(NodeFS.readFileSync(serverEntryFor(root))) === identityFor(root).serverEntry,
    problem,
  );
}
export function resident(home, port) {
  if (home !== base || port !== localPort || !isBundledRoot(root)) return false;
  const info = assertSafeStoreFile(file, problem);
  if (!info) return false;
  need(
    info.uid === process.getuid() &&
      (info.mode & 0o777) === 0o600 &&
      NodeFS.realpathSync.native(agents) === agents,
    problem,
  );
  validatePlist(root, NodeFS.readFileSync(file, "utf8"));
  return true;
}
export function verifyResident() {
  verifyBundle();
  launch("print", domain + "/" + label);
}
export async function stopResident(home, port) {
  if (!resident(home, port)) return;
  // Recovery runs the signed backup’s node against the current signed bundle.
  verifyBundle(false);
  if (await live(port)) need((await probeRuntime(port, identityFor(root), true)) === "ok", problem);
  launch("bootout", domain + "/" + label);
  const wal = NodePath.join(home, "sine-daemon/sine-daemon.sqlite-wal");
  for (let i = 0; i < 120; i++) {
    if (!(await live(port)) && !assertSafeStoreFile(wal, problem)?.size) {
      need(resident(home, port), problem);
      NodeFS.unlinkSync(file);
      return;
    }
    await NodeTimersPromises.setTimeout(250);
  }
  throw localError(problem);
}
export async function installResident(home, port, release) {
  need(home === base && port === localPort && !resident(home, port), problem);
  verifyBundle();
  const xml = agentPlist(root);
  validatePlist(root, xml);
  NodeFS.mkdirSync(agents, { recursive: true, mode: 0o700 });
  need(
    NodeFS.realpathSync.native(agents) === agents &&
      NodeFS.statSync(agents).uid === process.getuid(),
    problem,
  );
  await release();
  need(!(await live(port)), problem);
  NodeFS.writeFileSync(file, xml, { mode: 0o600, flag: "wx", flush: true });
  try {
    launch("bootstrap", domain, file);
  } catch {
    if (resident(home, port)) NodeFS.unlinkSync(file);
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
