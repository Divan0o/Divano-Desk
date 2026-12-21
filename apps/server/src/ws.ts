import {
  AgentToolsListError,
  GitCommandError,
  OrchestrationDispatchCommandError,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as AgentMcpServers from "./mcp/AgentMcpServers.ts";
import { listAgentTools } from "./mcp/resolveAgentTools.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as PeerClientPairing from "./peer/PeerClientPairing.ts";
import * as PeerLinkRequests from "./peer/PeerLinkRequests.ts";
import * as PeerLinks from "./peer/PeerLinks.ts";
import * as PeerThreadRelay from "./peer/PeerThreadRelay.ts";
import * as ThreadHandoff from "./peer/handoff/ThreadHandoff.ts";

import * as DateTime from "effect/DateTime";
import * as Base64 from "effect/encoding/Base64";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { rpcInitialItems } from "./rpcInitialItems.ts";
import { subscribeChatGptHandoff } from "./provider/CodexChatGptHandoff.ts";
import {
  AcpRegistryOperationError,
  CommandId,
  authScopeResponse,
  AuthAccessStreamError,
  type AuthAccessStreamEvent,
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
  type AuthEnvironmentScope,
  ProviderDriverKind,
  type ScheduledTaskListResult,
  WorkflowRequestError,
  AuthSessionId,
  type DiscoveredLocalServerList,
  type ExecutionEnvironmentCapabilities,
  type GitActionProgressEvent,
  type GitManagerServiceError,
  type GitRunStackedActionInput,
  type GitRunStackedActionResult,
  type MessageId,
  type AcpRegistryDisableProviderInput,
  type AcpRegistryListProvidersInput,
  type AcpRegistrySetProviderInput,
  OrchestrationGetFullThreadDiffError,
  OrchestrationSearchThreadsError,
  OrchestrationV2SearchThreadError,
  type OrchestrationV2SearchThreadInput,
  OrchestrationGetTurnDiffError,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2GetShellSnapshotError,
  OrchestrationV2GetThreadProjectionError,
  type OrchestrationV2GetArchivedShellSnapshotInput,
  type ProjectEntriesFailure,
  type ProjectFileFailure,
  type ProjectFileOperation,
  ProjectListEntriesError,
  ProjectReadFileError,
  ProjectSearchContentsError,
  ProjectSearchEntriesError,
  ProjectWriteFileError,
  ProviderUploadFeedbackError,
  ProviderSetupError,
  RelayClientInstallFailedError,
  type RelayClientInstallProgressEvent,
  type ServerLifecycleStreamEvent,
  type FilesystemBrowseFailure,
  FilesystemBrowseError,
  AssetWorkspaceContextNotFoundError,
  AssetWorkspaceContextResolutionError,
  SOURCE_CONTROL_MEDIA_ASSET,
  ChatAttachmentId,
  PersistChatAttachmentsError,
  RpcClientId,
  EnvironmentAuthorizationError,
  ThreadId,
  type TerminalMetadataStreamEvent,
  type PullRequestRef,
  WS_METHODS,
} from "@t3tools/contracts";
import { RpcGroup, RpcServer } from "effect/rpc";

import * as CheckpointDiffQuery from "./checkpointing/CheckpointDiffQuery.ts";
import * as NativeChildWorkQuery from "./orchestration-v2/NativeChildWorkQuery.ts";
import * as ServerConfig from "./config.ts";
import * as HomeWidgets from "./homeWidgets.ts";
import * as ExternalLauncher from "./process/externalLauncher.ts";
import * as ThreadManagementService from "./orchestration-v2/ThreadManagementService.ts";
import * as ThreadViewers from "./orchestration-v2/ThreadViewers.ts";
import * as McpAppRequests from "./mcpApps/McpAppRequests.ts";
import * as McpSignIn from "./mcpApps/McpSignIn.ts";
import * as ProviderSessionManager from "./orchestration-v2/ProviderSessionManager.ts";
import * as ScheduledTasks from "./scheduledTasks/ScheduledTaskService.ts";
import * as Workflows from "./workflows/Workflows.ts";
import * as WorkflowRuntime from "./workflows/WorkflowRuntime.ts";
import * as SecretRequests from "./secrets/SecretRequests.ts";
import * as FeedbackStore from "./feedback/FeedbackStore.ts";
import * as GuestShareService from "./guest/GuestShareService.ts";
import {
  loadOlderSettledThreadsPage,
  loadShellSnapshotParts,
} from "./orchestration-v2/ShellStream.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as ThreadSearch from "./orchestration-v2/ThreadSearch.ts";
import * as OrchestrationEventStore from "./persistence/OrchestrationEventStore.ts";
import * as ProviderRegistry from "./provider/ProviderRegistry.ts";
import * as SecretCheck from "./secrets/SecretCheck.ts";
import * as AcpRegistrySessions from "./provider/AcpRegistrySessions.ts";
import * as ProviderInstanceRegistry from "./provider/ProviderInstanceRegistry.ts";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import * as AcpRegistryRuntimeCoordinator from "@t3tools/provider-acp-registry/server/AcpRegistryRuntimeCoordinator";
import * as ProviderMaintenanceRunner from "./provider/providerMaintenanceRunner.ts";
import * as ProviderAuthService from "./provider/ProviderAuthService.ts";
import * as ProviderInstallation from "./provider/providerInstallation.ts";
import * as ServerSelfUpdate from "./cloud/selfUpdate.ts";
import * as NpmRelease from "./cloud/npmRelease.ts";
import * as ServerLifecycleEvents from "./serverLifecycleEvents.ts";
import * as ManagedProviders from "./policy/managedProviders.ts";
import * as ServerSettings from "./serverSettings.ts";
import * as DatabaseStorage from "./persistence/DatabaseStorage.ts";
import * as StorageCleanup from "./storageCleanup.ts";
import * as TerminalManager from "./terminal/Manager.ts";
import { makePrepareTerminalLaunch } from "./workspace/restoreMissingWorktree.ts";
import { terminalOutputStream } from "./terminal/OutputProtocol.ts";
import * as ServerBrowser from "./preview/ServerBrowser.ts";
import * as DeviceService from "./device/DeviceService.ts";
import * as PreviewManager from "./preview/Manager.ts";
import { issueAssetUrl } from "./assets/AssetAccess.ts";
import {
  attachmentRelativePath,
  chatAttachmentStableKey,
  createDeterministicAttachmentId,
} from "./attachmentStore.ts";
import { parseBase64DataUrl } from "./imageMime.ts";
import { deletePendingAttachment, issueAttachmentUploadUrl } from "./assets/AttachmentUpload.ts";
import * as PortScanner from "./preview/PortScanner.ts";
import * as WorkspaceEntries from "./workspace/WorkspaceEntries.ts";
import * as WorkspaceFolders from "./workspace/WorkspaceFolders.ts";
import * as LayoutCommandApprovalWrites from "./workspace/LayoutCommandApprovalWrites.ts";
import * as TaskFolders from "./workspace/TaskFolders.ts";
import * as KnownWorkspaces from "./workspace/KnownWorkspaces.ts";
import * as WorkspaceFileSystem from "./workspace/WorkspaceFileSystem.ts";
import { readWorkflowScript } from "./orchestration-v2/workflowScriptQuery.ts";
import * as WorkspacePaths from "./workspace/WorkspacePaths.ts";
import * as VcsStatusBroadcaster from "./vcs/VcsStatusBroadcaster.ts";
import * as VcsProvisioningService from "./vcs/VcsProvisioningService.ts";
import * as GitWorkflowService from "./git/GitWorkflowService.ts";
import { assertCheckoutIdle } from "./git/sharedCheckoutGuard.ts";
import { refreshPushedPullRequests } from "./git/refreshPushedPullRequests.ts";
import { linkCreatedPullRequest } from "./git/linkCreatedPullRequest.ts";
import * as ReviewService from "./review/ReviewService.ts";
import * as ProjectService from "./project/ProjectService.ts";
import { threadWorkspaceRoot } from "./project/threadWorkspaceRoot.ts";
import * as ManagedProjectFolders from "./project/ManagedProjectFolders.ts";
import * as ThreadWorkspaceService from "./project/ThreadWorkspaceService.ts";
import * as ProjectCloneTracker from "./project/ProjectCloneTracker.ts";
import * as RepositoryIdentityResolver from "./project/RepositoryIdentityResolver.ts";
import * as WorktreeSetupTracker from "./project/WorktreeSetupTracker.ts";
import * as DefectReporter from "./observability/DefectReporter.ts";
import * as BackgroundPolicy from "./background/BackgroundPolicy.ts";
import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import { requiredScopeForDeviceList, rpcAuthorizationError } from "./auth/RpcAuthorization.ts";
import * as ProcessDiagnostics from "./diagnostics/ProcessDiagnostics.ts";
import * as ProcessResourceMonitor from "./diagnostics/ProcessResourceMonitor.ts";
import * as ResourceTelemetry from "./resourceTelemetry/ResourceTelemetry.ts";
import * as HostResources from "./resourceTelemetry/HostResources.ts";
import * as UsageService from "./usage/UsageService.ts";
import * as TraceDiagnostics from "./diagnostics/TraceDiagnostics.ts";
import * as TriageService from "./triage/TriageService.ts";
import * as PullRequestService from "./pullRequest/PullRequestService.ts";
import * as IssueService from "./issue/IssueService.ts";
import * as ThreadIssueService from "./orchestration-v2/ThreadIssueService.ts";
import * as IssueTrackerConnections from "./issue/IssueTrackerConnections.ts";
import * as PullRequestReviewGuideService from "./pullRequest/PullRequestReviewGuideService.ts";
import { listLinkedPullRequestThreads } from "./pullRequest/linkedThreads.ts";
import { pullRequestSyncKey } from "./pullRequest/pullRequestSyncKey.ts";
import * as SqlClient from "effect/sql/SqlClient";
import * as PullRequestSyncReactor from "./orchestration-v2/PullRequestSyncReactor.ts";
import * as SourceControlDiscovery from "./sourceControl/SourceControlDiscovery.ts";
import * as OtlpEndpointCheck from "./observability/OtlpEndpointCheck.ts";
import * as TextGenerators from "./textGeneration/TextGenerators.ts";
import * as SourceControlRepositoryService from "./sourceControl/SourceControlRepositoryService.ts";
import * as SourceControlSignIn from "./sourceControl/SourceControlSignIn.ts";
import * as SourceControlBuiltInDrivers from "./sourceControl/builtInDrivers.ts";
import * as SourceControlProviderRegistry from "./sourceControl/SourceControlProviderRegistry.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "./vcs/VcsDriverRegistry.ts";
import * as VcsProjectConfig from "./vcs/VcsProjectConfig.ts";
import * as PairingGrantStore from "./auth/PairingGrantStore.ts";
import * as SessionStore from "./auth/SessionStore.ts";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import { isNetworkPath } from "@t3tools/shared/path";
import * as RelayClient from "@t3tools/shared/relayClient";
import { remoteSshDeviceHosts } from "./device/localSshDeviceHost.ts";
import * as AgentSessionScanner from "./project/AgentSessionScanner.ts";
import * as AgentSessionImporter from "./project/AgentSessionImporter.ts";
import * as UsageLimitSources from "./usage/UsageLimitSources.ts";
import {
  ORCHESTRATION_DISPATCH_WS_RPC_TAGS,
  ORCHESTRATION_READ_WS_RPC_TAGS,
  SERVER_CONFIG_WS_RPC_TAGS,
  SESSION_COMMANDS_WS_RPC_TAGS,
  ServerWsRpcGroup,
  WS_RPC_SERVER_OPTIONS,
  enrichProjectShells,
  layerOrchestrationDispatchWsRpc,
  layerOrchestrationReadWsRpc,
  layerServerConfigWsRpc as layerBaseServerConfigWsRpc,
  layerSessionCommandsWsRpc,
  makeWsRoute,
  pickServerWsRpcGroup,
  serverWsRpcs,
  type ServerConfigWsRpcBaseOptions,
  type ServerWsRpc,
} from "./SessionRpc.ts";

export {
  OrchestrationDispatchWsRpcGroup,
  OrchestrationReadWsRpcGroup,
  ServerConfigWsRpcGroup,
  WS_RPC_SERVER_OPTIONS,
  layerOrchestrationDispatchWsRpc,
  layerOrchestrationReadWsRpc,
  makeWsRoute,
  sameProvidersIgnoringCheckedAt,
  subscribeOrchestrationV2Shell,
  subscribeOrchestrationV2Thread,
  type WsConnectionContext,
} from "./SessionRpc.ts";

export const layerServerConfigWsRpc = (options: ServerConfigWsRpcBaseOptions) =>
  layerBaseServerConfigWsRpc({
    ...options,
    remoteSshDeviceHosts,
  });

const isProviderUploadFeedbackError = Schema.is(ProviderUploadFeedbackError);

function unexpectedCompatibilityError(error: never): never {
  throw new Error(`Unhandled compatibility error: ${String(error)}`);
}

const persistChatAttachments = Effect.fn("ws.assets.persistChatAttachments")(function* (input: {
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly attachments: ReadonlyArray<{
    readonly type: "image";
    readonly name: string;
    readonly mimeType: string;
    readonly sizeBytes: number;
    readonly dataUrl: string;
  }>;
}) {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* Effect.forEach(
    input.attachments.map((attachment, index) => ({ attachment, index })),
    Effect.fn("ws.assets.persistChatAttachment")(function* ({ attachment, index }) {
      const parsed = parseBase64DataUrl(attachment.dataUrl);
      if (parsed === null || parsed.mimeType !== attachment.mimeType.toLowerCase()) {
        return yield* new PersistChatAttachmentsError({
          message: `Attachment ${attachment.name} has an invalid image payload.`,
        });
      }
      const bytes = yield* Effect.fromResult(Base64.decode(parsed.base64)).pipe(
        Effect.mapError(
          (cause) =>
            new PersistChatAttachmentsError({
              message: `Attachment ${attachment.name} is not valid base64.`,
              cause,
            }),
        ),
      );
      if (bytes.byteLength !== attachment.sizeBytes) {
        return yield* new PersistChatAttachmentsError({
          message: `Attachment ${attachment.name} size does not match its payload.`,
        });
      }
      const rawId = createDeterministicAttachmentId(
        input.threadId,
        chatAttachmentStableKey(input.messageId, index, bytes),
      );
      if (rawId === null) {
        return yield* new PersistChatAttachmentsError({
          message: "Could not allocate an attachment identifier.",
        });
      }
      const persisted = {
        type: "image" as const,
        id: ChatAttachmentId.make(rawId),
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
      };
      yield* fileSystem
        .writeFile(path.join(config.attachmentsDir, attachmentRelativePath(persisted)!), bytes)
        .pipe(
          Effect.mapError(
            (cause) =>
              new PersistChatAttachmentsError({
                message: `Could not persist attachment ${attachment.name}.`,
                cause,
              }),
          ),
        );
      return persisted;
    }),
    { concurrency: 2 },
  );
});

function projectEntriesFailureContext(error: WorkspaceEntries.WorkspaceEntriesError): {
  readonly failure: ProjectEntriesFailure;
  readonly normalizedCwd?: string;
  readonly timeout?: string;
  readonly detail?: string;
} {
  switch (error._tag) {
    case "WorkspaceRootNotExistsError":
      return {
        failure: "workspace_root_not_found",
        normalizedCwd: error.normalizedWorkspaceRoot,
      };
    case "WorkspaceRootCreateFailedError":
      return {
        failure: "workspace_root_create_failed",
        normalizedCwd: error.normalizedWorkspaceRoot,
      };
    case "WorkspaceRootStatFailedError":
      return {
        failure: "workspace_root_stat_failed",
        normalizedCwd: error.normalizedWorkspaceRoot,
        detail: error.phase,
      };
    case "WorkspaceRootNotDirectoryError":
      return {
        failure: "workspace_root_not_directory",
        normalizedCwd: error.normalizedWorkspaceRoot,
      };
    case "WorkspaceEntriesReadDirectoryError":
      return {
        failure: "directory_list_failed",
        ...(error.cwd !== undefined ? { normalizedCwd: error.cwd } : {}),
        detail: error.message,
      };
    case "WorkspaceSearchIndexCreateFailed":
      return {
        failure: "search_index_create_failed",
        normalizedCwd: error.cwd,
        detail: error.reason,
      };
    case "WorkspaceSearchIndexScanTimedOut":
      return {
        failure: "search_index_scan_timed_out",
        normalizedCwd: error.cwd,
        timeout: error.timeout,
      };
    case "WorkspaceSearchIndexSearchFailed":
      return {
        failure: "search_index_search_failed",
        normalizedCwd: error.cwd,
        detail: error.reason,
      };
    default:
      return unexpectedCompatibilityError(error);
  }
}

function filesystemBrowseFailureContext(error: WorkspaceEntries.WorkspaceEntriesBrowseError): {
  readonly failure: FilesystemBrowseFailure;
  readonly parentPath?: string;
  readonly platform?: string;
  readonly pathMissing?: boolean;
} {
  switch (error._tag) {
    case "WorkspaceEntriesWindowsPathUnsupportedError":
      return { failure: "windows_path_unsupported", platform: error.platform };
    case "WorkspaceEntriesCurrentProjectRequiredError":
      return { failure: "current_project_required" };
    case "WorkspaceEntriesReadDirectoryError":
      return {
        failure: "read_directory_failed",
        parentPath: error.parentPath,
        ...(error.pathMissing ? { pathMissing: true } : {}),
      };
    default:
      return unexpectedCompatibilityError(error);
  }
}

function projectFileFailureContext(
  error:
    | WorkspaceFileSystem.WorkspaceFileSystemError
    | WorkspacePaths.WorkspacePathOutsideRootError
    | KnownWorkspaces.UnknownWorkspaceError,
): {
  readonly failure: ProjectFileFailure;
  readonly resolvedPath?: string;
  readonly resolvedWorkspaceRoot?: string;
  readonly operation?: ProjectFileOperation;
  readonly operationPath?: string;
} {
  switch (error._tag) {
    case "WorkspacePathOutsideRootError":
    case "UnknownWorkspaceError":
      return { failure: "workspace_path_outside_root" };
    case "WorkspaceFileSystemOperationError":
      return {
        failure: "operation_failed",
        resolvedPath: error.resolvedPath,
        operation: error.operation,
        operationPath: error.operationPath,
      };
    case "WorkspaceFilePathEscapeError":
      return {
        failure: "resolved_path_outside_root",
        resolvedPath: error.resolvedPath,
        resolvedWorkspaceRoot: error.resolvedWorkspaceRoot,
      };
    case "WorkspacePathNotFileError":
      return { failure: "path_not_file", resolvedPath: error.resolvedPath };
    case "WorkspaceBinaryFileError":
      return { failure: "binary_file", resolvedPath: error.resolvedPath };
    default:
      return unexpectedCompatibilityError(error);
  }
}

const SERVER_LIFECYCLE_TELEMETRY_WS_RPC_TAGS = [
  WS_METHODS.serverProbe,
  WS_METHODS.serverReportClientActivity,
  WS_METHODS.subscribeServerLifecycle,
  WS_METHODS.serverGetResourceTelemetryHistory,
  WS_METHODS.serverRetryResourceTelemetry,
  WS_METHODS.subscribeResourceTelemetry,
] as const;
export const ServerLifecycleAndTelemetryWsRpcGroup = pickServerWsRpcGroup(
  SERVER_LIFECYCLE_TELEMETRY_WS_RPC_TAGS,
);

const AUTH_ACCESS_WS_RPC_TAGS = [WS_METHODS.subscribeAuthAccess] as const;
export const AuthAccessWsRpcGroup = pickServerWsRpcGroup(AUTH_ACCESS_WS_RPC_TAGS);

const VCS_STATUS_AND_WORKSPACE_WS_RPC_TAGS = [
  WS_METHODS.subscribeVcsStatus,
  WS_METHODS.reviewGetDiffPreview,
  WS_METHODS.projectsListEntries,
] as const;
export const VcsStatusAndWorkspaceWsRpcGroup = pickServerWsRpcGroup(
  VCS_STATUS_AND_WORKSPACE_WS_RPC_TAGS,
);

const TERMINAL_WS_RPC_TAGS = [
  WS_METHODS.terminalOpen,
  WS_METHODS.terminalAttach,
  WS_METHODS.terminalWrite,
  WS_METHODS.terminalResize,
  WS_METHODS.terminalClear,
  WS_METHODS.terminalClose,
  WS_METHODS.terminalObserve,
  WS_METHODS.subscribeTerminalMetadata,
] as const;
export const TerminalWsRpcGroup = pickServerWsRpcGroup(TERMINAL_WS_RPC_TAGS);

const EXTRACTED_WS_RPC_TAGS = new Set<string>([
  ...SERVER_CONFIG_WS_RPC_TAGS,
  ...SERVER_LIFECYCLE_TELEMETRY_WS_RPC_TAGS,
  ...AUTH_ACCESS_WS_RPC_TAGS,
  ...ORCHESTRATION_READ_WS_RPC_TAGS,
  ...ORCHESTRATION_DISPATCH_WS_RPC_TAGS,
  ...SESSION_COMMANDS_WS_RPC_TAGS,
  ...VCS_STATUS_AND_WORKSPACE_WS_RPC_TAGS,
  ...TERMINAL_WS_RPC_TAGS,
]);
type ExtractedWsRpcTag =
  | (typeof SERVER_CONFIG_WS_RPC_TAGS)[number]
  | (typeof SERVER_LIFECYCLE_TELEMETRY_WS_RPC_TAGS)[number]
  | (typeof AUTH_ACCESS_WS_RPC_TAGS)[number]
  | (typeof ORCHESTRATION_READ_WS_RPC_TAGS)[number]
  | (typeof ORCHESTRATION_DISPATCH_WS_RPC_TAGS)[number]
  | (typeof SESSION_COMMANDS_WS_RPC_TAGS)[number]
  | (typeof VCS_STATUS_AND_WORKSPACE_WS_RPC_TAGS)[number]
  | (typeof TERMINAL_WS_RPC_TAGS)[number];
type RemainingWsRpc = Exclude<ServerWsRpc, { readonly _tag: ExtractedWsRpcTag }>;

// RpcGroup.toLayer derives each handler's requirements by scanning every RPC in
// the group, so its type cost grows with handlers × RPCs. Register remaining
// handlers in two disjoint groups to stay below TypeScript's instantiation limit.
const SPLIT_WS_RPC_PREFIXES = [
  "server",
  "pullRequests",
  "issues",
  "issueTrackers",
  "provider",
  "orchestration",
] as const;
type SplitWsRpc = Extract<
  RemainingWsRpc,
  { readonly _tag: `${(typeof SPLIT_WS_RPC_PREFIXES)[number]}.${string}` }
>;
const isRemainingWsRpc = (rpc: ServerWsRpc): rpc is RemainingWsRpc =>
  !EXTRACTED_WS_RPC_TAGS.has(rpc._tag);
const isSplitWsRpc = (rpc: RemainingWsRpc): rpc is SplitWsRpc =>
  SPLIT_WS_RPC_PREFIXES.some((prefix) => rpc._tag.startsWith(`${prefix}.`));
const isOtherWsRpc = (rpc: RemainingWsRpc): rpc is Exclude<RemainingWsRpc, SplitWsRpc> =>
  !isSplitWsRpc(rpc);
const remainingWsRpcs = serverWsRpcs.filter(isRemainingWsRpc);
const SplitWsRpcGroup = RpcGroup.make(...remainingWsRpcs.filter(isSplitWsRpc));
const OtherWsRpcGroup = RpcGroup.make(...remainingWsRpcs.filter(isOtherWsRpc));
const RemainingWsRpcGroup = RpcGroup.make(...remainingWsRpcs);
function toAuthAccessStreamEvent(
  change: Exclude<
    PairingGrantStore.BootstrapCredentialChange | SessionStore.SessionCredentialChange,
    { readonly type: "connectDevicesChanged" }
  >,
  revision: number,
  currentSessionId: AuthSessionId,
): AuthAccessStreamEvent {
  switch (change.type) {
    case "pairingLinkUpserted":
      return {
        version: 1,
        revision,
        type: "pairingLinkUpserted",
        payload: { ...change.pairingLink, ...authScopeResponse(change.pairingLink.scopes) },
      };
    case "pairingLinkRemoved":
      return {
        version: 1,
        revision,
        type: "pairingLinkRemoved",
        payload: { id: change.id },
      };
    case "clientUpserted":
      return {
        version: 1,
        revision,
        type: "clientUpserted",
        payload: {
          ...change.clientSession,
          ...authScopeResponse(change.clientSession.scopes),
          current: change.clientSession.sessionId === currentSessionId,
        },
      };
    case "clientRemoved":
      return {
        version: 1,
        revision,
        type: "clientRemoved",
        payload: { sessionId: change.sessionId },
      };
  }
}

// A project's layout command is its owner's code: only a session that may already run
// commands on the host has it run from a worktree request.
export const projectCommandsForScopes = (
  scopes: ReadonlyArray<AuthEnvironmentScope>,
): TaskFolders.ProjectCommands =>
  scopes.includes(AuthOrchestrationOperateScope) || scopes.includes(AuthTerminalOperateScope)
    ? "permitted"
    : "request-not-permitted";

export const resolveSearchThreadInput = Effect.fn("ws.orchestrationV2.resolveSearchThreadInput")(
  function* (input: OrchestrationV2SearchThreadInput) {
    if (input.skills !== undefined) return input;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const projectService = yield* ProjectService.ProjectService;
    const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
    const records = yield* threadManagement
      .getThreadRecords(input.threadId, [])
      .pipe(Effect.option);
    if (Option.isNone(records)) return input;
    const thread = records.value.thread;
    const cwd =
      thread.worktreePath ??
      Option.match(
        yield* projectService
          .getById(thread.projectId)
          .pipe(Effect.orElseSucceed(() => Option.none())),
        {
          onNone: () => null,
          onSome: (project) => project.workspaceRoot,
        },
      );
    const providers = yield* providerRegistry.getProviders;
    const targetInstanceId = input.providerInstanceId ?? thread.providerInstanceId;
    const provider = providers.find((candidate) => candidate.instanceId === targetInstanceId);
    if (provider === undefined) return input;
    const rawSkills =
      (cwd === null
        ? undefined
        : provider.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd)?.skills) ??
      provider.skills;
    const skills = rawSkills.slice(0, 1_000).map((skill) => ({
      name: skill.name.slice(0, 200),
      ...(skill.displayName === undefined ? {} : { displayName: skill.displayName.slice(0, 200) }),
    }));
    return { ...input, skills };
  },
);

