// Shared with the Sine macOS client. Derived from T3 Code (MIT, see LICENSES/T3-Code-MIT.txt).
import * as DeskComputer from "./deskComputer.ts";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type * as Types from "effect/Types";
import { McpProtocol, McpSchema, McpServer } from "effect/ai";
import { HttpBody, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  AuthSessionId,
  managedCapabilityDenial,
  ProviderInteractionMode,
  RuntimeMode,
  OrchestrationV2LinkedSender,
  ThreadId,
} from "@t3tools/contracts";

import packageJson from "../../package.json" with { type: "json" };
import { parseBearerToken } from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolExposure from "./McpToolExposure.ts";
import * as ToolFailures from "./ToolFailures.ts";
import {
  CODEX_DIRECT_ONLY_T3_TOOL_SET,
  MCP_DIRECT_TOOLS_HEADER,
  MCP_TOOL_EXPOSURE_HEADER,
  parseMcpToolExposureMode,
} from "@t3tools/provider-core/server/mcpSession";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import { MCP_HTTP_PATH } from "../httpCors.ts";
import { requestUrl } from "../requestUrl.ts";

const mcpResourceMetadataUrl = (request: HttpServerRequest.HttpServerRequest) =>
  requestUrl(request).pipe(
    Option.map((url) => `${url.origin}/.well-known/oauth-protected-resource/mcp`),
  );

/** Launched agents cannot open OAuth browsers; OAuth would mint credentials outliving their session. */
const unauthorized = (input: {
  readonly request: HttpServerRequest.HttpServerRequest;
  readonly presentedToken: boolean;
  readonly offerOAuth: boolean;
}) => {
  const metadataUrl = input.offerOAuth
    ? Option.getOrUndefined(mcpResourceMetadataUrl(input.request))
    : undefined;
  const challenge = [
    "Bearer",
    [
      ...(metadataUrl === undefined ? [] : [`resource_metadata="${metadataUrl}"`]),
      ...(input.presentedToken ? ['error="invalid_token"'] : []),
    ].join(", "),
  ]
    .filter((part) => part.length > 0)
    .join(" ");
  return HttpServerResponse.jsonUnsafe(
    {
      error: "invalid_mcp_credential",
      message: "A valid T3 Code MCP credential is required.",
    },
    {
      status: 401,
      headers: {
        "cache-control": "no-store",
        "www-authenticate": challenge,
      },
    },
  );
};

export class McpClientAuthenticator extends Context.Service<
  McpClientAuthenticator,
  {
    readonly authenticate: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<McpInvocationContext.McpInvocationScope | undefined>;
  }
>()("t3/mcp/SessionMcp/McpClientAuthenticator") {}

type AuthenticatedHttpEffect = Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  Types.unhandled,
  McpInvocationContext.McpInvocationContext
>;

type McpAuthMiddleware = (
  httpEffect: AuthenticatedHttpEffect,
) => Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  Types.unhandled,
  HttpServerRequest.HttpServerRequest
>;

const normalizeMcpHttpResponse = (
  response: HttpServerResponse.HttpServerResponse,
): HttpServerResponse.HttpServerResponse => {
  const bodyIsEmpty =
    response.body._tag === "Empty" ||
    (response.body._tag === "Uint8Array" && response.body.contentLength === 0) ||
    (response.body._tag === "Raw" && response.body.contentLength === 0);
  return response.status === 200 && bodyIsEmpty
    ? HttpServerResponse.setStatus(response, 202)
    : response;
};

// The first protocol is the fallback for clients that offer an unknown version.
const mcpProtocols = [McpProtocol.v2025_06_18, McpProtocol.v2026_07_28] as const;

/**
 * Effect answers 400 to a notification a sessionless protocol does not define, because it requires
 * `_meta` before it checks the method. The Go MCP SDK still sends `notifications/roots/list_changed`
 * there and closes its connection on that 400. Remove once Effect ignores undefined notifications.
 */
const isUndefinedNotification = Effect.fnUntraced(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  const method = request.headers["mcp-method"];
  const protocol = mcpProtocols.find(
    (candidate) => candidate.protocolVersion === request.headers["mcp-protocol-version"],
  );
  if (
    request.method !== "POST" ||
    protocol?.runtime._tag !== "Stateless" ||
    !method?.startsWith("notifications/") ||
    protocol.clientRpcs.requests.has(method)
  ) {
    return false;
  }
  const message = yield* Effect.orElseSucceed(request.json, () => undefined);
  return (
    Predicate.isReadonlyObject(message) &&
    message.jsonrpc === "2.0" &&
    message.method === method &&
    !Predicate.hasProperty(message, "id")
  );
});

