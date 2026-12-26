import type { NodeHttp } from "../bot/platform.ts";
import type { BotEngine } from "../bot/orchestrator.ts";
import { invalid, localError, need, recordId, safeIssue, stale, unsafe } from "../bot/guards.ts";
import { mobileAsset } from "./assets.ts";
import { denied, type RemoteSessions, type Access } from "./sessions.ts";
import { exact, inbox, mobileDecision, mobileDispatch } from "./projection.ts";

export const headers = {
  "Cache-Control": "no-store",
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; connect-src 'self'; img-src 'self'; style-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  Connection: "close",
};
type Request = NodeHttp.IncomingMessage;
type Response = NodeHttp.ServerResponse;
export type Runtime = {
  engine: BotEngine;
  elapsed?: () => number;
  refresh: (signal: AbortSignal) => Promise<void>;
};
export type Channel = Runtime & {
  sessions: RemoteSessions;
  origin: string;
  connected: () => boolean;
};

const prefix = "/remote-approval/v1/";
const forbidden = "此操作仅可在 Mac 上进行。";
const failed = "未能完成本次操作，请在 Mac 上核对状态。";

function json(res: Response, status: number, value: unknown) {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, { ...headers, "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}
export function refuse(res: Response) {
  json(res, 403, { issue: safeIssue(localError(forbidden)) });
}

function header(req: Request, name: string) {
  const values = req.headersDistinct[name];
  need(!values || values.length === 1, denied);
  return values?.[0] ?? "";
}
function allowedSource(req: Request, expected: string, asset: boolean) {
  const from = header(req, "origin");
  const site = header(req, "sec-fetch-site");
  // Only the fixed, data-free launch document can be a cross-site navigation.
  // Cookies from a different port are ignored for static GETs, rejected for APIs.
  const navigation =
    asset &&
    req.url === "/" &&
    (site === "same-site" || site === "cross-site") &&
    header(req, "sec-fetch-mode") === "navigate" &&
    header(req, "sec-fetch-dest") === "document";
  return (
    "https://" + header(req, "host") === expected &&
    (!from || from === expected) &&
    (!site || site === "none" || site === "same-origin" || navigation) &&
    (asset || !Object.hasOwn(req.headers, "cookie")) &&
    !Object.keys(req.headers).some((k) =>
      /^(?:forwarded|x-forwarded-.+|x-real-ip|upgrade|via|expect|proxy-authorization)$/u.test(k),
    )
  );
}

async function payload(req: Request) {
  need(
    /^application\/json(?:;\s*charset=utf-8)?$/iu.test(header(req, "content-type")) &&
      !header(req, "content-encoding") &&
      !header(req, "transfer-encoding"),
    invalid,
  );
  const length = Number(header(req, "content-length"));
  need(Number.isSafeInteger(length) && length >= 2 && length <= 16_384, invalid);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    need(size <= length, invalid);
    chunks.push(chunk);
  }
  need(size === length, invalid);
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
  ) as unknown;
}

function events(ctx: Channel, res: Response, access: Access, epoch: string, after: number) {
  need(recordId(epoch) && Number.isSafeInteger(after) && after >= 0, invalid);
  const { s } = ctx.engine;
  const send = () => {
    try {
      if (!ctx.connected()) return close();
      ctx.sessions.check(access);
      const frame = s.events({ daemon_epoch: epoch, after_seq: after });
      epoch = frame.daemon_epoch;
      after = frame.cursor_seq;
      // Send cursors only. A new snapshot atomically replaces all action buttons.
      const line = {
        daemon_epoch: epoch,
        cursor_seq: after,
        resync_required: frame.resync_required,
        events: frame.events.map(({ seq }) => ({ seq })),
      };
      if (!res.write(JSON.stringify(line) + "\n")) close();
    } catch {
      close();
    }
  };
  function close() {
    s.listeners.delete(send);
    if (access.stream?.close === close) delete access.stream;
    res.destroy();
  }
  access.stream?.close();
  access.stream = { close, send, at: ctx.sessions.elapsed() };
  res.once("close", close);
  res.writeHead(200, { ...headers, "Content-Type": "application/x-ndjson; charset=utf-8" });
  s.listeners.add(send);
  send();
}

