// Offline single-file bundler for the standalone local Sine server service.
// Emits resources/apps/sine/dist/bin.mjs, third-party licenses, and service.json.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { sdkRequire } from "./bundle-agent.mjs";

const OPTIONAL_WS_ACCELERATORS = new Set(["bufferutil", "utf-8-validate"]);

const FORBIDDEN_INPUT_PATTERNS = [
  { label: "native addon (.node)", test: /\.node$/i },
  {
    label: "generic server entrypoint or runtime module",
    test: /(?:^|\/)apps\/server\/src\/(?:server|ws|serverRuntimeStartup|ServerClientFeatures|ServerNetworkStartup|bin|binMain|binCli|cli\/serverCommand|device\/(?:DeviceService|localSshDeviceHost)|preview\/PreviewTunnel|workspace\/(?:WorkspaceSearchIndex|WorkspaceEntries|WorkspaceFileSystem)|orchestration-v2\/(?:runtimeLayer|ResourceCleanupService|RunFinalizationService)|mcp\/McpHttpServer|cloud\/(?:CloudLink|selfUpdate)|sourceControl\/hostDriverLoaders|secrets\/secretProviderDefinitions)\.[cm]?[jt]s$/,
  },
  {
    label: "excluded server directory",
    test: /(?:^|\/)apps\/server\/src\/(?:mcp\/toolkits|workflows|peer|guest|relay|issue)\//,
  },
  {
    label: "other app runtime source",
    test: /(?:^|\/)apps\/(?:web|desktop|mobile)\//,
  },
  {
    label: "excluded workspace package",
    test: /(?:^|\/)packages\/(?:source-control-(?!core\/)[^/]+\/src\/server\/|issue-tracker-[^/]+\/|secret-provider-onepassword\/src\/server\/|ssh\/)/,
  },
  {
    label: "generic clientIdentity",
    test: /(?:^|\/)apps\/server\/src\/provider\/clientIdentity\.[cm]?[jt]s$/,
  },
  {
    label: "excluded HTTP/speech route module",
    test: /(?:^|\/)apps\/server\/src\/(?:speech\/(?:http|stream|MathSpeech)|preview\/http|cloud\/http|peer\/http|scheduledTasks\/webhookRoute)\.[cm]?[jt]s$/,
  },
  {
    label: "full builtInDrivers",
    test: /(?:^|\/)apps\/server\/src\/provider\/builtInDrivers\.[cm]?[jt]s$/,
  },
  {
    label: "full ProviderOrchestrationAdapterInfrastructure",
    test: /(?:^|\/)apps\/server\/src\/provider\/ProviderOrchestrationAdapterInfrastructure\.[cm]?[jt]s$/,
  },
  {
    label: "full OptionalProviderLayers",
    test: /(?:^|\/)apps\/server\/src\/provider\/OptionalProviderLayers\.[cm]?[jt]s$/,
  },
  {
    label: "NodePtyAdapter",
    test: /(?:^|\/)apps\/server\/src\/terminal\/NodePtyAdapter\.[cm]?[jt]s$/,
  },
  {
    label: "disk-based loadUndici",
    test: /(?:^|\/)apps\/server\/src\/loadUndici\.[cm]?[jt]s$/,
  },
  {
    label: "non-Codex/non-Antigravity runtime driver",
    test: /(?:^|\/)apps\/server\/src\/provider\/Drivers\/(?!(?:Codex|Antigravity)Driver\.[cm]?[jt]s$)[^/]*Driver\.[cm]?[jt]s$/,
  },
  {
    label: "forbidden provider adapter",
    test: /(?:^|\/)apps\/server\/src\/orchestration-v2\/Adapters\/(?:Claude(?!Identity\.[cm]?[jt]s$)|Cursor|Fx|Kiro|Muse|OpenCode|Pi)[^/]*\.[cm]?[jt]s$/,
  },
  {
    label: "heavy or forbidden npm dependency",
    test: /(?:^|\/)node_modules\/(?:(?:onnxruntime(?:-node|-web|-common)?|@cursor\/sdk|playwright(?:-core)?|node-pty|koffi|ffi-rs|transcribe-cpp|@ff-labs\/fff-node|@muse-code\/sdk|@opencode-ai\/sdk)(?:\/|$)|@anthropic-ai(?:\/|$))/,
  },
  {
    label: "optional ws native accelerator",
    test: /(?:^|\/)node_modules\/(?:bufferutil|utf-8-validate)(?:\/|$)/,
  },
];

