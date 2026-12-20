// This zero-dependency bootstrap is launched via a private pipe by the Mac app.
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeReadline from "node:readline";
import * as NodeNet from "node:net";
import { base, live, localPort, origin, root, session, start } from "../start.mjs";
import { identityFor, probeRuntime } from "./runtime.mjs";
import { Workspace } from "./native/workspace.mjs";
import { safeIssue } from "./native/store.mjs";

function inUse(port) {
  return new Promise((resolve) => {
    const socket = NodeNet.createConnection({ host: "127.0.0.1", port });
    const finish = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(1500, () => finish(true));
    socket.once("connect", () => finish(true));
    socket.once("error", (error) => finish(error.code !== "ECONNREFUSED"));
  });
}

export async function serveDesktop(home = base, port = localPort, binaries = {}) {
  if (process.stdout.isTTY || process.stdin.isTTY) throw new Error("请从应用启动。");
  let owned,
    desktop,
    closing = false,
    starting = false,
    failures = 0,
    ready = false;
  const out = (event) => {
    if (!closing && !process.stdout.destroyed) process.stdout.write(JSON.stringify(event) + "\n");
  };
  const finish = () => {
    closing = true;
    void desktop?.close();
    process.stdin.destroy();
    if (owned?.exitCode === null && owned.signalCode === null) owned.kill("SIGTERM");
  };
  const inbox = NodeReadline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  inbox.on("line", (line) => {
    if (closing || line.length > 16_000_000) return;
    try {
      const reply = JSON.parse(line);
      if (reply?.type === "computerReply" && owned?.connected) owned.send(reply, () => undefined);
      if (reply?.type === "native" && desktop?.loaded) void desktop.receive(reply.action);
    } catch {
      /* A closed desktop never grants a pending request. */
    }
  });
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.once(signal, finish);
  process.stdin.once("end", finish);
  process.stdin.once("error", finish);
  process.stdout.once("error", finish);
  function lost() {
    if (closing || !desktop || desktop.closed) return;
    void desktop.close();
    ready = false;
    failures = 1;
    out({ type: "lost" });
  }
  async function connect() {
    if (closing || starting) return;
    starting = true;
    try {
      if (!(await live(port))) {
        if (await inUse(port)) throw new Error("本机端口正被使用。请核对已打开的工作台。");
        if (closing) return;
        owned = await start(home, port, binaries, out);
        if (closing) return finish();
      }
      // A browser launcher can own this port. Never pair on the icon alone.
      const liveVersion = await probeRuntime(port, identityFor(root));
      if (liveVersion !== "ok")
        throw new Error(
          liveVersion === "unavailable"
            ? "服务未就绪"
            : "本机版本不符。请打开「工作台 → 应用体检与升级」查看详情。",
        );
      if (!ready || !desktop || desktop.closed) {
        let link;
        for (let i = 0; i < 5 && !link && !closing; i++) {
          try {
            link = await session(home, port);
          } catch {
            await NodeTimersPromises.setTimeout(650);
          }
        }
        if (!link || !link.startsWith(origin(port) + "/pair#token="))
          throw new Error("无法连接本机工作台，请重试。");
        const { connect: pair, quotaSummary } = await import("./native/rpc.mjs");
        const rpc = await pair(link, port, lost);
        if (closing) return rpc.close();
        desktop = new Workspace({
          home,
          rpc,
          summary: quotaSummary,
          lost,
          emit: (event, data) => out({ type: "desktop", event, data }),
        });
        await desktop.open();
        if (closing) return finish();
        out({ type: "open", owned: !!owned?.connected });
        ready = true;
      } else {
        out({ type: "restored", owned: !!owned });
      }
      failures = 0;
    } catch (e) {
      const message = String(e?.message ?? "");
      out({
        type: "error",
        reason: message.startsWith("找不到 ")
          ? "未找到开发工具或应用资源。请检查 Codex、Antigravity 和应用安装。"
          : message.startsWith("本机端口") || message.startsWith("本机版本不符")
            ? message
            : message.startsWith("本机服务没有")
              ? message
              : safeIssue(e),
      });
      finish();
    } finally {
      starting = false;
    }
  }
  await connect();
  if (closing) return;
  // A separate browser launcher may own the service. Only take over after it exits.
  const watch = setInterval(async () => {
    if (closing || starting) return;
    if (await live(port)) {
      if (failures || !ready) await connect();
    } else if (++failures === 1) lost();
    else if (failures >= 2) await connect();
  }, 5500);
  watch.unref();
}
if (import.meta.main) await serveDesktop();
