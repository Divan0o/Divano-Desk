// Derived from T3 Code (MIT License, see LICENSES/T3-Code-MIT.txt).
// Dedicated HTTP/WS route set for the local Sine macOS service bundle.
// Keeps real environment metadata, authentication, exact static identity files, and /ws RPC.
import { SineBotRpcGroup, EnvironmentHttpApi } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import { loopback } from "./remote/listener.ts";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { HttpRouter, HttpServerResponse } from "effect/http";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { RpcServer } from "effect/rpc";
import * as SqlClient from "effect/sql/SqlClient";

import * as AuthHttp from "../../server/src/auth/http.ts";
import * as ServerConfig from "../../server/src/config.ts";
import * as ServerHttp from "../../server/src/http.ts";
import * as DefectReporter from "../../server/src/observability/DefectReporter.ts";
import { BotService, botHandlers } from "./bot/rpc.ts";
import * as Ws from "../../server/src/SessionRpc.ts";

const SINE_INDEX_MAX_BYTES = 512 * 1024;
const SINE_DESK_SVG_MAX_BYTES = 1024 * 1024;
const SINE_NATIVE_META_PATTERN = /<meta name="sine-native" content="[a-f0-9]{64}">/u;
const FORBIDDEN_HTML_TAG_PATTERN = /<script\b|<iframe\b|<object\b|<link\b/iu;

const SINE_INDEX_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "content-security-policy":
    "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'",
} as const;

const SINE_DESK_SVG_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
} as const;

const notFoundResponse = () =>
  HttpServerResponse.text("Not Found", {
    status: 404,
    headers: { "cache-control": "no-store" },
  });

const readFixedStaticFile = Effect.fn("sineRoutes.readFixedStaticFile")(function* (
  staticRoot: string,
  fileName: "index.html" | "desk.svg",
  maxBytes: number,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const candidatePath = path.join(staticRoot, fileName);
  const [realRoot, realFile] = yield* Effect.all([
    fileSystem.realPath(staticRoot),
    fileSystem.realPath(candidatePath),
  ]);
  if (realFile !== path.join(realRoot, fileName)) {
    return null;
  }
  const info = yield* fileSystem.stat(realFile);
  if (info.type !== "File" || info.size > BigInt(maxBytes)) {
    return null;
  }
  const bytes = yield* fileSystem.readFile(realFile);
  if (bytes.byteLength > maxBytes) {
    return null;
  }
  return bytes;
});

const handlePlatformError = (error: { readonly reason: { readonly _tag: string } }) =>
  Effect.succeed(
    HttpServerResponse.text(
      error.reason._tag === "NotFound" ? "Not Found" : "Internal Server Error",
      {
        status: error.reason._tag === "NotFound" ? 404 : 500,
        headers: { "cache-control": "no-store" },
      },
    ),
  );

const serveSineIndexHtml = Effect.fn("sineRoutes.serveSineIndexHtml")(
  function* (staticRoot: string) {
    const bytes = yield* readFixedStaticFile(staticRoot, "index.html", SINE_INDEX_MAX_BYTES);
    if (bytes === null) {
      return notFoundResponse();
    }
    const html = new TextDecoder().decode(bytes);
    if (!SINE_NATIVE_META_PATTERN.test(html) || FORBIDDEN_HTML_TAG_PATTERN.test(html)) {
      return notFoundResponse();
    }
    return HttpServerResponse.uint8Array(bytes, {
      contentType: "text/html; charset=utf-8",
      headers: SINE_INDEX_HEADERS,
    });
  },
  Effect.catchTags({ PlatformError: handlePlatformError }),
);

const serveSineDeskSvg = Effect.fn("sineRoutes.serveSineDeskSvg")(
  function* (staticRoot: string) {
    const bytes = yield* readFixedStaticFile(staticRoot, "desk.svg", SINE_DESK_SVG_MAX_BYTES);
    if (bytes === null) {
      return notFoundResponse();
    }
    return HttpServerResponse.uint8Array(bytes, {
      contentType: "image/svg+xml",
      headers: SINE_DESK_SVG_HEADERS,
    });
  },
  Effect.catchTags({ PlatformError: handlePlatformError }),
);

const layerSineStaticIdentityRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    const staticDir = config.staticDir;
    if (!staticDir || staticDir.trim().length === 0) {
      return yield* Effect.die(
        new Error("Sine local service requires staticDir to serve / and /desk.svg."),
      );
    }
    const staticRoot = path.resolve(staticDir);
    return Layer.mergeAll(
      HttpRouter.add("GET", "/", serveSineIndexHtml(staticRoot)),
      HttpRouter.add("GET", "/desk.svg", serveSineDeskSvg(staticRoot)),
    );
  }),
);

const SineEnvironmentHttpApi = HttpApi.make("environment").add(
  EnvironmentHttpApi.groups.metadata,
  EnvironmentHttpApi.groups.auth,
);

const SINE_LOCAL_WS_RPC_METHODS = [
  "server.getConfig",
  "server.updateSettings",
  "server.refreshProviders",
  "subscribeServerConfig",
  "projects.ensureScratch",
  "projects.mutate",
  "provider.auth.start",
  "provider.auth.subscribe",
  "orchestration.launchThread",
  "orchestration.dispatchCommand",
  "orchestration.getThreadProjection",
  "orchestration.subscribeShell",
  "orchestration.subscribeThread",
] as const;

const SineSessionWsRpcGroup =
  Ws.pickServerWsRpcGroup(SINE_LOCAL_WS_RPC_METHODS).merge(SineBotRpcGroup);

const layerSineSessionWsRoute = Layer.unwrap(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const bots = yield* BotService;
    return Ws.makeWsRoute((connection) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const local = loopback(NodeHttpServerRequest.toIncomingMessage(request));
        return yield* RpcServer.make(SineSessionWsRpcGroup, Ws.WS_RPC_SERVER_OPTIONS).pipe(
          Effect.provide(
            Layer.mergeAll(
              connection.middleware,
              botHandlers(bots, connection.session, local),
              Ws.layerSessionWsRpc(connection).pipe(
                // Handler-context reporters see only request defects, not server-wide defects.
                Layer.provide(DefectReporter.layer),
                Layer.provide(Layer.succeed(SqlClient.SqlClient, sql)),
              ),
            ),
          ),
        );
      }),
    );
  }),
);

export const routes = Layer.mergeAll(
  HttpApiBuilder.layer(SineEnvironmentHttpApi).pipe(
    Layer.provide(AuthHttp.layer),
    Layer.provide(ServerHttp.layerServerEnvironmentHttpApi),
    Layer.provide(AuthHttp.layerAuthenticatedAuth),
    Layer.provide(ServerHttp.layerApiBodyLimit),
  ),
  layerSineStaticIdentityRoutes,
  layerSineSessionWsRoute,
);
