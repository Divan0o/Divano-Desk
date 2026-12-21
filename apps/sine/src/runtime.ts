// Derived from T3 Code (MIT License, see LICENSES/T3-Code-MIT.txt).
// Dedicated local-only composition root for the Sine macOS service bundle.
// Reuses extracted shared layers without mounting PR, browser, peer, cloud, update, or relay services.
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import { isAgentMcpServerOff } from "@t3tools/shared/agentTools";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http";

import packageJson from "../package.json" with { type: "json" };
import * as AssetSigner from "../../server/src/assets/AssetSigner.ts";
import * as NativeAppIconResolver from "../../server/src/assets/NativeAppIconResolver.ts";
import * as EnvironmentAuth from "../../server/src/auth/EnvironmentAuth.ts";
import * as McpOAuth from "../../server/src/auth/McpOAuth.ts";
import * as ReplayMarkers from "../../server/src/auth/replayMarkers.ts";
import * as ServerSecretStore from "../../server/src/auth/ServerSecretStore.ts";
import * as EnvironmentKeys from "../../server/src/cloud/environmentKeys.ts";
import {
  pointServicePathAtRuntime,
  resolveLauncherPath,
} from "../../server/src/cloud/pinnedRuntime.ts";
import * as ServiceLauncherClient from "../../server/src/cloud/serviceLauncherClient.ts";
import * as ServerConfig from "../../server/src/config.ts";
import * as CheckpointDiffQuery from "../../server/src/checkpointing/CheckpointDiffQuery.ts";
import * as HistoryReads from "../../server/src/diagnostics/HistoryReads.ts";
import * as DirectEndpoints from "../../server/src/environment/DirectEndpoints.ts";
import * as RemoteOpenTargets from "../../server/src/environment/RemoteOpenTargets.ts";
import * as EnvironmentTheme from "../../server/src/environmentTheme.ts";
import * as HomeWidgets from "../../server/src/homeWidgets.ts";
import { withRootRequestSpans, withUntracedRequests } from "../../server/src/http.ts";
import * as ServerHttp from "../../server/src/http.ts";
import * as Keybindings from "../../server/src/keybindings.ts";
import * as AgentMcpServers from "../../server/src/mcp/AgentMcpServers.ts";
import * as McpClientOAuth from "../../server/src/mcp/McpClientOAuth.ts";
import * as McpGateway from "../../server/src/mcp/McpGateway.ts";
import * as McpGatewayHttp from "../../server/src/mcp/McpGatewayHttp.ts";
import * as McpHttpServer from "../../server/src/mcp/SessionMcp.ts";
import * as McpServerIcons from "../../server/src/mcp/McpServerIcons.ts";
import * as McpSessionRegistry from "../../server/src/mcp/McpSessionRegistry.ts";
import * as McpSignInNotices from "../../server/src/mcp/McpSignInNotices.ts";
import * as MilestoneHub from "../../server/src/milestones/MilestoneHub.ts";
import * as PendingSettleScripts from "../../server/src/orchestration-v2/PendingSettleScripts.ts";
import * as NativeChildWorkQuery from "../../server/src/orchestration-v2/NativeChildWorkQuery.ts";
import * as ProjectStore from "../../server/src/orchestration-v2/ProjectStore.ts";
import * as ProjectionStoreV2 from "../../server/src/orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../server/src/orchestration-v2/ProviderAdapterRegistry.ts";
import * as RuntimeLayer from "../../server/src/orchestration-v2/sessionRuntime.ts";
import * as ThreadSearch from "../../server/src/orchestration-v2/ThreadSearch.ts";
import * as ThreadViewers from "../../server/src/orchestration-v2/ThreadViewers.ts";
import { fixPath } from "../../server/src/os-jank.ts";
import * as DatabaseMigrationProgress from "../../server/src/persistence/DatabaseMigrationProgress.ts";
import * as SqlitePersistence from "../../server/src/persistence/Sqlite.ts";
import * as ManagedPolicy from "../../server/src/policy/ManagedPolicy.ts";
import * as AgentScopeLive from "../../server/src/process/agentScope.ts";
import * as ExternalLauncher from "../../server/src/process/externalLauncher.ts";
import * as ProcessLauncher from "../../server/src/process/ProcessLauncher.ts";
import * as ProcessRunner from "../../server/src/processRunner.ts";
import * as ProjectEnrichmentService from "../../server/src/project/ProjectEnrichmentService.ts";
import * as HostResources from "../../server/src/resourceTelemetry/HostResources.ts";
import * as AntigravityInstallation from "../../server/src/provider/AntigravityInstallation.ts";
import * as CodexInstallation from "../../server/src/provider/CodexInstallation.ts";
import * as CodexManagedTokenBroker from "../../server/src/provider/CodexManagedTokenBroker.ts";
import * as ModelManifest from "../../server/src/provider/ModelManifest.ts";
import * as OptionalProviderLayers from "../../server/src/provider/OptionalProviderLayers.ts";
import * as ProjectSettingsOverrideSweep from "../../server/src/provider/ProjectSettingsOverrideSweep.ts";
import * as ProviderHostLive from "../../server/src/provider/ProviderHostLive.ts";
import * as ProviderInstallation from "../../server/src/provider/providerInstallation.ts";
import * as ProviderInstallationGate from "../../server/src/provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistryHydration from "../../server/src/provider/ProviderInstanceRegistryHydration.ts";
import * as ProviderRegistry from "../../server/src/provider/ProviderRegistry.ts";
import * as ResetCreditCoordinator from "../../server/src/provider/resetCreditCoordinator.ts";
import * as VendorCliInstallation from "../../server/src/provider/VendorCliInstallation.ts";
import * as SecretCheck from "../../server/src/secrets/SecretCheck.ts";
import * as SecretResolver from "../../server/src/secrets/SecretResolver.ts";
import { ScheduledTaskWebhookOrigin } from "../../server/src/scheduledTasks/ScheduledTaskService.ts";
import * as ServerActivation from "../../server/src/serverActivation.ts";
import * as ServerLifecycleEvents from "../../server/src/serverLifecycleEvents.ts";
import * as ServerOwnership from "../../server/src/serverOwnership.ts";
import { makePersistedServerRuntimeState } from "../../server/src/serverRuntimeState.ts";
import * as ServerRuntimeStartup from "../../server/src/sessionStartup.ts";
import * as ServerSettings from "../../server/src/serverSettings.ts";
import * as Shared from "../../server/src/SessionLayers.ts";
import * as AnalyticsService from "../../server/src/telemetry/AnalyticsService.ts";
import * as ProviderUsageAnalytics from "../../server/src/telemetry/ProviderUsageAnalytics.ts";
import * as UsageLimitSources from "../../server/src/usage/UsageLimitSources.ts";
import * as VcsAutomaticFetchInterval from "../../server/src/vcs/VcsAutomaticFetchInterval.ts";
import * as VcsProcess from "../../server/src/vcs/VcsProcess.ts";
import * as LocalEnvironment from "./localEnvironment.ts";
import * as NoTerminal from "./noTerminal.ts";
import * as SineRoutes from "./routes.ts";

