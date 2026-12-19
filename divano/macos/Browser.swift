import AppKit
import UniformTypeIdentifiers
import WebKit

extension Workbench: WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
  private func mayNavigate(_ web: WKWebView, to url: URL) -> Bool {
    if web === desk { return DeskPaths.isLocal(url) }
    return web === site && DeskPaths.isSite(url)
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
      decisionHandler(.allow)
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
    if url.scheme == "https", url.user == nil, url.password == nil,
      action.navigationType == .linkActivated || (web === desk && action.targetFrame == nil)
    {
      NSWorkspace.shared.open(url)
    }
    decisionHandler(.cancel)
  }

  func webView(
    _ web: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for action: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    guard action.targetFrame == nil, let url = action.request.url else { return nil }
    if web === site && DeskPaths.isSite(url) {
      web.load(action.request)
    } else if web === desk && DeskPaths.isLocal(url) && url.path.hasPrefix("/divano-credits/") {
      let localNotice = DeskPaths.resources.appendingPathComponent(
        "apps/web/dist/divano-credits/NOTICE.txt")
      NSWorkspace.shared.open(localNotice)
    } else if url.scheme == "https" && url.user == nil && url.password == nil {
      NSWorkspace.shared.open(url)
    }
    return nil
  }

  func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) {
    if web === site { siteChanged() }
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
    } else if web === site && showingSite {
      tell("没有打开 Gemini", "请检查网络或使用上方的「用 Chrome 打开」。群聊内容保留在应用内。")
    }
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    if webView === desk {
      paired = false
      failed("工作台页面已停止。重新连接将恢复已保存的群聊，不会重发任务。")
    } else if webView === site {
      webView.reload()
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
    let sending = web === desk && (message.hasPrefix("确认整份计划") || message.hasPrefix("确认发送"))
    let dialog = NSAlert()
    let parts = message.split(separator: "\n", maxSplits: 1)
    dialog.messageText = web === desk ? String((parts.first ?? "").prefix(150)) : "Gemini 官网请求确认"
    dialog.informativeText =
      web === desk
      ? (parts.count > 1 ? String(parts[1].prefix(2000)) : "") : String(message.prefix(1000))
    dialog.addButton(withTitle: "取消")
    dialog.addButton(withTitle: sending ? "确认本轮发送" : "确认")
    dialog.beginSheetModal(for: window) { [weak self] result in
      let correct = self?.desk === web ? DeskPaths.isLocal(web.url) : DeskPaths.isSite(web.url)
      completionHandler(correct && result == .alertSecondButtonReturn)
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
    alert.messageText = web === desk ? "Divano Desk" : "Gemini 官网"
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
      panel.title = "导入本机群聊"
      panel.message = "请选择自己导出的 .divanodesk 文件。只恢复记录，不会派单。"
      if let type = UTType(filenameExtension: "divanodesk") { panel.allowedContentTypes = [type] }
    } else {
      panel.message = web === desk ? "选择工作台附件" : "把所选文件提供给 Gemini 官网"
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
    save.title = team ? "导出团队" : "导出群聊"
    save.nameFieldStringValue = (suggestedFilename as NSString).lastPathComponent
    save.message = team ? "文件含分工、清单和验收标准，不含群聊记录或授权。" : "文件包含分工与本机目录，建议只保存在本机。"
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
