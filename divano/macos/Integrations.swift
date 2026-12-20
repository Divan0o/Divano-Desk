import AppKit
import WebKit

extension Workbench: WKScriptMessageHandlerWithReply {
  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage,
    replyHandler: @escaping (Any?, String?) -> Void
  ) {
    let source = message.frameInfo.securityOrigin
    guard message.webView === desk, message.frameInfo.isMainFrame, DeskPaths.isLocal(desk.url),
      source.protocol == "http", source.host == "127.0.0.1", source.port == DeskPaths.port,
      message.name == "deskIntegrations", let body = message.body as? DeskObject,
      let action = body["action"] as? String, let input = body["payload"] as? DeskObject
    else {
      replyHandler(nil, "无效的工作台请求。")
      return
    }
    Task { @MainActor [weak self] in
      guard let self else {
        replyHandler(nil, "连接已断开。")
        return
      }
      do {
        let result = try await self.integration(action, input)
        replyHandler(result, nil)
      } catch let issue as DeskIssue { replyHandler(["error": issue.message], nil) } catch {
        replyHandler(["error": "请求已中断，请检查本机连接。"], nil)
      }
    }
  }

  private func integration(_ action: String, _ fields: DeskObject) async throws -> DeskObject {
    switch action {
    case "list": return ["profiles": try deskPublic(APIConnections.load())]
    case "computerSettings":
      guard window.isKeyWindow, window.attachedSheet == nil else { throw DeskIssue.expired }
      showComputer()
      return [:]
    case "prepare":
      guard window.isKeyWindow, window.attachedSheet == nil, paired else { throw DeskIssue.expired }
      let turns = try deskDecode([APITurn].self, fields["turns"] as Any)
      return ["ticket": try tickets.stage(turns, profiles: APIConnections.load())]
    case "run":
      guard let id = fields["id"] as? String, let token = fields["ticket"] as? String,
        apiTasks[id] == nil
      else { throw DeskIssue.expired }
      let job = try tickets.consume(token, id: id, profiles: APIConnections.load())
      let task = Task { @MainActor in try await self.complete(job) }
      apiTasks[id] = task
      defer { apiTasks[id] = nil }
      do { return ["reply": try await task.value] } catch let issue as DeskIssue {
        throw issue
      } catch {
        throw DeskIssue(task.isCancelled ? "请求已停止，服务商可能已计费。" : "API 连接中断或超时，请核对地址和服务商记录。未自动重发。")
      }
    case "cancel":
      if let id = fields["id"] as? String {
        apiTasks[id]?.cancel()
        computer.cancelRun(id)
      }
      return [:]
    case "add", "remove", "rotate":
      guard window.isKeyWindow, window.attachedSheet == nil, paired, !editingConnection else {
        throw DeskIssue.expired
      }
      editingConnection = true
      defer { editingConnection = false }
      return try await editConnection(action, fields)
    default: throw DeskIssue.invalid
    }
  }

  private func editConnection(_ action: String, _ fields: DeskObject) async throws -> DeskObject {
    var profiles = try APIConnections.load()
    let profile: APIProfile
    if action == "add" {
      profile = try APIProfile.new(fields)
      guard
        !profiles.contains(where: {
          $0.name.localizedCaseInsensitiveCompare(profile.name) == .orderedSame
            && $0.model == profile.model
        })
      else { throw DeskIssue("该名称下已有此模型，请换一个连接名称。") }
    } else {
      guard let id = fields["id"] as? String, let existing = profiles.first(where: { $0.id == id })
      else { throw DeskIssue.invalid }
      profile = existing
    }
    let removing = action == "remove"
    let dialog = NSAlert()
    dialog.messageText = removing ? "移除「\(profile.name)」？" : "设置「\(profile.name)」密钥"
    dialog.informativeText =
      "\(profile.model)\n\(profile.base)\n\n"
      + (removing ? "移除本机连接及钥匙串中的密钥。已有记录保留。" : "请核对地址。密钥保存在这台 Mac 的钥匙串中，只用于这个连接。保存不会发送请求。")
    let secure = NSSecureTextField(frame: NSRect(x: 0, y: 0, width: 380, height: 28))
    if !removing {
      secure.placeholderString = profile.local ? "本机无认证可留空" : "API Key"
      secure.setAccessibilityLabel("API 密钥")
      dialog.accessoryView = secure
      dialog.window.initialFirstResponder = secure
    }
    dialog.addButton(withTitle: "取消")
    dialog.addButton(withTitle: removing ? "移除" : "保存到钥匙串")
    let result = await dialog.beginSheetModal(for: window)
    guard result == .alertSecondButtonReturn, paired, DeskPaths.isLocal(desk.url) else {
      secure.stringValue = ""
      return ["cancelled": true]
    }
    let key = secure.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    secure.stringValue = ""
    guard profiles == (try APIConnections.load()) else { throw DeskIssue.expired }
    tickets.revoke()
    if removing {
      guard apiTasks.isEmpty else { throw DeskIssue("请先停止正在进行的 API 请求。") }
      try await Task.detached { try APIKeychain.remove(profile.id) }.value
      profiles.removeAll { $0.id == profile.id }
      try APIConnections.save(profiles)
    } else {
      try await Task.detached {
        try APIKeychain.store(key, profile: profile, replace: action == "rotate")
      }.value
      if action == "add" {
        profiles.append(profile)
        do { try APIConnections.save(profiles) } catch {
          try? APIKeychain.remove(profile.id)
          throw error
        }
      }
    }
    return ["profiles": try deskPublic(profiles)]
  }

  private func complete(_ job: ConfirmedAPI) async throws -> String {
    let file = DeskPaths.resources.appendingPathComponent(
      "apps/server/src/mcp/deskComputer.schema.json")
    guard let schema = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? DeskObject
    else { throw DeskIssue.invalid }
    let key = try await Task.detached { try APIKeychain.read(job.profile) }.value
    var chat = try APIExchange(job, schema: schema)
    let run = job.turn.id
    let caption = "API · \(job.profile.name) · \(job.profile.model)\n\(job.profile.base)"
    defer { computer.cancelRun(run) }
    for step in 0...12 {
      try Task.checkCancellation()
      let request = try APITransport.request(job.profile, key: key, body: chat.body())
      let data = try await APITransport.send(request)
      try Task.checkCancellation()
      switch try chat.read(data) {
      case .answer(let answer):
        return key.count >= 8 ? answer.replacingOccurrences(of: key, with: "[已隐藏]") : answer
      case .calls(let calls):
        guard step < 12 else { throw DeskIssue("已达到本轮电脑操作上限，请核对进度后继续。") }
        var results: [(APIExchange.Call, ComputerResult)] = []
        for call in calls {
          try Task.checkCancellation()
          let output = await computer.request(
            run: run, thread: job.turn.threadId, actor: caption, fields: call.input)
          if !output.ok { throw DeskIssue(output.text) }
          results.append((call, output))
        }
        try chat.results(results)
      }
    }
    throw DeskIssue.invalid
  }

  func releaseIntegrations() {
    privateForm?.reset()
    privateForm?.close()
    tickets.revoke()
    for task in apiTasks.values { task.cancel() }
    computer.reset()
  }
}
