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
    controller.addScriptMessageHandler(self, contentWorld: .page, name: "deskIntegrations")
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
        window.dispatchEvent(new CustomEvent("divano:navigate", {detail:payload.id}));
      }
      """, arguments: ["payload": body, "local": "http://127.0.0.1:\(DeskPaths.port)"],
      in: nil, in: .page, completionHandler: nil)
  }

  func computerDidAct(thread: String) {
    guard UUID(uuidString: thread) != nil, privateForm == nil, DeskPaths.isLocal(desk.url) else {
      return
    }
    desk.callAsyncJavaScript(
      """
      if(location.origin===local && window===window.top)
        window.dispatchEvent(new CustomEvent("sine:computer-beat",{detail:thread}));
      """, arguments: ["thread": thread, "local": "http://127.0.0.1:\(DeskPaths.port)"],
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
      busy = max(0, body["busy"] as? Int ?? 0)
      if !paired || waitingForView { connected() } else { updateGuide() }
    case "actors":
      computer.replaceOperators(body["rows"] as? [DeskObject] ?? [])
    case "guide":
      group.stage = body["stage"] as? String ?? "other"
      group.panel = body["panel"] as? String ?? ""
      updateGuide()
    default: break
    }
  }
}
