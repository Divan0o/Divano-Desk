import * as NodePath from "node:path";
import { sdkRequire } from "./bundle-agent.mjs";

export async function bundleNative(root, output, entry = "divano/macos/native/rpc.mjs") {
  const { build } = sdkRequire(root)("esbuild");
  await build({
    absWorkingDir: root,
    entryPoints: [entry],
    nodePaths: [NodePath.join(root, "apps/sine/node_modules")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node26",
    legalComments: "inline",
    minify: true,
    outfile: output,
  });
}
if (import.meta.main) await bundleNative(process.cwd(), process.argv[2]);
