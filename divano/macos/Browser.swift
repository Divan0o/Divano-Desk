import AppKit
import UniformTypeIdentifiers
import WebKit

extension Workbench: WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
  private func mayNavigate(_ web: WKWebView, to url: URL) -> Bool {
    web === desk && DeskPaths.isLocal(url)
  }

  func webView(
    _ web: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = action.request.url else {
      decisionHandler(.cancel)
      return
    }
    if action.targetFrame?.isMainFrame == false {
      let localFrame =
        DeskPaths.isLocal(url) || url.absoluteString == "about:blank"
        || url.absoluteString.hasPrefix("blob:" + DeskPaths.local.absoluteString)
        || url.absoluteString == "about:srcdoc"
      decisionHandler(localFrame ? .allow : .cancel)
      return
    }
    if web === desk && action.shouldPerformDownload && action.sourceFrame.isMainFrame
      && url.absoluteString.hasPrefix("blob:" + DeskPaths.local.absoluteString)
    {
      decisionHandler(.download)
      return
    }
    if mayNavigate(web, to: url) {
      decisionHandler(.allow)
      return
    }
    // Conversation links and page scripts cannot open a browser or another web view.
    decisionHandler(.cancel)
  }

  func webView(
    _ web: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for action: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    if web === desk, action.sourceFrame.isMainFrame, let url = action.request.url,
      DeskPaths.isLocal(url), url.path == "/divano-credits/NOTICE.txt"
    {
      let localNotice = DeskPaths.resources.appendingPathComponent(
        "apps/web/dist/divano-credits/NOTICE.txt")
      NSWorkspace.shared.open(localNotice)
    }
    return nil
  }

  func webView(_ web: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    navigationError(web, error)
  }

  func webView(
    _ web: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    navigationError(web, error)
  }

  private func navigationError(_ web: WKWebView, _ error: Error) {
    let ns = error as NSError
    if (ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled)
      || (ns.domain == "WebKitErrorDomain" && ns.code == 102)
    {
      return
    }
    if web === desk {
      paired = false
      failed("本机工作台暂时不可用，请重新连接。")
    }
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    if webView === desk {
      releaseIntegrations()
      paired = false
      failed("工作台页面已停止。重新连接将恢复已保存的对话，不会重发任务。")
    }
  }

  func webView(
    _ web: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void
  ) {
    guard frame.isMainFrame, let url = frame.request.url, mayNavigate(web, to: url),
      window.isKeyWindow, !web.isHidden, window.attachedSheet == nil
    else {
      completionHandler(false)
      return
    }
    let sending = web === desk && (message.hasPrefix("确认发送") || message.hasPrefix("发送给 "))
    let dialog = NSAlert()
    var shown = message
    var ticket: String?
    if sending, let suffix = message.components(separatedBy: "\n").last,
      suffix.hasPrefix("[desk-ticket:"), suffix.hasSuffix("]")
    {
      let id = String(suffix.dropFirst("[desk-ticket:".count).dropLast())
      guard let summary = try? tickets.summary(id) else {
        completionHandler(false)
        return
      }
      ticket = id
      shown = String(message.dropLast(suffix.count + 1))
      let scroll = NSScrollView(frame: NSRect(x: 0, y: 0, width: 428, height: 150))
      let text = NSTextView(frame: scroll.bounds)
      text.isEditable = false
      text.font = .systemFont(ofSize: 14)
      text.string = "第三方 API · 单独计费\n" + summary
      scroll.hasVerticalScroller = true
      scroll.documentView = text
      dialog.accessoryView = scroll
    }
    let parts = shown.split(separator: "\n", maxSplits: 1)
    dialog.messageText = String((parts.first ?? "").prefix(150))
    dialog.informativeText = parts.count > 1 ? String(parts[1].prefix(2000)) : ""
    dialog.addButton(withTitle: "取消")
    dialog.addButton(withTitle: sending ? "确认本轮发送" : "确认")
    dialog.beginSheetModal(for: window) { [weak self] result in
      let correct = self?.desk === web && DeskPaths.isLocal(web.url)
      let allowed = correct && result == .alertSecondButtonReturn
      if let ticket {
        completionHandler(self?.tickets.decide(ticket, allow: allowed) == true)
      } else {
        completionHandler(allowed)
      }
    }
  }

  func webView(
    _ web: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void
  ) {
    guard frame.isMainFrame, window.attachedSheet == nil else {
      completionHandler()
      return
    }
    let alert = NSAlert()
    alert.messageText = "Sine"
    alert.informativeText = String(message.prefix(1600))
    alert.beginSheetModal(for: window) { _ in completionHandler() }
  }

  func webView(
    _ web: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void
  ) {
    guard frame.isMainFrame, let url = web.url, mayNavigate(web, to: url),
      window.isKeyWindow, window.attachedSheet == nil
    else {
      completionHandler(nil)
      return
    }
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.canChooseDirectories = parameters.allowsDirectories
    panel.canChooseFiles = true
    if web === desk && group.panel == "library" {
      panel.title = "导入团队"
      panel.message = "选择 .divanoteam 文件，核对职责和流程后再保存。"
      if let type = UTType(filenameExtension: "divanoteam") { panel.allowedContentTypes = [type] }
    } else if web === desk && group.stage == "new" {
      panel.title = "导入对话"
      panel.message = "请选择自己导出的 .divanodesk 文件。只恢复记录，不会派单。"
      if let type = UTType(filenameExtension: "divanodesk") { panel.allowedContentTypes = [type] }
    } else {
      panel.message = "选择工作台附件"
    }
    panel.beginSheetModal(for: window) { result in
      completionHandler(result == .OK && web.url == url ? panel.urls : nil)
    }
  }

  func webView(
    _ web: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload
  ) {
    if web === desk { download.delegate = self } else { download.cancel { _ in } }
  }

  func download(
    _ download: WKDownload, decideDestinationUsing response: URLResponse,
    suggestedFilename: String, completionHandler: @escaping (URL?) -> Void
  ) {
    let team = suggestedFilename.hasSuffix(".divanoteam")
    guard download.webView === desk, window.attachedSheet == nil,
      suggestedFilename.hasSuffix(".divanodesk") || team
    else {
      completionHandler(nil)
      return
    }
    let save = NSSavePanel()
    save.title = team ? "导出团队" : "导出对话"
    save.nameFieldStringValue = (suggestedFilename as NSString).lastPathComponent
    save.message = team ? "仅包含团队分工、流程和验收标准。" : "文件包含分工与本机目录，建议只保存在本机。"
    save.beginSheetModal(for: window) { [weak self] result in
      guard result == .OK, let url = save.url else {
        completionHandler(nil)
        return
      }
      guard !FileManager.default.fileExists(atPath: url.path) else {
        self?.tell("请选择新文件名", "已有文件保持不变。")
        completionHandler(nil)
        return
      }
      self?.downloads[ObjectIdentifier(download)] = url
      completionHandler(url)
    }
  }

  func downloadDidFinish(_ download: WKDownload) {
    if let url = downloads.removeValue(forKey: ObjectIdentifier(download)) {
      try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
    }
  }

  func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
    if downloads.removeValue(forKey: ObjectIdentifier(download)) != nil {
      tell("导出失败", "请检查目标位置后重试。")
    }
  }
}
