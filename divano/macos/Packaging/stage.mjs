// Offline staging for the standalone Mac bootstrap. Resolve the already installed
// host dependencies; the signed bundle must have no symlinks back into pnpm.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { selectCliRuntimeExternalDependencies } from "../../../scripts/lib/cli-external-packages.ts";
import { root } from "../../start.mjs";
import * as NodeChildProcess from "node:child_process";
import { buildIdentity, digest } from "../runtime.mjs";
import { recoveryScript } from "./activate.mjs";
import { bundleAgent } from "./bundle-agent.mjs";
import { bundleNative } from "./bundle-native.mjs";

const resources = process.argv[2];
const web = process.argv[3] || NodePath.join(root, "apps/web/dist");
if (!resources || !resources.endsWith(".app/Contents/Resources"))
  throw new Error("Expected a fresh app staging directory");
const displayName = "Sine";
const page = NodeFS.readFileSync(NodePath.join(web, "index.html"), "utf8");
const appManifest = JSON.parse(
  NodeFS.readFileSync(NodePath.join(web, "manifest.webmanifest"), "utf8"),
);
if (
  !page.includes(`<title>${displayName}</title>`) ||
  appManifest.name !== displayName ||
  appManifest.short_name !== displayName ||
  !NodeFS.readFileSync(NodePath.join(web, "desk.svg")).equals(
    NodeFS.readFileSync(NodePath.join(root, "apps/web/public/desk.svg")),
  )
)
  throw new Error("Unexpected workspace branding after bundling");
const copy = (src, dest, skip = () => false) => {
  NodeFS.mkdirSync(NodePath.dirname(dest), { recursive: true });
  NodeFS.cpSync(src, dest, {
    recursive: true,
    force: false,
    errorOnExist: true,
    mode: NodeFS.constants.COPYFILE_FICLONE,
    filter: (file) =>
      !skip(NodePath.relative(src, file)) &&
      !file.endsWith(".map") &&
      NodePath.basename(file) !== ".DS_Store",
  });
};
const manifest = (dir) =>
  JSON.parse(NodeFS.readFileSync(NodePath.join(dir, "package.json"), "utf8"));
const server = NodePath.join(root, "apps/server");
const roots = selectCliRuntimeExternalDependencies(manifest(server).dependencies);
const packages = new Map();
function stage(name, from, optional = false) {
  let cursor = from;
  let source;
  while (cursor !== NodePath.dirname(cursor)) {
    const path = NodePath.join(cursor, "node_modules", name);
    if (NodeFS.existsSync(NodePath.join(path, "package.json"))) {
      source = NodeFS.realpathSync(path);
      break;
    }
    cursor = NodePath.dirname(cursor);
  }
  if (!source) {
    if (optional) return;
    throw new Error("Missing " + name);
  }
  const pkg = manifest(source);
  if (packages.has(name)) {
    if (packages.get(name) !== pkg.version) throw new Error("Version collision " + name);
    return;
  }
  packages.set(name, pkg.version);
  copy(
    source,
    NodePath.join(resources, "apps/server/node_modules", name),
    (rel) =>
      /(^|\/)node_modules(\/|$)/.test(rel) ||
      (name === "node-pty" && /^prebuilds\/(?!darwin-arm64)/.test(rel)) ||
      (name === "onnxruntime-node" && /^bin\/napi-v\d+\/(?!darwin)/.test(rel)),
  );
  for (const child of Object.keys(pkg.dependencies ?? {})) stage(child, source);
  for (const child of Object.keys(pkg.optionalDependencies ?? {})) stage(child, source, true);
}
for (const name of Object.keys(roots)) stage(name, server);
copy(
  NodePath.join(server, "dist"),
  NodePath.join(resources, "apps/server/dist"),
  (p) => p === "client",
);
// Keep the public health marker and the exact rollback control names. Never
// distribute the former router, renderer, HTML bootstrap, or script chunks.
const descriptor = NodePath.join(resources, "apps/web/dist");
for (const file of [
  "desk.svg",
  "manifest.webmanifest",
  "apple-touch-icon.png",
  "favicon-16x16.png",
  "favicon-32x32.png",
  "favicon.ico",
  "icon-192x192.png",
  "icon-512x512.png",
  "third-party-licenses.json",
]) {
  copy(NodePath.join(web, file), NodePath.join(descriptor, file));
}
NodeFS.mkdirSync(NodePath.join(descriptor, ".vite"));
NodeFS.writeFileSync(NodePath.join(descriptor, ".vite/manifest.json"), "{}\n");
const build = digest(NodeFS.readFileSync(NodePath.join(resources, "../MacOS/DivanoDesk")));
const marker =
  '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
  '<meta name="sine-native" content="' +
  build +
  '"><title>Sine</title>' +
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'"></head>' +
  "<body>请在 Mac 应用 Sine 中打开对话。</body></html>\n";
