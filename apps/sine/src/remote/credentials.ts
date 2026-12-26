import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { EnvironmentAuth } from "../../../server/src/auth/EnvironmentAuth.ts";
import { PairingGrantStore } from "../../../server/src/auth/PairingGrantStore.ts";
import { ServerSecretStore } from "../../../server/src/auth/ServerSecretStore.ts";
import { SINE_APPROVAL_REPLAY_PREFIX } from "../../../server/src/auth/replayMarkers.ts";
import { SINE_APPROVAL_SUBJECT } from "../../../server/src/persistence/AuthPairingLinks.ts";
import { ManagedPolicy } from "../../../server/src/policy/ManagedPolicy.ts";
import { allowsRemoteClients } from "../../../server/src/policy/managedLimits.ts";
import { pairLifetime, type Credentials } from "./sessions.ts";

export const credentials = Effect.gen(function* () {
  const auth = yield* EnvironmentAuth;
  const grants = yield* PairingGrantStore;
  const secrets = yield* ServerSecretStore;
  const run = Effect.runPromiseWith(yield* Effect.context<never>());
  return {
    allowed: allowsRemoteClients(yield* ManagedPolicy),
    async issue() {
      const grant = await run(
        auth.createPairingLink({
          subject: SINE_APPROVAL_SUBJECT,
          ttl: Duration.millis(pairLifetime),
          scopes: [],
          label: "Sine",
        }),
      );
      return {
        id: grant.id,
        code: grant.credential,
        expiresAt: DateTime.toEpochMillis(grant.expiresAt),
      };
    },
    async revoke(id) {
      await run(auth.revokePairingLink(id));
    },
    async consume(code) {
      const grant = await run(grants.consume(code, { allowedSubject: SINE_APPROVAL_SUBJECT }));
      return (
        grant.subject === SINE_APPROVAL_SUBJECT &&
        grant.method === "one-time-token" &&
        grant.scopes.length === 0
      );
    },
    async mark(key) {
      // Use the same create-exclusive and expiry mechanism as DPoP replay markers.
      return run(
        secrets.create(SINE_APPROVAL_REPLAY_PREFIX + key, Uint8Array.of(1)).pipe(Effect.isSuccess),
      );
    },
  } satisfies Credentials;
});