const EXCLUDED_PROVIDER_PACKAGE_PATTERN =
  /(?:^|\/)packages\/provider-(?!core\/|acp\/|acp-registry\/|codex\/)[^/]+\//;

const ALLOWED_LEGACY_PROVIDER_INPUT =
  /(?:^|\/)packages\/provider-[^/]+\/src\/(?:client|settings)\.ts$/;

const LOCAL_MODULE_REDIRECTS = [
  ["apps/server/src/sourceControl/hostDriverLoaders.ts", "apps/sine/src/localDrivers.ts"],
  ["apps/server/src/secrets/secretProviderDefinitions.ts", "apps/sine/src/localDrivers.ts"],
  ["apps/server/src/provider/builtInDrivers.ts", "apps/sine/src/drivers.ts"],
  [
    "apps/server/src/provider/ProviderOrchestrationAdapterInfrastructure.ts",
    "apps/sine/src/adapters.ts",
  ],
  ["apps/server/src/provider/OptionalProviderLayers.ts", "apps/sine/src/optional.ts"],
  ["apps/server/src/terminal/NodePtyAdapter.ts", "apps/sine/src/noTerminal.ts"],
  ["apps/server/src/loadUndici.ts", "apps/sine/src/undici.ts"],
  ["apps/server/src/provider/clientIdentity.ts", "apps/sine/src/clientIdentity.ts"],
];

const REQUIRED_SINE_INPUTS = [
  "apps/sine/src/main.ts",
  "apps/sine/src/launch.ts",
  "apps/sine/src/runtime.ts",
  "apps/sine/src/routes.ts",
  "apps/sine/src/adapters.ts",
  "apps/sine/src/drivers.ts",
  "apps/sine/src/optional.ts",
  "apps/sine/src/localDrivers.ts",
  "apps/sine/src/noTerminal.ts",
  "apps/sine/src/undici.ts",
  "apps/sine/src/localEnvironment.ts",
  "apps/sine/src/clientIdentity.ts",
];

const REQUIRED_SESSION_CORE_INPUTS = [
  "apps/server/src/SessionRpc.ts",
  "apps/server/src/SessionLayers.ts",
  "apps/server/src/sessionStartup.ts",
  "apps/server/src/mcp/SessionMcp.ts",
  "apps/server/src/orchestration-v2/sessionRuntime.ts",
  "apps/server/src/orchestration-v2/SessionCleanup.ts",
  "apps/server/src/orchestration-v2/SessionFinalization.ts",
];

const FORBIDDEN_EXTERNAL_PATTERN =
  /(?:\.node$|^onnxruntime(?:$|[-/])|^@cursor\/sdk(?:$|\/)|^@anthropic-ai(?:$|\/)|^playwright(?:-core)?(?:$|\/)|^node-pty(?:$|\/)|^koffi(?:$|\/)|^ffi-rs(?:$|\/)|^transcribe-cpp(?:$|\/)|^@ff-labs\/fff-node(?:$|\/)|^@muse-code\/sdk(?:$|\/)|^@opencode-ai\/sdk(?:$|\/))/i;

const SERVICE_BANNER = `#!/usr/bin/env node
import * as __sineNodeModule from "node:module";
const require = __sineNodeModule.createRequire(import.meta.url);
process.env.WS_NO_BUFFER_UTIL = "1";
process.env.WS_NO_UTF_8_VALIDATE = "1";
__sineNodeModule.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (typeof specifier === "string" && __sineNodeModule.isBuiltin(specifier)) {
      return nextResolve(specifier, context);
    }
    const error = new Error(
      "External module loading is disabled in bundled Sine service: " + String(specifier),
    );
    error.code = "ERR_MODULE_NOT_FOUND";
    throw error;
  },
});`;

function canonical(filePath) {
  const resolved = NodePath.resolve(filePath);
  try {
    return NodeFS.realpathSync(resolved);
  } catch (error) {
    if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") {
      return resolved;
    }
    const parent = NodePath.dirname(resolved);
    if (parent === resolved) return resolved;
    return NodePath.join(canonical(parent), NodePath.basename(resolved));
  }
}

function findRedirectTarget(redirects, resolveDir, specifier) {
  if (!resolveDir || (!specifier.startsWith("./") && !specifier.startsWith("../"))) {
    return undefined;
  }
  const exactPath = canonical(NodePath.resolve(canonical(resolveDir), specifier));
  const direct = redirects.get(exactPath);
  if (direct) return direct;
  if (exactPath.endsWith(".js")) {
    return redirects.get(exactPath.slice(0, -3) + ".ts");
  }
  if (!NodePath.extname(exactPath)) {
    return redirects.get(`${exactPath}.ts`);
  }
  return undefined;
}

