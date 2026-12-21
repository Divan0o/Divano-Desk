// Derived from T3 Code (MIT License, see LICENSES/T3-Code-MIT.txt).
// Dedicated local-only launcher for the Sine macOS service bundle.
// Reuses the shared server kernel and DB reclaim without desktop/cloud/daemon supervisors.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { GlobalFlag } from "effect/cli";
import * as CliError from "effect/cli/CliError";

import { type CliServerFlags, resolveServerConfig } from "../../server/src/cli/config.ts";
import * as ServerConfig from "../../server/src/config.ts";

const failLocalOnly = (message: string) =>
  Effect.fail(new CliError.UserError({ cause: message, userMessage: message }));

// Untraced: a span that lasts the whole process would parent everything the server does.
export const runSineServerCommand = Effect.fnUntraced(function* (flags: CliServerFlags) {
  if (!Option.isSome(flags.host) || flags.host.value !== "127.0.0.1") {
    return yield* failLocalOnly("Sine local service requires --host 127.0.0.1.");
  }
  if (!Option.isSome(flags.port)) {
    return yield* failLocalOnly("Sine local service requires --port.");
  }
  if (!Option.isSome(flags.noBrowser) || flags.noBrowser.value !== true) {
    return yield* failLocalOnly("Sine local service requires --no-browser.");
  }
  if (Option.isSome(flags.devUrl)) {
    return yield* failLocalOnly("Sine local service forbids --dev-url.");
  }
  if (Option.isSome(flags.lan) && flags.lan.value === true) {
    return yield* failLocalOnly("Sine local service forbids --lan and only binds to loopback.");
  }
  if (
    (Option.isSome(flags.tailscaleServeEnabled) && flags.tailscaleServeEnabled.value === true) ||
    Option.isSome(flags.tailscaleServePort)
  ) {
    return yield* failLocalOnly("Sine local service forbids Tailscale Serve.");
  }
  const requestedPort = flags.port.value;

  // Before config resolution, which creates directories and checks runtime state.
  const [{ runLocalService }, DatabaseMaintenance] = yield* Effect.promise(() =>
    Promise.all([
      import("./runtime.ts"),
      import("../../server/src/persistence/DatabaseMaintenance.ts"),
    ]),
  );
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveServerConfig(flags, logLevel, {
    startupPresentation: "headless",
    forceAutoBootstrapProjectFromCwd: false,
    rejectRunningServer: true,
  });

  if (
    config.host !== "127.0.0.1" ||
    config.port !== requestedPort ||
    !config.noBrowser ||
    config.devUrl !== undefined ||
    config.privateNetworkOnly === true ||
    config.tailscaleServeEnabled
  ) {
    return yield* failLocalOnly(
      "Sine local service resolved a non-local or unsupported configuration.",
    );
  }

  // Reject desktop/cloud/daemon bootstrap tokens instead of attaching an upstream supervisor.
  if (
    config.mode !== "web" ||
    config.desktopBootstrapToken !== undefined ||
    config.desktopReadinessSecret !== undefined
  ) {
    return yield* failLocalOnly(
      "Sine local service only runs in local web mode without a desktop bootstrap token.",
    );
  }

  return yield* DatabaseMaintenance.withReclaimOnExit(
    config,
    runLocalService.pipe(Effect.provideService(ServerConfig.ServerConfig, config)),
  );
});
