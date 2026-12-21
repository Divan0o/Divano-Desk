// Derived from T3 Code (MIT License, see LICENSES/T3-Code-MIT.txt).
import type {
  AnyProviderDriver,
  ProviderUsageReaderEnv,
} from "@t3tools/provider-core/server/driver";
import {
  AntigravityDriver,
  type AntigravityDriverEnv,
} from "../../server/src/provider/Drivers/AntigravityDriver.ts";
import { CodexDriver, type CodexDriverEnv } from "../../server/src/provider/Drivers/CodexDriver.ts";

export type BuiltInDriversEnv = AntigravityDriverEnv | CodexDriverEnv;

export const BUILT_IN_DRIVERS: ReadonlyArray<AnyProviderDriver<BuiltInDriversEnv>> = [
  CodexDriver,
  AntigravityDriver,
];

export type BuiltInUsageReadersEnv =
  | ProviderUsageReaderEnv<typeof CodexDriver>
  | ProviderUsageReaderEnv<typeof AntigravityDriver>;

/** Order matters: aggregation keeps the first duplicate record. */
export const BUILT_IN_USAGE_DRIVERS: ReadonlyArray<
  AnyProviderDriver<BuiltInDriversEnv, BuiltInUsageReadersEnv>
> = [CodexDriver, AntigravityDriver];
