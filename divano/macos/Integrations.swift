import AppKit

extension Workbench {
  func changeAPI(_ action: String, _ fields: DeskObject) {
    guard paired, session.online, !editingConnection, ["add", "rotate", "remove"].contains(action)
    else { return }
    editingConnection = true
    Task { @MainActor in
      defer { editingConnection = false }
      do {
        let result = try await editConnection(action, fields)
        if result["cancelled"] as? Bool != true {
          session.loadProfiles()
          session.show("connections")
        }
      } catch { session.note(error.localizedDescription) }
    }
  }
  func runAPI(_ id: String, ticket: String, completion: @escaping (Bool, String) -> Void) {
    guard paired, session.online, apiTasks[id] == nil else {
      completion(false, "连接或本次授权已经失效。")
      return
    }
    do {
      let job = try tickets.consume(ticket, id: id, profiles: APIConnections.load())
      let task = Task { @MainActor in try await self.complete(job) }
      apiTasks[id] = task
      Task { @MainActor in
        defer { self.apiTasks[id] = nil }
        do { completion(true, try await task.value) } catch let issue as DeskIssue {
          completion(false, issue.message)
        } catch { completion(false, task.isCancelled ? "请求已停止，服务商可能已计费。" : "API 连接中断或超时。没有自动重发。") }
      }
    } catch { completion(false, error.localizedDescription) }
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
    let result = dialog.runModal()
    guard result == .alertSecondButtonReturn, paired, session.online else {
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
      let outcome = try chat.read(data)
      computer.acknowledgeAPI(run)
      switch outcome {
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
