import * as NodeFS from "node:fs";
import { collectThirdPartyLicenses } from "./licenses.mjs";
import * as NodePath from "node:path";
import * as NodeModule from "node:module";

// Resolve build-time tools and the pinned MCP SDK from the minimal Sine manifest.
export function sdkRequire(root) {
  return NodeModule.createRequire(NodePath.join(root, "apps/sine/package.json"));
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
  const licenses = collectThirdPartyLicenses(root, result.metafile.inputs, { requireText: true });
  NodeFS.writeFileSync(
    NodePath.join(resources, "Agent-LICENSES.txt"),
    licenses
      .map(({ name, version, text, notice }) =>
        [name + " " + version, text, notice].filter(Boolean).join("\n\n"),
      )
      .join("\n\n"),
  );
}