// Session tokens are `<payload>.<signature>`; registry tokens are a bare base64url secret.
const looksLikeProviderToken = (token: string) => token.length > 0 && !token.includes(".");

const decodeModeLimit = Schema.decodeUnknownOption(
  Schema.Struct({ runtimeMode: RuntimeMode, interactionMode: ProviderInteractionMode }),
);
const parseModeLimit = (value: string) => {
  const [runtimeMode, interactionMode, ...rest] = value.trim().split("/");
  return rest.length === 0 ? decodeModeLimit({ runtimeMode, interactionMode }) : Option.none();
};

const invalidModeLimit = HttpServerResponse.jsonUnsafe(
  {
    error: "invalid_mode_limit",
    message: "T3-Mode-Limit must be <runtimeMode>/<interactionMode>, e.g. auto/default.",
  },
  { status: 400, headers: { "cache-control": "no-store" } },
);

/** Applies a client's requested mode limit; undefined when the header is malformed. */
const withModeLimit = (
  invocation: McpInvocationContext.McpInvocationScope,
  request: HttpServerRequest.HttpServerRequest,
): McpInvocationContext.McpInvocationScope | undefined => {
  const header = request.headers[McpInvocationContext.MODE_LIMIT_HEADER];
  if (header === undefined || invocation.client === undefined) return invocation;
  const limit = parseModeLimit(header);
  return Option.isNone(limit)
    ? undefined
    : { ...invocation, client: { ...invocation.client, narrowedTo: limit.value } };
};

const decodeSenderThread = Schema.decodeUnknownOption(OrchestrationV2LinkedSender);

/** Records the thread a linked environment calls for; a malformed header only loses the name. */
const withSenderThread = (
  invocation: McpInvocationContext.McpInvocationScope,
  request: HttpServerRequest.HttpServerRequest,
): McpInvocationContext.McpInvocationScope => {
  const header = request.headers[McpInvocationContext.SENDER_THREAD_HEADER];
  if (header === undefined || invocation.client?.linked !== true) return invocation;
  const [environmentId, threadId, title, ...rest] = header.trim().split("/");
  if (environmentId === undefined || threadId === undefined || title === undefined)
    return invocation;
  if (rest.length > 0) return invocation;
  let decoded: Option.Option<OrchestrationV2LinkedSender>;
  try {
    decoded = decodeSenderThread({
      environmentId: decodeURIComponent(environmentId),
      threadId: decodeURIComponent(threadId),
      title: decodeURIComponent(title),
    });
  } catch {
    return invocation;
  }
  return Option.isNone(decoded)
    ? invocation
    : { ...invocation, client: { ...invocation.client, senderThread: decoded.value } };
};

/** Same bound as a client name at registration (`McpOAuth`). */
const LINK_LABEL_MAX_LENGTH = 100;

/** Names a linked environment as it is called now; a malformed header keeps the paired name. */
const withLinkLabel = (
  invocation: McpInvocationContext.McpInvocationScope,
  request: HttpServerRequest.HttpServerRequest,
): McpInvocationContext.McpInvocationScope => {
  const header = request.headers[McpInvocationContext.LINK_LABEL_HEADER];
  if (header === undefined || invocation.client?.linked !== true) return invocation;
  let label: string;
  try {
    label = Array.from(decodeURIComponent(header).trim()).slice(0, LINK_LABEL_MAX_LENGTH).join("");
  } catch {
    return invocation;
  }
  return label.length === 0
    ? invocation
    : { ...invocation, client: { ...invocation.client, label } };
};

// Unanswered by then, the request goes on with forge tools listed, as when the lookup fails.
const FORGE_LOOKUP_WAIT = Duration.seconds(1);
const FORGE_LOOKUP_WAIT_NANOS = Duration.toNanosUnsafe(FORGE_LOOKUP_WAIT);

