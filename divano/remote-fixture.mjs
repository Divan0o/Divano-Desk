import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttps from "node:https";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import { fixture } from "./bot-fixture.mjs";
import { privatePort, RemoteApproval } from "../apps/sine/src/remote/listener.ts";
import { certificateMaterial, endpoint, stillBound } from "../apps/sine/src/remote/tailnet.ts";

const ip = "100.70.2.3";
const family = "IPv4";
const nic = { address: ip, family, internal: false };
const net = { utun8: [nic] };
const identity = {
  BackendState: "Running",
  Self: { Online: true, ID: "n123", DNSName: "mac.demo.ts.net.", TailscaleIPs: [ip] },
  CertDomains: ["mac.demo.ts.net"],
};
function grants(f) {
  const codes = new Map(),
    markers = new Set();
  return {
    allowed: true,
    async issue() {
      const id = NodeCrypto.randomUUID(),
        code = NodeCrypto.randomBytes(12)
          .toString("hex")
          .replace(/[01]/gu, "X")
          .slice(0, 12)
          .toUpperCase();
      codes.set(id, code);
      return { id, code, expiresAt: f.now + 120000 };
    },
    async revoke(id) {
      codes.delete(id);
    },
    async consume(code) {
      for (const [id, current] of codes) if (current === code) return codes.delete(id);
      return false;
    },
    async mark(key) {
      if (markers.has(key)) return false;
      markers.add(key);
      return true;
    },
  };
}
const peer = "100.99.22.3";
const nonce = (now) => now + "." + NodeCrypto.randomUUID();
const dns = "mac.demo.ts.net";
const base = "/remote-approval/v1/";
let cert, key;
NodeTest.before(() => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sine-private-"));
  try {
    NodeFS.writeFileSync(
      NodePath.join(root, "ssl.cnf"),
      `[req]
distinguished_name=dn
x509_extensions=ext
[dn]
[ext]
subjectAltName=DNS:${dns}
`,
    );
    NodeChildProcess.execFileSync(
      "/usr/bin/openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-keyout",
        "tls.key",
        "-out",
        "test.crt",
        "-subj",
        "/CN=" + dns,
        "-config",
        "ssl.cnf",
      ],
      { cwd: root, stdio: "ignore" },
    );
    cert = NodeFS.readFileSync(NodePath.join(root, "test.crt"));
    key = NodeFS.readFileSync(NodePath.join(root, "tls.key"));
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});
NodeTest.after(() => key?.fill(0));

// Exercise the production HTTPS listener, parser, streams and SQLite engine.
// Only the NIC, CLI, persisted credential adapter and provider are synthetic.
// Translate the requested private endpoint at the test socket boundary only.
const temporaryPem = () => Buffer.concat([cert, key]);
function rig(t) {
  const f = fixture(t);
  f.now = new NodeCrypto.X509Certificate(cert).validFromDate.getTime() + 1000;
  const physical = NodeHttps.Server.prototype.listen;
  const binding = endpoint(identity, net);
  const state = {
    f,
    elapsed: 0,
    bindings: [],
    interfaces: net,
    identity,
    refresh: async () => {},
    pin: true,
  };
  t.mock.method(NodeHttps.Server.prototype, "listen", function (options, done) {
    state.bindings.push([options.host, options.port]);
    NodeAssert.equal(options.host, ip);
    NodeAssert.equal(options.port, privatePort);
    const address = this.address.bind(this);
    const translate = (socket) =>
      Object.defineProperties(socket, {
        localAddress: { value: ip, configurable: true },
        remoteAddress: { value: peer, configurable: true },
      });
    this.prependListener("connection", translate);
    this.prependListener("secureConnection", translate);
    state.server = this;
    return physical.call(this, { ...options, host: "127.0.0.1", port: 0 }, () => {
      state.port = address().port;
      this.address = () => ({ address: ip, port: privatePort, family });
      done();
    });
  });
  const network = {
    async inspect() {
      await state.onInspect?.();
      return endpoint(state.identity, state.interfaces);
    },
    connected(b) {
      return stillBound(b, state.interfaces);
    },
    async certificate(b) {
      return certificateMaterial(temporaryPem(), b, f.now);
    },
    bind(_server, b) {
      NodeAssert.deepEqual(b, binding);
      NodeAssert.ok(state.pin);
    },
  };
  const auth = grants(f);
  const app = new RemoteApproval(
    {
      engine: f.engine(),
      elapsed: () => state.elapsed,
      refresh: (signal) => state.refresh(signal),
    },
    auth,
    network,
  );
  t.after(() => app.close());
  const manage = (op, body = {}, signal = new AbortController().signal) =>
    app.manage(op, body, signal);
  const call = (path, body, options = {}) =>
    new Promise((resolve, reject) => {
      const data = body ? JSON.stringify(body) : "";
      const request = NodeHttps.request(
        {
          host: "127.0.0.1",
          port: state.port,
          ca: cert,
          servername: dns,
          agent: false,
          method: body ? "POST" : "GET",
          path: path.startsWith("/") ? path : base + path,
          headers: {
            host: dns + ":" + privatePort,
            origin: "https://" + dns + ":" + privatePort,
            ...(body
              ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) }
              : {}),
            ...(state.token
              ? { authorization: "Bearer " + state.token, "x-sine-nonce": nonce(f.now) }
              : {}),
            ...options.headers,
          },
        },
        (res) => {
          const status = res.statusCode;
          res.setEncoding("utf8");
          if (options.stream && status === 200) {
            const queue = [],
              waiting = [];
            const closed = new Promise((finish) => res.once("close", finish));
            res.on("error", () => {});
            let buffer = "";
            res.on("data", (chunk) => {
              buffer += chunk;
              while (buffer.includes("\n")) {
                const i = buffer.indexOf("\n");
                const frame = JSON.parse(buffer.slice(0, i));
                buffer = buffer.slice(i + 1);
                const next = waiting.shift();
                if (next) next(frame);
                else queue.push(frame);
              }
            });
            resolve({
              status,
              headers: res.headers,
              next: () =>
                queue.length
                  ? Promise.resolve(queue.shift())
                  : new Promise((done) => waiting.push(done)),
              closed,
              close: () => res.destroy(),
            });
            return;
          }
          let raw = "";
          res.on("data", (part) => (raw += part));
          res.on("error", reject);
          res.on("end", () => {
            resolve({
              status,
              headers: res.headers,
              body: res.headers["content-type"]?.startsWith("application/json")
                ? JSON.parse(raw)
                : raw,
            });
          });
        },
      );
      request.on("error", reject);
      request.end(data);
    });
  const enable = async () => {
    const result = await manage("createPairSession", { enable: true });
    NodeAssert.ok(result.ok, result.issue);
    return result.pair;
  };
  const pair = async (p) => {
    const result = await call("pair/exchange", { code: (p ?? (await enable())).code });
    NodeAssert.equal(result.status, 200);
    state.token = result.body.token;
    return result.body;
  };
  const stream = async (cursor) => {
    const c = cursor ?? (await call("inbox")).body;
    return call("events?daemon_epoch=" + c.daemon_epoch + "&after_seq=" + c.cursor_seq, null, {
      stream: true,
    });
  };
  // Advance both clocks while the health monitor remains active.
  const advance = async (ms) => {
    while (ms > 0) {
      const step = Math.min(ms, 2000);
      f.now += step;
      state.elapsed += step;
      ms -= step;
      await app.live.pulse();
    }
  };
  return Object.assign(state, { manage, call, enable, pair, stream, advance, auth });
}

export { rig, grants, ip, nic, net, identity, peer, nonce, dns, cert, temporaryPem };
