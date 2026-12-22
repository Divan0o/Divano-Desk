// Derived from T3 Code (MIT License, see LICENSES/T3-Code-MIT.txt).
// Dedicated lightweight entrypoint for the local Sine macOS service bundle.
// Intentionally excludes bin/binMain/binCli and all non-local CLI subcommands.
import packageJson from "../package.json" with { type: "json" };
import { enableCliCompileCache } from "../../server/src/cliCompileCache.ts";

function isTruthyEnv(value: string | undefined): boolean {
  if (value === undefined) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

function isValidBaseDir(value: string): boolean {
  return value.length > 0 && !value.startsWith("-");
}

function isValidPort(value: string): boolean {
  if (!/^[1-9]\d{0,4}$/.test(value)) return false;
  const port = Number(value);
  return port >= 1 && port <= 65535;
}

function isAllowedInvocation(args: ReadonlyArray<string>): boolean {
  if (args.length !== 7) return false;
  const [a0, a1, a2, a3, a4, a5, a6] = args;
  if (
    a0 === "--base-dir" &&
    isValidBaseDir(a1!) &&
    a2 === "--host" &&
    a3 === "127.0.0.1" &&
    a4 === "--port" &&
    isValidPort(a5!) &&
    a6 === "--no-browser"
  ) {
    return true;
  }
  if (
    a0 === "pair" &&
    a1 === "--base-dir" &&
    isValidBaseDir(a2!) &&
    a3 === "--ttl" &&
    a4 === "2m" &&
    a5 === "--label" &&
    a6 === "Sine"
  ) {
    return true;
  }
  return false;
}

function validateLocalEnvironment(): string | undefined {
  if (process.env.DIVANO_DESK !== "local") {
    return "Sine local service requires DIVANO_DESK=local.";
  }
  if (isTruthyEnv(process.env.T3CODE_LAN)) {
    return "Sine local service forbids T3CODE_LAN and only binds to loopback.";
  }
  if (isTruthyEnv(process.env.T3CODE_TAILSCALE_SERVE)) {
    return "Sine local service forbids Tailscale Serve.";
  }
  if ((process.env.VITE_DEV_SERVER_URL ?? "").trim().length > 0) {
    return "Sine local service forbids VITE_DEV_SERVER_URL.";
  }
  return undefined;
}

async function runSineCli(): Promise<void> {
  const args = process.argv.slice(2);
  if (!isAllowedInvocation(args)) {
    process.stderr.write(
      "Sine local service only accepts '--base-dir <home> --host 127.0.0.1 --port <port> --no-browser' or 'pair --base-dir <home> --ttl 2m --label Sine'.\n",
    );
    process.exitCode = 1;
    return;
  }

  const envError = validateLocalEnvironment();
  if (envError !== undefined) {
    process.stderr.write(`${envError}\n`);
    process.exitCode = 1;
    return;
  }

  const [
    NodeCrypto,
    NodeRuntime,
    NodeServices,
    NetService,
    Cause,
    Effect,
    Layer,
    References,
    Runtime,
    { Command },
    CliError,
    FetchHttpClient,
    { pairCommand },
    { runSineServerCommand },
    { sharedServerCommandFlags },
    { keepOutboundFetchOnHttp1 },
  ] = await Promise.all([
    import("@effect/platform-node/NodeCrypto"),
    import("@effect/platform-node/NodeRuntime"),
    import("@effect/platform-node/NodeServices"),
    import("@t3tools/shared/Net"),
    import("effect/Cause"),
    import("effect/Effect"),
    import("effect/Layer"),
    import("effect/References"),
    import("effect/Runtime"),
    import("effect/cli"),
    import("effect/cli/CliError"),
    import("effect/http/FetchHttpClient"),
    import("../../server/src/cli/pair.ts"),
    import("./launch.ts"),
    import("../../server/src/cli/serverFlags.ts"),
    import("../../server/src/outboundHttp.ts"),
  ]);

  keepOutboundFetchOnHttp1();

  const layerCliRuntime = Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layer,
    NetService.layer,
    FetchHttpClient.layer,
  );

  const sineCommand = Command.make("sine", { ...sharedServerCommandFlags }).pipe(
    Command.withDescription("Run the local Sine desktop service."),
    Command.withHandler((flags) =>
      Effect.gen(function* () {
        const currentEnvError = validateLocalEnvironment();
        if (currentEnvError !== undefined) {
          return yield* new CliError.UserError({
            cause: currentEnvError,
            userMessage: currentEnvError,
          });
        }
        return yield* runSineServerCommand(flags);
      }),
    ),
    Command.withSubcommands([pairCommand]),
  );

  Command.run(sineCommand, { version: packageJson.version }).pipe(
    Effect.scoped,
    Effect.provide(layerCliRuntime),
    // runMain reports a fatal error with console.log, which corrupts `--json` output on stdout.
    Effect.tapCause((cause) =>
      Cause.hasInterruptsOnly(cause) || !Runtime.getErrorReported(Cause.squash(cause))
        ? Effect.void
        : Effect.logError(cause).pipe(Effect.provideService(References.LogToStderr, true)),
    ),
    NodeRuntime.runMain({ disableErrorReporting: true }),
  );
}

// Packaged builds may load this graph without top-level await.
export async function runSineMain(): Promise<void> {
  const command = process.argv[2];
  // Install socket guards before importing code that can open outbound connections.
  const { extendConnectionAttemptTimeout, ignoreMacosTypeOfServiceEinval } =
    await import("../../server/src/outboundHttp.ts");
  ignoreMacosTypeOfServiceEinval();
  extendConnectionAttemptTimeout();

  if (command === "__document-text") {
    const { extractDocumentText } = await import("../../server/src/provider/documentTextWorker.ts");
    try {
      process.stdout.write(await extractDocumentText(process.argv[3]!, process.argv[4]!));
    } catch (error) {
      if (error instanceof Error && "code" in error && /^E[A-Z0-9]+$/.test(String(error.code))) {
        throw error;
      }
      // Exit 2 identifies document rejections; OS and process failures remain retryable.
      process.exitCode = 2;
    }
    return;
  }

  if (command === "__managed-chatgpt-token") {
    const { runManagedChatGptTokenCli } =
      await import("../../server/src/cli/managedChatGptToken.ts");
    await runManagedChatGptTokenCli(process.argv.slice(3));
    return;
  }

  if (command === "acp-mcp-bridge" || command === "acp-mcp-call") {
    enableCliCompileCache();
    const { runAcpMcpCliFastPath } = await import("../../server/src/mcp/AcpMcpStdioBridge.ts");
    await runAcpMcpCliFastPath(command, process.argv.slice(3));
    return;
  }

  enableCliCompileCache();
  await runSineCli();
}

void runSineMain().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = process.exitCode || 1;
});
