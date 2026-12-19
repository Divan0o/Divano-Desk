const desk = "http://127.0.0.1:41873/",
  g = "https://gemini.google.com/app";
const cache = chrome.storage.session;
const okUrl = (url) =>
  /^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?(?:app|gem)(?:\/[\w-]+){0,3}\/?$/.test(url);
async function tell(tabId, msg) {
  if (!tabId) return false;
  try {
    await chrome.tabs.sendMessage(tabId, msg);
    return true;
  } catch {
    return false;
  }
}
async function focus(id) {
  if (!id) return false;
  try {
    const tab = await chrome.tabs.update(id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    return true;
  } catch {
    return false;
  }
}
async function handle(msg, sender) {
  const tab = sender.tab,
    src = sender.url;
  if (!tab || sender.frameId !== 0) return;
  const state = await cache.get(null);
  const key = "g" + tab.id,
    t = state[key];
  if (src?.startsWith(desk)) {
    if (msg.type === "hello") {
      await cache.set({ desk: tab.id });
      for (const [k, entry] of Object.entries(state)) {
        if (k.startsWith("g") && entry?.id && entry.status)
          await tell(tab.id, { type: "status", ...entry });
      }
      return { roomControls: true };
    }
    if (msg.type === "view") {
      await cache.set({ view: msg.view, desk: tab.id });
      for (const [key, entry] of Object.entries(state)) {
        if (key.startsWith("g") && entry?.id)
          tell(Number(key.slice(1)), { type: "view", view: msg.view });
      }
    }
    if (msg.type === "open" && /^[a-f0-9-]{36}$/.test(msg.id)) {
      for (const [k, v] of Object.entries(state)) {
        if (k.startsWith("g") && v.id === msg.id && (await focus(Number(k.slice(1))))) return true;
      }
      const page = await chrome.tabs.create({
        windowId: tab.windowId,
        url: "about:blank",
        active: false,
      });
      await cache.set({ ["g" + page.id]: { id: msg.id }, desk: tab.id });
      await chrome.tabs.update(page.id, { url: okUrl(msg.url) ? msg.url : g, active: true });
    }
    if (msg.type === "close") {
      for (const [k, v] of Object.entries(state)) {
        if (k.startsWith("g") && v.id === msg.id) {
          await cache.remove(k);
          await tell(Number(k.slice(1)), { type: "detach" });
        }
      }
    }
    return true;
  }
  if (!src?.startsWith("https://gemini.google.com/") || !t) return;
  if (msg.type === "identify") return { id: t.id, view: state.view || {} };
  if (msg.type === "selection") {
    if (
      !state.view?.hosts?.includes(t.id) ||
      typeof msg.text !== "string" ||
      !msg.text.trim() ||
      msg.text.length > 48000
    )
      return false;
    const delivered = await tell(state.desk, { type: "selection", id: t.id, text: msg.text });
    return delivered && (await focus(state.desk));
  }
  if (msg.type === "status") {
    const url = okUrl(msg.url) ? msg.url : "";
    await cache.set({ [key]: { ...t, url, status: msg.status } });
    await tell(state.desk, { type: "status", id: t.id, status: msg.status, url });
  }
  if (msg.type === "go") {
    if (msg.id === t.id || typeof msg.id !== "string") return;
    if (
      msg.id.startsWith("host:") &&
      (msg.id !== "host:" + t.id || !state.view?.hosts?.includes(t.id))
    )
      return;
    const cmd = { type: "go", id: msg.id };
    if (await tell(state.desk, cmd)) {
      if (state.view?.tasks?.find((row) => row.id === msg.id)?.kind !== "gemini")
        await focus(state.desk);
    } else {
      const next = await chrome.tabs.create({ url: desk, active: true });
      await cache.set({ desk: next.id });
    }
  }
}
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  handle(msg, sender).then(reply, () => reply(false));
  return true;
});
chrome.tabs.onRemoved.addListener(async (id) => {
  const k = "g" + id,
    state = await cache.get([k, "desk"]);
  if (state[k]) {
    await cache.remove(k);
    await tell(state.desk, { type: "status", status: "detached", id: state[k].id });
  }
  if (state.desk === id) await cache.remove("desk");
});
