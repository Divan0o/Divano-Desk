(() => {
  const names = { codex: "Codex", agy: "Antigravity", gemini: "Gemini" };
  const labels = {
    running: "运行中",
    waiting: "待审批",
    stopping: "停止中",
    idle: "草稿",
    done: "完成",
    stopped: "已停止",
    error: "需处理",
    web: "官网会话",
    detached: "待打开",
    working: "回复中",
    finished: "已回复",
  };
  const marks = {
    gemini:
      '<path d="M12 1C13.4 8.2 15.8 10.6 23 12 15.8 13.4 13.4 15.8 12 23 10.6 15.8 8.2 13.4 1 12 8.2 10.6 10.6 8.2 12 1Z" fill="currentColor" stroke="none"/>',
    agy: '<path d="M2.2 18.1C7.2 17.7 7.8 5.9 12 5.9S16.8 17.7 21.8 18.1" stroke-width="3.8"/>',
    codex:
      '<rect x="2.8" y="4.2" width="18.4" height="15.6" rx="5" stroke-width="2"/><path d="m7.8 9.2 3 2.8-3 2.8m5.4-.1h3.4" stroke-width="2.1"/>',
    brand:
      '<path d="M4 8.2 12 3l8 5.2-8 5.2Z" fill="currentColor" stroke="none"/><path d="m4 12.2 8 5.2 8-5.2M4 16.3l8 5.2 8-5.2" stroke-width="2"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    board: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16m6-16v16"/>',
    archive:
      '<rect x="3" y="4" width="18" height="4" rx="1.2"/><path d="M5 8v10q0 2 2 2h10q2 0 2-2V8m-9 4h4"/>',
    settings:
      '<path d="M4 7h6m4 0h6M4 17h10m4 0h2"/><circle cx="12" cy="7" r="2.3"/><circle cx="16" cy="17" r="2.3"/>',
    search: '<circle cx="10" cy="10" r="6.8"/><path d="m15 15 5 5"/>',
    arrow: '<path d="m9 6 6 6-6 6"/>',
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    folder:
      '<path d="M3 18V6a1 1 0 0 1 1-1h6l2 2h8a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z"/>',
    send: '<path d="M12 20V4M5 11l7-7 7 7" stroke-width="2.3"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/>',
    edit: '<path d="m4 20 4-1L20 7a2.8 2.8 0 0 0-4-4L4 15Z M14 5l5 5"/>',
    close: '<path d="m6 6 12 12M6 18 18 6"/>',
    copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 8V5q0-2-2-2H5Q3 3 3 5v8q0 2 2 2h3"/>',
    retry: '<path d="M5 8a8 8 0 1 1-1 7m0-11v5h5"/>',
    down: '<path d="m6 9 6 6 6-6"/>',
  };
  const icon = (name) =>
    '<svg class="dv-icon ' +
    name +
    '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    (marks[name] || "") +
    "</svg>";
  const esc = (x) =>
    String(x ?? "").replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
    );
  const badge = (s) => '<span class="dv-state ' + s + '"><i></i>' + esc(labels[s] || s) + "</span>";
  function nav(el, go) {
    // Only text nodes from tasks enter Gemini. The rest of the sidebar is a local template.
    const template =
      el.getRootNode() instanceof ShadowRoot
        ? globalThis.trustedTypes?.createPolicy("divano-static-nav", { createHTML: (s) => s })
        : null;
    const html = (target, str) => {
      target.innerHTML = template ? template.createHTML(str) : str;
    };
    el.className = "dv-nav";
    html(
      el,
      "<header><b>" +
        icon("brand") +
        "</b>Divano <em>Desk</em></header>" +
        '<button class="dv-new" data-id="new">' +
        icon("plus") +
        "返回工作台</button>" +
        '<button data-id="board">' +
        icon("board") +
        '任务看板<span class="dv-count"></span></button>' +
        '<div class="dv-label">会话列表<button title="搜索会话" data-id="search">' +
        icon("search") +
        "</button></div>" +
        '<input aria-label="搜索会话" placeholder="搜索会话" hidden>' +
        '<div class="dv-list"></div><footer><button data-id="archive">' +
        icon("archive") +
        '归档</button><button data-id="settings">' +
        icon("settings") +
        '连接设置<span class="dv-status"></span></button></footer>',
    );
    const input = el.querySelector("input"),
      list = el.querySelector(".dv-list");
    let data = { tasks: [] };
    function render(view) {
      data = view;
      const tasks = view.tasks || [];
      el.querySelector(".dv-count").textContent =
        tasks.filter((t) => ["running", "waiting", "working"].includes(t.status)).length || "";
      el.querySelector(".dv-status").textContent = view.health || "";
      const filtered = tasks.filter((t) =>
        t.title.toLowerCase().includes(input.value.trim().toLowerCase()),
      );
      const y = list.scrollTop;
      html(
        list,
        filtered
          .map(
            (t) =>
              '<button data-id="' +
              esc(t.id) +
              '">' +
              icon(t.kind) +
              "<span>" +
              esc(t.title) +
              badge(t.status) +
              "</span></button>",
          )
          .join("") || "<p>" + (input.value ? "未找到会话" : "在这里切换各个会话") + "</p>",
      );
      list.scrollTop = y;
      el.querySelectorAll("button[data-id]").forEach((b) =>
        b.classList.toggle("dv-on", b.dataset.id === data.active),
      );
    }
    input.oninput = () => render(data);
    el.addEventListener("click", (e) => {
      const id = e.target.closest("button")?.dataset.id;
      if (id === "search") {
        input.hidden = !input.hidden;
        input.value = "";
        render(data);
        if (!input.hidden) input.focus();
      } else if (id && e.isTrusted) go(id);
    });
    return render;
  }
  globalThis.Divano = { nav, esc, icon, badge, labels, names };
})();
