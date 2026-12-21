// Optional repository hosts for the general server. Derived from T3 Code (MIT).
import type { SourceControlDriver } from "@t3tools/source-control-core/server/driver";

type DriverImport = () => Promise<{ readonly driver: Pick<SourceControlDriver, "make"> }>;

// Each driver is a large module graph, and most servers only ever talk to one host.
export const DRIVERS: Readonly<Record<string, DriverImport>> = {
  github: () => import("@t3tools/source-control-github/server/driver"),
  "cursor-origin": () => import("@t3tools/source-control-cursor-origin/server/driver"),
  gitlab: () => import("@t3tools/source-control-gitlab/server/driver"),
  gitcafe: () => import("@t3tools/source-control-gitcafe/server/driver"),
  "tanstack-source": () => import("@t3tools/source-control-tanstack-source/server/driver"),
  forgejo: () => import("@t3tools/source-control-forgejo/server/driver"),
  bitbucket: () => import("@t3tools/source-control-bitbucket/server/driver"),
  "azure-devops": () => import("@t3tools/source-control-azure-devops/server/driver"),
};