const makeMcpAuthMiddleware = Effect.gen(function* () {
  const registry = yield* McpSessionRegistry.McpSessionRegistry;
  const clients = yield* Effect.serviceOption(McpClientAuthenticator);
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const runtimeModeCeiling = serverSettings.managedPolicy?.limits?.maxRuntimeMode;
  const linksDisabled = managedCapabilityDenial(serverSettings.managedPolicy, "linkedEnvironments");
  // A managed policy turns links off here: they wait until it no longer does.
  const linkedEnvironmentsOff = HttpServerResponse.jsonUnsafe(
    { error: "linked_environments_off", message: linksDisabled },
    { status: 403, headers: { "cache-control": "no-store" } },
  );
  const settingsFlags = serverSettings.getSettings.pipe(
    Effect.map((settings) => ({
      agentFeedback: settings.agentFeedback.mode,
      workflows: settings.workflowsEnabled,
      threadGroups: settings.threadGroupsEnabled,
    })),
    Effect.orElseSucceed(() => ({
      agentFeedback: "off" as const,
      workflows: false,
      threadGroups: false,
    })),
  );
  const pullRequests = yield* Effect.serviceOption(PullRequestService.PullRequestService);
  const projections = yield* Effect.serviceOption(ProjectionStore.ProjectionStoreV2);
  const sessions = yield* Effect.serviceOption(SessionStore.SessionStore);
  // Auth runs once per request, so a response that streams on ends when the outside client's
  // session is revoked or expires. `events/stream` ends itself first with
  // `notifications/events/terminated`, which cutting the body here would lose.
  const endWithSession = (
    response: HttpServerResponse.HttpServerResponse,
    request: HttpServerRequest.HttpServerRequest,
    client: McpInvocationContext.McpClientCaller | undefined,
  ) => {
    const body = response.body;
    if (client === undefined || Option.isNone(sessions) || body._tag !== "Stream") return response;
    if (request.headers["mcp-method"] === "events/stream") return response;
    const invalidated = sessions.value
      .awaitInvalidation(AuthSessionId.make(client.sessionId))
      .pipe(Effect.ignore);
    return HttpServerResponse.setBody(
      response,
      HttpBody.stream(
        Stream.interruptWhen(body.stream, invalidated),
        body.contentType,
        body.contentLength,
      ),
    );
  };
  const lookupScope = yield* Effect.scope;
  // Every request reads it, and a remote added mid-thread shows the tools within a minute.
  const forgeOfThread = yield* Cache.make({
    capacity: 1_000,
    timeToLive: Duration.minutes(1),
    lookup: (threadId: ThreadId): Effect.Effect<boolean | undefined> =>
      Option.isNone(pullRequests) || Option.isNone(projections)
        ? Effect.undefined
        : projections.value.getThreadShell(threadId).pipe(
            Effect.flatMap((thread) =>
              thread === null
                ? Effect.undefined
                : pullRequests.value.servesProject(thread.projectId),
            ),
            Effect.orElseSucceed(() => undefined),
          ),
  });
  interface InFlightForgeLookup {
    readonly result: Deferred.Deferred<boolean | undefined>;
    readonly waitUntilNanos: bigint;
  }
  const inFlightForgeLookups = new Map<ThreadId, InFlightForgeLookup>();
  // Untraced: called inside `McpHttpServer.authenticateRequest`, which already owns the span.
  // A hung forge CLI must not hold requests past the client's connect timeout, an abandoned wait
  // must not interrupt the lookup, and one in-flight lookup only charges its wait budget once.
  const lookupForge = Effect.fnUntraced(function* (threadId: ThreadId) {
    if (Option.isNone(pullRequests) || Option.isNone(projections)) return undefined;
    const cached = yield* Cache.getSuccess(forgeOfThread, threadId);
    if (Option.isSome(cached)) return cached.value;

    const clock = yield* Clock.Clock;
    const entry = yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const existing = inFlightForgeLookups.get(threadId);
        if (existing !== undefined) return existing;
        const created: InFlightForgeLookup = {
          result: Deferred.makeUnsafe<boolean | undefined>(),
          waitUntilNanos: clock.monotonicTimeNanosUnsafe() + FORGE_LOOKUP_WAIT_NANOS,
        };
        inFlightForgeLookups.set(threadId, created);
        const fiber = yield* Cache.get(forgeOfThread, threadId).pipe(Effect.forkIn(lookupScope));
        fiber.addObserver((exit) => {
          if (inFlightForgeLookups.get(threadId) === created) {
            inFlightForgeLookups.delete(threadId);
          }
          Deferred.doneUnsafe(
            created.result,
            Effect.succeed(exit._tag === "Success" ? exit.value : undefined),
          );
        });
        return created;
      }),
    );

    const completed = yield* Deferred.poll(entry.result);
    if (Option.isSome(completed)) return yield* completed.value;
    const remainingNanos = entry.waitUntilNanos - clock.monotonicTimeNanosUnsafe();
    if (remainingNanos <= 0n) return undefined;
    return yield* Deferred.await(entry.result).pipe(
      Effect.timeoutOption(Duration.nanos(remainingNanos)),
      Effect.map(Option.getOrUndefined),
    );
  });
  const authenticateRequest = Effect.fn("McpHttpServer.authenticateRequest")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const authorization = request.headers.authorization;
    const token = parseBearerToken(request) ?? "";
    const invocation =
      (yield* registry.resolve(token)) ??
      (Option.isSome(clients) && token.length > 0
        ? yield* clients.value.authenticate(request)
        : undefined);
    if (!invocation) {
      yield* Effect.logWarning("rejected MCP request with an unusable credential", {
        reason:
          authorization === undefined
            ? "missing_authorization_header"
            : authorization.split(" ", 1)[0]?.toLowerCase() !== "bearer"
              ? "unsupported_scheme"
              : token.length === 0
                ? "missing_bearer_token"
                : "unknown_or_expired_token",
      });
      return unauthorized({
        request,
        presentedToken: token.length > 0,
        offerOAuth: Option.isSome(clients) && !looksLikeProviderToken(token),
      });
    }
    const asked = withModeLimit(
      withLinkLabel(withSenderThread(invocation, request), request),
      request,
    );
    if (asked === undefined) return invalidModeLimit;
    const limited = McpInvocationContext.withRuntimeModeCeiling(asked, runtimeModeCeiling);
    const { agentFeedback, workflows, threadGroups } = yield* settingsFlags;
    if (limited.client?.linked === true && linksDisabled !== undefined) {
      return linkedEnvironmentsOff;
    }
    const origin = Option.getOrUndefined(Option.map(requestUrl(request), (url) => url.origin));
    const forge =
      limited.thread === undefined ? undefined : yield* lookupForge(limited.thread.threadId);
    const toolExposure = parseMcpToolExposureMode(request.headers[MCP_TOOL_EXPOSURE_HEADER]);
    return {
      ...limited,
      questionCursor:
        limited.client?.linked === true
          ? request.headers[McpInvocationContext.QUESTION_CURSOR_HEADER]
          : undefined,
      linkedEnvironments: linksDisabled === undefined,
      agentFeedback,
      workflows,
      threadGroups,
      origin,
      ...(forge === undefined ? {} : { forge }),
      ...(toolExposure === undefined ? {} : { toolExposure }),
    };
  });
  // Untraced: a span here would wrap the tool call; the HTTP server span already covers it.
  return Effect.fnUntraced(function* (httpEffect) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    // The transport allows no browser Origin; refuse it before credentials, as the MCP spec requires.
    if (request.headers.origin !== undefined) return HttpServerResponse.empty({ status: 403 });
    const admitted = yield* authenticateRequest(request);
    if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
    if (yield* isUndefinedNotification(request)) return HttpServerResponse.empty({ status: 202 });
    const linkExpiresAt = admitted.client?.linkExpiresAt;
    return yield* httpEffect.pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, admitted),
      Effect.map(normalizeMcpHttpResponse),
      Effect.map((response) => endWithSession(response, request, admitted.client)),
      Effect.map((response) =>
        linkExpiresAt === undefined
          ? response
          : HttpServerResponse.setHeader(
              response,
              McpInvocationContext.LINK_EXPIRES_AT_HEADER,
              DateTime.formatIso(linkExpiresAt),
            ),
      ),
    );
  }) satisfies McpAuthMiddleware;
}).pipe(Effect.withSpan("McpHttpServer.makeAuthMiddleware"));

