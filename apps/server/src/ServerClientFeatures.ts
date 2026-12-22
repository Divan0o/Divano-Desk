import { EnvironmentHttpApi } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as AuthHttp from "./auth/http.ts";
import * as McpOAuth from "./auth/McpOAuth.ts";
import * as McpOAuthHttp from "./auth/mcpOAuthHttp.ts";
import * as CloudHttp from "./cloud/http.ts";
import * as DeviceHubProxy from "./device/DeviceHubProxy.ts";
import * as GuestHttp from "./guest/http.ts";
import * as ServerHttp from "./http.ts";
import * as OrchestrationHttp from "./orchestration-v2/http.ts";
import * as PeerClientPairing from "./peer/PeerClientPairing.ts";
import * as PeerClientPairingHttp from "./peer/http.ts";
import * as LinkThreadHttp from "./peer/linkThreadHttp.ts";
import * as RemoteDelegation from "./peer/RemoteDelegation.ts";
import * as ThreadHandoff from "./peer/handoff/ThreadHandoff.ts";
import * as PreviewHttp from "./preview/http.ts";
import * as PreviewTunnel from "./preview/PreviewTunnel.ts";
import * as ServerBrowserStream from "./preview/ServerBrowserStream.ts";
import * as ThreadBrowser from "./preview/ThreadBrowser.ts";
import * as ProjectHttp from "./project/http.ts";
import * as PullRequestHttp from "./pullRequest/http.ts";
import * as RelayDeliveryProof from "./scheduledTasks/RelayDeliveryProof.ts";
import * as WebhookRoute from "./scheduledTasks/webhookRoute.ts";
import * as ProviderAutoUpdate from "./provider/ProviderAutoUpdate.ts";
import * as SecretResolver from "./secrets/SecretResolver.ts";
import * as CloudSpeech from "./speech/CloudSpeech.ts";
import * as LocalSpeechSynthesis from "./speech/LocalSpeechSynthesis.ts";
import * as MathSpeech from "./speech/MathSpeech.ts";
import * as OpenRouterSignIn from "./speech/OpenRouterSignIn.ts";
import * as SpeechAligner from "./speech/SpeechAligner.ts";
import * as SpeechModelStore from "./speech/SpeechModelStore.ts";
import * as SpeechService from "./speech/SpeechService.ts";
import * as SpeechCleanupTagger from "./speech/cleanup/CleanupTagger.ts";
import { speechHttpApiLayer } from "./speech/http.ts";
import { speechStreamRouteLayer } from "./speech/stream.ts";
import * as SpeechSynthesisStreams from "./speech/synthesisStreams.ts";
import * as Ws from "./ws.ts";

export const routes = Layer.mergeAll(
  HttpApiBuilder.layer(EnvironmentHttpApi).pipe(
    Layer.provide(AuthHttp.layer),
    Layer.provide(McpOAuthHttp.layer.pipe(Layer.provide(McpOAuth.layer))),
    Layer.provide(PeerClientPairingHttp.layer.pipe(Layer.provide(PeerClientPairing.layerIssuer))),
    Layer.provide(CloudHttp.layer),
    Layer.provide(OrchestrationHttp.layer),
    Layer.provide(PullRequestHttp.layer),
    Layer.provide(PreviewHttp.layer.pipe(Layer.provide(ThreadBrowser.layer))),
    Layer.provide(ProjectHttp.layer),
    Layer.provide(speechHttpApiLayer),
    Layer.provide(ServerHttp.layerServerEnvironmentHttpApi),
    Layer.provide(WebhookRoute.layer.pipe(Layer.provide(RelayDeliveryProof.layer))),
    Layer.provide(AuthHttp.layerAuthenticatedAuth),
    Layer.provide(ServerHttp.layerApiBodyLimit),
  ),
  ServerHttp.layerOtlpTracesProxyRoute,
  ServerHttp.layerDesktopReadinessProofRoute,
  ServerHttp.layerAssetRoute,
  ServerHttp.layerAttachmentUploadRoute,
  GuestHttp.layer,
  LinkThreadHttp.layer,
  DeviceHubProxy.layer,
  ServerBrowserStream.routeLayer,
  PreviewTunnel.routeLayer,
  ServerHttp.layerStaticAndDevRoute,
  Ws.layer,
  speechStreamRouteLayer,
  SpeechSynthesisStreams.speechSynthesisAudioRouteLayer,
);

// ServerSettingsService is satisfied by the memoized layerServerSettings provided in server.ts.
export const synthesis = SpeechSynthesisStreams.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      SpeechService.layer.pipe(Layer.provide(SpeechCleanupTagger.layer)),
      SpeechAligner.layer.pipe(Layer.provideMerge(LocalSpeechSynthesis.layer)),
      MathSpeech.layer,
    ).pipe(Layer.provide(SpeechModelStore.layer)),
  ),
);

export const speechLogin = OpenRouterSignIn.layer.pipe(
  Layer.provideMerge(CloudSpeech.layer.pipe(Layer.provide(SecretResolver.layer))),
);

export const auxiliary = Layer.mergeAll(
  // Follows delegated tasks running in linked environments, including after a restart.
  Layer.effectDiscard(
    RemoteDelegation.RemoteDelegation.pipe(Effect.flatMap((remote) => remote.start())),
  ),
  // Runs moves that waited for a turn to end, and settles any a restart cut short.
  Layer.effectDiscard(
    ThreadHandoff.ThreadHandoff.pipe(Effect.flatMap((handoff) => handoff.start_())),
  ),
  // Shares the WebSocket's ProviderMaintenanceRunner, so its updates queue behind manual ones.
  ProviderAutoUpdate.layer,
);
