// Shared with the Sine macOS client. Derived from T3 Code (MIT, see LICENSES/T3-Code-MIT.txt).
import { ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { resolveAttachmentRelativePath } from "../attachmentPaths.ts";
import {
  parseAttachmentFileExtension,
  removeAttachmentFiles,
  resolveAttachmentPathById,
} from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as TerminalManager from "../terminal/Manager.ts";

export class ResourceCleanupError extends Schema.TaggedError<ResourceCleanupError>()(
  "ResourceCleanupError",
  {
    operation: Schema.Literals(["terminal", "preview", "device", "attachment", "scheduled-tasks"]),
    threadId: Schema.optional(Schema.String),
    attachmentId: Schema.optional(Schema.String),
    cause: Schema.Defect(),
  },
) {}

const defaultCleanup = {
  cleanupScheduledTasks: () => Effect.void,
  cleanupTerminals: () => Effect.void,
  cleanupPreviews: () => Effect.void,
  cleanupDevices: () => Effect.void,
  cleanupAttachments: () => Effect.void,
};

export class ResourceCleanupService extends Context.Reference<{
  readonly cleanupScheduledTasks: (threadId: ThreadId) => Effect.Effect<void, ResourceCleanupError>;
  readonly cleanupTerminals: (threadId: string) => Effect.Effect<void, ResourceCleanupError>;
  readonly cleanupPreviews: (threadId: string) => Effect.Effect<void, ResourceCleanupError>;
  /** Releases the thread's device claims, as `device_close` does; the devices stay booted. */
  readonly cleanupDevices: (threadId: ThreadId) => Effect.Effect<void, ResourceCleanupError>;
  readonly cleanupAttachments: (
    attachmentIds: ReadonlyArray<string>,
  ) => Effect.Effect<void, ResourceCleanupError>;
}>("t3/orchestration-v2/ResourceCleanupService", {
  defaultValue: () => defaultCleanup,
}) {}

export const makeCommonCleanup = Effect.gen(function* () {
  const terminals = yield* TerminalManager.TerminalManager;
  const fileSystem = yield* FileSystem.FileSystem;
  const config = yield* ServerConfig.ServerConfig;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  return {
    cleanupScheduledTasks: Effect.fn("ResourceCleanupService.cleanupScheduledTasks")(function (
      threadId: ThreadId,
    ) {
      return scheduledTasks
        .deleteForThread(threadId)
        .pipe(
          Effect.mapError(
            (cause) => new ResourceCleanupError({ operation: "scheduled-tasks", threadId, cause }),
          ),
        );
    }),
    cleanupTerminals: Effect.fn("ResourceCleanupService.cleanupTerminals")(function (
      threadId: string,
    ) {
      return terminals
        .close({ threadId, deleteHistory: true })
        .pipe(
          Effect.mapError(
            (cause) => new ResourceCleanupError({ operation: "terminal", threadId, cause }),
          ),
        );
    }),
    cleanupAttachments: Effect.fn("ResourceCleanupService.cleanupAttachments")(function (
      attachmentIds: ReadonlyArray<string>,
    ) {
      return Effect.forEach(
        attachmentIds,
        (attachmentId) => {
          const extension = parseAttachmentFileExtension(attachmentId);
          const path =
            resolveAttachmentPathById({
              attachmentsDir: config.attachmentsDir,
              attachmentId,
            }) ??
            (extension
              ? resolveAttachmentRelativePath({
                  attachmentsDir: config.attachmentsDir,
                  relativePath: `${attachmentId}.${extension}`,
                })
              : null);
          return path === null
            ? Effect.void
            : removeAttachmentFiles(fileSystem, path).pipe(
                Effect.mapError(
                  (cause) =>
                    new ResourceCleanupError({ operation: "attachment", attachmentId, cause }),
                ),
              );
        },
        { discard: true, concurrency: 4 },
      );
    }),
  };
});

/**
 * Local-only cleanup layer for runtimes that never mount preview or device clients.
 * Reuses real scheduled-task, terminal, and attachment cleanup; preview/device have no local
 * sessions to clean up and fall back to the `Context.Reference` default no-op behavior.
 */
export const localLayer = Layer.effect(
  ResourceCleanupService,
  Effect.gen(function* () {
    const common = yield* makeCommonCleanup;
    return {
      ...common,
      cleanupPreviews: defaultCleanup.cleanupPreviews,
      cleanupDevices: defaultCleanup.cleanupDevices,
    };
  }),
);
