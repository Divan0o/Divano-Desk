import {
  DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL,
  DEFAULT_SERVER_SETTINGS,
  type Project,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import * as BackgroundPolicy from "./background/BackgroundPolicy.ts";
import * as ServiceLauncherClient from "./cloud/serviceLauncherClient.ts";
import * as ServerConfig from "./config.ts";
import * as DeviceService from "./device/DeviceService.ts";
import * as GitWorkflowService from "./git/GitWorkflowService.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "./orchestration-v2/ThreadManagementService.ts";
import * as ExternalLauncher from "./process/externalLauncher.ts";
import * as ProjectService from "./project/ProjectService.ts";
import * as AgentAwarenessRelay from "./relay/AgentAwarenessRelay.ts";
import { forkParked } from "./serverActivation.ts";
import * as ServerSettings from "./serverSettings.ts";
import * as SessionStartup from "./sessionStartup.ts";
import { headlessServeOutput, resolveLocalOrigin } from "./startupAccess.ts";
import * as AnalyticsService from "./telemetry/AnalyticsService.ts";
import { getServerOwners } from "./telemetry/Identify.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import { VcsAutomaticFetchInterval } from "./vcs/VcsAutomaticFetchInterval.ts";
import { remoteRefreshFailureDelay } from "./vcs/VcsStatusBroadcaster.ts";

export {
  makeCommandGate,
  ServerRuntimeStartup,
  ServerRuntimeStartupError,
} from "./sessionStartup.ts";

const recordStartupHeartbeat = Effect.fn("serverRuntimeStartup.recordStartupHeartbeat")(function* (
  analytics: AnalyticsService.AnalyticsService["Service"],
) {
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagement.ThreadManagementService;

  const { threadCount, projectCount } = yield* Effect.all({
    projects: projects.snapshot,
    threadCount: threads.countThreads(),
  }).pipe(
    Effect.map(({ projects: projectSnapshot, threadCount }) => ({
      projectCount: projectSnapshot.projects.length,
      threadCount,
    })),
    Effect.catch((cause) =>
      Effect.logWarning("failed to gather V2 startup counts for telemetry", {
        cause,
      }).pipe(
        Effect.as({
          threadCount: 0,
          projectCount: 0,
        }),
      ),
    ),
  );

  yield* analytics.record("server.boot.heartbeat", {
    threadCount,
    projectCount,
  });
  yield* analytics.recordOwners(yield* getServerOwners, "server");
});

// A slow scan that succeeds (e.g. a dirty checkout that stays behind) waits this many times its own
// duration, so a huge checkout cannot keep Git busy around the clock.
const AUTO_PULL_DURATION_PACING_FACTOR = 4;
const AUTO_PULL_MAX_PACING_DELAY = Duration.minutes(15);

export interface AutoPullPacing {
  readonly interval: Duration.Duration;
  readonly roots: Map<string, { readonly consecutiveFailures: number; readonly retryAtMs: number }>;
}

export const autoPullProjects = Effect.fn("autoPullProjects")(function* (
  projects: ReadonlyArray<Pick<Project, "id" | "workspaceRoot" | "autoPull">>,
  settings = DEFAULT_SERVER_SETTINGS,
  pacing?: AutoPullPacing,
) {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const workflow = yield* GitWorkflowService.GitWorkflowService;
  const workspaceRoots = [
    ...new Set(
      projects
        .filter((project) => resolveProjectSettings(settings, project.id).settings.defaultAutoPull)
        .map((project) => project.workspaceRoot),
    ),
  ];
  const passStartedAtMs = yield* Clock.currentTimeMillis;
  const dueRoots = pacing
    ? workspaceRoots.filter((cwd) => (pacing.roots.get(cwd)?.retryAtMs ?? 0) <= passStartedAtMs)
    : workspaceRoots;

  yield* Effect.forEach(
    dueRoots,
    (cwd) =>
      Effect.gen(function* () {
        const startedAtMs = yield* Clock.currentTimeMillis;
        const failure = yield* Effect.gen(function* () {
          // Startup checks once, so it waits for the fetch rather than reading the old references.
          // The remote status is cheap; the working-tree scan runs only for a checkout that is behind.
          const remote = yield* git
            .statusDetailsRemote(cwd, { includeAheadOfDefault: false })
            .pipe(Effect.provideService(GitVcsDriver.AwaitStatusFetch, true));
          const skip = (reason: string) =>
            Effect.logDebug("Skipped automatic project pull", { cwd, reason });
          if (!remote.isRepo) return yield* skip("not-a-repository");
          if (!remote.isDefaultBranch || remote.branch === null)
            return yield* skip("not-on-default-branch");
          if (!remote.hasUpstream) return yield* skip("no-upstream");
          if (remote.aheadCount > 0) return yield* skip("local-commits");
          if (remote.behindCount <= 0) return;

          const result = yield* workflow.autoPullDefaultBranch(cwd, remote.branch);
          if (typeof result === "string") return yield* skip(result);
          yield* Effect.logDebug("Automatic project pull completed", {
            cwd,
            status: result.status,
            refName: result.refName,
          });
        }).pipe(
          Effect.as(undefined),
          Effect.catch((cause) => Effect.succeed({ cause })),
        );
        if (!pacing) {
          if (failure)
            yield* Effect.logWarning("Automatic project pull failed", { cwd, ...failure });
          return;
        }
        const finishedAtMs = yield* Clock.currentTimeMillis;
        const consecutiveFailures = failure
          ? (pacing.roots.get(cwd)?.consecutiveFailures ?? 0) + 1
          : 0;
        const nextDelayMs = Math.max(
          Math.min(
            (finishedAtMs - startedAtMs) * AUTO_PULL_DURATION_PACING_FACTOR,
            Duration.toMillis(AUTO_PULL_MAX_PACING_DELAY),
          ),
          failure
            ? Duration.toMillis(remoteRefreshFailureDelay(consecutiveFailures, pacing.interval))
            : 0,
        );
        pacing.roots.set(cwd, { consecutiveFailures, retryAtMs: finishedAtMs + nextDelayMs });
        if (failure) {
          yield* Effect.logWarning("Automatic project pull failed", {
            cwd,
            ...failure,
            consecutiveFailures,
            nextDelayMs,
          });
        }
      }),
    { concurrency: 4, discard: true },
  );
});

/** Prints the one-time admin pairing URL to stdout only; logger records reach trace files and collectors. */
export const announceStartupPairingUrl = (pairingUrl: string) =>
  Effect.logInfo("Authentication required. Open T3 Code using the pairing URL.").pipe(
    Effect.andThen(Console.log(`  pairingUrl: ${pairingUrl}`)),
  );

// Pairing tokens belong only in announceStartupPairingUrl's stdout output.
export const logBrowserAutoOpenUnavailable = Effect.logInfo("browser auto-open unavailable", {
  hint: "Open the pairing URL above in your browser.",
});

export const maybeOpenBrowser = Effect.fn("serverRuntimeStartup.maybeOpenBrowser")(function* (
  target: string,
) {
  const serverConfig = yield* ServerConfig.ServerConfig;
  if (serverConfig.noBrowser) {
    return;
  }
  const externalLauncher = yield* ExternalLauncher.ExternalLauncher;

  yield* externalLauncher.launchBrowser(target).pipe(
    // A failed launch records its command line on the span, so this call stays out of traces.
    Effect.withTracerEnabled(false),
    Effect.catch(() => logBrowserAutoOpenUnavailable),
  );
});

/**
 * Web mode prints the one-time pairing URL; the browser opens on the pairing page without it,
 * because another OS account can read the launcher's command line.
 */
export const openStartupBrowser = Effect.gen(function* () {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const target =
    serverConfig.devUrl?.toString() ?? resolveLocalOrigin(serverConfig.host, serverConfig.port);
  if (serverConfig.mode !== "desktop") {
    const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
    yield* announceStartupPairingUrl(yield* serverAuth.issueStartupPairingUrl(target));
  }
  yield* SessionStartup.runStartupPhase("browser.open", maybeOpenBrowser(target));
});

interface StartupOptions {
  readonly activate?: Effect.Effect<void>;
  readonly awaitAuxiliaryParked?: Effect.Effect<void>;
  readonly awaitTailscaleServePublished?: Effect.Effect<boolean>;
  readonly abort?: (error: SessionStartup.ServerRuntimeStartupError) => Effect.Effect<void>;
  readonly localSessionOnly?: boolean;
}

const make = Effect.fn("serverRuntimeStartup.make")(function* (options?: StartupOptions) {
  const baseOptions = {
    ...(options?.activate === undefined ? {} : { activate: options.activate }),
    ...(options?.awaitAuxiliaryParked === undefined
      ? {}
      : { awaitAuxiliaryParked: options.awaitAuxiliaryParked }),
    ...(options?.abort === undefined ? {} : { abort: options.abort }),
  };

  if (options?.localSessionOnly === true) {
    return yield* SessionStartup.make({
      ...baseOptions,
      host: { kind: "local" },
    });
  }

  const serverConfig = yield* ServerConfig.ServerConfig;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const launcher = yield* ServiceLauncherClient.ServiceLauncherClient;
  const devices = yield* Effect.serviceOption(DeviceService.DeviceService).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.die(new Error("DeviceService is required unless localSessionOnly is true.")),
        onSome: Effect.succeed,
      }),
    ),
  );
  const agentAwarenessRelay = yield* Effect.serviceOption(
    AgentAwarenessRelay.AgentAwarenessRelay,
  ).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.die(new Error("AgentAwarenessRelay is required unless localSessionOnly is true.")),
        onSome: Effect.succeed,
      }),
    ),
  );

  const afterRecovery = Effect.gen(function* () {
    // Runs after activation: the status check fetches every enabled project's
    // remote, and awaiting it here held command readiness for that long.
    const projectStore = yield* ProjectStore.ProjectStoreV2;
    const automaticFetchInterval = yield* Effect.serviceOption(VcsAutomaticFetchInterval).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.die(
              new Error("VcsAutomaticFetchInterval is required unless localSessionOnly is true."),
            ),
          onSome: Effect.succeed,
        }),
      ),
    );
    const backgroundPolicy = yield* Effect.serviceOption(BackgroundPolicy.BackgroundPolicy).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.die(new Error("BackgroundPolicy is required unless localSessionOnly is true.")),
          onSome: Effect.succeed,
        }),
      ),
    );
    const autoPullRoots: AutoPullPacing["roots"] = new Map();
    const autoPullEnabledProjects = Effect.gen(function* () {
      const projects = yield* projectStore.listShells();
      const settings = yield* serverSettings.getSettings;
      const interval = yield* automaticFetchInterval;
      yield* autoPullProjects(projects, settings, {
        interval: Duration.isZero(interval) ? DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL : interval,
        roots: autoPullRoots,
      });
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Failed to load projects for automatic pull", { cause }),
      ),
    );
    // Status subscriptions only poll roots someone views, so unviewed roots are pulled here.
    const autoPullOnFetchInterval = Effect.gen(function* () {
      const interval = yield* automaticFetchInterval;
      yield* Effect.sleep(
        Duration.isZero(interval) ? DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL : interval,
      );
      if (!Duration.isZero(interval) && (yield* backgroundPolicy.shouldRunHostWork)) {
        yield* autoPullEnabledProjects;
      }
    }).pipe(Effect.forever);
    yield* SessionStartup.runStartupPhase("projects.auto-pull", autoPullEnabledProjects).pipe(
      Effect.andThen(autoPullOnFetchInterval),
      forkParked,
    );
  });

  const afterTranscriptImport = Effect.gen(function* () {
    const analytics = yield* Effect.serviceOption(AnalyticsService.AnalyticsService).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.die(new Error("AnalyticsService is required unless localSessionOnly is true.")),
          onSome: Effect.succeed,
        }),
      ),
    );
    const externalLauncherOption =
      serverConfig.startupPresentation === "headless"
        ? Option.none<ExternalLauncher.ExternalLauncher["Service"]>()
        : yield* Effect.serviceOption(ExternalLauncher.ExternalLauncher);
    if (
      serverConfig.startupPresentation !== "headless" &&
      !serverConfig.noBrowser &&
      Option.isNone(externalLauncherOption)
    ) {
      return yield* Effect.die(
        new Error("ExternalLauncher is required to open the startup browser."),
      );
    }

    yield* forkParked(
      Effect.gen(function* () {
        yield* Effect.logDebug("startup phase: recording startup heartbeat");
        yield* recordStartupHeartbeat(analytics).pipe(
          Effect.withSpan("server.startup.heartbeat.record", {
            attributes: { "startup.phase": "heartbeat.record" },
          }),
          Effect.ignoreCause({ log: true }),
        );
        if (serverConfig.startupPresentation === "headless") {
          yield* Effect.logDebug("startup phase: headless access info");
          const output = yield* headlessServeOutput({
            serviceManaged: launcher.managed,
            ...(options?.awaitTailscaleServePublished
              ? { awaitTailscaleServePublished: options.awaitTailscaleServePublished }
              : {}),
          });
          yield* SessionStartup.runStartupPhase("headless.output", Console.log(output));
        } else {
          yield* Effect.logDebug("startup phase: browser open check");
          if (Option.isSome(externalLauncherOption)) {
            yield* openStartupBrowser.pipe(
              Effect.provideService(
                ExternalLauncher.ExternalLauncher,
                externalLauncherOption.value,
              ),
            );
          } else {
            const target =
              serverConfig.devUrl?.toString() ??
              resolveLocalOrigin(serverConfig.host, serverConfig.port);
            if (serverConfig.mode !== "desktop") {
              const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
              yield* announceStartupPairingUrl(yield* serverAuth.issueStartupPairingUrl(target));
            }
          }
        }
      }),
    );
  });

  return yield* SessionStartup.make({
    ...baseOptions,
    host: {
      kind: "server",
      devices,
      agentAwarenessRelay,
      recoverDelegatedTasks: SessionStartup.runStartupPhase(
        "orchestration-v2.delegated-tasks.recover",
        orchestrator.recoverDelegatedTasks,
      ),
      afterRecovery,
      afterTranscriptImport,
      prepareReady: launcher.prepareTrial({ baseDir: serverConfig.baseDir }),
    },
  });
});

export const layerWithOptions = (options?: StartupOptions) =>
  Layer.effect(SessionStartup.ServerRuntimeStartup, make(options));