const layerLocalServerEnvironment = LocalEnvironment.layer;

const layerLocalAuth = EnvironmentAuth.layer.pipe(
  Layer.provideMerge(Shared.layerPersistence),
  Layer.provide(layerLocalServerEnvironment),
  Layer.provide(ServerSecretStore.layer),
);

const noNetworkTargets = Effect.fn("Sine.noNetworkTargets")(() => Effect.succeed([] as const));
const layerNoRemoteOpenTargets = Layer.succeed(
  RemoteOpenTargets.RemoteOpenTargets,
  RemoteOpenTargets.RemoteOpenTargets.of({
    resolveTargets: noNetworkTargets,
    resolveSettledTargets: noNetworkTargets,
  }),
);

const layerNoDirectEndpoints = Layer.succeed(
  DirectEndpoints.DirectEndpoints,
  DirectEndpoints.DirectEndpoints.of({
    resolveAvailable: noNetworkTargets,
    resolve: noNetworkTargets,
  }),
);

const layerNoScheduledTaskWebhookOrigin = Layer.succeed(
  ScheduledTaskWebhookOrigin,
  Effect.succeed({ relayHookBaseUrl: null }),
);

const layerMcpProviderStartupFailureClearer = Layer.effectDiscard(
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const sessions = yield* McpProviderSessions.McpProviderSessions;
    // A removed or disabled server won't start again to report recovery.
    const changes = yield* settings.subscribeChanges;
    let previous = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => undefined));
    yield* changes.pipe(
      Stream.runForEach((current) => {
        const before = previous;
        previous = current;
        return sessions.clearStartupFailures(({ name, definedBy, projectId }) => {
          if (definedBy === "agent") return isAgentMcpServerOff(current, name);
          if (before === undefined) return false;
          const config = (value: typeof current) =>
            projectId === null
              ? value.mcpServers[name]
              : value.projectSettingsOverrides[projectId]?.mcpServers?.[name];
          return JSON.stringify(config(before)) !== JSON.stringify(config(current));
        });
      }),
      Effect.forkScoped,
    );
  }),
);

