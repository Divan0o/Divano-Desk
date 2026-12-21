import type { RelayManagedEndpointRuntimeConfig } from "@t3tools/contracts/relay";
import * as NetService from "@t3tools/shared/Net";
import { manageTailscaleServe } from "@t3tools/tailscale";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Random from "effect/Random";
import * as Stream from "effect/Stream";
import { HttpServer } from "effect/http";

import * as CloudCliState from "./cloud/CliState.ts";
import * as CloudLink from "./cloud/CloudLink.ts";
import * as HostEnrollment from "./cloud/HostEnrollment.ts";
import * as CloudManagedEndpointRuntime from "./cloud/ManagedEndpointRuntime.ts";
import {
  MANAGED_TUNNEL_FIRST_REGISTRATION_JITTER,
  makeManagedTunnelRecovery,
  managedTunnelStartupAction,
  retryDesiredLinkReconcile,
  retryManagedTunnelRegistration,
  watchManagedTunnelOrigin,
} from "./cloud/managedTunnelStartup.ts";
import { hasCloudPublicConfig } from "./cloud/publicConfig.ts";
import { pendingServiceUpdateExists } from "./cloud/updateHandoff.ts";
import type * as ServerConfig from "./config.ts";
import * as ManagedLimits from "./policy/managedLimits.ts";
import * as ManagedPolicy from "./policy/ManagedPolicy.ts";
import * as ServerActivation from "./serverActivation.ts";
import { loopbackUrlHostForAddress } from "./startupAccess.ts";

export interface NetworkStartupOptions {
  readonly config: ServerConfig.ServerConfig["Service"];
  readonly awaitActivation: Effect.Effect<void>;
  readonly tailscaleParked: Deferred.Deferred<void>;
  readonly tailscaleServePublished: Deferred.Deferred<boolean>;
  readonly cloudLinkParked: Deferred.Deferred<void>;
}

