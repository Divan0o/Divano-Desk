// Derived from T3 Code (MIT License, see LICENSES/T3-Code-MIT.txt).
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as Layer from "effect/Layer";

import * as CodexAdapterSupport from "../../server/src/orchestration-v2/Adapters/CodexAdapterSupport.ts";
import { layerIdAllocator } from "../../server/src/provider/ProviderIdAllocator.ts";

export { layerIdAllocator };

export type ProviderOrchestrationAdapterInfrastructure =
  | CodexAdapterSupport.CodexAppServerClientFactory
  | IdAllocator.IdAllocatorV2;

/** Reuse the continuation worker's exact layer reference so memoization shares one queue. */
export const layer = Layer.mergeAll(
  CodexAdapterSupport.layerAppServerClientFactory,
  layerIdAllocator,
  ProviderContinuationRequests.layer,
);
