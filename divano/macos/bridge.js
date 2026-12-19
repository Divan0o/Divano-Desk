// Only the top-level loopback shell can report UI state to the native window.
(() => {
  if (location.origin !== "http://127.0.0.1:__DESK_PORT__" || window.top !== window) return;
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- WebKit sends to a named native handler.
  const send = (data) => window.webkit.messageHandlers.workbench.postMessage(data);
  window.addEventListener("divano:activity", (event) => {
    if (Number.isSafeInteger(event.detail) && event.detail >= 0)
      send({ type: "view", busy: event.detail });
  });

  let last = "";
  function refresh() {
    const panel = document.querySelector("[data-team-panel]")?.dataset.teamPanel ?? "";
    const stage =
      document.querySelector("[data-team-discussion]")?.dataset.teamStage ??
      (document.querySelector("[data-new-team]") ? "new" : "other");
    const next = stage + "/" + panel;
    if (last === next) return;
    last = next;
    send({ type: "guide", panel, stage });
  }
  function install() {
    document.documentElement.dataset.divanoMac = "true";
    new MutationObserver(refresh).observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-team-stage", "data-team-panel"],
    });
    refresh();
  }
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", install, { once: true });
  else install();
})();