export const refreshGitStatus = (
  vcsStatusBroadcaster: Pick<VcsStatusBroadcaster.VcsStatusBroadcaster["Service"], "refreshStatus">,
  cwd: string,
) =>
  vcsStatusBroadcaster
    .refreshStatus(cwd)
    .pipe(Effect.ignoreCause({ log: true }), Effect.forkDetach, Effect.asVoid);

export const runGitStackedActionStream = (
  input: GitRunStackedActionInput,
  deps: {
    readonly gitWorkflow: Pick<
      GitWorkflowService.GitWorkflowService["Service"],
      "runStackedAction"
    >;
    readonly refreshStatus: (cwd: string) => Effect.Effect<void>;
    readonly beforeCheckout: Effect.Effect<void, GitManagerServiceError>;
    readonly onSuccess: (result: GitRunStackedActionResult) => Effect.Effect<void>;
  },
) =>
  Stream.callback<GitActionProgressEvent, GitManagerServiceError>((queue) =>
    deps.gitWorkflow
      .runStackedAction(input, {
        actionId: input.actionId,
        progressReporter: {
          publish: (event) => Queue.offer(queue, event).pipe(Effect.asVoid),
        },
        // Checked once the branch name is ready: preparing it can take a while.
        beforeCheckout: deps.beforeCheckout,
      })
      .pipe(
        Effect.tap(deps.onSuccess),
        // A branch or commit can land before a later step fails or the client stops the stream.
        Effect.ensuring(deps.refreshStatus(input.cwd)),
        Effect.andThen(Queue.end(queue)),
      ),
  );