const layerLocalOrchestrationV2Runtime = RuntimeLayer.layerLocalSession.pipe(
  Layer.provide(UsageLimitSources.layerResetFallback),
  Layer.provide(Shared.layerTaskFolders),
  Layer.provide(layerNoScheduledTaskWebhookOrigin),
  Layer.provide(ProviderUsageAnalytics.layer),
  Layer.provide(Shared.layerCheckpointStore),
  Layer.provide(Shared.layerGitWorkflow),
);

const layerLocalOrchestrationApplication = Layer.merge(
  CheckpointDiffQuery.layer,
  NativeChildWorkQuery.layer,
).pipe(
  Layer.provideMerge(Shared.layerCheckpointStore),
  Layer.provideMerge(layerLocalOrchestrationV2Runtime),
);

const layerLocalCoreDependenciesBase = Layer.mergeAll(
  ProviderInstallation.layer,
  ReplayMarkers.layer,
  Layer.effectDiscard(ProjectSettingsOverrideSweep.sweep),
  layerMcpProviderStartupFailureClearer,
).pipe(
  Layer.provideMerge(layerLocalOrchestrationApplication),
  // Shared hub for milestone events.
  Layer.provideMerge(MilestoneHub.layer),
  Layer.provideMerge(Shared.layerTaskFolders),
  Layer.provideMerge(RuntimeLayer.layerEventInfrastructure),
  Layer.provideMerge(
    Layer.mergeAll(ProjectStore.layer, ThreadSearch.layer, PendingSettleScripts.layer),
  ),
  Layer.provideMerge(SecretCheck.layer),
  Layer.provideMerge(SecretResolver.layer),
  // Above the settings it writes when a theme is applied.
  Layer.provideMerge(Layer.merge(EnvironmentTheme.layer, HomeWidgets.layer)),
  Layer.provideMerge(Shared.layerServerSettings),
  Layer.provideMerge(Shared.layerSourceControlProviderRegistry),
  Layer.provideMerge(Shared.layerGit),
  Layer.provideMerge(Shared.layerVcs),
  Layer.provideMerge(Shared.layerTerminal.pipe(Layer.provide(NoTerminal.layer))),
  Layer.provideMerge(HistoryReads.layer.pipe(Layer.provideMerge(Shared.layerPersistence))),
  Layer.provideMerge(Layer.mergeAll(Keybindings.layer, UsageLimitSources.layer)),
  Layer.provideMerge(ProviderRegistry.layer),
  Layer.provideMerge(
    ProviderInstanceRegistryHydration.layer.pipe(
      Layer.provide(SqlitePersistence.layerConfig),
      Layer.provide(Shared.layerNativeTelemetry),
    ),
  ),
  // One gate for the server, below hydration so the Claude adapter sees it: layers memoize by
  // reference, so the runtime layer shares it.
  Layer.provideMerge(ProviderInstallationGate.layer),
  // Provider hydration builds the Claude runner, which reports agents to the shared scanner.
  Layer.provideMerge(Shared.layerPortScanner),
  Layer.provideMerge(
    Layer.mergeAll(
      AntigravityInstallation.AntigravityInstallation.layer.pipe(
        Layer.provide(Shared.layerServerSettings),
      ),
      CodexInstallation.CodexInstallation.layer,
      VendorCliInstallation.layer,
    ),
  ),
);