for (const file of ["index.html", "epub-preview.html"])
  NodeFS.writeFileSync(NodePath.join(descriptor, file), marker);
const native = "divano/macos/native";
copy(NodePath.join(root, native), NodePath.join(resources, native), (name) => name === "rpc.mjs");
await bundleNative(root, NodePath.join(resources, native, "rpc.mjs"));
for (const file of [
  "LICENSE",
  "LICENSES/MITNC-1.0.txt",
  "LICENSES/T3-Code-MIT.txt",
  "TRADEMARK.md",
  "apps/web/public/divano-credits/LICENSE.txt",
  "apps/web/public/divano-credits/NOTICE.txt",
  "使用说明.md",
  "divano/start.mjs",
  "apps/web/src/divano/apiHistory.ts",
  "apps/web/src/divano/presets.ts",
  "divano/macos/host.mjs",
  "apps/server/src/mcp/deskComputer.schema.json",
  "divano/macos/maintenance.mjs",
  "divano/macos/runtime.mjs",
  "divano/team.test.mjs",
  "divano/native-archive.test.mjs",
  "divano/native-recovery.test.mjs",
  "divano/native-context.test.mjs",
  "apps/web/src/divano/team.ts",
  "apps/web/src/divano/compose.ts",
  "apps/web/src/divano/direct.ts",
  "apps/web/src/divano/computerStep.ts",
  "apps/web/src/divano/chair.ts",
  "apps/web/src/divano/profiles.ts",
  "apps/web/src/divano/presence.ts",
  "apps/web/src/divano/memory.ts",
  "apps/web/src/divano/effort.ts",
  "apps/web/src/divano/playbooks.ts",
  "apps/web/src/divano/migration.ts",
  "apps/web/src/divano/transfer.ts",
  "apps/web/src/divano/progress.ts",
  "apps/web/src/divano/openmausbot/room-mentions.ts",
  "apps/web/src/divano/openmausbot/mention-boundary.ts",
  "packages/client-runtime/src/operations/deskConsent.ts",
])
  copy(NodePath.join(root, file), NodePath.join(resources, file));
const contents = NodePath.dirname(resources);
copy(process.execPath, NodePath.join(contents, "MacOS/node"));
copy(NodePath.resolve(process.execPath, "../../LICENSE"), NodePath.join(resources, "Node-LICENSE"));
copy(NodePath.join(root, "divano/macos/deskctl"), NodePath.join(resources, "deskctl"));
const plist = (key) =>
  NodeChildProcess.execFileSync(
    "/usr/bin/plutil",
    ["-extract", key, "raw", "-o", "-", NodePath.join(contents, "Info.plist")],
    { encoding: "utf8" },
  ).trim();
const identity = buildIdentity(resources, manifest(server).version);
const release = {
  version: plist("CFBundleShortVersionString"),
  build: identity.index.slice(0, 10),
  previous: plist("DivanoPreviousVersion"),
  identity,
  recovery: {
    helper: digest(NodeFS.readFileSync(NodePath.join(root, "divano/macos/Packaging/activate.mjs"))),
    command: digest(recoveryScript),
  },
};
NodeFS.writeFileSync(NodePath.join(resources, "divano/release.json"), JSON.stringify(release));
await bundleAgent(root, resources);
const links = NodeFS.readdirSync(resources, { withFileTypes: true, recursive: true }).filter((d) =>
  d.isSymbolicLink(),
);
if (links.length) throw new Error("Unexpected linked resources: " + links[0].name);
console.log("Bundled native Sine transport, T3 server, Node and " + packages.size + " packages.");
