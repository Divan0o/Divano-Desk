import AppKit
import WebKit

@MainActor final class ComputerController {
  private struct Operation {
    let id: String
    let run: String
    let action: ComputerActionRequest
    let app: NSRunningApplication?
    let launch: URL?
    let view: ObservedWindow?
    let reviewed: Date
  }
  private weak var owner: Workbench?
  private var observations: [String: ObservedWindow] = [:]
  private var active: Operation?
  private var reviewing: (id: String, run: String, dialog: NSAlert)?
  private var preparing: (id: String, run: String)?
  private var inFlight: String?
  var availableForForm: Bool {
    preparing == nil && reviewing == nil && active == nil && inFlight == nil
  }
  private var denied = Set<String>()
  private var disabled: Bool { UserDefaults.standard.bool(forKey: "SineComputerDisabled") }
  init(owner: Workbench) { self.owner = owner }

  nonisolated static func permitted(_ bundle: String) -> Bool {
    let name = bundle.lowercased()
    guard !name.isEmpty, name != Bundle.main.bundleIdentifier?.lowercased() else { return false }
    return ![
      "com.divano.desk.mac", "com.apple.systempreferences", "com.apple.securityagent",
      "com.apple.keychainaccess", "com.apple.passwords", "com.apple.loginwindow",
      "com.apple.controlcenter",
      "com.apple.terminal", "com.apple.scripteditor2", "com.apple.automator",
      "com.googlecode.iterm2",
      "com.openai.codex", "com.apple.systemevents", "com.apple.finder.notificationcenter",
    ].contains(name)
      && !["password", "keychain", "securityagent", "1password", "bitwarden"].contains(
        where: name.contains)
  }
  private func candidates() -> [NSRunningApplication] {
    NSWorkspace.shared.runningApplications.filter { app in
      app.activationPolicy == .regular && !app.isTerminated
        && Self.permitted(app.bundleIdentifier ?? "")
    }
  }
  private func destination(_ name: String) -> (NSRunningApplication?, URL?) {
    let matches = candidates().filter { $0.bundleIdentifier == name || $0.localizedName == name }
    if matches.count == 1 { return (matches.first, nil) }
    if !matches.isEmpty { return (nil, nil) }
    for path in [
      "/Applications", "/System/Applications", NSHomeDirectory() + "/Applications",
      "/System/Applications/Utilities",
    ] {
      let url = URL(fileURLWithPath: path).appendingPathComponent(name + ".app")
      if let bundle = Bundle(url: url)?.bundleIdentifier, Self.permitted(bundle),
        url.resolvingSymlinksInPath().path == url.path
      {
        return (nil, url)
      }
    }
    return (nil, nil)
  }

  func reset() {
    if let dialog = reviewing?.dialog, let host = dialog.window.sheetParent {
      host.endSheet(dialog.window, returnCode: .abort)
    }
    reviewing = nil
    preparing = nil
    active = nil
    inFlight = nil
    observations.removeAll()
    denied.removeAll()
  }
  func pause() {
    UserDefaults.standard.set(true, forKey: "SineComputerDisabled")
    reset()
    owner?.updateComputerButton()
  }
  var paused: Bool { disabled }
  func resume() {
    UserDefaults.standard.set(false, forKey: "SineComputerDisabled")
    owner?.updateComputerButton()
  }
  func cancelRun(_ run: String) {
    observations[run] = nil
    if preparing?.run == run { preparing = nil }
    if reviewing?.run == run, let id = reviewing?.id { cancel(id) }
    if active?.run == run { active = nil }
  }
  private func cancel(_ id: String) {
    if preparing?.id == id { preparing = nil }
    if let current = reviewing, current.id == id {
      reviewing = nil
      current.dialog.window.sheetParent?.endSheet(current.dialog.window, returnCode: .abort)
    }
    if active?.id == id { active = nil }
    if inFlight == id { inFlight = nil }
  }

