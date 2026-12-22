// Derived from T3 Code (MIT License, see LICENSES/T3-Code-MIT.txt).
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { isAgentMcpServerOff } from "@t3tools/shared/agentTools";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../serverSettings.ts";

export const layer = Layer.effectDiscard(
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
