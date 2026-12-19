// Only an explicitly selected excerpt is imported on a trusted button click. No transcript scanning.
(async () => {
  const send = (body) => chrome.runtime.sendMessage(body).catch(() => {});
  const task = await send({ type: "identify" });
  if (!task || !task.id) return;
  const host = document.createElement("div");
  const root = host.attachShadow({ mode: "closed" });
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = chrome.runtime.getURL("nav.css");
  const nav = document.createElement("aside"),
    button = document.createElement("button");
  button.textContent = "☰";
  button.title = "显示或收起 Divano Desk";
  root.append(link, nav, button);
  document.documentElement.appendChild(host);
  const render = Divano.nav(nav, (id) => send({ type: "go", id }));
  const collect = document.createElement("button");
  collect.className = "dv-collect";
  collect.textContent = "把选中文字带回群聊";
  collect.hidden = true;
  const back = nav.querySelector(".dv-new");
  back.after(collect);
  // The selection belongs to the web page, not to the extension button.
  collect.addEventListener("mousedown", (e) => e.preventDefault());
  collect.onclick = async (event) => {
    if (!event.isTrusted || collect.hidden || !document.hasFocus()) return;
    const text = window.getSelection()?.toString().trim();
    if (!text || text.length > 48000) {
      collect.textContent = text ? "选区过长，请缩小范围" : "请先选中 Gemini 的回复";
      return;
    }
    const ok = await send({ type: "selection", text });
    collect.textContent = ok ? "把选中文字带回群聊" : "请回工作台手动粘贴";
  };
  const update = (view) => {
    collect.hidden = !view?.hosts?.includes(task.id);
    back.dataset.id = collect.hidden ? "new" : "host:" + task.id;
    if (back.lastChild?.nodeType === Node.TEXT_NODE)
      back.lastChild.textContent = collect.hidden ? "返回工作台" : "返回协作群聊";
    render({ ...view, active: task.id });
  };
  update(task.view);
  const body = document.body;
  const prev = { width: body.style.width, marginLeft: body.style.marginLeft };
  let collapsed = innerWidth < 970;
  function layout() {
    const wide = innerWidth >= 970 && !collapsed;
    host.style.cssText =
      "all:initial;position:fixed;left:0;top:0;height:100dvh;width:" +
      (collapsed ? "0" : "250px") +
      ";z-index:2147483000;display:block;pointer-events:none";
    nav.style.display = collapsed ? "none" : "flex";
    nav.style.pointerEvents = "auto";
    button.style.cssText =
      "all:initial;cursor:pointer;pointer-events:auto;position:absolute;display:grid;place-items:center;left:" +
      (collapsed ? "6px" : "209px") +
      ";top:" +
      (collapsed ? "45%" : "24px") +
      ";width:28px;height:28px;font:15px system-ui;border-radius:9px;color:#186454;background:#e7ece9";
    body.style.setProperty("width", wide ? "calc(100% - 250px)" : prev.width, "important");
    body.style.setProperty("margin-left", wide ? "250px" : prev.marginLeft, "important");
  }
  layout();
  button.onclick = () => {
    collapsed = !collapsed;
    layout();
  };
  window.addEventListener("resize", layout);
  let last = "",
    wasBusy = false,
    done = false;
  function report() {
    const busy = !!document.querySelector(
      'button[aria-label*="停止回答"],button[aria-label*="Stop response" i],button[aria-label*="Stop generating" i],button[data-test-id="stop-button"],button.stop-button',
    );
    if (wasBusy && !busy) done = true;
    wasBusy = busy;
    const status = busy ? "working" : done ? "finished" : "web";
    const url = location.origin + location.pathname;
    if (last !== url + status) {
      last = url + status;
      send({ type: "status", url, status });
    }
  }
  const timer = setInterval(report, 1400);
  report();
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "view") update(msg.view);
    if (msg.type === "detach") {
      clearInterval(timer);
      window.removeEventListener("resize", layout);
      host.remove();
      Object.assign(body.style, prev);
    }
  });
})();