const layerMcpAuthMiddleware = HttpRouter.middleware<{
  provides: McpInvocationContext.McpInvocationContext;
}>()(makeMcpAuthMiddleware).layer;

export const encodeJsonText = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
export const cutText = (text: string, max: number) => {
  if (text.length <= max) return text;
  // Half an emoji serializes to a lone surrogate escape, which provider JSON parsers reject.
  const last = text.charCodeAt(max - 1);
  return `${text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max)}…`;
};

export const isMcpInvalidParams = Schema.is(McpSchema.InvalidParams);

export const layerMcpTransport = <RA, RE, RR>(
  registrations: Layer.Layer<RA, RE, RR>,
  name = "T3 Code",
  version: string = packageJson.version,
) =>
  McpServer.layerHttp({
    name,
    version,
    path: MCP_HTTP_PATH,
    protocols: mcpProtocols,
    allowSessionTermination: true,
    registrations,
  }).pipe(Layer.provide(layerMcpAuthMiddleware));

const enabledWhenFallbackClient = {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "t3-code", version: packageJson.version },
} as const;

const isToolRegistrationEnabled = (
  annotations: Context.Context<never>,
  initializePayload?: (typeof McpSchema.Initialize.payloadSchema)["Type"],
): boolean => {
  const enabledWhen = Context.getOrUndefined(annotations, McpSchema.EnabledWhen);
  if (enabledWhen === undefined) return true;
  if (initializePayload !== undefined) return enabledWhen(initializePayload);
  const fiber = Fiber.getCurrent();
  const client = fiber
    ? Context.getOrUndefined(fiber.context, McpSchema.McpServerClient)
    : undefined;
  return enabledWhen(client?.initializePayload ?? enabledWhenFallbackClient);
};

