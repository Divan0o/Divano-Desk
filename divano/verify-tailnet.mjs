import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeNet from "node:net";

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