// Called only after the TLS socket's two endpoints and bound interface were
// checked. No generic router, session cookies, WS upgrade or debug fallback.
export async function remoteRequest(ctx: Channel, req: Request, res: Response, peer: string) {
  let status = 401;
  try {
    if (!ctx.connected()) return refuse(res);
    const url = req.url ?? "";
    const get = req.method === "GET",
      post = req.method === "POST";
    if (get && (header(req, "content-length") || header(req, "transfer-encoding")))
      return refuse(res);
    const asset = get && mobileAsset(url);
    if (!allowedSource(req, ctx.origin, !!asset)) return refuse(res);
    if (asset) {
      res.writeHead(200, { ...headers, "Content-Type": asset.type });
      res.end(asset.body);
      return;
    }
    if (!url.startsWith(prefix)) return refuse(res);
    const path = url.slice(prefix.length);
    const { engine, sessions } = ctx;
    if (post && path === "pair/exchange") {
      const body = await payload(req);
      exact(body, "code");
      need(ctx.connected(), denied);
      const device = await sessions.exchange(body.code, peer, header(req, "user-agent"));
      need(ctx.connected(), denied);
      json(res, 200, device);
      return;
    }
    const stream = get && /^events\?daemon_epoch=([a-f0-9-]+)&after_seq=([0-9]{1,16})$/u.exec(path);
    const decision = post && /^approvals\/([a-f0-9-]+)\/decide$/u.exec(path);
    if (
      !(get && (path === "inbox" || path === "events" || stream)) &&
      !(post && (path === "jobs" || decision))
    )
      return refuse(res);
    const { access, retryAfter } = await sessions.authenticate(
      header(req, "authorization"),
      header(req, "x-sine-nonce"),
      peer,
    );
    const check = () => {
      need(!res.destroyed && ctx.connected(), denied);
      sessions.check(access);
    };
    check();
    if (retryAfter) {
      res.setHeader("Retry-After", String(retryAfter));
      return json(res, 429, { issue: safeIssue(localError("请求过于频繁，请稍后重试。")) });
    }
    status = 400;
    if (get && path === "inbox") return json(res, 200, inbox(engine, access, check));
    if (get && path === "events") {
      const cursor = engine.s.cursor();
      return events(ctx, res, access, cursor.daemon_epoch, cursor.cursor_seq);
    }
    if (stream) return events(ctx, res, access, stream[1]!, Number(stream[2]));
    // Reply immediately on revocation, even if a client pauses an upload
    // or provider refresh cannot be interrupted. No subsequent write can commit.
    const expired = () => json(res, 401, { issue: safeIssue(localError(denied)) });
    access.abort.signal.addEventListener("abort", expired, { once: true });
    res.once("close", () => access.abort.signal.removeEventListener("abort", expired));
    const body = await payload(req);
    check();
    let approve = false;
    if (decision) {
      exact(body, "decision", "revision");
      approve = body.decision === "approve";
    } else exact(body, "botId", "prompt", "key");
    status = 409;
    if (!decision || approve) {
      const signal = AbortSignal.any([access.abort.signal, AbortSignal.timeout(12000)]);
      try {
        await ctx.refresh(signal);
      } catch {
        check();
        throw localError(failed);
      }
      need(!signal.aborted, denied);
    }
    check();
    const result = decision
      ? mobileDecision(engine, access, check, decision[1]!, body)
      : mobileDispatch(engine, access, check, body);
    // The transaction must commit the revocation before reporting the conflict.
    need(result.outcome !== "revoked", stale);
    json(res, 200, { ...result, ...engine.s.cursor() });
  } catch (error) {
    const reason = safeIssue(error);
    if (reason === denied || status === 401) status = 401;
    const issue =
      status === 401 ? denied : [stale, unsafe, invalid].includes(reason) ? reason : failed;
    json(res, status, { issue: safeIssue(localError(issue)) });
  }
}