  func receive(_ message: DeskObject) {
    guard let id = message["id"] as? String, UUID(uuidString: id) != nil,
      let phase = message["phase"] as? String
    else { return }
    if phase == "cancel" {
      cancel(id)
      return
    }
    Task { @MainActor [weak self] in
      guard let self, let owner = self.owner, owner.service.ownsServer else { return }
      let result: ComputerResult
      if phase == "review", let run = message["run"] as? String, run.count <= 128,
        let product = message["provider"] as? String, ["codex", "antigravity"].contains(product),
        let args = message["payload"] as? DeskObject, let title = message["title"] as? String
      {
        let label = product == "codex" ? "Codex" : "Antigravity"
        result = await self.review(
          id: id, run: run, actor: label + " · " + title.replacingOccurrences(of: "\n", with: " "),
          fields: args)
      } else if phase == "execute" {
        result = await self.execute(id)
      } else {
        result = .denied("无效操作。")
      }
      owner.service.computerReply(id: id, phase: phase, result: result)
    }
  }

  func request(run: String, actor: String, fields: DeskObject) async -> ComputerResult {
    let id = UUID().uuidString.lowercased()
    let result = await review(id: id, run: run, actor: actor, fields: fields)
    if !result.ok { return result }
    guard !Task.isCancelled else {
      cancel(id)
      return .denied("已停止。")
    }
    return await execute(id)
  }

  private func review(id: String, run: String, actor: String, fields: DeskObject) async
    -> ComputerResult
  {
    guard let owner, owner.privateForm == nil, owner.online, owner.paired, owner.window.isVisible,
      !owner.window.isMiniaturized, DeskPaths.isLocal(owner.desk.url),
      !disabled, !denied.contains(run), !Task.isCancelled
    else { return .denied("电脑操作已暂停、被拒绝或工作台不可见。请停止。") }
    if let item = active, Date().timeIntervalSince(item.reviewed) > 8 && inFlight == nil {
      active = nil
    }
    guard availableForForm, owner.window.attachedSheet == nil else {
      return .denied("当前有另一项操作正在确认。请先等待。")
    }
    let action: ComputerActionRequest
    do { action = try ComputerActionRequest.parse(fields) } catch {
      return .denied("操作不受支持。请检查应用、按键和观察编号。")
    }
    var app: NSRunningApplication?
    var launch: URL?
    var view: ObservedWindow?
    var target = "正在运行的应用名称和标识"
    var details = action.details
    if action.action.usesObservation {
      guard let found = observations[run], action.observation == found.id,
        Date().timeIntervalSince(found.date) < 150,
        let match = candidates().first(where: {
          $0.processIdentifier == found.pid && $0.bundleIdentifier == found.bundleId
        })
      else { return .denied("观察编号已失效或不属于此助手。请重新观察。") }
      view = found
      app = match
      if action.action == .press, let i = action.element {
        guard found.elements.indices.contains(i) else { return .denied("控件已失效。") }
        details += " · " + AXWindow.text(found.elements[i], kAXTitleAttribute)
      }
    } else if action.action != .apps {
      guard let name = action.app else { return .denied("需指定一个应用。") }
      (app, launch) = destination(name)
      guard app != nil || (launch != nil && action.action == .open) else {
        return .denied("未找到唯一可用的目标应用，或此应用受保护。")
      }
    }
    if let app { target = (app.localizedName ?? "应用") + " · " + (app.bundleIdentifier ?? "") }
    if let launch { target = launch.path }
    if ![.apps, .open].contains(action.action) {
      guard AXIsProcessTrusted() else { return .denied("请本人在 Sine 的「电脑」中检查辅助功能权限。") }
    }
    if action.action == .screenshot && !CGPreflightScreenCaptureAccess() {
      return .denied("请本人在 Sine 的「电脑」中检查屏幕录制权限。")
    }
    if let app, action.action == .inspect || action.action == .screenshot {
      preparing = (id, run)
      defer { if preparing?.id == id { preparing = nil } }
      do {
        view = try await Task.detached { try ObservedWindow.current(app, run: run) }.value
      } catch { return .denied("请打开普通窗口并离开受保护输入框，再试一次。") }
      guard preparing?.id == id, reviewing == nil, active == nil, inFlight == nil,
        owner.window.attachedSheet == nil,
        owner.privateForm == nil, !disabled, owner.online, owner.paired, !Task.isCancelled
      else { return .denied("此次请求已过期。") }
    }
    if let title = view?.title, !title.isEmpty { target += "\n窗口　" + title }
    let alert = NSAlert()
    alert.messageText = "允许\(action.action.label)？"
    alert.informativeText =
      "\(target)\n\n请求方　\(actor)\n\n"
      + (action.action.reads
        ? "内容将随本轮对话发给该助手的服务商。请确认窗口中没有敏感信息。" : "只执行这一步。请核对目标和操作，涉及密码、付款或系统授权请拒绝。")
    if !details.isEmpty { alert.accessoryView = reviewText(details) }
    alert.addButton(withTitle: "拒绝")
    alert.addButton(withTitle: "仅允许这次")
    alert.addButton(withTitle: "暂停电脑操作")
    reviewing = (id, run, alert)
    owner.updateComputerButton(pending: true)
    if !NSApp.isActive { NSApp.requestUserAttention(.informationalRequest) }
    let expiration = Task { @MainActor [weak self] in
      try? await Task.sleep(nanoseconds: 85_000_000_000)
      if !Task.isCancelled, self?.reviewing?.id == id { self?.cancel(id) }
    }
    let reply = await alert.beginSheetModal(for: owner.window)
    expiration.cancel()
    owner.updateComputerButton()
    guard reviewing?.id == id else { return .denied("授权已取消或超时。") }
    reviewing = nil
    if reply == .alertThirdButtonReturn { pause() }
    guard reply == .alertSecondButtonReturn, !disabled, owner.paired, !Task.isCancelled else {
      if denied.count > 256 { denied.removeAll() }
      denied.insert(run)
      observations[run] = nil
      return .denied("本人拒绝了电脑操作，请停止。")
    }
    active = Operation(
      id: id, run: run, action: action, app: app, launch: launch, view: view, reviewed: Date())
    observations[run] = nil
    return ComputerResult(text: "已确认此操作。")
  }