export const layerServerLifecycleAndTelemetryWsRpc = (currentSessionId: AuthSessionId) =>
  ServerLifecycleAndTelemetryWsRpcGroup.toLayer(
    Effect.gen(function* () {
      const lifecycleEvents = yield* ServerLifecycleEvents.ServerLifecycleEvents;
      const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
      const resourceTelemetry = yield* ResourceTelemetry.ResourceTelemetry;
      const rpcClientIds = yield* Ref.make(new Set<RpcClientId>());
      yield* Effect.addFinalizer(() =>
        Ref.get(rpcClientIds).pipe(
          Effect.flatMap((clientIds) =>
            Effect.forEach(
              clientIds,
              (clientId) => backgroundPolicy.removeRpcClient(currentSessionId, clientId),
              { discard: true },
            ),
          ),
          Effect.ignore,
        ),
      );
      return ServerLifecycleAndTelemetryWsRpcGroup.of({
        [WS_METHODS.serverProbe]: (_input) =>
          Effect.map(DateTime.now, (now) => ({ serverTime: DateTime.formatIso(now) })),
        [WS_METHODS.serverGetResourceTelemetryHistory]: (input) =>
          resourceTelemetry.readHistory(input),
        [WS_METHODS.serverRetryResourceTelemetry]: (_input) => resourceTelemetry.retry,
        [WS_METHODS.serverReportClientActivity]: (input, metadata) =>
          Ref.update(rpcClientIds, (clientIds) => {
            const next = new Set(clientIds);
            next.add(RpcClientId.make(metadata.client.id));
            return next;
          }).pipe(
            Effect.andThen(
              backgroundPolicy.reportClientActivity(
                currentSessionId,
                RpcClientId.make(metadata.client.id),
                input,
              ),
            ),
          ),
        [WS_METHODS.subscribeServerLifecycle]: (_input) =>
          Stream.unwrap(
            Effect.gen(function* () {
              const liveBuffer = yield* Queue.unbounded<ServerLifecycleStreamEvent>();
              yield* Effect.forkScoped(
                lifecycleEvents.stream.pipe(
                  Stream.runForEach((event) => Queue.offer(liveBuffer, event)),
                ),
                { startImmediately: true },
              );
              const snapshot = yield* lifecycleEvents.snapshot;
              const snapshotEvents = Array.from(snapshot.events).toSorted(
                (left, right) => left.sequence - right.sequence,
              );
              const liveEvents = Stream.fromQueue(liveBuffer).pipe(
                Stream.filter((event) => event.sequence > snapshot.sequence),
              );
              return Stream.concat(rpcInitialItems(snapshotEvents), liveEvents);
            }),
          ),
        [WS_METHODS.subscribeResourceTelemetry]: (_input) =>
          Stream.unwrap(
            Effect.map(resourceTelemetry.subscribe, ({ latest, changes }) =>
              Stream.concat(Stream.make(latest), changes),
            ),
          ),
      });
    }),
  );

export const layerAuthAccessWsRpc = (currentSessionId: AuthSessionId) =>
  AuthAccessWsRpcGroup.toLayer(
    Effect.gen(function* () {
      const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
      const bootstrapCredentials = yield* PairingGrantStore.PairingGrantStore;
      const sessions = yield* SessionStore.SessionStore;
      const loadAuthAccessSnapshot = () =>
        Effect.all({
          pairingLinks: serverAuth.listPairingLinks(),
          clientSessions: serverAuth.listClientSessions(currentSessionId),
          connectDevices: serverAuth.listConnectDevices(),
        }).pipe(
          Effect.mapError(
            (error) =>
              new AuthAccessStreamError({
                message: error.message,
              }),
          ),
        );
      return AuthAccessWsRpcGroup.of({
        [WS_METHODS.subscribeAuthAccess]: (_input) =>
          Stream.unwrap(
            Effect.gen(function* () {
              const liveBuffer = yield* Queue.unbounded<
                PairingGrantStore.BootstrapCredentialChange | SessionStore.SessionCredentialChange
              >();
              // Each store subscribes only when consumed, so start both before the snapshot read.
              yield* Effect.forkScoped(
                Stream.runForEach(bootstrapCredentials.streamChanges, (change) =>
                  Queue.offer(liveBuffer, change),
                ),
                { startImmediately: true },
              );
              yield* Effect.forkScoped(
                Stream.runForEach(sessions.streamChanges, (change) =>
                  Queue.offer(liveBuffer, change),
                ),
                { startImmediately: true },
              );
              const initialSnapshot = yield* loadAuthAccessSnapshot();
              const revisionRef = yield* Ref.make(1);

              const liveEvents: Stream.Stream<AuthAccessStreamEvent, AuthAccessStreamError> =
                Stream.fromQueue(liveBuffer).pipe(
                  Stream.mapEffect((change) =>
                    Ref.updateAndGet(revisionRef, (revision) => revision + 1).pipe(
                      Effect.flatMap((revision) =>
                        // Device trust has no incremental event older clients could decode.
                        change.type === "connectDevicesChanged"
                          ? loadAuthAccessSnapshot().pipe(
                              Effect.map((payload): AuthAccessStreamEvent => ({
                                version: 1,
                                revision,
                                type: "snapshot",
                                payload,
                              })),
                            )
                          : Effect.succeed(
                              toAuthAccessStreamEvent(change, revision, currentSessionId),
                            ),
                      ),
                    ),
                  ),
                );

              return Stream.concat(
                rpcInitialItems([
                  {
                    version: 1 as const,
                    revision: 1,
                    type: "snapshot" as const,
                    payload: initialSnapshot,
                  },
                ]),
                liveEvents,
              );
            }),
          ),
      });
    }),
  );

export const layerVcsStatusAndWorkspaceWsRpc = VcsStatusAndWorkspaceWsRpcGroup.toLayer(
  Effect.gen(function* () {
    const vcsStatusBroadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
    const review = yield* ReviewService.ReviewService;
    const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
    return VcsStatusAndWorkspaceWsRpcGroup.of({
      [WS_METHODS.subscribeVcsStatus]: (input) => vcsStatusBroadcaster.streamStatus(input),
      [WS_METHODS.reviewGetDiffPreview]: (input) => review.getDiffPreview(input),
      [WS_METHODS.projectsListEntries]: (input) =>
        workspaceEntries.list(input).pipe(
          Effect.mapError(
            (cause) =>
              new ProjectListEntriesError({
                ...input,
                ...projectEntriesFailureContext(cause),
                cause,
              }),
          ),
        ),
    });
  }),
);

export const layerTerminalWsRpc = TerminalWsRpcGroup.toLayer(
  Effect.gen(function* () {
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const terminalManager = yield* TerminalManager.TerminalManager;
    const random = yield* SecureRandom.SecureRandom;
    // RPC client ids are only unique within one socket; terminals share viewers across sockets.
    const terminalViewerPrefix = yield* random.uuidV4();
    const terminalViewerId = (metadata: { readonly client: { readonly id: number } }) =>
      `${terminalViewerPrefix}:${metadata.client.id}`;
    const prepareTerminalLaunch = yield* makePrepareTerminalLaunch(threadManagement.getThreadShell);
    return TerminalWsRpcGroup.of({
      [WS_METHODS.terminalOpen]: (input) =>
        prepareTerminalLaunch(input).pipe(
          Effect.flatMap((launch) =>
            terminalManager
              .open(launch.input)
              .pipe(Effect.provideService(TerminalManager.TerminalCwdRecovery, launch.recover)),
          ),
        ),
      [WS_METHODS.terminalAttach]: (input, metadata) =>
        Stream.unwrap(
          prepareTerminalLaunch(input).pipe(
            Effect.map((launch) =>
              terminalManager
                .attachOutputStream(launch.input, terminalViewerId(metadata))
                .pipe(Stream.provideService(TerminalManager.TerminalCwdRecovery, launch.recover)),
            ),
          ),
        ),
      [WS_METHODS.terminalWrite]: (input, metadata) =>
        terminalManager.write(input, terminalViewerId(metadata)),
      [WS_METHODS.terminalResize]: (input, metadata) =>
        terminalManager.resize(input, terminalViewerId(metadata)),
      [WS_METHODS.terminalClear]: (input) => terminalManager.clear(input),
      [WS_METHODS.terminalClose]: (input) => terminalManager.close(input),
      [WS_METHODS.terminalObserve]: (input) =>
        terminalOutputStream(
          (listener, registerCleanup) =>
            terminalManager.observeStream(input, listener, registerCleanup),
          (listener, registerCleanup) =>
            terminalManager.resyncStream(input, listener, registerCleanup),
        ),
      [WS_METHODS.subscribeTerminalMetadata]: (_input) =>
        Stream.callback<TerminalMetadataStreamEvent>((queue) =>
          Effect.acquireRelease(
            terminalManager.subscribeMetadata((event) => Queue.offer(queue, event)),
            (unsubscribe) => Effect.sync(unsubscribe),
          ),
        ),
    });
  }),
);

