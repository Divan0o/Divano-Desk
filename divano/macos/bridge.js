// Installed only in the top frame of the app's local workbench, never on Google.
(() => {
  const local = "http://127.0.0.1:__DESK_PORT__";
  if (location.origin !== local || window.top !== window) return;
  document.addEventListener(
    "DOMContentLoaded",
    () => {
      document.documentElement.dataset.divanoMac = "true";
    },
    { once: true },
  );
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- WebKit routes this to a named native handler, not a window.
  const send = (body) => window.webkit.messageHandlers.workbench.postMessage(body);
  const publish = (body) => window.postMessage({ from: "dvn-plugin", body }, local);
  const one = (s, node = document) => node.querySelector(s);
  let last = "";
  let ready = false;
  let queued = false;

  function inspect() {
    queued = false;
    const room = one("[data-team-discussion]");
    const panel = one("[data-team-panel]")?.dataset.teamPanel;
    const state = { type: "guide", stage: "other", host: "", complete: 0, panel: panel || "" };
    if (room) {
      state.host = room.dataset.teamHost ?? "";
      // The client reconciles receipts once. No message text or ids leave the room.
      state.stage = room.dataset.teamStage ?? "outdated";
      state.complete = Number(room.dataset.teamComplete) || 0;
      state.expected = Number(room.dataset.teamExpected) || 0;
    } else if (one("[data-new-team]")) state.stage = "new";
    else if (one("[data-team-entry]")) state.stage = "board";
    const value = JSON.stringify(state);
    if (value !== last) {
      last = value;
      send(state);
    }
  }
  function refresh() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(inspect);
  }
  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== local || event.data?.from !== "dvn-app") return;
    const body = event.data.body;
    if (body?.type === "hello") {
      publish({ type: "ready", roomControls: true, desktop: true });
      if (!ready) {
        ready = true;
        new MutationObserver(refresh).observe(document.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: [
            "data-team-stage",
            "data-team-complete",
            "data-team-expected",
            "data-team-panel",
            "data-team-archived",
            "data-team-host",
          ],
        });
        refresh();
      }
    } else if (body?.type === "view" && Array.isArray(body.view?.tasks)) {
      const tasks = body.view.tasks;
      send({
        type: "view",
        hosts: body.view.hosts,
        busy: tasks.filter((t) => t.status === "running" || t.status === "waiting").length,
      });
      refresh();
    } else if (body?.type === "open" || body?.type === "close") {
      send({ type: body.type, id: body.id, url: body.url ?? "" });
    }
  });
})();