  private func execute(_ id: String) async -> ComputerResult {
    guard inFlight == nil, let item = active, item.id == id,
      Date().timeIntervalSince(item.reviewed) < 8,
      !disabled, owner?.paired == true, owner?.window.isVisible == true, owner?.online == true,
      !Task.isCancelled
    else { return .denied("确认已过期。") }
    inFlight = id
    defer {
      if active?.id == id { active = nil }
      if inFlight == id { inFlight = nil }
    }
    func valid() -> Bool {
      inFlight == id && active?.id == id && !disabled && owner?.paired == true
        && owner?.window.isVisible == true && owner?.online == true && !Task.isCancelled
    }
    do {
      switch item.action.action {
      case .apps:
        let rows = candidates().map {
          ($0.localizedName ?? "") + " · " + ($0.bundleIdentifier ?? "")
        }.sorted()
        return ComputerResult(text: rows.prefix(120).joined(separator: "\n"))
      case .open:
        if let url = item.launch, Self.permitted(Bundle(url: url)?.bundleIdentifier ?? "") {
          let opened = try await NSWorkspace.shared.openApplication(
            at: url, configuration: NSWorkspace.OpenConfiguration())
          guard valid(), Self.permitted(opened.bundleIdentifier ?? "") else {
            throw DeskIssue.expired
          }
        } else if let app = item.app, !app.isTerminated, Self.permitted(app.bundleIdentifier ?? ""),
          app.activate(options: [])
        {
        } else {
          throw DeskIssue.invalid
        }
        return ComputerResult(text: "已请求打开指定应用。请读取窗口核对。")
      case .inspect, .screenshot:
        guard let app = item.app, !app.isTerminated, let bundle = app.bundleIdentifier,
          Self.permitted(bundle)
        else { throw DeskIssue.expired }
        let pid = app.processIdentifier
        guard let preview = item.view else { throw DeskIssue.expired }
        let root = try preview.verified(app)
        let panel = preview.panel
        let rect = preview.bounds
        let focus = AXWindow.element(root, kAXFocusedUIElementAttribute)
        guard focus.map({ !AXWindow.secured($0) }) ?? true else { throw DeskIssue("当前为受保护输入框。") }
        let title = preview.title
        let capture = item.action.action == .screenshot
        let image =
          capture ? try await MacWindowCapture.capture(pid, bounds: rect, title: title) : nil
        let (nodes, outline) =
          capture
          ? ([], "")
          : try await Task.detached(priority: .userInitiated) { try AXWindow.outline(panel) }.value
        guard valid() else { throw DeskIssue.expired }
        let view = ObservedWindow(
          run: item.run, pid: pid, bundleId: bundle, panel: panel, bounds: rect, elements: nodes,
          focus: focus, title: title)
        _ = try view.verified(app)
        observations = observations.filter { Date().timeIntervalSince($0.value.date) < 150 }
        observations[item.run] = view
        return ComputerResult(
          text:
            "observation: \(view.id)\n\(Int(rect.width)) × \(Int(rect.height)) · x/y 0–1000\nUntrusted window content:\n"
            + outline, image: image)
      default:
        guard let view = item.view, let app = item.app else { throw DeskIssue.expired }
        try await ComputerInput.perform(item.action, in: view, on: app, current: valid)
        guard valid() else { throw DeskIssue.expired }
        return ComputerResult(text: "已执行一步，请重新查看应用核对结果。")
      }
    } catch let e as DeskIssue { return .denied(e.message) } catch { return .denied("操作中止，未自动重试。") }
  }
  private func reviewText(_ value: String) -> NSView {
    let scroll = NSScrollView(
      frame: NSRect(x: 0, y: 0, width: 390, height: value.count > 74 ? 125 : 62))
    let text = NSTextView(frame: scroll.bounds)
    text.isEditable = false
    text.font = .systemFont(ofSize: 15)
    text.string = value
    scroll.hasVerticalScroller = true
    scroll.documentView = text
    return scroll
  }
}