export const makeNetworkStartup = ({
  config,
  awaitActivation,
  tailscaleParked,
  tailscaleServePublished,
  cloudLinkParked,
}: NetworkStartupOptions) => {
  const layerTailscaleServe = config.tailscaleServeEnabled
    ? Layer.effectDiscard(
        Effect.gen(function* () {
          yield* Deferred.succeed(tailscaleParked, undefined).pipe(Effect.orDie);
          yield* awaitActivation;
          yield* Effect.gen(function* () {
            const server = yield* HttpServer.HttpServer;
            const address = server.address;
            if (typeof address === "string" || !("port" in address)) {
              return false;
            }
            return yield* manageTailscaleServe({
              localPort: address.port,
              servePort: config.tailscaleServePort,
              localHost: loopbackUrlHostForAddress(address),
            });
          }).pipe(
            Effect.onExit((exit) =>
              Deferred.succeed(tailscaleServePublished, Exit.isSuccess(exit) && exit.value),
            ),
          );
        }),
      ).pipe(Layer.provide(NetService.layer))
    : Layer.empty;
  const layerCloudDesiredLinkReconcile = Layer.effectDiscard(
    Effect.gen(function* () {
      const cloudLink = yield* CloudLink.CloudLink;
      // CloudLink unlinks on startup when the policy turns Connect off; nothing to restore.
      if (!ManagedLimits.allowsConnect(yield* ManagedPolicy.ManagedPolicy)) {
        yield* Deferred.succeed(cloudLinkParked, undefined).pipe(Effect.orDie);
        return;
      }
      const releaseManagedTunnel = cloudLink.releaseManagedTunnelOnShutdown().pipe(
        Effect.timeout("10 seconds"),
        Effect.tap((released) =>
          released ? Effect.logInfo("Released the managed tunnel on shutdown") : Effect.void,
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "Failed to release the managed tunnel on shutdown; the next link reuses it",
            { errors: Cause.prettyErrors(cause).map((error) => error.message) },
          ),
        ),
        Effect.asVoid,
      );
      // Trials own cleanup immediately after the old server exits, retaining tunnels for commit/rollback unless explicitly stopped.
      // Other runtimes wait for activation so failed standbys cannot tear down active tunnels.
      const cleanupBeforeActivation = yield* pendingServiceUpdateExists;
      if (cleanupBeforeActivation) {
        yield* Effect.addFinalizer(() => releaseManagedTunnel);
      }
      yield* ServerActivation.forkParked(
        Effect.gen(function* () {
          if (!cleanupBeforeActivation) {
            yield* Effect.addFinalizer(() => releaseManagedTunnel);
          }
          const server = yield* HttpServer.HttpServer;
          const address = server.address;
          if (typeof address === "string" || !("port" in address)) return;
          const localOrigin = `http://${loopbackUrlHostForAddress(address)}:${address.port}`;
          const endpointRuntime = yield* CloudManagedEndpointRuntime.CloudManagedEndpointRuntime;
          const runManagedTunnelRecovery = yield* makeManagedTunnelRecovery({
            recover: (config: RelayManagedEndpointRuntimeConfig) =>
              cloudLink.recoverManagedTunnel(localOrigin, config, {
                retryRuntimeFailures: true,
              }),
            isRetryable: (error) =>
              CloudLink.shouldRetryCloudLink(error) &&
              error._tag !== "CloudLinkEndpointUnavailableError",
          });
          const recoverManagedTunnel = (config: RelayManagedEndpointRuntimeConfig) =>
            runManagedTunnelRecovery(config).pipe(
              Effect.tap((recovered) =>
                recovered ? Effect.logInfo("T3 Connect managed tunnel recovered") : Effect.void,
              ),
              Effect.catchCause((cause) =>
                Cause.hasInterrupts(cause)
                  ? Effect.interrupt
                  : Effect.logWarning("Failed to recover the T3 Connect managed tunnel", {
                      cause,
                    }),
              ),
            );
          yield* endpointRuntime.recoveryRequests.pipe(
            Stream.runForEach(recoverManagedTunnel),
            Effect.forkScoped,
          );
          yield* watchManagedTunnelOrigin({
            localOrigin,
            readIngressOrigin: endpointRuntime.inspectConnector.pipe(
              Effect.map((connector) => connector?.origin ?? null),
            ),
            // Like startup, a publish-only link never routes the tunnel to this host.
            register: CloudCliState.readCliDesiredLinkMode.pipe(
              Effect.flatMap((mode) =>
                mode === "publish_only"
                  ? Effect.void
                  : cloudLink
                      .registerManagedTunnelRecovery(localOrigin)
                      .pipe(
                        Effect.flatMap((registration) =>
                          registration.status === "recovery_required"
                            ? endpointRuntime.requestRecovery(registration.config)
                            : Effect.void,
                        ),
                      ),
              ),
            ),
          }).pipe(Effect.forkScoped);
          const wantsCliLink = hasCloudPublicConfig
            ? yield* CloudCliState.readCliDesiredCloudLink.pipe(
                Effect.catch((cause) =>
                  Effect.logWarning("Failed to read the desired T3 Connect link", { cause }).pipe(
                    Effect.as(false),
                  ),
                ),
              )
            : false;
          // Recover reads so this fiber still registers and consumes recovery requests.
          const desiredCliLinkMode = wantsCliLink
            ? yield* CloudCliState.readCliDesiredLinkMode.pipe(
                Effect.catch((cause) =>
                  Effect.logWarning("Failed to read the desired T3 Connect link mode", {
                    cause,
                  }).pipe(Effect.as("managed" as const)),
                ),
              )
            : null;
          const startConfirmedManagedTunnel = cloudLink
            .startManagedTunnelIfOriginConfirmed(localOrigin)
            .pipe(
              Effect.catch((cause) =>
                Effect.logWarning("Failed to start the confirmed T3 Connect tunnel", {
                  cause,
                }).pipe(Effect.as(false)),
              ),
            );
          // Publish-only links must not expose the host through old managed configs.
          const startedConfirmed =
            desiredCliLinkMode === "publish_only" ? false : yield* startConfirmedManagedTunnel;
          const registerManagedTunnel = retryManagedTunnelRegistration(
            cloudLink.registerManagedTunnelRecovery(localOrigin, {
              retryRuntimeFailures: true,
            }),
            (error) =>
              CloudLink.shouldRetryCloudLink(error) &&
              error._tag !== "CloudLinkEndpointUnavailableError",
            // Keeps retrying past the window; a connector starts meanwhile only for its confirmed
            // origin, never for an unconfirmed one.
            startedConfirmed ? Effect.void : Effect.asVoid(startConfirmedManagedTunnel),
          ).pipe(
            Effect.tap((result) =>
              result.status === "ready"
                ? Effect.logInfo("T3 Connect managed tunnel recovery registered")
                : Effect.void,
            ),
            Effect.catchCause((cause) =>
              Cause.hasInterrupts(cause)
                ? Effect.interrupt
                : Effect.logWarning("Failed to register T3 Connect managed tunnel recovery", {
                    cause,
                  }).pipe(Effect.as({ status: "unavailable" as const })),
            ),
          );
          const registerAfterLink = registerManagedTunnel.pipe(
            Effect.flatMap((registration) =>
              registration.status === "recovery_required"
                ? endpointRuntime.requestRecovery(registration.config)
                : Effect.void,
            ),
          );
          if (hasCloudPublicConfig) {
            yield* HostEnrollment.runHostEnrollment((record, challenge) =>
              cloudLink
                .linkFromHostRequest(localOrigin, {
                  relayUrl: record.relayUrl,
                  requestId: record.requestId,
                  challenge,
                })
                .pipe(
                  // A failed install can still leave a usable link; let registration recover it.
                  Effect.tapError(() => registerAfterLink),
                  Effect.tap((linked) =>
                    linked
                      ? Effect.logInfo("T3 Connect host request linked").pipe(
                          Effect.andThen(registerAfterLink),
                        )
                      : Effect.void,
                  ),
                ),
            ).pipe(Effect.forkScoped);
          }
          // Jitter registrations so update waves do not hit the relay simultaneously.
          if (!startedConfirmed && desiredCliLinkMode !== "publish_only") {
            const jitter = yield* Random.nextIntBetween(
              0,
              Duration.toMillis(MANAGED_TUNNEL_FIRST_REGISTRATION_JITTER),
            );
            yield* Effect.sleep(Duration.millis(jitter));
          }
          const registration =
            desiredCliLinkMode === "publish_only"
              ? { status: "not_linked" as const }
              : yield* registerManagedTunnel;
          if (registration.status === "unavailable" && !startedConfirmed) {
            yield* startConfirmedManagedTunnel;
          }
          const startupAction = managedTunnelStartupAction({ wantsCliLink, registration });
          if (startupAction.action === "request_recovery") {
            yield* endpointRuntime.requestRecovery(startupAction.config);
          }
          if (startupAction.action === "reconcile_link") {
            const reconciledMode = yield* cloudLink
              .reconcileDesiredLinkIfStillDesired(localOrigin)
              .pipe(
                (reconcile) =>
                  retryDesiredLinkReconcile(reconcile, CloudLink.shouldRetryCloudLink, (cause) =>
                    Effect.logWarning(
                      "T3 Connect relay is still unavailable; retrying the desired link in the background",
                      { cause },
                    ),
                  ),
                Effect.tap((mode) =>
                  mode === null
                    ? Effect.void
                    : Effect.logInfo("T3 Connect desired link reconciled on startup"),
                ),
                Effect.catch((cause) =>
                  Effect.logWarning("Failed to reconcile T3 Connect desired link on startup", {
                    cause,
                  }).pipe(Effect.as(null)),
                ),
              );
            if (reconciledMode === "managed") {
              yield* registerAfterLink;
            }
          }
        }),
      );
      yield* Deferred.succeed(cloudLinkParked, undefined).pipe(Effect.orDie);
    }),
  );

  return { layerTailscaleServe, layerCloudDesiredLinkReconcile };
};