function normalizePosix(filePath) {
  return filePath.replaceAll("\\", "/");
}

function assertNoAbsoluteUserPaths(label, jsonText, root, resources) {
  const rootPosix = normalizePosix(canonical(root));
  const resourcesPosix = normalizePosix(canonical(resources));
  const rawRoot = normalizePosix(NodePath.resolve(root));
  const rawResources = normalizePosix(NodePath.resolve(resources));
  for (const candidate of [rootPosix, resourcesPosix, rawRoot, rawResources]) {
    if (candidate && jsonText.includes(candidate)) {
      throw new Error(`Forbidden absolute path leaked into ${label}`);
    }
  }
  if (/(?:^|["\s])\/(?:Users|home)\//i.test(jsonText)) {
    throw new Error(`Forbidden user home path leaked into ${label}`);
  }
}

function assertSineManifestDependencies(root, inputs) {
  const usedDependencies = new Set(["esbuild", "@modelcontextprotocol/sdk"]);
  for (const [rawInput, meta] of Object.entries(inputs)) {
    const input = normalizePosix(rawInput);
    if (!input.startsWith("apps/") && !input.startsWith("packages/")) continue;
    for (const imp of meta.imports ?? []) {
      if (imp.external) continue;
      const original = imp.original;
      if (!original || original.startsWith(".") || NodeModule.isBuiltin(original)) continue;
      const resolvedPath = normalizePosix(imp.path ?? "");
      if (!resolvedPath.startsWith("packages/") && !resolvedPath.includes("node_modules/")) {
        continue;
      }
      const parts = original.split("/");
      const pkgName = original.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
      if (pkgName) usedDependencies.add(pkgName);
    }
  }

  const manifestPath = NodePath.join(root, "apps/sine/package.json");
  const manifest = JSON.parse(NodeFS.readFileSync(manifestPath, "utf8"));
  const declaredDependencies = new Set(Object.keys(manifest.dependencies ?? {}));
  const missing = Array.from(usedDependencies)
    .filter((name) => !declaredDependencies.has(name))
    .sort();
  const extra = Array.from(declaredDependencies)
    .filter((name) => !usedDependencies.has(name))
    .sort();
  if (missing.length > 0 || extra.length > 0) {
    const details = [];
    if (missing.length > 0) details.push(`missing: ${missing.join(", ")}`);
    if (extra.length > 0) details.push(`extra: ${extra.join(", ")}`);
    throw new Error(`apps/sine/package.json dependencies mismatch (${details.join("; ")})`);
  }
}

function collectThirdPartyLicenses(root, inputs) {
  const licenses = new Map();
  for (const input of Object.keys(inputs)) {
    const posixInput = normalizePosix(input);
    if (!posixInput.includes("node_modules/")) continue;
    let dir = NodePath.dirname(NodePath.resolve(root, input));
    while (dir !== NodePath.dirname(dir)) {
      const pkgPath = NodePath.join(dir, "package.json");
      if (NodeFS.existsSync(pkgPath)) {
        const pkg = JSON.parse(NodeFS.readFileSync(pkgPath, "utf8"));
        if (pkg.name && pkg.version) {
          const key = `${pkg.name}@${pkg.version}`;
          if (!licenses.has(key)) {
            const entries = NodeFS.readdirSync(dir);
            const licenseFile = entries.find((entry) =>
              /^(?:licen[sc]e|copying)(?:\.(?:md|txt))?$/iu.test(entry),
            );
            const noticeFile = entries.find((entry) => /^notice(?:\.(?:md|txt))?$/iu.test(entry));
            const licenseText = licenseFile
              ? NodeFS.readFileSync(NodePath.join(dir, licenseFile), "utf8")
              : typeof pkg.license === "string"
                ? pkg.license
                : "";
            const noticeText = noticeFile
              ? NodeFS.readFileSync(NodePath.join(dir, noticeFile), "utf8")
              : undefined;
            if (!licenseText && typeof pkg.license !== "string") {
              throw new Error(`Missing license metadata for ${key}`);
            }
            licenses.set(key, {
              name: pkg.name,
              version: pkg.version,
              ...(typeof pkg.license === "string" ? { license: pkg.license } : {}),
              ...(licenseText ? { text: licenseText } : {}),
              ...(noticeText ? { notice: noticeText } : {}),
            });
          }
          break;
        }
      }
      if (NodePath.basename(dir) === "node_modules") {
        throw new Error(`Missing package.json for bundled dependency input: ${posixInput}`);
      }
      dir = NodePath.dirname(dir);
    }
  }
  return Array.from(licenses.values()).sort((a, b) =>
    a.name === b.name ? a.version.localeCompare(b.version) : a.name.localeCompare(b.name),
  );
}

export async function bundleService(root, resources) {
  if (!root || !resources) {
    throw new Error("bundleService requires both root and resources directories");
  }
  const resolvedRoot = NodePath.resolve(root);
  const resolvedResources = NodePath.resolve(resources);
  const sineDir = NodePath.join(resolvedRoot, "apps/sine");
  const sineNodeModules = NodePath.join(sineDir, "node_modules");
  const entryPoint = NodePath.join(sineDir, "src/main.ts");
  const outfile = NodePath.join(resolvedResources, "apps/sine/dist/bin.mjs");
  const jsoncEsmPath = NodePath.resolve(sineNodeModules, "jsonc-parser/lib/esm/main.js");
  if (!NodeFS.existsSync(jsoncEsmPath)) {
    throw new Error(
      "Missing jsonc-parser ESM entry at apps/sine/node_modules/jsonc-parser/lib/esm/main.js",
    );
  }

  const redirects = new Map(
    LOCAL_MODULE_REDIRECTS.map(([sourceRel, targetRel]) => [
      canonical(NodePath.join(resolvedRoot, sourceRel)),
      canonical(NodePath.join(resolvedRoot, targetRel)),
    ]),
  );
  const redirectFilter = new RegExp(
    `(?:${LOCAL_MODULE_REDIRECTS.map(([sourceRel]) =>
      NodePath.posix.basename(sourceRel, ".ts"),
    ).join("|")})(?:\\.[cm]?[jt]s)?$`,
  );

  const { build } = sdkRequire(resolvedRoot)("esbuild");
  const result = await build({
    absWorkingDir: resolvedRoot,
    entryPoints: [entryPoint],
    nodePaths: [sineNodeModules],
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    target: "node26",
    minify: true,
    keepNames: true,
    metafile: true,
    legalComments: "inline",
    outfile,
    banner: { js: SERVICE_BANNER },
    alias: {
      "jsonc-parser": jsoncEsmPath,
    },
    external: Array.from(OPTIONAL_WS_ACCELERATORS),
    define: {
      __T3CODE_BUILD_CHANNEL__: JSON.stringify("latest"),
      __T3CODE_TELEMETRY_CHANNEL__: JSON.stringify(""),
      __T3CODE_BUILD_RELAY_URL__: JSON.stringify(""),
      __T3CODE_BUILD_CLERK_PUBLISHABLE_KEY__: JSON.stringify(""),
      __T3CODE_BUILD_CLERK_CLI_OAUTH_CLIENT_ID__: JSON.stringify(""),
      __T3CODE_BUILD_RELAY_CLIENT_OTLP_TRACES_URL__: JSON.stringify(""),
      __T3CODE_BUILD_RELAY_CLIENT_OTLP_TRACES_DATASET__: JSON.stringify(""),
      __T3CODE_BUILD_RELAY_CLIENT_OTLP_TRACES_TOKEN__: JSON.stringify(""),
    },
    plugins: [
      {
        name: "sine-local-provider-redirects",
        setup(engine) {
          engine.onResolve({ filter: redirectFilter }, async (args) => {
            if (args.pluginData?.sineRedirected) return null;
            const direct = findRedirectTarget(redirects, args.resolveDir, args.path);
            if (direct) return { path: direct };
            const resolved = await engine.resolve(args.path, {
              resolveDir: args.resolveDir,
              kind: args.kind,
              importer: args.importer,
              pluginData: { sineRedirected: true },
            });
            if (resolved.errors.length > 0 || !resolved.path) return null;
            const replacement = redirects.get(canonical(resolved.path));
            return replacement ? { path: replacement } : null;
          });
        },
      },
    ],
  });

  const inputs = result.metafile.inputs;
  const inputKeys = Object.keys(inputs).map(normalizePosix);
  for (const input of inputKeys) {
    for (const rule of FORBIDDEN_INPUT_PATTERNS) {
      if (rule.test.test(input)) {
        throw new Error(`Forbidden ${rule.label} included in Sine service bundle: ${input}`);
      }
    }
    if (
      EXCLUDED_PROVIDER_PACKAGE_PATTERN.test(input) &&
      !ALLOWED_LEGACY_PROVIDER_INPUT.test(input)
    ) {
      throw new Error(
        `Forbidden excluded provider workspace module included in Sine service bundle: ${input}`,
      );
    }
  }
  const inputKeySet = new Set(inputKeys);
  for (const required of [...REQUIRED_SINE_INPUTS, ...REQUIRED_SESSION_CORE_INPUTS]) {
    if (!inputKeySet.has(required)) {
      throw new Error(`Expected required Sine module missing from bundle: ${required}`);
    }
  }

  assertSineManifestDependencies(resolvedRoot, inputs);

  const outfileCanonical = canonical(outfile);
  const outputEntry = Object.entries(result.metafile.outputs).find(
    ([outPath]) => canonical(NodePath.resolve(resolvedRoot, outPath)) === outfileCanonical,
  );
  if (!outputEntry) {
    throw new Error("Missing bundle output metadata for apps/sine/dist/bin.mjs");
  }
  const [, outputMeta] = outputEntry;
  const outputFile = result.outputFiles?.find((file) => canonical(file.path) === outfileCanonical);
  if (!outputFile) {
    throw new Error("Missing in-memory bundle output for apps/sine/dist/bin.mjs");
  }

  const externalBuiltins = new Set();
  const disabledOptionalAccelerators = new Set();
  for (const imp of outputMeta.imports ?? []) {
    if (!imp.external) continue;
    if (NodeModule.isBuiltin(imp.path)) {
      externalBuiltins.add(imp.path);
      continue;
    }
    if (FORBIDDEN_EXTERNAL_PATTERN.test(imp.path)) {
      throw new Error(`Forbidden external dependency in Sine service bundle: ${imp.path}`);
    }
    if (OPTIONAL_WS_ACCELERATORS.has(imp.path) && imp.kind !== "import-statement") {
      disabledOptionalAccelerators.add(imp.path);
      continue;
    }
    throw new Error(`Unexpected external import in Sine service bundle: ${imp.path} (${imp.kind})`);
  }

  const licenseEntries = collectThirdPartyLicenses(resolvedRoot, inputs);
  const licensesPath = NodePath.join(resolvedResources, "apps/web/dist/third-party-licenses.json");
  const licensesJson = JSON.stringify({ packages: licenseEntries }, null, 2) + "\n";
  assertNoAbsoluteUserPaths(
    "third-party-licenses.json",
    licensesJson,
    resolvedRoot,
    resolvedResources,
  );

  const outputBytes = outputFile.contents.byteLength;
  const sineModules = inputKeys.filter((input) => input.startsWith("apps/sine/src/")).sort();
  const drivers = Array.from(
    new Set(
      inputKeys
        .map(
          (input) =>
            /^apps\/server\/src\/provider\/Drivers\/([^/]+)Driver\.[cm]?[jt]s$/.exec(input)?.[1],
        )
        .filter((name) => typeof name === "string")
        .map((name) => name.toLowerCase()),
    ),
  ).sort();
  const sessionCoreModules = REQUIRED_SESSION_CORE_INPUTS.filter((mod) =>
    inputKeySet.has(mod),
  ).sort();
  const serviceManifest = {
    entry: "apps/sine/dist/bin.mjs",
    format: "esm",
    target: "node26",
    bytes: outputBytes,
    modules: inputKeys.length,
    sineModules,
    drivers,
    sessionCoreModules,
    packages: Array.from(
      new Set(licenseEntries.map((entry) => `${entry.name}@${entry.version}`)),
    ).sort(),
    externalBuiltins: Array.from(externalBuiltins).sort(),
    disabledOptionalAccelerators: Array.from(disabledOptionalAccelerators).sort(),
  };
  const serviceManifestPath = NodePath.join(resolvedResources, "divano/service.json");
  const serviceManifestJson = JSON.stringify(serviceManifest, null, 2) + "\n";
  assertNoAbsoluteUserPaths("service.json", serviceManifestJson, resolvedRoot, resolvedResources);

  NodeFS.mkdirSync(NodePath.dirname(outfile), { recursive: true });
  NodeFS.writeFileSync(outfile, outputFile.contents);
  NodeFS.mkdirSync(NodePath.dirname(licensesPath), { recursive: true });
  NodeFS.writeFileSync(licensesPath, licensesJson);
  NodeFS.mkdirSync(NodePath.dirname(serviceManifestPath), { recursive: true });
  NodeFS.writeFileSync(serviceManifestPath, serviceManifestJson);

  return serviceManifest;
}

if (import.meta.main) {
  const resources = process.argv[2];
  if (!resources) {
    throw new Error("Usage: node divano/macos/Packaging/bundle-service.mjs <resources>");
  }
  const repoRoot = NodePath.resolve(NodeURL.fileURLToPath(new URL("../../..", import.meta.url)));
  await bundleService(repoRoot, NodePath.resolve(resources));
}
