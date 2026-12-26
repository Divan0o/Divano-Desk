import {
  deviceLifetime,
  deviceLimit,
  issuedCode,
  pairLifetime,
} from "../../../../divano/macos/native/remotePolicy.mjs";
import { hash, need } from "../bot/guards.ts";
import { NodeCrypto } from "../bot/platform.ts";

export const denied = "配对或设备授权已失效，请在 Mac 上重新配对。";
export { pairLifetime };
const tokenPattern = /^Bearer ([A-Za-z0-9_-]{43})$/u;
const noncePattern =
  /^([0-9]{13})\.([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/u;

type Grant = { id: string; code: string; expiresAt: number };
export type Credentials = {
  readonly allowed: boolean;
  issue: () => Promise<Grant>;
  revoke: (id: string) => Promise<void>;
  consume: (code: string) => Promise<boolean>;
  mark: (key: string) => Promise<boolean>;
};

type Device = { id: string; name: string; createdAt: number; expiresAt: number };
export type Access = {
  device: Device;
  peer: string;
  digest: string;
  abort: AbortController;
  stream?: { close: () => void; send: () => void; at: number };
  requests: number[];
  seen: Set<string>;
  refusedThrough: number;
  deadline: number;
};

function fresh(now: number, issued: number) {
  return issued > now - 30_000 && issued <= now + 5_000;
}
function spend(times: number[], now: number, max: number) {
  while (times.length && times[0]! <= now - 60_000) times.shift();
  if (times.length >= max) return Math.ceil((times[0]! + 60000 - now) / 1000);
  times.push(now);
  return 0;
}

// No general server session is minted. Only digests live beyond the exchange.
// Disabling, losing the tunnel or exiting the process destroys the entire epoch.
export class RemoteSessions {
  private readonly auth: Credentials;
  private readonly clock: () => number;
  private readonly devices = new Map<string, Access>();
  private readonly attempts: number[] = [];
  private current: { id: string; digest: string; expiresAt: number; deadline: number } | undefined;
  readonly elapsed: () => number;
  private generation = 0;
  private closed = false;

  constructor(
    auth: Credentials,
    clock: () => number,
    elapsed: () => number = () => performance.now(),
  ) {
    this.elapsed = elapsed;
    this.auth = auth;
    this.clock = clock;
  }
  private forget() {
    const old = this.current;
    this.current = undefined;
    if (old) void this.auth.revoke(old.id).catch(() => undefined);
  }
  async pair(signal?: AbortSignal) {
    this.sweep();
    need(
      !signal?.aborted && this.auth.allowed && !this.closed && this.devices.size < deviceLimit,
      denied,
    );
    const generation = ++this.generation;
    this.forget();
    const deadline = this.elapsed() + pairLifetime;
    const grant = await this.auth.issue();
    const now = this.clock();
    if (
      this.closed ||
      signal?.aborted ||
      generation !== this.generation ||
      this.elapsed() >= deadline ||
      !Number.isSafeInteger(grant.expiresAt) ||
      grant.expiresAt <= now ||
      grant.expiresAt > now + pairLifetime ||
      !issuedCode(grant.code)
    ) {
      void this.auth.revoke(grant.id).catch(() => undefined);
      need(false, denied);
    }
    this.current = { id: grant.id, digest: hash(grant.code), expiresAt: grant.expiresAt, deadline };
    this.attempts.length = 0;
    return { code: grant.code, expiresAt: grant.expiresAt };
  }
  get expiresAt() {
    this.sweep();
    return this.current?.expiresAt;
  }
  async exchange(value: unknown, peer: string, agent: string) {
    this.sweep();
    const p = this.current;
    need(p && !this.closed && this.devices.size < deviceLimit, denied);
    need(!spend(this.attempts, this.elapsed(), 24), denied);
    need(typeof value === "string" && /^[A-Za-z2-9 -]{12,16}$/u.test(value), denied);
    const code = value.replace(/[ -]/gu, "").toUpperCase();
    need(
      issuedCode(code) &&
        NodeCrypto.timingSafeEqual(Buffer.from(hash(code)), Buffer.from(p.digest)),
      denied,
    );
    // Reserve before yielding. A concurrent rotation, shutdown, expiry or failed
    // database consume must not allow even this correct code to mint a bearer.
    this.current = undefined;
    const generation = this.generation;
    const spent = await this.auth.consume(code);
    const now = this.clock();
    need(
      spent &&
        !this.closed &&
        this.generation === generation &&
        this.elapsed() < p.deadline &&
        now >= p.expiresAt - pairLifetime &&
        now < p.expiresAt,
      denied,
    );
    const token = NodeCrypto.randomBytes(32).toString("base64url");
    const digest = hash(token);
    const device = {
      id: NodeCrypto.randomUUID(),
      name: /iPhone/u.test(agent)
        ? "iPhone"
        : /iPad/u.test(agent)
          ? "iPad"
          : /Android/u.test(agent)
            ? "Android"
            : "移动设备",
      createdAt: now,
      expiresAt: now + deviceLifetime,
    };
    this.devices.set(digest, {
      device,
      peer,
      digest,
      abort: new AbortController(),
      requests: [],
      seen: new Set(),
      refusedThrough: 0,
      deadline: this.elapsed() + deviceLifetime,
    });
    return { token, device: device.id.slice(0, 6), expiresAt: device.expiresAt };
  }
  devicesView() {
    this.sweep();
    return Array.from(this.devices.values(), (access) => ({ ...access.device }));
  }
  // Expire at the earlier of the absolute deadline or elapsed lifetime.
  // A wall-clock adjustment must never extend a credential.
  private valid(access: Access) {
    const now = this.clock();
    return (
      now >= access.device.createdAt &&
      now < access.device.expiresAt &&
      this.elapsed() < access.deadline
    );
  }
  check(access: Access) {
    if (!this.valid(access) && this.devices.get(access.digest) === access) this.drop(access);
    need(!this.closed && access === this.devices.get(access.digest), denied);
  }
  async authenticate(header: string, nonce: string, peer: string) {
    const token = tokenPattern.exec(header)?.[1];
    const match = noncePattern.exec(nonce);
    const now = this.clock();
    need(token && match && fresh(now, Number(match[1])), denied);
    const access = this.devices.get(hash(token));
    need(access && peer === access.peer, denied);
    this.check(access);
    // Reserve by random component before yielding, even when two requests
    // race for the last slot. Over-quota traffic must not create disk files.
    const key = hash(`${access.device.id}:${match[2]}`);
    const issued = Number(match[1]);
    need(issued > access.refusedThrough && !access.seen.has(key), denied);
    const retryAfter = spend(access.requests, this.elapsed(), 90);
    // Always remember accepted UUIDs (at most 15 minutes of quota). On
    // refusal overflow, close the freshness window through that timestamp.
    // A throttled write cannot become valid as the rate window rolls over.
    if (retryAfter && access.seen.size >= 2048) access.refusedThrough = issued;
    else access.seen.add(key);
    if (retryAfter) return { access, retryAfter };
    need(await this.auth.mark(key), denied);
    this.check(access);
    need(fresh(this.clock(), issued), denied);
    return { access, retryAfter };
  }
  private drop(access: Access) {
    this.devices.delete(access.digest);
    access.abort.abort();
    access.stream?.close();
  }
  revoke(id: string) {
    const d = Array.from(this.devices.values()).find((x) => x.device.id === id);
    need(d, denied);
    this.drop(d);
  }
  sweep() {
    const now = this.clock(),
      tick = this.elapsed();
    if (
      this.current &&
      (tick >= this.current.deadline ||
        this.current.expiresAt <= now ||
        this.current.expiresAt > now + pairLifetime)
    )
      this.forget();
    for (const d of this.devices.values())
      if (!this.valid(d)) this.drop(d);
      else if (d.stream && tick - d.stream.at >= 10000) {
        d.stream.at = tick;
        d.stream.send();
      }
  }
  close() {
    this.closed = true;
    this.forget();
    for (const d of this.devices.values()) this.drop(d);
  }
}