export const layerToolExposure = Layer.effect(
  McpToolExposure.McpToolExposure,
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    return McpToolExposure.make(
      () =>
        server.tools.map(({ tool, annotations }) => ({
          name: tool.name,
          description: tool.description ?? "",
          inputSchema: tool.inputSchema,
          isEnabled: () => isToolRegistrationEnabled(annotations),
        })),
      () => server.notifications["notifications/tools/list_changed"]({}),
    );
  }),
);

const isMcpInternalError = Schema.is(McpSchema.InternalError);

const MAX_COMPUTER_PAYLOAD_CHARS = 6000;
const MAX_TOOL_SUMMARY_CHARS = 1024;
const COMPUTER_INPUT_PROPERTIES = DeskComputer.inputSchema.properties as Readonly<
  Record<string, { readonly type?: string; readonly enum?: ReadonlyArray<unknown> }>
>;

const encodeJsonTextSafe = (value: unknown): string | undefined => {
  try {
    return encodeJsonText(value);
  } catch {
    return undefined;
  }
};

const isAllowedComputerScalar = (
  property: { readonly type?: string; readonly enum?: ReadonlyArray<unknown> },
  value: unknown,
): boolean => {
  switch (property.type) {
    case "string":
      return (
        typeof value === "string" && (property.enum === undefined || property.enum.includes(value))
      );
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    default:
      return false;
  }
};

/**
 * Validates flat scalar `computer_use` fields from `DeskComputer.inputSchema.properties` before
 * serializing, bounding the full JSON payload (including optional string `toolSummary`) to 6000
 * JS characters and returning a copy with `toolSummary` stripped.
 */
const validateComputerArguments = (input: unknown): Record<string, unknown> | undefined => {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return undefined;
  const record = input as Record<string, unknown>;
  const checked: Record<string, unknown> = {};
  const sanitized: Record<string, unknown> = {};
  for (const key of Object.keys(record)) {
    const value = record[key];
    if (key === "toolSummary") {
      if (typeof value !== "string") return undefined;
      checked[key] = value;
      continue;
    }
    if (!Object.hasOwn(COMPUTER_INPUT_PROPERTIES, key)) return undefined;
    const property = COMPUTER_INPUT_PROPERTIES[key];
    if (property === undefined || !isAllowedComputerScalar(property, value)) return undefined;
    checked[key] = value;
    sanitized[key] = value;
  }
  if (!Object.hasOwn(sanitized, "action")) return undefined;
  const encoded = encodeJsonTextSafe(checked);
  if (encoded === undefined || encoded.length > MAX_COMPUTER_PAYLOAD_CHARS) return undefined;
  return sanitized;
};

/**
 * agy requires a display-only `toolSummary` on every MCP call and models copy it into the
 * proxied arguments, where the target tool's strict argument check would reject the call.
 */
