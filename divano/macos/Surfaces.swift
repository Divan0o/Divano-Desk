import AppKit
import WebKit

extension Workbench: WKScriptMessageHandler {
  func makeDesk() -> WKWebView? {
    let scriptPath = DeskPaths.resources.appendingPathComponent("divano/macos/bridge.js")
    guard let raw = try? String(contentsOf: scriptPath, encoding: .utf8) else { return nil }
    let text = raw.replacingOccurrences(of: "__DESK_PORT__", with: String(DeskPaths.port))
    let config = WKWebViewConfiguration()
    #if DESK_QA
      config.websiteDataStore = .nonPersistent()
    #endif
    let controller = WKUserContentController()
    controller.add(self, name: "workbench")
    controller.addUserScript(
      WKUserScript(
        source: text, injectionTime: .atDocumentStart,
        forMainFrameOnly: true))
    config.userContentController = controller
    let view = WKWebView(frame: .zero, configuration: config)
    view.navigationDelegate = self
    view.uiDelegate = self
    view.allowsBackForwardNavigationGestures = false
    return view
  }

  func publish(_ body: [String: Any]) {
    guard DeskPaths.isLocal(desk.url) else { return }
    desk.callAsyncJavaScript(
      """
      if (location.origin === local && window === window.top) {
        window.postMessage({from:"dvn-plugin",body:payload}, local);
      }
      """, arguments: ["payload": body, "local": "http://127.0.0.1:\(DeskPaths.port)"],
      in: nil, in: .page, completionHandler: nil)
  }

  func userContentController(
    _ userContentController: WKUserContentController,
    didReceive message: WKScriptMessage
  ) {
    let origin = message.frameInfo.securityOrigin
    guard message.webView === desk, message.frameInfo.isMainFrame, origin.protocol == "http",
      origin.host == "127.0.0.1", origin.port == DeskPaths.port, DeskPaths.isLocal(desk.url),
      let body = message.body as? [String: Any], let kind = body["type"] as? String
    else { return }
    switch kind {
    case "view":
      hosts = Set(body["hosts"] as? [String] ?? [])
      busy = max(0, body["busy"] as? Int ?? 0)
      if !paired || waitingForView { connected() } else { updateGuide() }
    case "guide":
      group.stage = body["stage"] as? String ?? "other"
      group.host = body["host"] as? String ?? ""
      group.panel = body["panel"] as? String ?? ""
      group.count = min(2, max(0, body["complete"] as? Int ?? 0))
      group.expected = (body["expected"] as? Int) == 1 ? 1 : 2
      updateGuide()
    case "open":
      guard let id = body["id"] as? String, UUID(uuidString: id) != nil,
        let link = body["url"] as? String, let url = DeskPaths.chat(URL(string: link))
      else { return }
      openSite(id: id, address: url)
    case "close":
      guard let id = body["id"] as? String, id == siteID else { return }
      displayDesk()
      releaseSite()
    default: break
    }
  }

  func displayDesk() {
    split = false
    rightPane.isHidden = true
    desk.isHidden = false
    window.makeFirstResponder(desk)
    updateGuide()
  }

  func displaySite() {
    guard let site else { return }
    rightPane.isHidden = false
    desk.isHidden = !split
    window.makeFirstResponder(site)
    updateGuide()
  }

  @objc func hideSite() {
    displayDesk()
    if hosts.contains(siteID), group.host != siteID, group.panel.isEmpty {
      publish(["type": "go", "id": "host:" + siteID])
    }
  }

  @objc func toggleSplit() {
    guard window.frame.width >= 1180 else {
      tell("请先放大窗口", "并排查看至少需要 1180 点宽度。也可按 ⌘2 和 ⌘3 切换。")
      return
    }
    split = !split
    if site == nil || (group.isRoom && siteID != group.host) { gemini() } else { displaySite() }
  }

  func releaseSite() {
    siteObservation = nil
    site?.stopLoading()
    site?.removeFromSuperview()
    site = nil
    if !siteID.isEmpty { publish(["type": "status", "id": siteID, "status": "detached"]) }
    siteID = ""
  }

