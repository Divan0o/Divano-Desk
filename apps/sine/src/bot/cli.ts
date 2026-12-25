import { NodeChildProcess, NodeCrypto, NodeFS, NodeNet, NodePath } from "./platform.ts";
import { authorized, jobFor } from "./domain.ts";
import { validCheckpoint } from "./checkpoint.ts";
import { invalid, need, localError, safeIssue, assertSafeStoreFile } from "./guards.ts";
import { delegate } from "./handoff.ts";
import type { BotEngine } from "./orchestrator.ts";
import type { Level } from "./policy.ts";

const denied = "本机任务授权无效，请重新授权。";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
export function checkUid(value: string) {
  need(process.getuid && value === String(process.getuid()) + "\n", denied);
}
export class JobCli {
  private e: BotEngine;
  private tool: string;
  readonly path: string;
  private grants = new Map<string, { token: Buffer; expires: number; generation: number }>();
  private sockets = new Set<NodeNet.Socket>();
  private server: NodeNet.Server;
  constructor(e: BotEngine, tool: string) {
    this.e = e;
    this.tool = tool;
    this.path = NodePath.join(e.s.root, "sine.sock");
    this.server = NodeNet.createServer((socket) => this.open(socket));
    this.server.maxConnections = 8;
    this.server.on("error", () => this.close());
  }
  listen() {
    return new Promise<void>((resolve, reject) => {
      need(Buffer.byteLength(this.path) < 104, denied);
      const fail = () => reject(localError(denied));
      const bind = () => {
        this.server.once("error", fail);
        this.server.listen(this.path, () => {
          try {
            NodeFS.chmodSync(this.path, 0o600);
            const st = NodeFS.lstatSync(this.path);
            need(
              st.isSocket() && st.uid === process.getuid?.() && (st.mode & 0o777) === 0o600,
              denied,
            );
            resolve();
          } catch {
            this.close();
            fail();
          }
        });
      };
      const st = NodeFS.lstatSync(this.path, { throwIfNoEntry: false });
      if (!st) {
        bind();
        return;
      }
      need(st.isSocket() && st.uid === process.getuid?.(), invalid);
      const probe = NodeNet.createConnection(this.path);
      probe.once("connect", () => {
        probe.destroy();
        fail();
      });
      probe.once("error", (error) => {
        try {
          need(
            "code" in error &&
              error.code === "ECONNREFUSED" &&
              NodeFS.lstatSync(this.path).ino === st.ino,
            invalid,
          );
          NodeFS.unlinkSync(this.path);
          bind();
        } catch {
          fail();
        }
      });
    });
  }
  private file(id: string) {
    need(uuid.test(id), denied);
    return NodePath.join(this.e.s.root, id + ".cap");
  }
  private requireJob(id: string) {
    const { s, provider } = this.e;
    const j = jobFor(s, id);
    need(
      ["needs_approval", "running"].includes(j.status) &&
        authorized(s, j, provider) &&
        validCheckpoint(s, j),
      denied,
    );
    return j;
  }
  grant(id: string) {
    const j = this.requireJob(id);
    need(this.server.listening, denied);
    this.revoke(id);
    const token = NodeCrypto.randomBytes(32);
    NodeFS.writeFileSync(this.file(id), id + " " + token.toString("hex") + "\n", {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    this.grants.set(id, { token, expires: this.e.clock() + 600000, generation: j.auth_generation });
    return id;
  }
  revoke(id: string) {
    this.grants.delete(id);
    const file = this.file(id);
    const st = assertSafeStoreFile(file, denied);
    if (st && st.uid === process.getuid?.()) NodeFS.unlinkSync(file);
  }
  sweep() {
    for (const [id, g] of this.grants) {
      if (
        this.e.clock() >= g.expires ||
        !["needs_approval", "running"].includes(jobFor(this.e.s, id).status)
      )
        this.revoke(id);
    }
  }
  private handle(line: string) {
    const [id, job_capability_token, verb, target, requested, ...rest] = line.split(" ");
    need(
      id &&
        uuid.test(id) &&
        job_capability_token &&
        /^[a-f0-9]{64}$/u.test(job_capability_token) &&
        !rest.length,
      denied,
    );
    const grant = this.grants.get(id);
    need(
      grant &&
        this.e.clock() < grant.expires &&
        NodeCrypto.timingSafeEqual(grant.token, Buffer.from(job_capability_token, "hex")),
      denied,
    );
    const j = this.requireJob(id);
    need(grant.generation === j.auth_generation, denied);
    if (verb === "handoff") {
      need(target && uuid.test(target), denied);
      return delegate(
        this.e,
        {
          parentId: id,
          botId: target,
          requested: requested as Level | undefined,
          prompt: j.input_prompt,
          key: NodeCrypto.randomUUID(),
        },
        "cli",
      );
    }
    need(target === undefined, denied);
    if (verb === "status") return j.status;
    need(verb === "cancel", denied);
    this.e.cancel(id);
    return "cancelled";
  }
  private open(socket: NodeNet.Socket) {
    this.sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.on("close", () => this.sockets.delete(socket));
    socket.setTimeout(3000, () => socket.destroy());
    socket.pause();
    try {
      const peer = NodeChildProcess.spawn(this.tool, ["--peer"], {
        stdio: [socket, "pipe", "ignore"],
        env: {},
        timeout: 1200,
      });
      let uid = "";
      peer.stdout.on("data", (chunk) => (uid += String(chunk)));
      peer.on("error", () => socket.destroy());
      peer.on("close", (code) => {
        if (code !== 0 || socket.destroyed) {
          socket.destroy();
          return;
        }
        try {
          checkUid(uid);
          socket.resume();
        } catch {
          socket.destroy();
        }
      });
    } catch {
      socket.destroy();
      return;
    }
    let data = "";
    socket.on("data", (part) => {
      data += String(part);
      if (data.length > 384) {
        socket.destroy();
        return;
      }
      if (!data.includes("\n")) return;
      socket.pause();
      try {
        need(data.indexOf("\n") === data.length - 1, denied);
        const reply = this.handle(data.slice(0, -1));
        socket.end("ok " + reply + "\n");
      } catch {
        socket.end(safeIssue(localError(denied)) + "\n");
      }
    });
  }
  close() {
    if (this.server.listening) this.server.close();
    for (const socket of this.sockets) socket.destroy();
    for (const id of this.grants.keys()) this.revoke(id);
  }
}
