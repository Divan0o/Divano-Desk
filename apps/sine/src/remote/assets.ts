import { NodeFS } from "../bot/platform.ts";

// The signed service embeds this fixed set at build time. No request path is
// ever joined onto a filesystem path, even in an unpackaged development run.
const assets = {
  "/": ["index.html", "text/html"],
  "/app.js": ["app.js", "text/javascript"],
  "/app.css": ["app.css", "text/css"],
  "/manifest.webmanifest": ["manifest.webmanifest", "application/manifest+json"],
  "/sine.svg": ["sine.svg", "image/svg+xml"],
  "/worker.js": ["worker.js", "text/javascript"],
} as const;

declare const __SINE_APPROVAL_ASSETS__: Record<string, string>;
export function mobileAssets() {
  if (typeof __SINE_APPROVAL_ASSETS__ !== "undefined") return __SINE_APPROVAL_ASSETS__;
  return Object.fromEntries(
    Object.values(assets).map(([file]) => [
      file,
      NodeFS.readFileSync(new URL("./pwa/" + file, import.meta.url), "utf8"),
    ]),
  );
}

let embedded: Record<string, string> | undefined;
export function mobileAsset(url: string) {
  if (!Object.hasOwn(assets, url)) return;
  const [file, type] = assets[url as keyof typeof assets];
  embedded ??= mobileAssets();
  return { type: type + "; charset=utf-8", body: embedded[file] };
}
