// Shared by the daemon and the zero-dependency desktop host. Validate the
// canonical issued form here; only the manual entry surface normalizes input.
export const privatePort = 41874;
export const pairLifetime = 120_000;
export const deviceLifetime = 15 * 60_000;
export const deviceLimit = 8;

export function issuedCode(code) {
  return typeof code === "string" && /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{12}$/u.test(code);
}
export function tailName(name) {
  return (
    typeof name === "string" &&
    name.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,4}ts\.net$/u.test(name)
  );
}
export function privateOrigin(origin) {
  const end = ":" + privatePort;
  return (
    typeof origin === "string" &&
    origin.startsWith("https://") &&
    origin.endsWith(end) &&
    tailName(origin.slice("https://".length, -end.length))
  );
}