const withoutUndeclaredToolSummary = (
  args: Record<string, unknown>,
  inputSchema: unknown,
): Record<string, unknown> => {
  if (!Object.hasOwn(args, "toolSummary") || typeof args.toolSummary !== "string") return args;
  const properties = Predicate.isObject(inputSchema)
    ? (inputSchema as { readonly properties?: unknown }).properties
    : undefined;
  if (Predicate.isObject(properties) && Object.hasOwn(properties, "toolSummary")) return args;
  const { toolSummary: _toolSummary, ...rest } = args;
  return rest;
};

/**
 * Runs a deferred T3 MCP tool by name for ACP harnesses that freeze their tool list
 * per turn. Registered directly on `McpServer` so image results pass through intact.
 */
export const registerDeskComputer = Effect.fn("DeskComputer.register")(function* () {
  if (!DeskComputer.available) return;
  const server = yield* McpServer.McpServer;
  const store = Option.getOrUndefined(
    yield* Effect.serviceOption(ProjectionStore.ProjectionStoreV2),
  );
  const random = Option.getOrUndefined(yield* Effect.serviceOption(SecureRandom.SecureRandom));
  if (!store || !random) return;
  const computerInputSchema = { ...DeskComputer.inputSchema, type: "object" as const };
  yield* server.addTool({
    tool: new McpSchema.Tool({
      name: "computer_use",
      description: DeskComputer.description,
      inputSchema: computerInputSchema,
      annotations: { readOnlyHint: false, openWorldHint: true, destructiveHint: true },
    }),
    annotations: Context.make(
      McpSchema.EnabledWhen,
      () =>
        McpInvocationContext.hiddenFromOutsideClients() &&
        McpInvocationContext.hiddenFromSubagents(),
    ),
    handle: Effect.fn("DeskComputer.call")(function* (payload: unknown) {
      const scope = Option.getOrUndefined(
        yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext),
      );
      const caller = scope?.thread;
      if (
        !caller ||
        caller.subagent ||
        scope?.client ||
        !["codex", "antigravity"].includes(caller.providerInstanceId)
      )
        return DeskComputer.refusal("Only a local active assistant can use this tool.");
      const sanitizedPayload = validateComputerArguments(payload);
      if (sanitizedPayload === undefined) return DeskComputer.refusal("Invalid computer action.");
      const current = store.getThreadShell(caller.threadId).pipe(Effect.orElseSucceed(() => null));
      const active = yield* current;
      if (
        !active?.activeRunId ||
        active.latestRunStopRequested ||
        active.archivedAt ||
        active.delegatedFrom ||
        active.workflowRun ||
        active.latestRunBackgroundWake ||
        active.providerInstanceId !== caller.providerInstanceId ||
        active.runtimeMode !== "approval-required"
      )
        return DeskComputer.refusal("No active, manually confirmed desktop turn.");
      const id = yield* random.uuidV4();
      const request = Effect.gen(function* () {
        const reviewed = yield* DeskComputer.exchange(id, "review", {
          thread: caller.threadId,
          run: active.activeRunId,
          provider: caller.providerInstanceId,
          title: active.title.slice(0, 90),
          payload: sanitizedPayload,
        });
        if (!reviewed.ok) return DeskComputer.refusal(reviewed.text);
        const latest = yield* current;
        if (
          !latest ||
          latest.activeRunId !== active.activeRunId ||
          latest.latestRunStopRequested ||
          latest.archivedAt ||
          latest.providerInstanceId !== caller.providerInstanceId ||
          latest.runtimeMode !== "approval-required"
        )
          return DeskComputer.refusal("The original turn ended before approval.");
        const result = yield* DeskComputer.exchange(id, "execute", {});
        if (!result.ok) return DeskComputer.refusal(result.text);
        return new McpSchema.CallToolResult({
          isError: false,
          content: [
            { type: "text", text: result.text },
            ...(result.image
              ? [
                  {
                    type: "image" as const,
                    mimeType: "image/jpeg",
                    data: Buffer.from(result.image, "base64"),
                  },
                ]
              : []),
          ],
        });
      });
      return yield* request.pipe(Effect.ensuring(Effect.sync(() => DeskComputer.abandon(id))));
    }),
  });
});

export type ToolCallProfile = "generic" | "sine";

