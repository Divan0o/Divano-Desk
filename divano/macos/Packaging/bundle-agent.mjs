import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeModule from "node:module";

// Reuse the pinned SDK already in T3's pnpm graph. Resolve only: no coding
// agent module is loaded or shipped by this entry point.
export function sdkRequire(root) {
  const server = NodeModule.createRequire(NodePath.join(root, "apps/server/package.json"));
  return NodeModule.createRequire(server.resolve("@anthropic-ai/claude-agent-sdk"));
}

export async function bundleAgent(root, resources) {
  const sdk = sdkRequire(root);
  const { build } = sdk("esbuild");
  const result = await build({
    absWorkingDir: root,
    entryPoints: ["divano/macos/Packaging/agent.mjs"],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node26",
    metafile: true,
    legalComments: "inline",
    minify: true,
    outfile: NodePath.join(resources, "divano/macos/agent.cjs"),
    plugins: [
      {
        name: "locked-mcp",
        setup(engine) {
          engine.onResolve({ filter: /^@modelcontextprotocol\/sdk\// }, ({ path }) => ({
            path: sdk.resolve(path),
          }));
        },
      },
    ],
  });
  const licenses = new Map();
  for (const input of Object.keys(result.metafile.inputs)) {
    if (!input.includes("node_modules")) continue;
    let dir = NodePath.dirname(NodePath.resolve(root, input));
    while (dir !== NodePath.dirname(dir)) {
      const pkg = NodePath.join(dir, "package.json");
      const license = NodeFS.readdirSync(dir).find((p) =>
        /^licen[sc]e(?:\.(?:md|txt))?$/iu.test(p),
      );
      if (license && NodeFS.existsSync(pkg)) {
        const { name, version } = JSON.parse(NodeFS.readFileSync(pkg, "utf8"));
        if (name && version) {
          licenses.set(
            name + " " + version,
            NodeFS.readFileSync(NodePath.join(dir, license), "utf8"),
          );
          break;
        }
      }
      if (NodePath.basename(dir) === "node_modules")
        throw new Error("Missing license for " + input);
      dir = NodePath.dirname(dir);
    }
  }
  NodeFS.writeFileSync(
    NodePath.join(resources, "Agent-LICENSES.txt"),
    Array.from(licenses, ([name, license]) => name + "\n\n" + license).join("\n\n"),
  );
}
