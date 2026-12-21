// Server capability metadata shared independently of the update flow. Derived from T3 Code (MIT).
import type { ServerSelfUpdateCapability } from "@t3tools/contracts";

export function resolveServerSelfUpdateCapability(input: {
  readonly desktopManaged: boolean;
  readonly launcherManaged: boolean;
}): ServerSelfUpdateCapability | null {
  if (input.desktopManaged) return "desktop-managed" as const;
  return input.launcherManaged ? ("boot-service" as const) : null;
}
