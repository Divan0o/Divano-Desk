// Keep the personal workspace out of remote clients and generic T3 views.
export function isDeskWindow() {
  return (
    typeof document !== "undefined" &&
    document.documentElement.hasAttribute("data-divano-desk") &&
    location.hostname === "127.0.0.1"
  );
}