const layerWsRpc = (
  currentSession: EnvironmentAuth.AuthenticatedSession,
  clientAnalyticsProps: Readonly<Record<string, unknown>>,
  serverBrowser: ServerBrowser.ServerBrowser["Service"],
  reportProfiles: ServerBrowser.ProfileReporter,
  settingsClient: ServerSettings.SettingsClient,
  /** Set for a socket from this machine or over Tailscale: its uploads may pass the usual cap. */
  directFileAttachments?: ExecutionEnvironmentCapabilities["fileAttachments"],
) =>
  Layer.mergeAll(
    layerServerConfigWsRpc({
      currentSession,
      settingsClient,
      directFileAttachments,
    }),
    layerServerLifecycleAndTelemetryWsRpc(currentSession.sessionId),
    layerAuthAccessWsRpc(currentSession.sessionId),
    layerOrchestrationReadWsRpc,
    layerOrchestrationDispatchWsRpc({
      currentSession,
      clientAnalyticsProps,
    }),
    layerSessionCommandsWsRpc({
      currentSession,
      clientAnalyticsProps,
    }),
    layerVcsStatusAndWorkspaceWsRpc,
    layerTerminalWsRpc,
    Layer.effectContext(
      Effect.gen(function* () {
        const currentSessionId = currentSession.sessionId;
        const sql = yield* SqlClient.SqlClient;
        const threadManagement = yield* ThreadManagementService.ThreadManagementService;
        const applicationEvents = yield* OrchestrationEventStore.OrchestrationEventStore;
        const projectStore = yield* ProjectStore.ProjectStoreV2;
        const projectService = yield* ProjectService.ProjectService;
        const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
        const threadWorkspace = yield* ThreadWorkspaceService.ThreadWorkspaceService;
        const threadSearch = yield* ThreadSearch.ThreadSearch;

        const providerSessionsV2 = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const mcpAppRequests = yield* McpAppRequests.McpAppRequests;
        const mcpSignIn = yield* McpSignIn.McpSignIn;
        const agentMcpServers = yield* AgentMcpServers.AgentMcpServers;
        const threadViewers = yield* ThreadViewers.ThreadViewers;
        const providerSessionManager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const scheduledTasks = yield* ScheduledTasks.ScheduledTaskService;
        const homeWidgets = yield* HomeWidgets.HomeWidgetService;
        const workflows = yield* Workflows.Workflows;
        const workflowDefinitions = yield* WorkflowRuntime.WorkflowDefinitions;
        // The service's messages are built from its own attributes, so they are safe to send.
        const toWorkflowRequestError = (error: Workflows.WorkflowError) =>
          new WorkflowRequestError({ message: error.message });
        const secretRequests = yield* SecretRequests.SecretRequests;
        const feedbackStore = yield* FeedbackStore.FeedbackStore;
        const guestShares = yield* GuestShareService.GuestShareService;
        const pullRequests = yield* PullRequestService.PullRequestService;
        const issues = yield* IssueService.IssueService;
        const threadIssues = yield* ThreadIssueService.ThreadIssueService;
        const issueTrackers = yield* IssueTrackerConnections.IssueTrackerConnections;
        const reviewGuides = yield* PullRequestReviewGuideService.PullRequestReviewGuideService;
        const pullRequestSync = yield* PullRequestSyncReactor.PullRequestSyncReactor;
        const deviceService = yield* DeviceService.DeviceService;
        const orchestrationEngine = yield* Orchestrator.OrchestratorV2;
        const random = yield* SecureRandom.SecureRandom;
        const serverCommandId = (tag: string) =>
          random.uuidV4().pipe(
            Effect.orDie,
            Effect.map((id) => CommandId.make(`server:${tag}:${id}`)),
          );
        const resolvePullRequestSyncKey = (reference: PullRequestRef) =>
          reference.host !== undefined && reference.repository.includes("/")
            ? Effect.succeed(pullRequestSyncKey(reference))
            : projectService.getShell(reference.projectId).pipe(
                Effect.map((project) =>
                  pullRequestSyncKey(reference, Option.getOrUndefined(project)?.repositoryIdentity),
                ),
                Effect.orElseSucceed(() => null),
              );
        const usage = yield* UsageService.UsageService;
        const worktreeSetupTracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
        const projectCloneTracker = yield* ProjectCloneTracker.ProjectCloneTracker;
        const repositoryIdentityResolver =
          yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
        const agentSessionScanner = yield* AgentSessionScanner.AgentSessionScanner;
        const agentSessionImporter = yield* AgentSessionImporter.AgentSessionImporter;
        const checkpointDiffQuery = yield* CheckpointDiffQuery.CheckpointDiffQuery;
        const nativeChildWork = yield* NativeChildWorkQuery.NativeChildWorkQuery;
        const externalLauncher = yield* ExternalLauncher.ExternalLauncher;
        const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
        const review = yield* ReviewService.ReviewService;
        const vcsProvisioning = yield* VcsProvisioningService.VcsProvisioningService;
        const vcsStatusBroadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
        const previewManager = yield* PreviewManager.PreviewManager;
        const portDiscovery = yield* PortScanner.PortDiscovery;
        const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
        const providerInstances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
        const acpRegistryCatalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
        const acpRegistryRuntimeCoordinator =
          yield* AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator;
        const acpRegistrySessions = yield* AcpRegistrySessions.AcpRegistrySessions;
        const providerMaintenanceRunner =
          yield* ProviderMaintenanceRunner.ProviderMaintenanceRunner;
        const providerAuth = yield* ProviderAuthService.ProviderAuthService;
        const providerInstallation = yield* ProviderInstallation.ProviderInstallation;
        const serverSelfUpdate = yield* ServerSelfUpdate.ServerSelfUpdate;
        const npmRelease = yield* NpmRelease.NpmRelease;
        const config = yield* ServerConfig.ServerConfig;
        const storageCleanup = yield* StorageCleanup.StorageCleanup;
        const databaseStorage = yield* DatabaseStorage.DatabaseStorage;
        const serverSettings = yield* ServerSettings.ServerSettingsService;
        const peerLinks = yield* PeerLinks.PeerLinks;
        const peerLinkRequests = yield* PeerLinkRequests.PeerLinkRequests;
        const peerThreadRelay = yield* PeerThreadRelay.PeerThreadRelay;
        const peerClientPairing = yield* PeerClientPairing.PeerClientPairing;
        const threadHandoff = yield* ThreadHandoff.ThreadHandoff;
        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const workspaceFolders = yield* WorkspaceFolders.WorkspaceFolders;
        const taskFolders = yield* TaskFolders.TaskFolders;
        const layoutCommandApprovalWrites =
          yield* LayoutCommandApprovalWrites.LayoutCommandApprovalWrites;
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const usageLimitSources = yield* UsageLimitSources.UsageLimitSources;
        const sourceControlDiscovery = yield* SourceControlDiscovery.SourceControlDiscovery;
        const secretCheck = yield* SecretCheck.SecretCheck;
        const otlpEndpointCheck = yield* OtlpEndpointCheck.OtlpEndpointCheck;
        const textGenerators = yield* TextGenerators.TextGenerators;
        const sourceControlRepositories =
          yield* SourceControlRepositoryService.SourceControlRepositoryService;
        const sourceControlSignIn = yield* SourceControlSignIn.SourceControlSignIn;
        const withPullRequestViewer = pullRequests.withRoutingCredential;
        // The panel's reads for a pull request the user opened go out during a rate-limit pause.
        const openedPullRequestRead = Effect.provideService(
          SourceControlRateLimit.Interactive,
          true,
        );
        const processDiagnostics = yield* ProcessDiagnostics.ProcessDiagnostics;
        const triage = yield* TriageService.TriageService;
        const hostResources = yield* HostResources.HostResources;
        const processResourceMonitor = yield* ProcessResourceMonitor.ProcessResourceMonitor;
        const relayClient = yield* RelayClient.RelayClient;
        // Webhook URLs start agents; expose them only to operate-scoped sessions while keeping tasks readable.
        const withVisibleWebhookUrls = (result: ScheduledTaskListResult): ScheduledTaskListResult =>
          currentSession.scopes.includes(AuthOrchestrationOperateScope)
            ? result
            : {
                ...result,
                tasks: result.tasks.map(({ webhook: _webhook, ...task }) => task),
              };
        const projectCommands = projectCommandsForScopes(currentSession.scopes);
        const authorizeEffect = <A, E, R>(
          requiredScope: AuthEnvironmentScope,
          effect: Effect.Effect<A, E, R>,
        ): Effect.Effect<A, E | EnvironmentAuthorizationError, R> =>
          currentSession.scopes.includes(requiredScope)
            ? effect
            : Effect.fail(rpcAuthorizationError(requiredScope));

        const listAcpRegistryProviders = Effect.fn("ws.acpRegistry.listProviders")(function* (
          input: AcpRegistryListProvidersInput,
        ) {
          const project = yield* acpRegistrySessions.project(input.projectId);
          const { instance, manager } = yield* acpRegistrySessions.sessionManager(input.instanceId);
          const snapshot = yield* instance.snapshot.getSnapshot;
          if (snapshot.configurableProviders !== true) {
            return yield* new AcpRegistryOperationError({
              reason: "providers_unsupported",
              message: "The ACP agent does not advertise provider configuration.",
            });
          }
          return yield* manager.listProviders(project.workspaceRoot);
        });

        const setAcpRegistryProvider = Effect.fn("ws.acpRegistry.setProvider")(function* (
          input: AcpRegistrySetProviderInput,
        ) {
          const project = yield* acpRegistrySessions.project(input.projectId);
          const { manager } = yield* acpRegistrySessions.sessionManager(input.instanceId);
          if (input.headers !== undefined && Object.keys(input.headers).length > 32) {
            return yield* new AcpRegistryOperationError({
              reason: "provider_configuration_failed",
              message: "ACP provider configuration accepts at most 32 headers.",
            });
          }
          const listed = yield* manager.listProviders(project.workspaceRoot);
          const provider = listed.providers.find(
            (candidate) => candidate.providerId === input.providerId,
          );
          if (provider === undefined || !provider.supported.includes(input.apiType)) {
            return yield* new AcpRegistryOperationError({
              reason: "provider_configuration_failed",
              message: `Provider ${input.providerId} does not support ${input.apiType}.`,
            });
          }
          yield* providerSessionManager.closeInstance(input.instanceId).pipe(
            Effect.mapError(
              (cause) =>
                new AcpRegistryOperationError({
                  reason: "provider_configuration_failed",
                  message: "Could not stop live sessions before updating the ACP provider.",
                  cause,
                }),
            ),
          );
          yield* manager.setProvider({
            cwd: project.workspaceRoot,
            providerId: input.providerId,
            apiType: input.apiType,
            baseUrl: input.baseUrl,
            ...(input.headers === undefined ? {} : { headers: input.headers }),
          });
          yield* providerRegistry.refreshInstance(input.instanceId);
          return { configured: true } as const;
        });

        const disableAcpRegistryProvider = Effect.fn("ws.acpRegistry.disableProvider")(function* (
          input: AcpRegistryDisableProviderInput,
        ) {
          const project = yield* acpRegistrySessions.project(input.projectId);
          const { manager } = yield* acpRegistrySessions.sessionManager(input.instanceId);
          const listed = yield* manager.listProviders(project.workspaceRoot);
          const provider = listed.providers.find(
            (candidate) => candidate.providerId === input.providerId,
          );
          if (provider === undefined || provider.required) {
            return yield* new AcpRegistryOperationError({
              reason: "provider_configuration_failed",
              message:
                provider === undefined
                  ? `Provider ${input.providerId} was not advertised by the ACP agent.`
                  : `Provider ${input.providerId} is required and cannot be disabled.`,
            });
          }
          yield* providerSessionManager.closeInstance(input.instanceId).pipe(
            Effect.mapError(
              (cause) =>
                new AcpRegistryOperationError({
                  reason: "provider_configuration_failed",
                  message: "Could not stop live sessions before disabling the ACP provider.",
                  cause,
                }),
            ),
          );
          yield* manager.disableProvider({
            cwd: project.workspaceRoot,
            providerId: input.providerId,
          });
          yield* providerRegistry.refreshInstance(input.instanceId);
          return { disabled: true } as const;
        });
        const refreshStatusForCwd = (cwd: string) => refreshGitStatus(vcsStatusBroadcaster, cwd);

        const getOrchestrationV2ArchivedShellSnapshot = Effect.fn(
          "ws.orchestrationV2.getArchivedShellSnapshot",
        )(
          function* (input: OrchestrationV2GetArchivedShellSnapshotInput) {
            const { threads, projects, snapshotSequence } = yield* loadShellSnapshotParts({
              sql,
              readThreads: threadManagement.readShellSnapshot({ location: "archive" }),
              listProjects: projectStore.listShells(),
              latestSequence: applicationEvents.latestApplicationSequence,
            });
            const enriched = yield* enrichProjectShells(projects);
            return {
              schemaVersion: threads.schemaVersion,
              snapshotSequence,
              projects: enriched.projects,
              threads: threads.archivedThreads,
              ...(input.compactShell === true ? { compactShell: true as const } : {}),
              ...(input.compactIds === true ? { idTable: true as const } : {}),
            } as const;
          },
          Effect.mapError(
            (cause) =>
              new OrchestrationV2GetShellSnapshotError({
                message: "Failed to load archived thread snapshot",
                cause,
              }),
          ),
        );

        const handlers = RemainingWsRpcGroup.of({
          [WS_METHODS.issuesList]: (input) => issues.list(input),
          [WS_METHODS.issuesSummaries]: (input) => issues.summaries(input),
          [WS_METHODS.issuesDetail]: (input) => issues.detail(input),
          [WS_METHODS.issuesComments]: (input) => issues.comments(input),
          [WS_METHODS.issuesTemplates]: (input) => issues.templates(input),
          [WS_METHODS.issuesCandidates]: (input) => issues.candidates(input),
          [WS_METHODS.issuesLinkedThreads]: (input) => threadIssues.linkedThreads(input),
          [WS_METHODS.issuesCreate]: (input) => issues.create(input),
          [WS_METHODS.issuesComment]: (input) => issues.comment(input),
          [WS_METHODS.issuesUpdate]: (input) => issues.update(input),
          [WS_METHODS.issuesSetState]: (input) => issues.setState(input),
          [WS_METHODS.issuesReact]: (input) => issues.react(input),
          [WS_METHODS.issueTrackersList]: () => issueTrackers.list,
          [WS_METHODS.issueTrackersConnect]: (input) => issueTrackers.connect(input),
          [WS_METHODS.issueTrackersBindProject]: (input) => issueTrackers.bindProject(input),
          [ORCHESTRATION_V2_WS_METHODS.stopWorkflow]: (input) =>
            threadManagement.stopWorkflow(input),
          [ORCHESTRATION_V2_WS_METHODS.forceStopThread]: (input) =>
            threadManagement.forceStopThread(input),
          [ORCHESTRATION_V2_WS_METHODS.getWorkflowScript]: (input) =>
            readWorkflowScript({ scriptPath: input.scriptPath }),
          [ORCHESTRATION_V2_WS_METHODS.getNativeChildWork]: (input) =>
            nativeChildWork.getNativeChildWork(input),
          [ORCHESTRATION_V2_WS_METHODS.getTurnItem]: (input) =>
            threadManagement.getTurnItem(input).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationV2GetThreadProjectionError({
                    threadId: input.threadId,
                    message: "Failed to load turn item",
                    cause,
                  }),
              ),
            ),
          [ORCHESTRATION_V2_WS_METHODS.getTurnDiff]: (input) =>
            checkpointDiffQuery.getTurnDiff(input).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationGetTurnDiffError({
                    message: "Failed to load turn diff",
                    cause,
                  }),
              ),
            ),
          [ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff]: (input) =>
            checkpointDiffQuery.getFullThreadDiff(input).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationGetFullThreadDiffError({
                    message: "Failed to load full thread diff",
                    cause,
                  }),
              ),
            ),
          [ORCHESTRATION_V2_WS_METHODS.searchThread]: (input) =>
            resolveSearchThreadInput(input).pipe(
              Effect.flatMap((resolved) => threadManagement.searchThread(resolved)),
              Effect.mapError((cause) => new OrchestrationV2SearchThreadError({ cause })),
            ),
          [ORCHESTRATION_V2_WS_METHODS.searchThreadStream]: (input) =>
            Stream.unwrap(
              resolveSearchThreadInput(input).pipe(
                Effect.map((resolved) => threadManagement.searchThreadStream(resolved)),
              ),
            ).pipe(Stream.mapError((cause) => new OrchestrationV2SearchThreadError({ cause }))),
          [ORCHESTRATION_V2_WS_METHODS.searchThreads]: (input) =>
            ThreadSearch.searchThreadsWithOlderSettledRows({
              request: input,
              search: threadSearch.search,
              searchOlderSettled: threadSearch.searchOlderSettled,
              sql,
              readThreads: (threadIds) =>
                threadManagement.readShellSnapshot({ location: "active", threadIds }),
              latestSequence: applicationEvents.latestApplicationSequence,
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationSearchThreadsError({
                    message: "Failed to search threads",
                    cause,
                  }),
              ),
            ),
          [ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot]: (input) =>
            getOrchestrationV2ArchivedShellSnapshot(input),
          [ORCHESTRATION_V2_WS_METHODS.getThreadLinkMetadata]: (input) =>
            threadManagement.getThreadLinkMetadata(input.threadIds).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationV2GetShellSnapshotError({
                    message: "Failed to load thread link metadata",
                    cause,
                  }),
              ),
            ),
          [ORCHESTRATION_V2_WS_METHODS.getThreadTitles]: (input) =>
            threadManagement.getThreadTitles(input.threadIds).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationV2GetShellSnapshotError({
                    message: "Failed to load thread titles",
                    cause,
                  }),
              ),
            ),
          [ORCHESTRATION_V2_WS_METHODS.getOlderSettledThreads]: (input) =>
            loadOlderSettledThreadsPage({
              sql,
              listThreads: threadManagement.listOlderSettledThreads(input),
              readThreads: (threadIds) =>
                threadManagement.readShellSnapshot({ location: "active", threadIds }),
              latestSequence: applicationEvents.latestApplicationSequence,
            }).pipe(
              Effect.map((page) => ({
                ...page,
                ...(input.compactShell === true ? { compactShell: true as const } : {}),
                ...(input.compactIds === true ? { idTable: true as const } : {}),
              })),
              Effect.mapError(
                (cause) =>
                  new OrchestrationV2GetShellSnapshotError({
                    message: "Failed to load older settled threads",
                    cause,
                  }),
              ),
            ),
          [ORCHESTRATION_V2_WS_METHODS.getWorktreeThreadIds]: (input) =>
            taskFolders.worktreeThreadIds(input.worktreePath).pipe(
              Effect.map((threadIds) => ({ threadIds })),
              Effect.mapError(
                (cause) =>
                  new OrchestrationV2GetShellSnapshotError({
                    message: "Failed to load the worktree's threads",
                    cause,
                  }),
              ),
            ),
          [ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion]: (input) =>
            providerSessionManager.subscribePromptSuggestion(input.threadId),
          [WS_METHODS.workflowsSubscribe]: (input) =>
            input.changes === true ? workflows.watch : Workflows.wholeLists(workflows.watch),
          [WS_METHODS.workflowsCounts]: (_input) => workflows.counts,
          [WS_METHODS.workflowsGet]: (input) =>
            workflows.get(input.runId).pipe(Effect.mapError(toWorkflowRequestError)),
          [WS_METHODS.workflowsAbout]: (input) =>
            workflows.about(input).pipe(Effect.mapError(toWorkflowRequestError)),
          [WS_METHODS.workflowsAnswer]: (input) =>
            serverAuth.listClientSessions(currentSessionId).pipe(
              Effect.map((sessions) =>
                EnvironmentAuth.clientSessionLabel(
                  sessions.find((session) => session.current)?.client,
                ),
              ),
              Effect.orElseSucceed(() => EnvironmentAuth.clientSessionLabel(undefined)),
              // The label names it to others; the session tells its own client the answer is its own.
              Effect.map((label) => ({ label, sessionId: currentSessionId })),
              Effect.flatMap((answeredBy) =>
                workflows.answer(
                  input.runId,
                  input.name,
                  {
                    choice: input.choice,
                    ...(input.reason === undefined ? {} : { reason: input.reason }),
                  },
                  answeredBy,
                ),
              ),
              Effect.mapError(toWorkflowRequestError),
            ),
          [WS_METHODS.workflowsResume]: (input) =>
            workflows.resume(input.runId).pipe(Effect.mapError(toWorkflowRequestError)),
          [WS_METHODS.workflowsCancel]: (input) =>
            workflows
              .cancel(input.runId, input.reason)
              .pipe(Effect.mapError(toWorkflowRequestError)),
          [WS_METHODS.workflowsGetDefinition]: (_input) => workflowDefinitions.read,
          [WS_METHODS.workflowsSaveDefinition]: (input) =>
            workflowDefinitions.save(input.name, input.source),
          [WS_METHODS.workflowsDeleteDefinition]: (input) => workflowDefinitions.remove(input.name),
          [WS_METHODS.scheduledTasksSubscribe]: (_input) =>
            scheduledTasks.subscribeList().pipe(Stream.map(withVisibleWebhookUrls)),
          [WS_METHODS.scheduledTasksUpsert]: (input) => scheduledTasks.upsert(input),
          [WS_METHODS.scheduledTasksSetEnabled]: (input) =>
            Effect.annotateCurrentSpan({ "scheduled_task.id": input.id }).pipe(
              Effect.andThen(scheduledTasks.setEnabled(input)),
            ),
          [WS_METHODS.homeWidgetsSubscribe]: (_input) => homeWidgets.subscribeList(),
          [WS_METHODS.homeWidgetsApplyEdits]: (input) =>
            Effect.annotateCurrentSpan({ "home_widget.id": input.id }).pipe(
              Effect.andThen(homeWidgets.applyEdits(input)),
            ),
          [WS_METHODS.homeWidgetsDelete]: (input) =>
            Effect.annotateCurrentSpan({ "home_widget.id": input.id }).pipe(
              Effect.andThen(homeWidgets.delete(input.id)),
            ),
          [WS_METHODS.scheduledTasksDelete]: (input) =>
            Effect.annotateCurrentSpan({ "scheduled_task.id": input.id }).pipe(
              Effect.andThen(scheduledTasks.delete(input)),
            ),
          [WS_METHODS.scheduledTasksRunNow]: (input) =>
            Effect.annotateCurrentSpan({ "scheduled_task.id": input.id }).pipe(
              Effect.andThen(scheduledTasks.runNow(input)),
            ),
          [WS_METHODS.scheduledTasksRotateWebhookToken]: (input) =>
            Effect.annotateCurrentSpan({ "scheduled_task.id": input.id }).pipe(
              Effect.andThen(scheduledTasks.rotateWebhookToken(input)),
            ),
          [WS_METHODS.guestShareCreate]: (input) =>
            Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId }).pipe(
              Effect.andThen(guestShares.create(input)),
            ),
          [WS_METHODS.secretsAnswerRequest]: (input) =>
            Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId }).pipe(
              Effect.andThen(secretRequests.answer(input)),
            ),
          [WS_METHODS.secretsStorePasted]: (input) =>
            Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId }).pipe(
              Effect.andThen(random.uuidV4().pipe(Effect.orDie)),
              Effect.flatMap((requestKey) =>
                secretRequests.savePasted({
                  threadId: input.threadId,
                  requestNamespace: "composer",
                  requestKey,
                  value: input.value,
                }),
              ),
              Effect.map((file) => ({ file })),
            ),
          [WS_METHODS.agentFeedbackAnswerRequest]: (input) => feedbackStore.answer(input),
          [WS_METHODS.scheduledTasksListWebhookDeliveries]: (input) =>
            Effect.annotateCurrentSpan({ "scheduled_task.id": input.id }).pipe(
              Effect.andThen(scheduledTasks.listWebhookDeliveries(input)),
            ),
          [WS_METHODS.scheduledTasksGetWebhookDelivery]: (input) =>
            Effect.annotateCurrentSpan({ "scheduled_task.id": input.id }).pipe(
              Effect.andThen(scheduledTasks.getWebhookDelivery(input)),
            ),
          [WS_METHODS.serverSearchAcpRegistry]: (input) =>
            acpRegistryCatalog
              .search(input)
              .pipe(Effect.mapError(AcpRegistrySupport.toAcpRegistryOperationError)),
          [WS_METHODS.serverPrepareAcpRegistryAgent]: (input) =>
            Effect.annotateCurrentSpan({ "acp_registry.agent_id": input.agentId }).pipe(
              Effect.andThen(
                Effect.suspend(() => {
                  const blocked = ManagedProviders.disallowedDriverReason(
                    serverSettings.managedPolicy,
                    ProviderDriverKind.make("acpRegistry"),
                  );
                  return blocked === undefined
                    ? acpRegistryCatalog
                        .prepare(input)
                        .pipe(Effect.mapError(AcpRegistrySupport.toAcpRegistryOperationError))
                    : Effect.fail(
                        new AcpRegistryOperationError({
                          reason: "install_failed",
                          message: blocked,
                        }),
                      );
                }),
              ),
            ),
          [WS_METHODS.serverUninstallAcpRegistryManagedBinary]: (input) =>
            Effect.annotateCurrentSpan({ "acp_registry.agent_id": input.agentId }).pipe(
              Effect.andThen(
                acpRegistryCatalog
                  .uninstallManagedBinary(input)
                  .pipe(Effect.mapError(AcpRegistrySupport.toAcpRegistryOperationError)),
              ),
            ),
          [WS_METHODS.serverAcceptAcpRegistryUrlAuth]: (input) =>
            Effect.annotateCurrentSpan({ "provider.instance_id": input.instanceId }).pipe(
              Effect.andThen(
                acpRegistryRuntimeCoordinator
                  .acceptUrlAuthentication(input)
                  .pipe(Effect.map((accepted) => ({ accepted }))),
              ),
            ),
          [WS_METHODS.serverListAcpRegistrySessions]: (input) =>
            Effect.annotateCurrentSpan({
              "provider.instance_id": input.instanceId,
              "project.id": input.projectId,
            }).pipe(Effect.andThen(acpRegistrySessions.listSessions(input))),
          [WS_METHODS.serverImportAcpRegistrySession]: (input) =>
            Effect.annotateCurrentSpan({
              "provider.instance_id": input.instanceId,
              "project.id": input.projectId,
            }).pipe(Effect.andThen(acpRegistrySessions.importSession(input))),
          [WS_METHODS.serverDeleteAcpRegistrySession]: (input) =>
            Effect.annotateCurrentSpan({
              "provider.instance_id": input.instanceId,
              "project.id": input.projectId,
            }).pipe(Effect.andThen(acpRegistrySessions.deleteSession(input))),
          [WS_METHODS.serverListAcpRegistryProviders]: (input) =>
            Effect.annotateCurrentSpan({
              "provider.instance_id": input.instanceId,
              "project.id": input.projectId,
            }).pipe(Effect.andThen(listAcpRegistryProviders(input))),
          [WS_METHODS.serverSetAcpRegistryProvider]: (input) =>
            Effect.annotateCurrentSpan({
              "provider.instance_id": input.instanceId,
              "project.id": input.projectId,
            }).pipe(Effect.andThen(setAcpRegistryProvider(input))),
          [WS_METHODS.serverDisableAcpRegistryProvider]: (input) =>
            Effect.annotateCurrentSpan({
              "provider.instance_id": input.instanceId,
              "project.id": input.projectId,
            }).pipe(Effect.andThen(disableAcpRegistryProvider(input))),
          [WS_METHODS.serverLogoutAcpRegistry]: (input) =>
            Effect.annotateCurrentSpan({ "provider.instance_id": input.instanceId }).pipe(
              Effect.andThen(
                Effect.gen(function* () {
                  const { instance, manager } = yield* acpRegistrySessions.sessionManager(
                    input.instanceId,
                  );
                  const snapshot = yield* instance.snapshot.getSnapshot;
                  if (snapshot.auth.canLogout !== true) {
                    return yield* new AcpRegistryOperationError({
                      reason: "logout_unsupported",
                      message: "The ACP agent does not advertise logout.",
                    });
                  }
                  if (instance.auth) {
                    yield* providerAuth.logout(input).pipe(
                      Effect.mapError(
                        (cause) =>
                          new AcpRegistryOperationError({
                            reason: "logout_failed",
                            message: "Could not sign out of the ACP agent.",
                            cause,
                          }),
                      ),
                    );
                  } else {
                    yield* providerSessionManager.closeInstance(input.instanceId).pipe(
                      Effect.mapError(
                        (cause) =>
                          new AcpRegistryOperationError({
                            reason: "logout_failed",
                            message: "Could not stop live sessions before ACP logout.",
                            cause,
                          }),
                      ),
                    );
                    yield* manager.logout(config.cwd);
                  }
                  yield* providerRegistry.refreshInstance(input.instanceId);
                  return { loggedOut: true } as const;
                }),
              ),
            ),
          [WS_METHODS.serverGetProviderRuntimeModeLimits]: Effect.fnUntraced(function* (input) {
            return {
              limits: yield* providerRegistry.runtimeModeLimits({
                instanceId: input.instanceId,
                scanCwd: yield* projectService.workspaceScanDirectory(input.cwd),
              }),
            };
          }),
          [WS_METHODS.mcpAppsCallTool]: (input) => mcpAppRequests.callTool(input),
          [WS_METHODS.mcpAppsToolInfo]: (input) => mcpAppRequests.toolInfo(input),
          [WS_METHODS.mcpAppsUpdateModelContext]: (input) =>
            mcpAppRequests.updateModelContext(input),
          [WS_METHODS.mcpAppsReadResource]: (input) => mcpAppRequests.readResource(input),
          [WS_METHODS.providerMcpSignInStart]: (input) => mcpSignIn.start(input),
          [WS_METHODS.providerMcpSignInComplete]: (input) => mcpSignIn.complete(input),
          [WS_METHODS.mcpGatewayServers]: (input) => mcpSignIn.gatewayServers(input),
          [WS_METHODS.mcpServerIcons]: () => mcpSignIn.serverIcons,
          [WS_METHODS.mcpGatewaySignInStart]: (input) => mcpSignIn.gatewaySignInStart(input),
          [WS_METHODS.mcpGatewaySignInComplete]: (input) => mcpSignIn.gatewaySignInComplete(input),
          [WS_METHODS.mcpGatewaySignOut]: (input) => mcpSignIn.gatewaySignOut(input),
          [WS_METHODS.providerUploadFeedback]:
            /* Request instrumentation already owns the span; keep this helper in that context. */
            Effect.fnUntraced(
              function* (input) {
                const projection = yield* threadManagement.getThreadRecords(input.threadId, [
                  "providerThreads",
                ]);
                const providerThread =
                  projection.providerThreads.find(
                    (candidate) => candidate.id === projection.thread.activeProviderThreadId,
                  ) ?? projection.providerThreads.at(-1);
                const providerSessionId = providerThread?.providerSessionId ?? null;
                if (providerThread === undefined || providerSessionId === null) {
                  return yield* new ProviderUploadFeedbackError({
                    threadId: input.threadId,
                    cause: "No provider session has run in this thread yet.",
                  });
                }
                const runtime = Option.getOrNull(yield* providerSessionsV2.get(providerSessionId));
                if (runtime === null) {
                  return yield* new ProviderUploadFeedbackError({
                    threadId: input.threadId,
                    cause: "The provider session is no longer running. Send a message first.",
                  });
                }
                if (runtime.uploadFeedback === undefined) {
                  return yield* new ProviderUploadFeedbackError({
                    threadId: input.threadId,
                    cause: `Provider '${runtime.driver}' does not support feedback uploads.`,
                  });
                }
                return yield* runtime.uploadFeedback({
                  providerThread,
                  ...(input.reason === undefined ? {} : { reason: input.reason }),
                });
              },
              (effect, input) =>
                effect.pipe(
                  Effect.mapError((cause) =>
                    isProviderUploadFeedbackError(cause)
                      ? cause
                      : new ProviderUploadFeedbackError({
                          threadId: input.threadId,
                          cause,
                        }),
                  ),
                ),
            ),
          [WS_METHODS.serverUpdateProvider]: (input) =>
            providerMaintenanceRunner.updateProvider(input),
          [WS_METHODS.providerConsumeResetCredit]:
            /* Request instrumentation already owns the span; keep this helper in that context. */
            Effect.fnUntraced(function* (input) {
              if ("sourceId" in input) return yield* usageLimitSources.consumeResetCredit(input);
              const instance = yield* providerInstances.getInstance(input.instanceId);
              if (instance === undefined || !instance.enabled) {
                return yield* new ProviderSetupError({
                  instanceId: input.instanceId,
                  operation: "consume-reset-credit",
                  detail: instance ? "This provider is disabled." : "Provider instance not found.",
                });
              }
              if (instance.consumeResetCredit === undefined) {
                return yield* new ProviderSetupError({
                  instanceId: input.instanceId,
                  operation: "consume-reset-credit",
                  detail: "This provider does not bank reset credits.",
                });
              }
              const outcome = yield* instance.consumeResetCredit(input.creditId).pipe(
                Effect.mapError(
                  (error) =>
                    new ProviderSetupError({
                      instanceId: input.instanceId,
                      operation: "consume-reset-credit",
                      detail: error.detail,
                      cause: error,
                    }),
                ),
              );
              return { outcome };
            }),
          [WS_METHODS.providerAuthRespond]: (input) =>
            Effect.annotateCurrentSpan({ instanceId: input.instanceId }).pipe(
              Effect.andThen(providerAuth.respond(input, currentSessionId)),
            ),
          [WS_METHODS.providerAuthComplete]: (input) =>
            providerAuth.complete(input, currentSessionId),
          [WS_METHODS.chatGptReconnectProfile]: (input) => providerAuth.reconnectProfile(input),
          [WS_METHODS.chatGptImportProfile]: (input) => providerAuth.importProfile(input),
          [WS_METHODS.chatGptHandoffSubscribe]: (input) =>
            subscribeChatGptHandoff(input, currentSessionId),
          [WS_METHODS.providerAuthCancel]: (input) => providerAuth.cancel(input, currentSessionId),
          [WS_METHODS.providerAuthRemoveMethod]: (input) => providerAuth.removeMethod(input),
          [WS_METHODS.providerAuthLogout]: (input) => providerAuth.logout(input),
          [WS_METHODS.providerInstallStart]: (input) => providerInstallation.start(input),
          [WS_METHODS.providerInstallCancel]: (input) => providerInstallation.cancel(input),
          [WS_METHODS.providerInstallSubscribe]: (input) => providerInstallation.subscribe(input),
          [WS_METHODS.providerInstallRemove]: (input) => providerInstallation.remove(input),
          [WS_METHODS.serverUpdateServer]: (input) => serverSelfUpdate.update(input),
          [WS_METHODS.serverGetNpmRelease]: (input) => npmRelease.get(input),
          [WS_METHODS.serverUpdateServerWithProgress]: (input) =>
            ServerSelfUpdate.updateProgressStream(serverSelfUpdate, input),
          [WS_METHODS.serverCommitDesktopUpdate]: (input) =>
            serverSelfUpdate.commitDesktopUpdate(input.requestId),
          [WS_METHODS.serverRunStorageCleanup]: () => storageCleanup.runNow,
          [WS_METHODS.serverGetStorageCleanupReport]: () => storageCleanup.reports,
          [WS_METHODS.serverGetDatabaseStorage]: () => databaseStorage.status,
          [WS_METHODS.serverReclaimDatabaseSpace]: () => databaseStorage.requestReclaim,
          [WS_METHODS.peerLinksList]: (_input) =>
            peerLinks.list.pipe(Effect.map((links) => ({ links }))),
          [WS_METHODS.peerLinksNames]: (_input) =>
            peerLinks.names.pipe(Effect.map((links) => ({ links }))),
          [WS_METHODS.peerLinksLink]: (input) => peerLinks.link(input),
          [WS_METHODS.peerLinksUnlink]: ({ environmentId }) => peerLinks.unlink(environmentId),
          [WS_METHODS.peerLinksSubscribeThread]: (input) => peerThreadRelay.subscribe(input),
          [WS_METHODS.peerLinksThreadHistoryPage]: (input) =>
            Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId }).pipe(
              Effect.andThen(peerThreadRelay.historyPage(input)),
            ),
          [WS_METHODS.peerLinksThreadItem]: (input) =>
            Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId }).pipe(
              Effect.andThen(peerThreadRelay.item(input)),
            ),
          [WS_METHODS.peerLinksPairClient]: (input) =>
            peerClientPairing.request(input, currentSession),
          [WS_METHODS.peerLinksPairLink]: (input) =>
            peerClientPairing.requestForLink(input, currentSession),
          [WS_METHODS.peerLinksAnswerRequest]: (input) =>
            Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId }).pipe(
              Effect.andThen(peerLinkRequests.answer(input)),
            ),
          [WS_METHODS.toolsAgentMcpServers]: () => agentMcpServers.list,
          [WS_METHODS.toolsList]: Effect.fnUntraced(function* (input) {
            const thread =
              input.threadId === undefined
                ? undefined
                : (yield* threadManagement.getThreadRecords(input.threadId, []).pipe(
                    Effect.mapError(
                      (cause) =>
                        new AgentToolsListError({
                          message: `Couldn't read thread ${input.threadId}.`,
                          cause,
                        }),
                    ),
                  )).thread;
            const projectId = thread?.projectId ?? input.projectId ?? null;
            // Some providers (Claude) scan skills per folder: the thread's worktree or project root.
            const cwd =
              thread?.worktreePath ??
              (projectId === null
                ? undefined
                : Option.getOrUndefined(
                    Option.map(
                      yield* projectService
                        .getById(projectId)
                        .pipe(Effect.orElseSucceed(() => Option.none())),
                      (project) => project.workspaceRoot,
                    ),
                  ));
            if (cwd !== undefined) {
              const scanCwd = yield* projectService.workspaceScanDirectory(cwd);
              yield* Effect.forEach(
                (yield* providerRegistry.getProviders).filter((provider) => provider.enabled),
                (provider) =>
                  providerRegistry.refreshWorkspaceSnapshot({
                    instanceId: provider.instanceId,
                    cwd,
                    scanCwd,
                  }),
                { concurrency: "unbounded", discard: true },
              );
            }
            return listAgentTools({
              settings: yield* serverSettings.getSettings,
              projectId,
              overrides: thread?.toolOverrides,
              providers: yield* providerRegistry.getProviders,
              cwd,
            });
          }),
          [WS_METHODS.threadHandoffOptions]: ({ threadId }) =>
            Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": threadId }).pipe(
              Effect.andThen(threadHandoff.options(threadId)),
            ),
          [WS_METHODS.threadHandoffStart]: (input) =>
            Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId }).pipe(
              Effect.andThen(threadHandoff.start(input)),
            ),
          [WS_METHODS.threadHandoffAdopt]: ({ threadId }) =>
            Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": threadId }).pipe(
              Effect.andThen(threadHandoff.adopt(threadId)),
              Effect.as({}),
            ),
          [WS_METHODS.threadHandoffCancel]: (input) =>
            Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId }).pipe(
              Effect.andThen(threadHandoff.cancel(input)),
              Effect.as({}),
            ),
          [WS_METHODS.serverDiscoverSourceControl]: (_input) => sourceControlDiscovery.discover,
          [WS_METHODS.serverCheckSecretSource]: (input) => secretCheck.check(input.source),
          [WS_METHODS.serverGetTraceDiagnostics]: (_input) =>
            TraceDiagnostics.readTraceDiagnostics({
              traceFilePath: config.serverTracePath,
              maxFiles: config.traceMaxFiles,
            }),
          [WS_METHODS.serverGetProcessDiagnostics]: (_input) => processDiagnostics.read,
          [WS_METHODS.serverGetHostResources]: (_input) => hostResources.read,
          [WS_METHODS.serverGetProcessResourceHistory]: (input) =>
            processResourceMonitor.readHistory(input),
          [WS_METHODS.serverGetUsageSummary]: (input) => usage.readSummary(input),
          [WS_METHODS.serverRefreshUsageRates]: (_input) => usage.refreshRates,
          [WS_METHODS.serverCheckOtlpEndpoint]: (input) => otlpEndpointCheck.check(input),
          [WS_METHODS.serverListTextGeneratorModels]: (input) => textGenerators.listModels(input),
          [WS_METHODS.serverPrepareTriage]: (input) => triage.prepare(input),
          [WS_METHODS.serverSignalProcess]: (input) => processDiagnostics.signal(input),
          [WS_METHODS.cloudGetRelayClientStatus]: (_input) => relayClient.resolve,
          [WS_METHODS.cloudInstallRelayClient]: (_input) =>
            Stream.callback<RelayClientInstallProgressEvent, RelayClientInstallFailedError>(
              (queue) =>
                relayClient
                  .installWithProgress((event) => Queue.offer(queue, event).pipe(Effect.asVoid))
                  .pipe(
                    Effect.flatMap((status) =>
                      Queue.offer(queue, {
                        type: "complete",
                        status,
                      }),
                    ),
                    Effect.catchTags({
                      RelayClientInstallError: (error) =>
                        Queue.fail(
                          queue,
                          new RelayClientInstallFailedError({
                            reason: error.reason,
                            message: error.message,
                          }),
                        ),
                    }),
                    Effect.andThen(Queue.end(queue)),
                    Effect.forkScoped,
                  ),
            ),
          [WS_METHODS.pullRequestsList]: (input) => pullRequests.list(input),
          [WS_METHODS.pullRequestsListStats]: (input) => pullRequests.listStats(input),
          [WS_METHODS.pullRequestsFilterOptions]: (input) => pullRequests.filterOptions(input),
          [WS_METHODS.pullRequestsRoutingIdentity]: (input) => pullRequests.routingIdentity(input),
          [WS_METHODS.pullRequestsRouting]: (input) => pullRequests.routing(input),
          [WS_METHODS.pullRequestsSummary]: (input) =>
            withPullRequestViewer(input, pullRequests.summary(input)),
          [WS_METHODS.pullRequestsStack]: (input) =>
            withPullRequestViewer(input, pullRequests.stack(input)),
          [WS_METHODS.pullRequestsLinkedThreads]: (input) =>
            resolvePullRequestSyncKey(input).pipe(
              Effect.flatMap((key) =>
                key === null
                  ? Effect.succeed({ threads: [] })
                  : listLinkedPullRequestThreads(key).pipe(
                      Effect.provideService(SqlClient.SqlClient, sql),
                    ),
              ),
            ),
          [WS_METHODS.pullRequestsDetail]: (input) =>
            withPullRequestViewer(input, openedPullRequestRead(pullRequests.detail(input))),
          [WS_METHODS.pullRequestsPreview]: (input) =>
            withPullRequestViewer(input, pullRequests.preview(input)),
          [WS_METHODS.pullRequestsChecks]: (input) =>
            withPullRequestViewer(input, pullRequests.checks(input)),
          [WS_METHODS.pullRequestsActivity]: (input) =>
            withPullRequestViewer(input, openedPullRequestRead(pullRequests.activity(input))),
          [WS_METHODS.pullRequestsArtifacts]: (input) =>
            withPullRequestViewer(input, pullRequests.artifacts(input)).pipe(
              Effect.map(({ items, hasNextPage }) => {
                const requested = input.html;
                if (requested) {
                  const report = items.find(
                    (item) =>
                      item.number === requested.number && item.updatedAt === requested.updatedAt,
                  );
                  return { items: [], hasNextPage, html: report?.html };
                }
                return {
                  items: items.map(
                    ({ number, name, author, commitSha, markdown, html, updatedAt }) => ({
                      number,
                      name,
                      author,
                      commitSha,
                      markdown,
                      htmlUpdatedAt: html === undefined ? undefined : updatedAt,
                    }),
                  ),
                  hasNextPage,
                };
              }),
            ),
          [WS_METHODS.pullRequestsReviewGuide]: (input) =>
            withPullRequestViewer(input, reviewGuides.get(input)),
          [WS_METHODS.pullRequestsGenerateReviewGuide]: (input) =>
            withPullRequestViewer(input, reviewGuides.generate(input)),
          [WS_METHODS.pullRequestsThreadComments]: (input) =>
            withPullRequestViewer(input, pullRequests.threadComments(input)),
          [WS_METHODS.pullRequestsDiffFileContents]: (input) =>
            withPullRequestViewer(input, pullRequests.diffFileContents(input)),
          [WS_METHODS.pullRequestsFilesViewed]: (input) =>
            withPullRequestViewer(input, pullRequests.filesViewed(input)),
          [WS_METHODS.pullRequestsChangeBreakdown]: (input) =>
            withPullRequestViewer(input, pullRequests.changeBreakdown(input)),
          [WS_METHODS.pullRequestsSetFilesViewed]: (input) =>
            withPullRequestViewer(input, pullRequests.setFilesViewed(input)),
          [WS_METHODS.pullRequestsRunAction]: (input) =>
            withPullRequestViewer(input, pullRequests.runAction(input)).pipe(
              Effect.tap(() =>
                resolvePullRequestSyncKey(input).pipe(
                  Effect.flatMap((key) =>
                    key === null ? Effect.void : pullRequestSync.requestSync(key),
                  ),
                ),
              ),
            ),
          [WS_METHODS.pullRequestsUpdate]: (input) =>
            withPullRequestViewer(input, pullRequests.update(input)),
          [WS_METHODS.pullRequestsComment]: (input) =>
            withPullRequestViewer(input, pullRequests.comment(input)),
          [WS_METHODS.pullRequestsUpdateComment]: (input) =>
            withPullRequestViewer(input, pullRequests.updateComment(input)),
          [WS_METHODS.pullRequestsSubmitReview]: (input) =>
            withPullRequestViewer(input, pullRequests.submitReview(input)),
          [WS_METHODS.pullRequestsReplyToThread]: (input) =>
            withPullRequestViewer(input, pullRequests.replyToThread(input)),
          [WS_METHODS.pullRequestsSetThreadResolution]: (input) =>
            withPullRequestViewer(input, pullRequests.setThreadResolution(input)),
          [WS_METHODS.pullRequestsSetReaction]: (input) =>
            withPullRequestViewer(input, pullRequests.setReaction(input)),
          [WS_METHODS.pullRequestsReportState]: (input) => pullRequests.reportState(input),
          [WS_METHODS.pullRequestsInvalidate]: (input) =>
            pullRequests
              .invalidate(input, { notifyReaders: true })
              .pipe(
                Effect.andThen(
                  input.reference === undefined || input.filesViewedOnly === true
                    ? Effect.void
                    : resolvePullRequestSyncKey(input.reference).pipe(
                        Effect.flatMap((key) =>
                          key === null ? Effect.void : pullRequestSync.requestSync(key),
                        ),
                      ),
                ),
              ),
          [WS_METHODS.pullRequestsSubscribeRefreshes]: (input) =>
            input.scoped === true
              ? pullRequests.subscribeRefreshEvents
              : pullRequests.subscribeRefreshes,
          [WS_METHODS.pullRequestsSubscribeLinkedThreadRefreshes]: () =>
            pullRequests.subscribeLinkedThreadRefreshes,
          [WS_METHODS.pullRequestsReviewerCandidates]: (input) =>
            withPullRequestViewer(input, pullRequests.reviewerCandidates(input)),
          [WS_METHODS.pullRequestsRequestReviewers]: (input) =>
            withPullRequestViewer(input, pullRequests.requestReviewers(input)),
          [WS_METHODS.pullRequestsLabelCandidates]: (input) =>
            withPullRequestViewer(input, pullRequests.labelCandidates(input)),
          [WS_METHODS.pullRequestsSetLabels]: (input) =>
            withPullRequestViewer(input, pullRequests.setLabels(input)),
          [WS_METHODS.sourceControlLookupRepository]: (input) =>
            sourceControlRepositories.lookupRepository(input),
          [WS_METHODS.sourceControlCloneRepository]: (input) =>
            sourceControlRepositories.cloneRepository(input),
          [WS_METHODS.sourceControlPublishHost]: (input) =>
            sourceControlRepositories.publishHost(input),
          [WS_METHODS.sourceControlSignInStart]: (input) => sourceControlSignIn.start(input),
          [WS_METHODS.sourceControlSignInWait]: (input) => sourceControlSignIn.wait(input),
          [WS_METHODS.sourceControlSignInCancel]: (input) => sourceControlSignIn.cancel(input),
          [WS_METHODS.sourceControlAppAccess]: (input) => sourceControlSignIn.access(input),
          [WS_METHODS.sourceControlStarred]: (input) => sourceControlSignIn.starred(input),
          [WS_METHODS.sourceControlStar]: (input) => sourceControlSignIn.star(input),
          [WS_METHODS.projectCloneStart]: (input) =>
            projectCloneTracker.start(input, {
              createProject: (project) =>
                projectService
                  .create({
                    commandId: CommandId.make(`project-clone-create:${project.projectId}`),
                    projectId: project.projectId,
                    title: project.title,
                    workspaceRoot: project.workspaceRoot,
                    createWorkspaceRootIfMissing: true,
                  })
                  .pipe(
                    Effect.asVoid,
                    Effect.mapError((cause) =>
                      cause._tag === "ProjectConflictError"
                        ? cause
                        : new OrchestrationDispatchCommandError({
                            message: "Failed to create clone project.",
                            cause,
                          }),
                    ),
                  ),
              onCloned: (clone) =>
                projectService.finishClone(clone).pipe(
                  Effect.flatMap((project) => refreshStatusForCwd(project.workspaceRoot)),
                  Effect.ignoreCause({ log: true }),
                ),
            }),
          [WS_METHODS.projectsCreateNew]: (input) =>
            managedFolders
              .createNamedProject(input)
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestrationDispatchCommandError({ message: cause.message, cause }),
                ),
              ),
          [WS_METHODS.threadsMoveWorkspace]: (input) =>
            threadWorkspace
              .moveWorkspace(input)
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestrationDispatchCommandError({ message: cause.message, cause }),
                ),
              ),
          [WS_METHODS.projectsCreateFromThread]: (input) =>
            threadWorkspace
              .promote(input)
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestrationDispatchCommandError({ message: cause.message, cause }),
                ),
              ),
          [WS_METHODS.projectCloneCancel]: (input) =>
            projectCloneTracker
              .cancel(input.projectId)
              .pipe(Effect.map((applied) => ({ applied }))),
          [WS_METHODS.projectCloneRetry]: (input) =>
            projectCloneTracker.retry(input.projectId).pipe(Effect.map((applied) => ({ applied }))),
          [WS_METHODS.subscribeProjectClones]: () => projectCloneTracker.stream,
          [WS_METHODS.sourceControlPublishRepository]: (input) =>
            sourceControlRepositories.publishRepository(input).pipe(
              // A failed push still leaves the new remote added.
              Effect.ensuring(
                repositoryIdentityResolver
                  .resolve(input.cwd, { refresh: true })
                  .pipe(Effect.ignore, Effect.andThen(refreshStatusForCwd(input.cwd))),
              ),
            ),
          [WS_METHODS.projectsSearchEntries]: (input) =>
            workspaceEntries.search(input).pipe(
              Effect.mapError(
                (cause) =>
                  new ProjectSearchEntriesError({
                    cwd: input.cwd,
                    queryLength: input.query.length,
                    limit: input.limit,
                    ...projectEntriesFailureContext(cause),
                    cause,
                  }),
              ),
            ),
          [WS_METHODS.projectsSearchContents]: (input) =>
            workspaceEntries.searchContents(input).pipe(
              Effect.mapError(
                (cause) =>
                  new ProjectSearchContentsError({
                    cwd: input.cwd,
                    queryLength: input.query.length,
                    limit: input.limit,
                    ...projectEntriesFailureContext(cause),
                    cause,
                  }),
              ),
            ),
          [WS_METHODS.projectsListIgnoredFiles]: (input) =>
            workspaceEntries.listIgnoredFiles(input).pipe(
              Effect.mapError(
                (cause) =>
                  new ProjectListEntriesError({
                    ...input,
                    ...projectEntriesFailureContext(cause),
                    cause,
                  }),
              ),
            ),
          [WS_METHODS.projectsReadFile]: (input) =>
            workspaceFileSystem.readFile(input).pipe(
              Effect.mapError(
                (cause) =>
                  new ProjectReadFileError({
                    ...input,
                    ...projectFileFailureContext(cause),
                    cause,
                  }),
              ),
            ),
          [WS_METHODS.projectsWriteFile]: (input) =>
            workspaceFileSystem.writeFile(input).pipe(
              Effect.mapError(
                (cause) =>
                  new ProjectWriteFileError({
                    cwd: input.cwd,
                    relativePath: input.relativePath,
                    ...projectFileFailureContext(cause),
                    cause,
                  }),
              ),
            ),
          [WS_METHODS.shellOpenInEditor]: (input) => externalLauncher.launchEditor(input),
          [WS_METHODS.filesystemGetMetadata]: (input) => workspaceFileSystem.getMetadata(input),
          [WS_METHODS.filesystemBrowse]: (input) =>
            workspaceEntries.browse(input).pipe(
              Effect.mapError(
                (cause) =>
                  new FilesystemBrowseError({
                    ...input,
                    ...filesystemBrowseFailureContext(cause),
                    cause,
                  }),
              ),
            ),
          [WS_METHODS.workspaceListFolders]: (input) => workspaceFolders.list(input),
          [WS_METHODS.workspaceScanFolders]: (input) => workspaceFolders.scan(input),
          [WS_METHODS.workspaceTaskFolder]: (input) =>
            taskFolders.find(input.worktreePath).pipe(Effect.map((taskFolder) => ({ taskFolder }))),
          [WS_METHODS.workspaceAddTaskFolderRepository]: (input) =>
            taskFolders.addRepository(input),
          [WS_METHODS.workspaceLayoutCommands]: (input) =>
            taskFolders.layoutCommands(input.projectId),
          // The one place an approval is recorded: a person's client session, behind the scope.
          [WS_METHODS.workspaceApproveLayoutCommands]: (input) =>
            Effect.forEach(
              input.approvals,
              (approval) =>
                layoutCommandApprovalWrites.set({ projectId: input.projectId, ...approval }),
              { discard: true },
            ).pipe(Effect.andThen(taskFolders.layoutCommands(input.projectId))),
          [WS_METHODS.attachmentsCreateUploadUrl]: (input) => issueAttachmentUploadUrl(input),
          [WS_METHODS.attachmentsDelete]: (input) => deletePendingAttachment(input.attachmentId),
          [WS_METHODS.agentSessionsScan]: () => agentSessionScanner.scan,
          [WS_METHODS.agentSessionsImport]: (input) =>
            agentSessionImporter.importRecentAgentThreads(input),
          [WS_METHODS.assetsCreateUrl]:
            /* Request instrumentation already owns the span; keep this helper in that context. */
            Effect.fnUntraced(function* (input) {
              const path = yield* Path.Path;
              if (
                input.resource._tag === "attachment" ||
                input.resource._tag === "native-app-icon" ||
                input.resource._tag === "environment-theme-background" ||
                input.resource._tag === "tool-output-image" ||
                input.resource._tag === SOURCE_CONTROL_MEDIA_ASSET ||
                // A network path is served only from the thread's project, looked up below.
                (input.resource._tag === "media-file" &&
                  path.isAbsolute(input.resource.path) &&
                  !isNetworkPath(input.resource.path))
              ) {
                return yield* issueAssetUrl({ resource: input.resource });
              }
              if (input.resource._tag === "draft-workspace-file") {
                return yield* issueAssetUrl({
                  resource: input.resource,
                  workspaceRoot: input.resource.cwd,
                });
              }
              if (input.resource._tag === "project-favicon") {
                const project = yield* projectStore
                  .findActiveByWorkspaceRoot(input.resource.cwd)
                  .pipe(
                    Effect.mapError(
                      (cause) =>
                        new AssetWorkspaceContextResolutionError({
                          resource: input.resource,
                          cause,
                        }),
                    ),
                  );
                if (Option.isNone(project)) {
                  return yield* new AssetWorkspaceContextNotFoundError({
                    resource: input.resource,
                  });
                }
                // Clone projects precede their files; clients retry asset URLs after clone completion.
                const clone = yield* projectCloneTracker.get(project.value.projectId);
                return yield* issueAssetUrl({
                  resource: input.resource,
                  ...(project.value.faviconPath
                    ? { projectFaviconPath: project.value.faviconPath }
                    : {}),
                  ...(clone !== null && clone.destinationPath === project.value.workspaceRoot
                    ? { projectCheckout: clone.phase === "done" ? "cloned" : "pending" }
                    : {}),
                });
              }
              const thread = yield* threadManagement
                .getThreadRecords(input.resource.threadId, [])
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new AssetWorkspaceContextResolutionError({
                        resource: input.resource,
                        cause,
                      }),
                  ),
                );
              const project = yield* projectService.getById(thread.thread.projectId).pipe(
                Effect.mapError(
                  (cause) =>
                    new AssetWorkspaceContextResolutionError({
                      resource: input.resource,
                      cause,
                    }),
                ),
              );
              if (Option.isNone(project)) {
                return yield* new AssetWorkspaceContextNotFoundError({
                  resource: input.resource,
                });
              }
              return yield* issueAssetUrl({
                resource: input.resource,
                workspaceRoot: thread.thread.worktreePath ?? project.value.workspaceRoot,
              });
            }),
          [WS_METHODS.assetsPersistChatAttachments]: (input) =>
            persistChatAttachments(input).pipe(Effect.map((attachments) => ({ attachments }))),
          [WS_METHODS.subscribeVcsBranch]: (input) =>
            vcsStatusBroadcaster.streamBranchStatus(input),
          [WS_METHODS.vcsRefreshBranch]: (input) =>
            vcsStatusBroadcaster.refreshBranchStatus(input).pipe(Effect.asVoid),
          [WS_METHODS.subscribeWorktreeSetup]: (input) => worktreeSetupTracker.stream(input),
          [WS_METHODS.worktreeSetupCancel]: (input) =>
            worktreeSetupTracker
              .cancel(input.threadId)
              .pipe(Effect.map((cancelled) => ({ cancelled }))),
          [WS_METHODS.vcsRefreshStatus]: (input) =>
            vcsStatusBroadcaster
              .refreshStatus(input.cwd, { localOnly: input.localOnly ?? false })
              .pipe(
                Effect.map((result) =>
                  input.omitResult === true
                    ? {
                        omitted: true as const,
                        ...(result.refsDigest === undefined
                          ? {}
                          : { refsDigest: result.refsDigest }),
                      }
                    : result,
                ),
              ),
          [WS_METHODS.vcsPull]: (input) =>
            gitWorkflow.pullCurrentBranch(input.cwd).pipe(
              Effect.matchCauseEffect({
                onFailure: (cause) => Effect.failCause(cause),
                onSuccess: (result) =>
                  refreshStatusForCwd(input.cwd).pipe(
                    Effect.ignore({ log: true }),
                    Effect.as(result),
                  ),
              }),
            ),
          [WS_METHODS.gitRunStackedAction]: (input) =>
            Stream.unwrap(
              Effect.context<Effect.Services<ReturnType<typeof assertCheckoutIdle>>>().pipe(
                Effect.map((services) =>
                  runGitStackedActionStream(input, {
                    gitWorkflow,
                    refreshStatus: refreshStatusForCwd,
                    beforeCheckout: assertCheckoutIdle(
                      "GitWorkflowService.runStackedAction",
                      input.cwd,
                    ).pipe(Effect.provide(services)),
                    onSuccess: (result) =>
                      (input.threadId === undefined
                        ? Effect.void
                        : linkCreatedPullRequest({
                            threadId: input.threadId,
                            cwd: input.cwd,
                            result,
                            commandId: serverCommandId("pr-created-link"),
                          }).pipe(
                            Effect.provideService(Orchestrator.OrchestratorV2, orchestrationEngine),
                            Effect.provideService(ProjectService.ProjectService, projectService),
                            Effect.provideService(
                              RepositoryIdentityResolver.RepositoryIdentityResolver,
                              repositoryIdentityResolver,
                            ),
                          )
                      ).pipe(
                        Effect.andThen(
                          refreshPushedPullRequests(input, result).pipe(
                            Effect.provideService(Orchestrator.OrchestratorV2, orchestrationEngine),
                            Effect.provideService(ProjectStore.ProjectStoreV2, projectStore),
                            Effect.provideService(
                              PullRequestService.PullRequestService,
                              pullRequests,
                            ),
                          ),
                        ),
                      ),
                  }),
                ),
              ),
            ),
          [WS_METHODS.gitResolvePullRequest]: (input) => gitWorkflow.resolvePullRequest(input),
          [WS_METHODS.gitPreparePullRequestThread]: (input) =>
            (input.mode === "local"
              ? assertCheckoutIdle("GitWorkflowService.preparePullRequestThread", input.cwd)
              : Effect.void
            ).pipe(
              Effect.andThen(gitWorkflow.preparePullRequestThread(input)),
              Effect.tap(() => refreshStatusForCwd(input.cwd)),
            ),
          [WS_METHODS.vcsListRefs]: (input) => gitWorkflow.listRefs(input),
          [WS_METHODS.vcsCreateWorktree]: (input) =>
            // A project that tracks repositories gets a task folder, as its new worktree threads do.
            taskFolders.createForProjectFolder(input, { projectCommands }).pipe(
              Effect.mapError(
                (cause) =>
                  new GitCommandError({
                    operation: "TaskFolders.create",
                    command: "git worktree add",
                    cwd: input.cwd,
                    detail: cause.detail,
                  }),
              ),
              Effect.filterOrElse(
                (created) => created !== null,
                () => gitWorkflow.createWorktree(input),
              ),
              Effect.tap(() => refreshStatusForCwd(input.cwd)),
            ),
          [WS_METHODS.vcsRemoveWorktree]: (input) =>
            taskFolders
              .removeWorktree({
                cwd: input.cwd,
                path: input.path,
                force: input.force === true,
                projectCommands,
              })
              .pipe(
                Effect.mapError((cause) =>
                  cause._tag === "TaskFolderError"
                    ? new GitCommandError({
                        operation: "TaskFolders.remove",
                        command: "git worktree remove",
                        cwd: input.cwd,
                        detail: cause.detail,
                      })
                    : cause,
                ),
                // No project-root refresh here: the client awaits vcs.refreshStatus right after, and a
                // second refresh would queue behind this one and reread an unchanged repository.
                // Subscribers of the removed checkout learn it is no longer a repository.
                Effect.tap(() =>
                  vcsStatusBroadcaster
                    .refreshLocalStatus(input.path)
                    .pipe(Effect.ignoreCause({ log: true }), Effect.forkDetach, Effect.asVoid),
                ),
              ),
          [WS_METHODS.vcsCreateRef]: (input) =>
            (input.switchRef
              ? assertCheckoutIdle("GitWorkflowService.createRef", input.cwd)
              : Effect.void
            ).pipe(
              Effect.andThen(gitWorkflow.createRef(input)),
              Effect.tap(() =>
                input.switchRef
                  ? vcsStatusBroadcaster.refreshAfterCheckout(input.cwd)
                  : refreshStatusForCwd(input.cwd),
              ),
            ),
          [WS_METHODS.vcsSwitchRef]: (input) =>
            assertCheckoutIdle("GitWorkflowService.switchRef", input.cwd).pipe(
              Effect.andThen(gitWorkflow.switchRef(input)),
              Effect.tap(() => vcsStatusBroadcaster.refreshAfterCheckout(input.cwd)),
            ),
          [WS_METHODS.vcsInit]: (input) =>
            vcsProvisioning
              .initRepository(input)
              .pipe(Effect.tap(() => refreshStatusForCwd(input.cwd))),
          [WS_METHODS.reviewGetBranchCommits]: (input) => review.getBranchCommits(input),
          [WS_METHODS.reviewGetDiffFileContents]: (input) => review.getDiffFileContents(input),
          [WS_METHODS.previewOpen]: (input) => previewManager.open(input),
          [WS_METHODS.previewResize]: (input) => previewManager.resize(input),
          [WS_METHODS.previewAdjust]: (input) => previewManager.adjust(input),
          [WS_METHODS.previewClose]: (input) => previewManager.close(input),
          [WS_METHODS.previewList]: (input) => previewManager.list(input),
          [WS_METHODS.previewClearProfile]: (input) => serverBrowser.clearProfile(input.profileId),
          [WS_METHODS.previewReportProfiles]: (input) => reportProfiles(input),
          [WS_METHODS.previewReportStatus]: (input) => previewManager.reportStatus(input),
          [WS_METHODS.subscribePreviewEvents]: (_input) => previewManager.events,
          [WS_METHODS.subscribeHtmlPreviewTheme]: ({ threadId, theme }) =>
            threadViewers.watchPreviewTheme(threadId, theme),
          [WS_METHODS.deviceConfigure]: (input) => deviceService.configure(input),
          [WS_METHODS.deviceTestHost]: (input) => deviceService.testHost(input),
          [WS_METHODS.deviceEasAccount]: (input) => deviceService.easAccount(input),
          [WS_METHODS.deviceSimlockIdentity]: (input) => deviceService.simlockIdentity(input),
          [WS_METHODS.deviceList]: (input) =>
            input.inspectOnly && !input.updateTool
              ? deviceService.inspect
              : authorizeEffect(
                  requiredScopeForDeviceList(input),
                  input.updateTool
                    ? deviceService.updateTool(input.updateTool)
                    : input.retryHostId
                      ? deviceService.retryHost(input.retryHostId)
                      : deviceService.list,
                ),
          [WS_METHODS.deviceOpen]: (input) =>
            threadWorkspaceRoot(input.threadId).pipe(
              Effect.flatMap((workspaceRoot) => deviceService.open(input, { workspaceRoot })),
            ),
          [WS_METHODS.deviceClose]: (input) => deviceService.close(input),
          [WS_METHODS.deviceShutdown]: (input) => deviceService.shutdown(input),
          [WS_METHODS.deviceDetail]: (input) => deviceService.detail(input),
          [WS_METHODS.deviceAction]: (input) => deviceService.action(input),
          [WS_METHODS.subscribeDeviceState]: (_input) => DeviceService.stateStream(deviceService),
          [WS_METHODS.previewStopLocalServer]: (input) => portDiscovery.stopServer(input),
          [WS_METHODS.subscribeDiscoveredLocalServers]: (input) =>
            Stream.callback<DiscoveredLocalServerList>((queue) =>
              Effect.gen(function* () {
                const configuredUrls = input.configuredUrls ?? [];
                yield* portDiscovery.retain;
                const initial = yield* portDiscovery.scan(configuredUrls);
                const initialScannedAt = DateTime.formatIso(yield* DateTime.now);
                yield* Queue.offer(queue, {
                  servers: initial,
                  scannedAt: initialScannedAt,
                  configuredUrlProbing: true,
                });
                yield* portDiscovery.subscribe(
                  { configuredUrls, initialSnapshot: initial },
                  (servers) =>
                    Effect.gen(function* () {
                      const scannedAt = DateTime.formatIso(yield* DateTime.now);
                      yield* Queue.offer(queue, {
                        servers,
                        scannedAt,
                        configuredUrlProbing: true,
                      });
                    }),
                );
              }),
            ),
        });
        const splitHandlers: Pick<typeof handlers, SplitWsRpc["_tag"]> = handlers;
        const otherHandlers: Pick<typeof handlers, Exclude<RemainingWsRpc, SplitWsRpc>["_tag"]> =
          handlers;
        return Context.merge(
          yield* SplitWsRpcGroup.toHandlers(splitHandlers),
          yield* OtherWsRpcGroup.toHandlers(otherHandlers),
        );
      }),
    ),
  );