const layerLocalCoreDependencies = layerLocalCoreDependenciesBase.pipe(
  Layer.provideMerge(NoTerminal.layer),
  Layer.provideMerge(AcpRegistrySupport.layerFromHost.pipe(Layer.provide(ProviderHostLive.layer))),
  Layer.provideMerge(
    Layer.mergeAll(
      Shared.layerProviderEventLoggers,
      ModelManifest.layerModelCatalog.pipe(Layer.provideMerge(ModelManifest.layer)),
      ResetCreditCoordinator.layer,
      ProviderLatestVersions.layer,
      McpProviderSessions.layer,
    ),
  ),
  Layer.provideMerge(OptionalProviderLayers.runtime),
  Layer.provideMerge(Shared.layerWorkspace),
  Layer.provideMerge(ProjectEnrichmentService.layer),
  Layer.provideMerge(
    Layer.mergeAll(NativeAppIconResolver.layer, Shared.layerProjectFaviconResolver),
  ),
  Layer.provideMerge(Shared.layerRepositoryIdentityResolver),
  Layer.provideMerge(CodexManagedTokenBroker.layer),
  Layer.provideMerge(layerLocalServerEnvironment),
  Layer.provideMerge(layerLocalAuth),
  Layer.provideMerge(Layer.mergeAll(AssetSigner.layer, EnvironmentKeys.layer)),
  Layer.provideMerge(ServerSecretStore.layer),
);

const layerLocalRuntimeDependencies = layerLocalCoreDependencies.pipe(
  Layer.provideMerge(Shared.layerBackground),
  // The same layer the event sink uses; memoized, subscriptions and batch ranking share it.
  Layer.provideMerge(ThreadViewers.layer),
  Layer.provideMerge(HostResources.layer.pipe(Layer.provide(Shared.layerNativeTelemetry))),
  // Layers memoize by reference, so this is the same policy the settings layer reads.
  Layer.provideMerge(AnalyticsService.layer.pipe(Layer.provide(ManagedPolicy.layer))),
  Layer.provideMerge(ExternalLauncher.layer),
  Layer.provideMerge(layerNoRemoteOpenTargets),
  Layer.provideMerge(layerNoDirectEndpoints),
  Layer.provideMerge(ServerLifecycleEvents.layer),
  // GitVcsDriver.layer is memoized and some of its build sites live outside this file, so the
  // fetch interval goes in context here, before the first build captures it.
  Layer.provideMerge(
    VcsAutomaticFetchInterval.layer.pipe(Layer.provide(Shared.layerServerSettings)),
  ),
  // Reuse the memoized settings layer (which includes ManagedPolicy) so later providers in this
  // chain see both without opening the database a second time.
  Layer.provideMerge(Shared.layerServerSettings),
  Layer.provide(NetService.layer),
);

const layerCommandReadiness = HttpRouter.middleware(
  (httpEffect) =>
    Effect.flatMap(ServerRuntimeStartup.ServerRuntimeStartup, (startup) =>
      startup.awaitCommandReady.pipe(Effect.orDie, Effect.andThen(httpEffect)),
    ),
  { global: true },
);

const layerMakeLocalRoutes = Layer.mergeAll(
  SineRoutes.routes,
  McpGatewayHttp.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        ProjectionStoreV2.layer,
        McpSignInNotices.layer.pipe(
          Layer.provide(
            Layer.mergeAll(ProjectionStoreV2.layer, RuntimeLayer.layerEventSink, IdAllocator.layer),
          ),
        ),
      ),
    ),
  ),
  McpHttpServer.layerSine(packageJson.version).pipe(
    Layer.provide(ProviderAdapterRegistry.layerFromProviderInstanceRegistry),
    Layer.provide(McpOAuth.layerMcpClientAuthenticator),
    Layer.provide(ProjectionStoreV2.layer),
  ),
).pipe(
  Layer.provide(Shared.layerServerSettings),
  Layer.provide(layerCommandReadiness),
  Layer.provide(ServerHttp.layerBrowserApiCors),
  Layer.provide(ServerHttp.layerHttpCompression),
);