export const registerToolCall = Effect.fn("McpHttpServer.registerToolCall")(function* (
  profile: ToolCallProfile = "generic",
) {
  const server = yield* McpServer.McpServer;
  const isSine = profile === "sine";
  const annotations = Context.make(
    McpSchema.EnabledWhen,
    isSine
      ? () =>
          McpInvocationContext.hiddenFromOutsideClients() &&
          McpInvocationContext.hiddenFromSubagents()
      : McpInvocationContext.hiddenFromOutsideClients,
  );
  yield* server.addTool({
    tool: new McpSchema.Tool({
      name: McpToolExposure.TOOL_CALL,
      description: isSine
        ? "Invoke the Sine computer_use tool by exact name."
        : "Invoke any T3 Code MCP tool by exact name (find schemas with tool_search first).",
      inputSchema: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: isSine ? "Exact tool name (computer_use)." : "Exact T3 MCP tool name.",
            ...(isSine ? { enum: ["computer_use"] } : {}),
          },
          arguments: {
            type: "object",
            description: isSine
              ? "Arguments object for computer_use."
              : "Arguments object for that tool.",
          },
        },
        required: ["name"],
        ...(isSine ? { additionalProperties: false } : {}),
      },
      annotations: {
        readOnlyHint: false,
        openWorldHint: false,
      },
    }),
    annotations,
    handle: (payload) =>
      Effect.withFiber((fiber) => {
        const invocation = Context.getOrUndefined(
          fiber.context,
          McpInvocationContext.McpInvocationContext,
        );
        if (invocation?.thread === undefined) {
          return Effect.fail(
            new McpSchema.InvalidParams({
              message: isSine
                ? "tool_call requires an active Sine thread session."
                : "tool_call requires an active T3 thread session.",
            }),
          );
        }
        if (isSine && (invocation.thread.subagent || invocation.client !== undefined)) {
          return Effect.fail(
            new McpSchema.InvalidParams({
              message: "tool_call is not available for this caller.",
            }),
          );
        }
        const record =
          typeof payload === "object" && payload !== null && !Array.isArray(payload)
            ? (payload as Record<string, unknown>)
            : undefined;
        if (isSine) {
          if (record === undefined) {
            return Effect.fail(
              new McpSchema.InvalidParams({ message: "tool_call payload must be a JSON object." }),
            );
          }
          if (Object.hasOwn(record, "toolSummary") && typeof record.toolSummary !== "string") {
            return Effect.fail(
              new McpSchema.InvalidParams({ message: "toolSummary must be a string." }),
            );
          }
          if (
            typeof record.toolSummary === "string" &&
            record.toolSummary.length > MAX_TOOL_SUMMARY_CHARS
          ) {
            return Effect.fail(
              new McpSchema.InvalidParams({ message: "toolSummary exceeds maximum length." }),
            );
          }
          for (const key of Object.keys(record)) {
            if (key !== "name" && key !== "arguments" && key !== "toolSummary") {
              return Effect.fail(
                new McpSchema.InvalidParams({ message: "Unknown argument(s) in tool_call." }),
              );
            }
          }
        }
        const name = isSine
          ? typeof record?.name === "string"
            ? record.name
            : ""
          : typeof record?.name === "string"
            ? record.name.trim()
            : "";
        if (name.length === 0) {
          return Effect.fail(new McpSchema.InvalidParams({ message: "name is required." }));
        }
        if (isSine && name !== "computer_use") {
          return Effect.fail(
            new McpSchema.InvalidParams({ message: "Tool is not allowed via tool_call." }),
          );
        }
        if (name === McpToolExposure.TOOL_CALL || name === McpToolExposure.TOOL_SEARCH) {
          return Effect.fail(
            new McpSchema.InvalidParams({ message: `Cannot invoke '${name}' via tool_call.` }),
          );
        }
        const rawArgs = record?.arguments;
        if (
          rawArgs !== undefined &&
          (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs))
        ) {
          return Effect.fail(
            new McpSchema.InvalidParams({ message: "arguments must be a JSON object." }),
          );
        }
        const args = (rawArgs as Record<string, unknown> | undefined) ?? {};
        const targetEntry = server.tools.find((candidate) => candidate.tool.name === name);
        if (isSine && targetEntry === undefined) {
          return Effect.fail(
            new McpSchema.InvalidParams({ message: `Tool '${name}' is not available.` }),
          );
        }
        let forwardedArgs: Record<string, unknown>;
        if (name === "computer_use") {
          const validated = validateComputerArguments(args);
          if (validated === undefined) {
            return Effect.fail(
              new McpSchema.InvalidParams({ message: "Invalid computer action." }),
            );
          }
          forwardedArgs = validated;
        } else {
          forwardedArgs = withoutUndeclaredToolSummary(args, targetEntry?.tool.inputSchema);
        }
        const requestContext = Context.getOrUndefined(fiber.context, McpSchema.McpRequestContext);
        const client =
          Context.getOrUndefined(fiber.context, McpSchema.McpServerClient) ??
          McpSchema.McpServerClient.of({
            clientId: 0,
            clientCapabilities: requestContext?.clientCapabilities ?? {},
            clientInfo: requestContext?.clientInfo ?? enabledWhenFallbackClient.clientInfo,
            protocolVersion: enabledWhenFallbackClient.protocolVersion,
            initializePayload: {
              protocolVersion: enabledWhenFallbackClient.protocolVersion,
              capabilities: requestContext?.clientCapabilities ?? {},
              clientInfo: requestContext?.clientInfo ?? enabledWhenFallbackClient.clientInfo,
            },
            getClient: Effect.die("Stateless MCP requests do not expose a client RPC handle."),
          });
        return server
          .callTool({
            name,
            arguments: forwardedArgs,
          })
          .pipe(
            Effect.provideService(McpSchema.McpServerClient, client),
            Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
            Effect.catch(
              (
                error,
              ): Effect.Effect<
                McpSchema.CallToolResult,
                McpSchema.InternalError | McpSchema.InvalidParams
              > => {
                if (isMcpInvalidParams(error)) {
                  const entry = server.tools.find(
                    (candidate) =>
                      candidate.tool.name === name &&
                      isToolRegistrationEnabled(candidate.annotations, client.initializePayload),
                  );
                  if (entry !== undefined) {
                    return Effect.succeed(
                      new McpSchema.CallToolResult({
                        isError: true,
                        content: [
                          {
                            type: "text",
                            text: `${error.message}\nExpected inputSchema: ${encodeJsonText(entry.tool.inputSchema)}`,
                          },
                        ],
                      }),
                    );
                  }
                  return Effect.fail(error);
                }
                return Effect.fail(
                  isMcpInternalError(error)
                    ? error
                    : new McpSchema.InternalError({ message: error.message }),
                );
              },
            ),
          );
      }),
  });
});

