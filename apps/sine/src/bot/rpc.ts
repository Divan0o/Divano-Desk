import {
  AuthOrchestrationOperateScope,
  AuthFilesystemWriteScope,
  ProviderDriverKind,
  SineBotRpcGroup,
} from "@t3tools/contracts";
import * as Config from "effect/Config";
import * as Schedule from "effect/Schedule";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { ServerConfig } from "../../../server/src/config.ts";
import { ProviderRegistry } from "../../../server/src/provider/ProviderRegistry.ts";
import type { AuthenticatedSession } from "../../../server/src/auth/EnvironmentAuth.ts";
import { BotEngine } from "./orchestrator.ts";
import { TextProvider } from "./provider.ts";
import { badCheckpoint, invalid, safeIssue, stale, unavailable, unsafe } from "./guards.ts";

type Service = { engine: BotEngine; refresh: Effect.Effect<void> };
export class BotService extends Context.Service<BotService, Service | null>()(
  "@sine/mac-build/bot/rpc/BotService",
) {}
export const layer = Layer.effect(
  BotService,
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    const registry = yield* ProviderRegistry;
    const binary = yield* Config.String("SINE_BOT_CODEX").pipe(
      Config.withDefault(""),
      Effect.orElseSucceed(() => ""),
    );
    const provider = new TextProvider(config.baseDir, binary);
    const refresh = Effect.gen(function* () {
      provider.providers = yield* registry.refresh(ProviderDriverKind.make("codex"));
    });
    const engine = yield* Effect.acquireRelease(
      Effect.sync(() => {
        try {
          return new BotEngine(config.baseDir, provider);
        } catch {
          return null;
        }
      }),
      (e) => Effect.sync(() => e?.close()),
    );
    if (!engine) return null;
    const pending = yield* Effect.try({
      try: () =>
        engine.s.get(
          "SELECT 1 FROM job_runs WHERE status IN ('queued','running','needs_approval','needs_verification')",
        ),
      catch: safeIssue,
    }).pipe(Effect.orElseSucceed(() => null));
    if (pending === null) return null;
    if (pending) {
      yield* refresh;
      const recovered = yield* Effect.try({ try: () => engine.recover(), catch: safeIssue }).pipe(
        Effect.isSuccess,
      );
      if (!recovered) return null;
    }
    // Failed checkpoint saves must leave the worker alive until expiry.
    yield* Effect.try({ try: () => engine.tick(), catch: safeIssue }).pipe(
      Effect.ignore,
      Effect.repeat(Schedule.spaced("5 seconds")),
      Effect.forkScoped,
    );
    return { engine, refresh };
  }),
);
const known = [invalid, stale, unavailable, unsafe, badCheckpoint];
export function botHandlers(service: Service | null, session: AuthenticatedSession) {
  const allowed =
    session.method === "browser-session-cookie" &&
    session.subject === "one-time-token" &&
    session.scopes.includes(AuthOrchestrationOperateScope) &&
    session.scopes.includes(AuthFilesystemWriteScope);
  const engine = allowed ? service?.engine : undefined;
  const run = Effect.fn("BotService.run")(function* (
    fn: (e: BotEngine) => string | void,
    check = true,
  ) {
    if (!engine || !service) return { ok: false, issue: "unavailable" };
    if (check) yield* service.refresh;
    return yield* Effect.try({ try: () => fn(engine), catch: (error) => safeIssue(error) }).pipe(
      Effect.match({
        onSuccess: (id) => (id ? { ok: true, id } : { ok: true }),
        onFailure: (message) => ({ ok: false, issue: String(known.indexOf(message)) }),
      }),
    );
  });
  return SineBotRpcGroup.toLayer(
    SineBotRpcGroup.of({
      "bots.create": (input) => run((e) => e.configure(input)),
      "bots.update": (input) => run((e) => e.configure(input, input.id, input.generation)),
      "jobs.dispatch": (input) => run((e) => e.dispatch(input)),
      "jobs.cancel": (input) => run((e) => e.cancel(input.jobId), false),
      "approvals.decide": (input) => run((e) => e.decide(input), input.decision === "approve"),
      "jobs.verifyUnknownAction": (input) =>
        run((e) => {
          e.verify(input.jobId, input.actionId, input.attempt, input.choice);
          e.schedule(input.jobId);
        }, input.choice === "resend"),
      "jobs.getTrackSnapshot": () =>
        Effect.sync(() => {
          try {
            return engine?.snapshot() ?? null;
          } catch {
            return null;
          }
        }),
      "jobs.watch": () =>
        engine
          ? Stream.callback<boolean>(
              (queue) =>
                Effect.acquireRelease(
                  Effect.sync(() => {
                    const changed = () => Queue.offerUnsafe(queue, true);
                    engine.s.listeners.add(changed);
                    changed();
                    return changed;
                  }),
                  (changed) =>
                    Effect.sync(() => {
                      engine.s.listeners.delete(changed);
                    }),
                ),
              { bufferSize: 1, strategy: "sliding" },
            )
          : Stream.empty,
    }),
  );
}