const layerMakeLocalServer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    // Before anything opens the database: one server per T3 home.
    const ownership = yield* ServerOwnership.acquireServerOwnership(config.serverRuntimeStatePath);
    const activation = yield* Deferred.make<void>();
    const awaitActivation = Deferred.await(activation);
    const layerActivation = Layer.succeed(ServerActivation.ServerActivation, awaitActivation);
    const runtimeStateParked = yield* Deferred.make<void>();
    const routesReady = yield* Deferred.make<void>();
    const layerLauncher = ServiceLauncherClient.layer;

    // fixPath rewrites PATH, so pin the launcher the shell chose before it does.
    const invokedAs = (yield* resolveLauncherPath) ?? (yield* HostProcess.InvokedAs);
    // Before fixPath: its login shell probe inherits PATH.
    yield* pointServicePathAtRuntime(config.baseDir, packageJson.version);
    yield* fixPath({ shellEnvironmentPrepared: config.shellEnvironmentPrepared });

    const layerHttpListening = Layer.effectDiscard(
      Effect.gen(function* () {
        yield* HttpServer.HttpServer;
        const startup = yield* ServerRuntimeStartup.ServerRuntimeStartup;
        yield* startup.markHttpListening;
      }),
    );

    const layerLocalRuntimeState = Layer.effectDiscard(
      Effect.gen(function* () {
        yield* Deferred.succeed(runtimeStateParked, undefined).pipe(Effect.orDie);
        yield* awaitActivation;
        const server = yield* HttpServer.HttpServer;
        const address = server.address;
        if (typeof address === "string" || !("port" in address)) {
          return;
        }

        const launcher = yield* ServiceLauncherClient.ServiceLauncherClient;
        const state = yield* makePersistedServerRuntimeState({
          config,
          port: address.port,
          serviceManaged: launcher.managed,
          managedPolicy: yield* ManagedPolicy.loadedPolicy(yield* ManagedPolicy.ManagedPolicy),
        });
        yield* ownership
          .publish({ ...state, serverVersion: packageJson.version })
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Failed to persist server runtime state", { cause }),
            ),
          );
      }),
    );

    const layerRuntimeServices = ServerRuntimeStartup.layerLocalSession({
      activate: Deferred.succeed(activation, undefined).pipe(Effect.asVoid),
      abort: (error) => Deferred.die(activation, error).pipe(Effect.asVoid),
      awaitAuxiliaryParked: Effect.all(
        [Deferred.await(runtimeStateParked), Deferred.await(routesReady)],
        { concurrency: "unbounded" },
      ).pipe(Effect.asVoid),
    }).pipe(Layer.provideMerge(layerLocalRuntimeDependencies));

    const layerRoutes = HttpRouter.serve(layerMakeLocalRoutes.pipe(Layer.provide(layerLauncher)), {
      disableLogger: !config.logWebSocketEvents,
      routerConfig: Shared.HTTP_ROUTER_CONFIG,
    }).pipe(
      withUntracedRequests,
      withRootRequestSpans,
      Layer.tap(() => Deferred.succeed(routesReady, undefined).pipe(Effect.orDie)),
    );

    const layerServerApplication = Layer.mergeAll(
      layerRoutes,
      layerHttpListening,
      layerLocalRuntimeState.pipe(Layer.provide(layerLauncher)),
    );

    return layerServerApplication.pipe(
      Layer.provideMerge(layerRuntimeServices),
      // One gateway for the sessions that route through it and the /mcp/up route that serves them.
      Layer.provideMerge(
        McpGateway.layer.pipe(
          Layer.provideMerge(McpClientOAuth.layer.pipe(Layer.provide(ServerSecretStore.layer))),
        ),
      ),
      Layer.provideMerge(AgentMcpServers.layer.pipe(Layer.provide(Shared.layerServerSettings))),
      Layer.provideMerge(McpServerIcons.layer),
      Layer.provideMerge(McpSessionRegistry.layer.pipe(Layer.provide(layerLocalServerEnvironment))),
      Layer.provide(layerActivation),
      Layer.provideMerge(Shared.layerHttpServer),
      Layer.provide(DatabaseMigrationProgress.layer),
      Layer.provide(Shared.layerApplicationObservability),
      Layer.provideMerge(FetchHttpClient.layer),
      Layer.provide(VcsProcess.layer),
      Layer.provideMerge(AgentScopeLive.layer),
      Layer.provideMerge(Shared.layerPlatformServices),
      Layer.provideMerge(FeatureFlags.layer),
      Layer.provide(Layer.succeed(HostProcess.InvokedAs, invokedAs)),
    );
  }),
).pipe(Layer.provide(ProcessRunner.layer));

export const runLocalService = Layer.launch(
  // For the layers above whose spawner requirement is not met by one of them.
  layerMakeLocalServer.pipe(
    Layer.provide(ProcessLauncher.layerServer.pipe(Layer.provide(Shared.layerSpawner))),
  ),
);
