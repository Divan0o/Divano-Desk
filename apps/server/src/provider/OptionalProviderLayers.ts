import * as CursorAccountReader from "@t3tools/provider-cursor/server/CursorAccountReader";
import * as CursorUsageAccounts from "@t3tools/provider-cursor/server/CursorUsageAccounts";
import * as MuseUsageHome from "@t3tools/provider-muse/server/MuseUsageHome";
import * as OpenCodeRuntime from "@t3tools/provider-opencode/server/OpenCodeRuntime";
import * as OpenCodeServerLedger from "@t3tools/provider-opencode/server/OpenCodeServerLedger";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";

export const usage = Layer.mergeAll(
  MuseUsageHome.layer,
  CursorUsageAccounts.layer.pipe(Layer.provide(CursorAccountReader.layer)),
);

export const runtime = OpenCodeRuntime.layer.pipe(
  Layer.provide(
    Layer.unwrap(
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        return OpenCodeServerLedger.layer({ stateDir: config.stateDir });
      }),
    ),
  ),
);
