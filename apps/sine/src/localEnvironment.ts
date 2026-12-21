// Derived from T3 Code (MIT License, see LICENSES/T3-Code-MIT.txt).
// Minimal local-only ServerEnvironment for the Sine macOS service bundle.
// Reuses ServerEnvironment.layerIdentity for the persisted environment ID without
// host label, machine kind, installer, self-update, or alwaysOn probes.
import {
  ORCHESTRATION_PROTOCOL_VERSION,
  type ExecutionEnvironmentDescriptor,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import packageJson from "../package.json" with { type: "json" };
import * as ServerConfig from "../../server/src/config.ts";
import * as ServerEnvironment from "../../server/src/environment/ServerEnvironment.ts";
import { databaseMigrationHead } from "../../server/src/persistence/databaseMigrationHead.ts";

function platformOs(platform: NodeJS.Platform): ExecutionEnvironmentDescriptor["platform"]["os"] {
  switch (platform) {
    case "darwin":
      return "darwin";
    case "linux":
      return "linux";
    case "win32":
      return "windows";
    default:
      return "unknown";
  }
}

function platformArch(
  architecture: NodeJS.Architecture,
): ExecutionEnvironmentDescriptor["platform"]["arch"] {
  switch (architecture) {
    case "arm64":
      return "arm64";
    case "x64":
      return "x64";
    default:
      return "other";
  }
}

export const make = Effect.gen(function* () {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const identity = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const hostPlatform = yield* HostProcess.Platform;
  const hostArchitecture = yield* HostProcess.Architecture;
  const environmentId = yield* identity.getEnvironmentId;
  const databaseMigration = databaseMigrationHead(serverConfig.dbPath);

  const descriptor: ExecutionEnvironmentDescriptor = {
    environmentId,
    label: "Sine",
    platform: {
      os: platformOs(hostPlatform),
      arch: platformArch(hostArchitecture),
    },
    serverVersion: packageJson.version,
    orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
    ...(databaseMigration === undefined ? {} : { databaseMigration }),
    capabilities: {
      repositoryIdentity: false,
    },
  };

  return ServerEnvironment.ServerEnvironment.of({
    getEnvironmentId: Effect.succeed(environmentId),
    getDescriptor: Effect.succeed(descriptor),
  });
});

export const layer = Layer.effect(ServerEnvironment.ServerEnvironment, make).pipe(
  Layer.provideMerge(ServerEnvironment.layerIdentity),
);