const makeWsLayer = () =>
  Layer.unwrap(
    Effect.gen(function* () {
      const serverBrowser = yield* ServerBrowser.ServerBrowser;
      const serverSelfUpdate = yield* ServerSelfUpdate.ServerSelfUpdate;
      const providerMaintenanceRunner = yield* ProviderMaintenanceRunner.ProviderMaintenanceRunner;
      const npmRelease = yield* NpmRelease.NpmRelease;
      const pullRequests = yield* PullRequestService.PullRequestService;
      const issues = yield* IssueService.IssueService;
      const threadIssues = yield* ThreadIssueService.ThreadIssueService;
      const issueTrackers = yield* IssueTrackerConnections.IssueTrackerConnections;
      const reviewGuides = yield* PullRequestReviewGuideService.PullRequestReviewGuideService;
      const peerLinks = yield* PeerLinks.PeerLinks;
      const peerLinkRequests = yield* PeerLinkRequests.PeerLinkRequests;
      const peerThreadRelay = yield* PeerThreadRelay.PeerThreadRelay;
      const peerClientPairing = yield* PeerClientPairing.PeerClientPairing;
      const threadHandoff = yield* ThreadHandoff.ThreadHandoff;
      const sql = yield* SqlClient.SqlClient;
      return makeWsRoute((connection) =>
        RpcServer.make(ServerWsRpcGroup, WS_RPC_SERVER_OPTIONS).pipe(
          Effect.provide(
            Layer.merge(
              connection.middleware,
              Layer.unwrap(
                Effect.map(serverBrowser.profileReporter, (reportProfiles) =>
                  layerWsRpc(
                    connection.session,
                    connection.clientAnalyticsProps,
                    serverBrowser,
                    reportProfiles,
                    connection.settingsClient,
                    connection.directFileAttachments,
                  ),
                ),
              ).pipe(
                // Handler-context reporters see only request defects, not server-wide defects.
                Layer.provide(DefectReporter.layer),
                Layer.provide(AcpRegistrySessions.layer),
                Layer.provide(Layer.succeed(SqlClient.SqlClient, sql)),
                // Installs outlive the connection that started them and lock across clients.
                Layer.provide(
                  Layer.succeed(
                    ProviderMaintenanceRunner.ProviderMaintenanceRunner,
                    providerMaintenanceRunner,
                  ),
                ),
                Layer.provide(Layer.succeed(NpmRelease.NpmRelease, npmRelease)),
                Layer.provide(Layer.succeed(ServerSelfUpdate.ServerSelfUpdate, serverSelfUpdate)),
                // Share server-lifetime PR caches so WS mutations invalidate every client's HTTP diffs.
                Layer.provide(Layer.succeed(PullRequestService.PullRequestService, pullRequests)),
                Layer.provide(Layer.succeed(IssueService.IssueService, issues)),
                Layer.provide(Layer.succeed(ThreadIssueService.ThreadIssueService, threadIssues)),
                Layer.provide(
                  Layer.succeed(IssueTrackerConnections.IssueTrackerConnections, issueTrackers),
                ),
                Layer.provide(OtlpEndpointCheck.layer),
                Layer.provide(
                  Layer.succeed(
                    PullRequestReviewGuideService.PullRequestReviewGuideService,
                    reviewGuides,
                  ),
                ),
                Layer.provide(Layer.succeed(PeerLinks.PeerLinks, peerLinks)),
                Layer.provide(Layer.succeed(PeerLinkRequests.PeerLinkRequests, peerLinkRequests)),
                Layer.provide(Layer.succeed(PeerThreadRelay.PeerThreadRelay, peerThreadRelay)),
                Layer.provide(
                  Layer.succeed(PeerClientPairing.PeerClientPairing, peerClientPairing),
                ),
                Layer.provide(Layer.succeed(ThreadHandoff.ThreadHandoff, threadHandoff)),
                Layer.provide(
                  SourceControlDiscovery.layer.pipe(
                    Layer.provide(
                      SourceControlProviderRegistry.layer.pipe(
                        Layer.provide(SourceControlBuiltInDrivers.layer),
                        Layer.provideMerge(GitVcsDriver.layer),
                        Layer.provide(
                          VcsDriverRegistry.layer.pipe(Layer.provide(VcsProjectConfig.layer)),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    }),
  ).pipe(Layer.provide(NpmRelease.layer));

export const layer = makeWsLayer();
