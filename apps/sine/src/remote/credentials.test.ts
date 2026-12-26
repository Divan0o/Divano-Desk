import { it, expect } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as TestClock from "effect/testing/TestClock";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ServerConfig from "../../../server/src/config.ts";
import * as ServerEnvironment from "../../../server/src/environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../../../server/src/persistence/Sqlite.ts";
import * as ManagedPolicy from "../../../server/src/policy/ManagedPolicy.ts";
import * as EnvironmentAuth from "../../../server/src/auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../../../server/src/auth/ServerSecretStore.ts";
import { PAIRING_CODE_ALPHABET, PAIRING_CODE_LENGTH } from "@t3tools/contracts";
import { issuedCode } from "../../../../divano/macos/native/remotePolicy.mjs";
import { credentials } from "./credentials.ts";
import { RemoteSessions } from "./sessions.ts";

const layers = (policy = ManagedPolicy.layerTest()) =>
  EnvironmentAuth.layer.pipe(
    Layer.provideMerge(policy),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provide(ServerEnvironment.layerIdentity),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "sine-private-auth-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer)),
  );
it.effect("scopes one-use pairing grants and creates replay markers exclusively", () =>
  Effect.gen(function* () {
    const now = 1700000000000;
    yield* TestClock.setTime(now);
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const adapter = yield* credentials;
    expect(adapter.allowed).toBe(true);
    const issued = yield* Effect.promise(() => adapter.issue());
    expect(issued.expiresAt).toBe((yield* Clock.currentTimeMillis) + 120000);
    const visible = yield* auth.issuePairingCredential();
    for (const options of [undefined, { excludeSubjects: [] }]) {
      const listed = yield* auth.listPairingLinks(options);
      expect(listed.some((link) => link.id === visible.id)).toBe(true);
      expect(listed.some((link) => link.id === issued.id)).toBe(false);
      expect(JSON.stringify(listed)).not.toContain(issued.code);
    }
    const info = {
      deviceType: "mobile",
      os: "iOS",
      browser: "Safari",
      ipAddress: "100.78.1.2",
    } as const;
    yield* Effect.flip(auth.createBrowserSession(issued.code, info));
    yield* Effect.flip(
      auth.exchangeBootstrapCredentialForAccessToken(issued.code, ["access:write"], info),
    );
    const spends = yield* Effect.promise(() =>
      Promise.allSettled([adapter.consume(issued.code), adapter.consume(issued.code)]),
    );
    expect(spends.filter((r) => r.status === "fulfilled" && r.value)).toHaveLength(1);
    const later = yield* Effect.promise(() => adapter.issue());
    yield* TestClock.setTime(later.expiresAt);
    expect(
      yield* Effect.isFailure(
        Effect.tryPromise({
          try: () => adapter.consume(later.code),
          catch: () => "expired" as const,
        }),
      ),
    ).toBe(true);
    const sessions = new RemoteSessions(adapter, () => later.expiresAt);
    const pair = yield* Effect.promise(() => sessions.pair());
    const phone = yield* Effect.promise(() =>
      sessions.exchange(pair.code, info.ipAddress, "iPhone"),
    );
    const header = "Bearer " + phone.token;
    const nonce = later.expiresAt + ".12345678-a123-4de9-a123-123456789012";
    const check = () => sessions.authenticate(header, nonce, info.ipAddress);
    const replay = yield* Effect.promise(() => Promise.allSettled([check(), check()]));
    expect(replay.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    sessions.close();
  }).pipe(Effect.provide(layers())),
);

it.effect("managed local-only policy prevents remote activation", () =>
  Effect.gen(function* () {
    const adapter = yield* credentials;
    expect(adapter.allowed).toBe(false);
    const issued = yield* Effect.isFailure(
      Effect.tryPromise({ try: () => adapter.issue(), catch: () => "refused" as const }),
    );
    expect(issued).toBe(true);
  }).pipe(
    Effect.provide(
      layers(
        ManagedPolicy.layerTest({
          schemaVersion: 1,
          organization: "离线测试",
          limits: { clients: ["desktop", "local-browser"] },
        }),
      ),
    ),
  ),
);
it("keeps the native code gate aligned with the shared pairing contract", () => {
  for (const ch of PAIRING_CODE_ALPHABET)
    expect(issuedCode(ch.repeat(PAIRING_CODE_LENGTH))).toBe(true);
  for (const ch of "01IOa #") expect(issuedCode(ch.repeat(PAIRING_CODE_LENGTH))).toBe(false);
  for (const count of [PAIRING_CODE_LENGTH - 1, PAIRING_CODE_LENGTH + 1])
    expect(issuedCode("A".repeat(count))).toBe(false);
});
