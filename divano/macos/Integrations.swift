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
  func runAPI(_ id: String, ticket: String, completion: @escaping (APIOutcome) -> Void) {
    guard paired, session.online, apiTasks[id] == nil else {
      completion(.fail(APIFailure(.local, message: "连接或本次授权已经失效。")))
      return
    }
    let job: ConfirmedAPI
    do {
      job = try tickets.consume(ticket, id: id, profiles: APIConnections.load())
    } catch {
      completion(.fail(APIFailure(.local, message: "本次授权已经失效，请重新发送。")))
      return
    }
    let task = Task { @MainActor in try await self.complete(job) }
    apiTasks[id] = task
    Task { @MainActor in
      defer { self.apiTasks[id] = nil }
      do {
        completion(.success(try await task.value))
      } catch let failure as APIFailure {
        completion(.fail(failure))
      } catch is CancellationError {
        completion(.fail(APIFailure(.cancelled)))
      } catch {
        completion(.fail(APIFailure(task.isCancelled ? .cancelled : .unknown)))
      }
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
      "divano/macos/deskComputer.schema.json")
    guard let schemaData = try? Data(contentsOf: file),
      let schema = (try? JSONSerialization.jsonObject(with: schemaData)) as? DeskObject
    else { throw APIFailure(.local, message: "本机工具描述文件不可用，请求未发出。") }
    let key: String
    do {
      key = try await Task.detached { try APIKeychain.read(job.profile) }.value
    } catch {
      throw APIFailure(.local, message: "无法读取此连接的密钥，请重新设置密钥。请求未发出。")
    }
    var chat: APIExchange
    do {
      chat = try APIExchange(job, schema: schema)
    } catch {
      throw APIFailure(.local, message: "本机请求参数无效，请求未发出。")
    }
    let run = job.turn.id
    let caption = "API · \(job.profile.name) · \(job.profile.model)\n\(job.profile.base)"
    defer { computer.cancelRun(run) }
    var hadToolSideEffect = false
    for step in 0...12 {
      let multiStep = step > 0 || hadToolSideEffect
      do {
        try Task.checkCancellation()
      } catch {
        throw APIFailure(
          multiStep ? .partial : .local,
          message: multiStep
            ? "后续步骤已停止，先前请求或操作可能已开始执行并产生费用，请核对服务商记录、计费与结果，未自动重发。"
            : "请求在发出前已停止，未发送。")
      }
      let request: URLRequest
      do {
        request = try APITransport.request(job.profile, key: key, body: chat.body())
      } catch let failure as APIFailure {
        if multiStep { throw APIFailure(.partial, status: failure.status) }
        throw failure
      } catch {
        throw APIFailure(multiStep ? .partial : .local)
      }
      let data: DeskObject
      do {
        data = try await APITransport.send(request)
      } catch let failure as APIFailure {
        if multiStep { throw APIFailure(.partial, status: failure.status) }
        throw failure
      } catch is CancellationError {
        throw APIFailure(multiStep ? .partial : .cancelled)
      } catch {
        throw APIFailure(multiStep ? .partial : .unknown)
      }
      do {
        try Task.checkCancellation()
      } catch {
        throw APIFailure(multiStep ? .partial : .cancelled)
      }
      let outcome: APIExchange.Step
      do {
        outcome = try chat.read(data)
      } catch {
        throw APIFailure(
          multiStep ? .partial : .unknown,
          message: multiStep ? nil : "服务商返回了不支持的回复，请核对协议、工具选项与计费，未自动重发。")
      }
      computer.acknowledgeAPI(run)
      switch outcome {
      case .answer(let answer):
        return key.count >= 8 ? answer.replacingOccurrences(of: key, with: "[已隐藏]") : answer
      case .calls(let calls):
        guard step < 12 else {
          throw APIFailure(.partial, message: "已达到本轮电脑操作上限，先前步骤可能已生效，请核对计费与进度。")
        }
        hadToolSideEffect = true
        var results: [(APIExchange.Call, ComputerResult)] = []
        for call in calls {
          do {
            try Task.checkCancellation()
          } catch {
            throw APIFailure(.partial)
          }
          let output = await computer.request(
            run: run, thread: job.turn.threadId, actor: caption, fields: call.input)
          if !output.ok {
            throw APIFailure(.partial, message: "电脑操作已停止，先前请求或操作可能已开始执行并产生费用，请核对计费与结果。")
          }
          results.append((call, output))
        }
        do {
          try chat.results(results)
        } catch {
          throw APIFailure(.partial)
        }
      }
    }
    throw APIFailure(.partial)
  }

  func releaseIntegrations(keepingDenials: Bool = false) {
    privateForm?.reset()
    privateForm?.close()
    tickets.revoke()
    for task in apiTasks.values { task.cancel() }
    computer.reset(keepingDenials: keepingDenials)
  }
}
