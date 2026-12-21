// Derived from T3 Code (MIT License, see LICENSES/T3-Code-MIT.txt).
// Native Sine builds have no built-in PTY; Codex and Antigravity subprocesses do not use PtyAdapter.
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export const layer = Layer.succeed(PtyAdapter.PtyAdapter)(
  PtyAdapter.PtyAdapter.of({
    spawn: Effect.fn("PtyAdapter.PtyAdapter.spawn")(function* (input: PtyAdapter.PtySpawnInput) {
      return yield* new PtyAdapter.PtySpawnError({
        adapter: "Sine",
        shell: input.shell,
        cause: "Sine has no built-in PTY",
      });
    }),
  }),
);