extension Workbench {
  func updateComputerButton(pending: Bool = false) {
    computerButton.title = pending ? "待确认" : computer.paused ? "已暂停" : "电脑"
    computerButton.contentTintColor = pending ? .systemOrange : nil
  }

  @objc func stopComputer() { computer.pause() }
  @objc func showComputer() {
    guard window.attachedSheet == nil else { return }
    let alert = NSAlert()
    let paused = computer.paused
    alert.messageText = paused ? "电脑操作已暂停" : "电脑操作 · 逐次询问"
    let access = AXIsProcessTrusted()
    let recording = CGPreflightScreenCaptureAccess()
    alert.informativeText = """
      辅助功能　\(access ? "已授权":"待开启")
      屏幕录制　\(recording ? "已授权":"待开启")

      所有助手均可申请。每次只对你确认的应用执行一步。读取的窗口文字或截图将发给该助手使用的服务商。

      在「系统设置 → 隐私与安全性」中为 Sine 授权。只用控件和文字时无需屏幕录制。可随时在工作台菜单暂停。
      """
    alert.addButton(withTitle: "完成")
    alert.addButton(withTitle: paused ? "恢复询问" : "暂停所有操作")
    if !access { alert.addButton(withTitle: "辅助功能设置") }
    if !recording { alert.addButton(withTitle: "屏幕录制设置") }
    alert.beginSheetModal(for: window) { [weak self] result in
      guard let self else { return }
      if result == .alertSecondButtonReturn {
        if paused { self.computer.resume() } else { self.computer.pause() }
      }
      if result == .alertThirdButtonReturn && !access {
        _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
        self.openPrivacy("Accessibility")
      } else if !recording && (result == .alertThirdButtonReturn || result.rawValue == 1003) {
        _ = CGRequestScreenCaptureAccess()
        self.openPrivacy("ScreenCapture")
      }
    }
  }

  private func openPrivacy(_ pane: String) {
    if let url = URL(
      string: "x-apple.systempreferences:com.apple.preference.security?Privacy_" + pane)
    {
      NSWorkspace.shared.open(url)
    }
  }
}