/**
 * A provider session sending `MCP_TOOL_EXPOSURE_HEADER` (`deferred` or `deferred-proxy`)
 * lists only its core set (plus any tools dynamically loaded in `deferred` mode).
 * Calls are never gated, and every other client lists everything except `tool_search`/`tool_call`.
 */
export const layerDeferredListing = McpServer.visibility(
  Effect.gen(function* () {
    const exposure = yield* McpToolExposure.McpToolExposure;
    // Untraced: it runs once per tool on every list request.
    return Effect.fnUntraced(function* ({ method, target, headers }: McpServer.MiddlewareOptions) {
      if (method !== "tools/list") return true;
      const scope = yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext);
      const providerSessionId = Option.getOrUndefined(scope)?.thread?.providerSessionId;
      if (
        providerSessionId !== undefined &&
        headers[MCP_DIRECT_TOOLS_HEADER]?.trim() === "1" &&
        !CODEX_DIRECT_ONLY_T3_TOOL_SET.has(target)
      ) {
        return false;
      }
      const mode = parseMcpToolExposureMode(headers[MCP_TOOL_EXPOSURE_HEADER]);
      if (mode === undefined || providerSessionId === undefined) {
        return target !== McpToolExposure.TOOL_SEARCH && target !== McpToolExposure.TOOL_CALL;
      }
      return target === "computer_use" || exposure.isListed(providerSessionId, target, mode);
    });
  }),
  { global: true },
);

const layerSineTools = Layer.mergeAll(
  Layer.effectDiscard(registerToolCall("sine")),
  Layer.effectDiscard(registerDeskComputer()),
  layerDeferredListing,
).pipe(Layer.provide(layerToolExposure));

export const layerSine = (version: string) =>
  layerMcpTransport(layerSineTools.pipe(Layer.provide(ToolFailures.layer)), "Sine", version);
