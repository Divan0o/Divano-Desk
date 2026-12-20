import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeFS from "node:fs";
import * as NodeUtil from "node:util";
import * as NodeTimersPromises from "node:timers/promises";

const { execFile, spawn } = NodeChildProcess;
const { fileURLToPath } = NodeURL;
const { dirname, join, resolve } = NodePath;
const { homedir } = NodeOS;
const { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } = NodeFS;
const { promisify } = NodeUtil;
const { setTimeout: wait } = NodeTimersPromises;

process.umask(0o077);
export const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const base = join(homedir(), "Library/Application Support/Divano Desk T3");
const cli = join(root, "apps/server/dist/bin.mjs");
export const localPort = 41873;
export function codexBinary() {
  const local = join(base, "runtime/codex-cli/node_modules/.bin/codex");
  return existsSync(local) ? local : join(homedir(), ".local/bin/codex");
}
export const origin = (port) => "http://127.0.0.1:" + port;
const exec = promisify(execFile);
const envFor = (home) => ({
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(HOME|USER|LOGNAME|SHELL|TMPDIR|LANG|LC_.*|__CF_USER_TEXT_ENCODING|SSH_AUTH_SOCK|TERM|https?_proxy|HTTPS?_PROXY|ALL_PROXY|all_proxy)$/.test(
        key,
      ),
    ),
  ),
  PATH: [
    dirname(process.execPath),
    join(homedir(), ".local/bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ].join(":"),
  NO_PROXY: "127.0.0.1,localhost",
  no_proxy: "127.0.0.1,localhost",
  T3CODE_HOME: home,
  T3CODE_TELEMETRY_ENABLED: "false",
  T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "false",
  DIVANO_DESK: "local",
  NO_COLOR: "1",
});

export function configure(home, binaries = {}) {
  const dir = join(home, "userdata");
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(home, "Workspace"), { recursive: true });
  const file = join(dir, "settings.json");
  const cfg = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const codex = binaries.codex ?? codexBinary();
  const agy = binaries.agy ?? join(base, "runtime/agy");
  for (const bin of [codex, agy, cli, join(root, "apps/web/dist/index.html")])
    if (!existsSync(bin)) throw new Error("找不到 " + bin);
  // This settings file belongs only to this fork. Keep unrelated project preferences on relaunch.
  const settings = {
    ...cfg,
    promptSuggestionsEnabled: false,
    backgroundCompactionEnabled: false,
    idleCompaction: "off",
    defaultRuntimeMode: "approval-required",
    enableAgentBrowserAccess: false,
    enableAgentDeviceAccess: false,
    enablePreviewTunnel: false,
    autoResumeLimitedThreads: false,
    continueThreadsAfterServerUpdate: false,
    githubStarPromptDismissed: true,
    enableProviderUpdateChecks: false,
    autoUpdateProviders: false,
    branchNamingMode: "static",
    branchNamePrefix: "codex",
    fallbackModelSelection: null,
    providerInstances: {
      codex: {
        driver: "codex",
        enabled: true,
        usageAccess: "denied",
        quotaAccess: cfg.providerInstances?.codex?.quotaAccess !== false,
        config: {
          enabled: true,
          binaryPath: codex,
          launchArgs: "-c features.multi_agent=false -c model_provider=openai",
        },
      },
      antigravity: {
        driver: "antigravity",
        enabled: true,
        usageAccess: "denied",
        quotaAccess: cfg.providerInstances?.antigravity?.quotaAccess !== false,
        config: { enabled: true, binaryPath: agy, authMethod: "oauth-personal" },
      },
      claudeAgent: { driver: "claudeAgent", enabled: false, config: { enabled: false } },
    },
  };
  writeFileSync(file + ".new", JSON.stringify(settings, null, 2) + "\n", { mode: 0o600 });
  renameSync(file + ".new", file);
}
export async function live(port) {
  const res = await fetch(origin(port) + "/desk.svg", { signal: AbortSignal.timeout(1500) }).catch(
    () => undefined,
  );
  return res?.ok && /#(?:bbf576|006047)/iu.test(await res.text());
}
export async function session(home, port) {
  const { stdout } = await exec(
    process.execPath,
    [cli, "pair", "--base-dir", home, "--ttl", "2m", "--label", "Sine"],
    {
      cwd: join(home, "Workspace"),
      env: envFor(home),
      timeout: 16000,
    },
  );
  const address = stdout.match(/Pairing URL:\s*(https?:\/\/[^\s]+)/)?.[1];
  if (!address || new URL(address).origin !== origin(port) || !address.includes("#token="))
    throw new Error("没有获取到本机工作台的一次性地址");
  return address;
}
export async function start(home, port, binaries = {}, computer) {
  configure(home, binaries);
  const child = spawn(
    process.execPath,
    [cli, "--base-dir", home, "--host", "127.0.0.1", "--port", String(port), "--no-browser"],
    {
      cwd: join(home, "Workspace"),
      env: envFor(home),
      stdio: computer ? ["ignore", "pipe", "pipe", "ipc"] : ["ignore", "pipe", "pipe"],
    },
  );
  if (computer)
    child.on("message", (event) => {
      if (event?.type === "computer") computer(event);
    });
  let exit;
  child.once("exit", (code) => {
    exit = code;
  });
  for (const out of [child.stdout, child.stderr])
    out.on("data", (buf) => {
      const text = String(buf);
      if (
        child.exitCode === null &&
        !child.killed &&
        /error|fail|exception/i.test(text) &&
        !/token|pair|credential|authorization|https?:|login/i.test(text)
      )
        console.error(text.trim().slice(0, 420));
    });
  try {
    for (let i = 0; i < 180; i++) {
      if (exit !== undefined) throw new Error("工作台进程已退出，请查看本机日志");
      if (await live(port)) return child;
      await wait(350);
    }
    throw new Error("本机服务启动超时");
  } catch (e) {
    child.kill("SIGTERM");
    throw e;
  }
}
// The standalone launcher opens only the installed Mac application.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const current = join(homedir(), "Applications/Sine.app");
  const app = existsSync(current) ? current : join(homedir(), "Applications/Divano Desk.app");
  if (!existsSync(app)) {
    console.error("请先安装 Sine。");
    process.exitCode = 1;
  } else {
    await exec("/usr/bin/open", [app]);
  }
}
