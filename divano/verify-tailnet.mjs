import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeNet from "node:net";

// Replayed in the native launcher before it sanitizes its environment,
// and in Node when the host or service is launched directly.
export const unsafeLaunchCases = [
  [["--lan"], {}],
  [["--lan=false"], {}],
  [["--host=0.0.0.0"], {}],
  [["--host", "::"], {}],
  [["--bind=[::]"], {}],
  [["--listen", "192.168.1.1"], {}],
  [["--tailscale-serve-port=443"], {}],
  [[], { T3CODE_LAN: "on" }],
  [[], { T3CODE_LAN: "typo" }],
  [[], { T3CODE_LAN: "1" }],
  [[], { SINE_LAN: "1" }],
  [[], { T3CODE_HOST: "0.0.0.0" }],
  [[], { SINE_HOST: "::" }],
  [[], { SINE_REMOTE_BIND: "::" }],
  [[], { T3CODE_BOOTSTRAP_FD: "3" }],
  [[], { T3CODE_TAILSCALE_SERVE: "true" }],
  ...[
    "[::]",
    "0.0.0.0:80",
    "[0:0:0:0:0:0:0:0]:443",
    "::0",
    "::ffff:0.0.0.0",
    "[::ffff:0:0]",
    "000.000.000.000",
  ].map((HOST) => [[], { HOST }]),
];
export const unsafeSettingCases = [
  { lan: true },
  { "--lan": false },
  { host: "::" },
  { host: "0.0.0.0" },
  { network: { bind: "::" } },
  { network: { bind: "0.0.0.0" } },
  { server: { host: "192.168.0.1" } },
  { remoteApproval: { enabled: true } },
  { server: { network: { listen: "[::]:4222" } } },
  { network: { remoteApproval: { enabled: true } } },
];

// Run the exact same negative cases against clang output and the signed
// candidate. Never require a real VPN, a device, or a non-loopback listener.
export async function verifyTailnetHelper(helper) {
  const server = NodeNet.createServer();
  await new Promise((ok, fail) => server.once("error", fail).listen(0, "127.0.0.1", ok));
  try {
    const fd = server._handle.fd;
    NodeAssert.ok(Number.isInteger(fd) && fd >= 3);
    const check = (args, expected) => {
      const result = NodeChildProcess.spawnSync(helper, args, {
        stdio: ["ignore", "ignore", "ignore", fd],
        cwd: "/",
        env: {},
        timeout: 10000,
        killSignal: "SIGKILL",
      });
      NodeAssert.equal(result.error, undefined);
      NodeAssert.equal(result.status, expected);
    };
    check(["probe"], 0);
    check(["lo0", "127.0.0.1"], 1);
    check(["utun8", "127.0.0.1"], 1);
    check(["utun8", "100.64.0.1"], 1);
    check(["utun8", "0.0.0.0"], 1);
    check(["probe", "extra"], 1);
  } finally {
    await new Promise((done) => server.close(done));
  }
}
