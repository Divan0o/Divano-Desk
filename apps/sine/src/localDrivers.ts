// Derived from T3 Code (MIT License, see LICENSES/T3-Code-MIT.txt).
// Local-only empty driver bindings for the Sine macOS service bundle.
// Host builds substitute optional source-control driver loaders and secret provider drivers
// with this module while preserving the real secret provider registry metadata and schemas.
import { builtInSecretProviderDefinitions } from "@t3tools/secret-provider-definitions/registry";
import type { SourceControlDriver } from "@t3tools/source-control-core/server/driver";

export type DriverImport = () => Promise<{ readonly driver: Pick<SourceControlDriver, "make"> }>;

/** Explicitly empty optional source-control driver loader map for local Sine builds. */
export const DRIVERS: Readonly<Record<string, DriverImport>> = Object.freeze({});

/** Explicitly empty secret provider driver list for local Sine builds. */
export const BUILT_IN_SECRET_PROVIDER_DRIVER_LIST = [] as const;

/** Real secret provider definitions metadata and schemas from the shared registry. */
export const secretProviderDefinitions = builtInSecretProviderDefinitions;
