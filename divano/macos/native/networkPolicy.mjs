import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { localError, need, assertSafeStoreFile } from "./store.mjs";

const denied = "网络设置不安全，已拒绝启动。请移除局域网、通配监听或远程覆盖配置。";
const off = (v) =>
  v === undefined ||
  v === false ||
  v === 0 ||
  (typeof v === "string" && /^(?:false|0|off|no)?$/iu.test(v.trim()));
const local = (v) => v === undefined || v === "127.0.0.1";
const wildcard = /^(?:0\.0\.0\.0|::|\[::\]|0:0:0:0:0:0:0:0|\*)(?::\d+)?$/u;

// Check inputs before either the launcher or shared CLI precedence can hide a conflict.
export function guardNetwork(args, env, config = {}) {
  for (const [i, arg] of args.entries()) {
    need(
      !/^--(?:lan|tailscale-serve|tailscale-serve-port)(?:=|$)/iu.test(arg) &&
        !wildcard.test(arg.slice(arg.indexOf("=") + 1).trim()),
      denied,
    );
    if (/^--(?:host|bind|listen)(?:=|$)/iu.test(arg))
      need(
        (arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : args[i + 1]) === "127.0.0.1",
        denied,
      );
  }
  for (const [key, value] of Object.entries(env)) {
    if (
      /^(?:T3CODE|SINE|DIVANO)(?:_(?:REMOTE|REMOTE_APPROVAL|BOT|SERVER))?_(?:LAN|TAILSCALE_SERVE|TAILSCALE_SERVE_ENABLED|REMOTE_ENABLED|REMOTE_APPROVAL|REMOTE_APPROVAL_ENABLED)$/u.test(
        key,
      )
    )
      need(off(value), denied);
    if (
      /^(?:T3CODE|SINE|DIVANO)(?:_(?:REMOTE|REMOTE_APPROVAL|BOT|SERVER))?_(?:HOST|BIND|BIND_ADDRESS|LISTEN|LISTEN_ADDRESS|ADDRESS|BIND_HOST|LISTEN_HOST)$/u.test(
        key,
      )
    )
      need(local(value), denied);
    if (/^(?:HOST|BIND|LISTEN|BIND_ADDRESS|LISTEN_ADDRESS)$/u.test(key))
      need(!wildcard.test(String(value).trim()), denied);
  }
  need(
    off(env.LAN) &&
      env.T3CODE_BOOTSTRAP_FD === undefined &&
      env.T3CODE_TAILSCALE_SERVE_PORT === undefined,
    denied,
  );
  for (const part of [
    config,
    config?.network,
    config?.server,
    config?.remote,
    config?.remoteApproval,
  ]) {
    if (part === undefined || (part === false && part !== config)) continue;
    need(
      part && typeof part === "object" && !Array.isArray(part) && !Object.hasOwn(part, "--lan"),
      denied,
    );
    for (const key of [
      "host",
      "bind",
      "address",
      "bindAddress",
      "listen",
      "listenAddress",
      "remoteHost",
      "bind_host",
      "listen_host",
      "listen_address",
      "bind_address",
      "bindHost",
      "listenHost",
      "--host",
    ])
      need(local(part[key]), denied);
    for (const key of [
      "lan",
      "tailscaleServe",
      "tailscaleServeEnabled",
      "remoteEnabled",
      "remoteApprovalEnabled",
      "lanEnabled",
      "remote_approval_enabled",
    ])
      need(off(part[key]), denied);
  }
  need(off(config?.remoteApproval?.enabled) && off(config?.remote?.enabled), denied);
}

export function guardSettings(home) {
  try {
    const file = NodePath.join(home, "userdata", "settings.json");
    const settings = assertSafeStoreFile(file, denied)
      ? JSON.parse(NodeFS.readFileSync(file, "utf8"))
      : {};
    guardNetwork([], {}, settings);
    return settings;
  } catch {
    throw localError(denied);
  }
}