  func openSite(id: String, address: URL) {
    if id == siteID, site != nil {
      displaySite()
      return
    }
    if site != nil && !confirm("切换 Gemini 会话？", "当前官网中还未发送的草稿可能丢失。", choice: "切换") {
      updateGuide()
      return
    }
    releaseSite()
    let config = WKWebViewConfiguration()
    // The website has a separate store, with no workbench scripts or native message channels.
    #if DESK_QA
      config.websiteDataStore = .nonPersistent()
    #else
      config.websiteDataStore = WKWebsiteDataStore(
        forIdentifier: UUID(uuidString: "8417A7D5-167C-4B3E-966A-410D39B86B74")!)
    #endif
    let web = WKWebView(frame: .zero, configuration: config)
    web.uiDelegate = self
    web.navigationDelegate = self
    web.allowsBackForwardNavigationGestures = true
    web.translatesAutoresizingMaskIntoConstraints = false
    rightPane.addSubview(web)
    NSLayoutConstraint.activate([
      web.leadingAnchor.constraint(equalTo: rightPane.leadingAnchor),
      web.trailingAnchor.constraint(equalTo: rightPane.trailingAnchor),
      web.topAnchor.constraint(equalTo: tools.bottomAnchor),
      web.bottomAnchor.constraint(equalTo: rightPane.bottomAnchor),
    ])
    site = web
    siteID = id
    siteLink = address
    originLabel.stringValue = "gemini.google.com"
    siteObservation = web.observe(\.url, options: [.new]) { [weak self] view, _ in
      DispatchQueue.main.async {
        guard let self, view === self.site else { return }
        self.siteChanged()
      }
    }
    displaySite()
    web.load(URLRequest(url: address))
  }

  func siteChanged() {
    guard let url = site?.url, DeskPaths.isSite(url) else { return }
    originLabel.stringValue = url.host ?? "Gemini"
    if let permalink = DeskPaths.chat(url) {
      siteLink = permalink
      publish(["type": "status", "id": siteID, "status": "web", "url": permalink.absoluteString])
    }
    updateGuide()
  }

  @objc func external() {
    guard let address = DeskPaths.chat(siteLink) else { return }
    let app = DeskPaths.base.appendingPathComponent(
      "runtime/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing")
    if FileManager.default.isExecutableFile(atPath: app.path) {
      let task = Process()
      task.executableURL = app
      task.arguments = [
        "--user-data-dir=" + DeskPaths.base.appendingPathComponent("Chrome").path,
        "--no-first-run", "--no-default-browser-check", "--new-window", address.absoluteString,
      ]
      task.standardOutput = FileHandle.nullDevice
      task.standardError = FileHandle.nullDevice
      do {
        try task.run()
        return
      } catch {}
    }
    NSWorkspace.shared.open(address)
  }

  @objc func selection() {
    guard showingSite, let site, let url = site.url, DeskPaths.chat(url) != nil,
      hosts.contains(siteID), paired, online
    else {
      tell("请先打开本次群聊的 Gemini 主聊", "从群聊进入官网后，选中回复并点「带回选中文字」。")
      return
    }
    guard group.panel.isEmpty else {
      tell("请先处理群聊中的预览", "核对或取消当前内容后，再导入新的选区。")
      return
    }
    let source = siteID
    site.evaluateJavaScript(
      """
      location.origin === "https://gemini.google.com"
      ? window.getSelection().toString().trim().slice(0, 48001) : ""
      """, in: nil, in: .defaultClient
    ) { [weak self, weak site] result in
      guard let self, let site, site === self.site, self.siteID == source,
        site.url == url, self.hosts.contains(source), self.group.panel.isEmpty
      else { return }
      guard case .success(let value) = result, let text = value as? String,
        !text.isEmpty, text.utf16.count <= 48000
      else {
        self.tell("没有可导入的选中文字", "请在 Gemini 的回复里选中分工，两段合计不超过 48,000 字。也可复制后返回群聊粘贴。")
        return
      }
      self.displayDesk()
      self.publish(["type": "selection", "id": source, "text": text])
    }
  }
}
