import AppKit

@MainActor final class ComputerController {
  private struct Operation {
    let id: String
    let run: String
    let thread: String
    let action: ComputerActionRequest
    let app: NSRunningApplication?
    let launch: URL?
    let view: ObservedWindow?
    let permissionRevision: UUID
    let confirmedOnce: Bool
    let reviewed: Date
  }
  private weak var owner: Workbench?
  private var operators = ComputerOperators()
  private(set) var activity: ComputerActivity?
  private var grants = [ComputerWindowGrant]()
  private var apiReceipt: (run: String, id: String)?
  var needsCheck: Bool { permission.needsCheck }
  var readingWindow: Bool { !grants.isEmpty }
  func replaceOperators(_ rows: [DeskObject]) {
    operators.replace(rows)
    let runs = Set(rows.compactMap { $0["run"] as? String })
    let previous = grants.count
    grants.removeAll { !runs.contains($0.run) || $0.until <= ProcessInfo.processInfo.systemUptime }
    if previous != grants.count && reviewing == nil { owner?.updateComputerButton() }
  }
  func prepareForSleep() {
    if permission.pending != nil { pause() } else { reset(keepingDenials: true) }
  }
  func acknowledgeAPI(_ run: String) {
    guard let receipt = apiReceipt, receipt.run == run else { return }
    permission.acknowledge(receipt.id)
    apiReceipt = nil
    owner?.updateComputerButton()
  }
  private func begin(_ id: String, display: String, application: String?, action: ComputerAction) {
    activity = ComputerActivity(
      id: id, actor: display, applicationName: application, action: action)
    owner?.computerStrip.show(activity)
  }
  private func show(_ id: String, _ phase: ComputerActivity.Phase) {
    if activity?.transition(id: id, to: phase) == true { owner?.computerStrip.show(activity) }
  }
  func clearLastStep() {
    activity = nil
    owner?.computerStrip.show(nil)
  }
  private var observations: [String: ObservedWindow] = [:]
  private var active: Operation?
  private var reviewing: (id: String, run: String, dialog: NSAlert)?
  private var preparing: (id: String, run: String)?
  private var inFlight: String?
  var availableForForm: Bool {
    preparing == nil && reviewing == nil && active == nil && inFlight == nil
  }
  private var denied = Set<String>()
  private let permission: ComputerPermission
  private var disabled: Bool { permission.mode == .paused }
  var continuous: Bool { permission.mode == .full }
  var permissionRevision: UUID { permission.revision }
  init(owner: Workbench, permission: ComputerPermission? = nil) {
    self.owner = owner
    self.permission = permission ?? ComputerPermission()
  }

  nonisolated static func permitted(_ bundle: String) -> Bool {
    let name = bundle.lowercased()
    guard !name.isEmpty, name != Bundle.main.bundleIdentifier?.lowercased() else { return false }
    guard
      ![
        "com.apple.systempreferences.", "com.apple.securityagent.", "com.apple.tcc.",
        "com.apple.localauthentication.", "com.apple.authorizationhost.", "com.apple.coreauthui.",
      ].contains(where: name.hasPrefix)
    else { return false }
    return ![
      "com.divano.desk.mac", "com.apple.systempreferences", "com.apple.securityagent",
      "com.apple.keychainaccess", "com.apple.passwords", "com.apple.loginwindow",
      "com.apple.controlcenter", "com.apple.securityui", "com.apple.systemsettings",
      "com.apple.notificationcenterui", "com.apple.localauthentication.uiauthorization",
      "com.apple.coreauthui", "com.apple.authorizationhost", "com.apple.systemuiserver",
      "com.apple.usernotificationcenter", "com.apple.wallet", "com.apple.applepay",
      "com.apple.terminal.beta", "com.mitchellh.ghostty", "net.kovidgoyal.kitty",
      "dev.warp.warp-stable", "org.alacritty", "com.github.wez.wezterm",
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

  func reset(keepingDenials: Bool = false) {
    grants.removeAll()
    apiReceipt = nil
    if permission.pending != nil { permission.pause() }
    owner?.updateComputerButton()
    if let dialog = reviewing?.dialog, let host = dialog.window.sheetParent {
      host.endSheet(dialog.window, returnCode: .abort)
    }
    reviewing = nil
    preparing = nil
    active = nil
    // The old execution must unwind before a new step or a private form can start.
    observations.removeAll()
    if !keepingDenials {
      denied.removeAll()
      operators.replace([])
    }
    clearLastStep()
  }
  func pause(sensitive: Bool = false) {
    let previous = activity
    permission.pause()
    reset(keepingDenials: true)
    if let previous, owner?.privateForm == nil {
      activity = previous
      show(previous.id, sensitive ? .protected : .stopped)
    }
    owner?.updateComputerButton()
  }
  var paused: Bool { disabled }
  func resume(checked: Bool = false) {
    guard inFlight == nil && permission.pending == nil else { return }
    permission.ask(checked: checked)
    guard permission.mode == .ask else { return }
    reset(keepingDenials: true)
    owner?.updateComputerButton()
  }
  fileprivate func enableContinuous(revision: UUID) {
    guard let owner, owner.privateForm == nil, owner.window.isVisible,
      owner.window.attachedSheet == nil, NSApp.isActive, availableForForm,
      MacControlAccess.current != .unavailable,
      permission.enable(confirmed: true, revision: revision)
    else { return }
    observations.removeAll()
    grants.removeAll()
    owner.updateComputerButton()
  }
  func cancelRun(_ run: String) {
    if apiReceipt?.run == run { pause() }
    grants.removeAll { $0.run == run }
    observations[run] = nil
    if preparing?.run == run, let id = preparing?.id { cancel(id) }
    if reviewing?.run == run, let id = reviewing?.id { cancel(id) }
    if active?.run == run, let id = active?.id { cancel(id) }
  }
  private func cancel(_ id: String) {
    if permission.pending == id { pause() }
    if preparing?.id == id { preparing = nil }
    if let current = reviewing, current.id == id {
      reviewing = nil
      current.dialog.window.sheetParent?.endSheet(current.dialog.window, returnCode: .abort)
    }
    if active?.id == id { active = nil }
    show(id, .denied)
  }

  func receive(_ message: DeskObject) {
    guard let id = message["id"] as? String, UUID(uuidString: id) != nil,
      let phase = message["phase"] as? String
    else { return }
    if phase == "receipt" {
      if owner?.service.ownsServer == true && apiReceipt == nil && inFlight == nil {
        permission.acknowledge(id)
        owner?.updateComputerButton()
      }
      return
    }
    if phase == "cancel" {
      cancel(id)
      return
    }
    Task { @MainActor [weak self] in
      guard let self, let owner = self.owner, owner.service.ownsServer else { return }
      let result: ComputerResult
      if phase == "review", let run = message["run"] as? String, run.count <= 128,
        let product = message["provider"] as? String, ["codex", "antigravity"].contains(product),
        let args = message["payload"] as? DeskObject, let thread = message["thread"] as? String
      {
        let label = self.operators.label(thread: thread, product: product)
        result = await self.review(
          id: id, run: run, thread: thread, display: label, actor: label, fields: args)
      } else if phase == "execute" {
        result = await self.execute(id)
      } else {
        result = .denied("无效操作。")
      }
      owner.service.computerReply(id: id, phase: phase, result: result)
    }
  }

  func request(run: String, thread: String, actor: String, fields: DeskObject) async
    -> ComputerResult
  {
    let id = UUID().uuidString.lowercased()
    let label = operators.label(thread: thread, product: "api")
    let result = await review(
      id: id, run: run, thread: thread, display: label, actor: label + "\n" + actor, fields: fields)
    if !result.ok { return result }
    guard !Task.isCancelled else {
      cancel(id)
      return .denied("已停止。")
    }
    let output = await execute(id)
    if output.ok && permission.pending == id { apiReceipt = (run, id) }
    return output
  }

  private func review(
    id: String, run: String, thread: String, display: String, actor: String, fields: DeskObject
  ) async
    -> ComputerResult
  {
    guard let owner, owner.privateForm == nil, owner.online, owner.paired, owner.window.isVisible,
      !owner.window.isMiniaturized, owner.session.online,
      !disabled, permission.pending == nil, !denied.contains(run), !Task.isCancelled
    else { return .denied("电脑操作已暂停、被拒绝或工作台不可见。请停止。") }
    if let item = active, Date().timeIntervalSince(item.reviewed) > 8 && inFlight == nil {
      active = nil
      show(item.id, .denied)
    }
    guard availableForForm, owner.window.attachedSheet == nil else {
      return .denied("当前有另一项操作正在确认。请先等待。")
    }
    let revision = permission.revision
    let action: ComputerActionRequest
    do { action = try ComputerActionRequest.parse(fields) } catch {
      return .denied("操作不受支持。请检查应用、按键和观察编号。")
    }
    defer { if active?.id != id { show(id, .denied) } }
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
      guard MacControlAccess.permits(found.bundleId) else {
        return .denied("系统未允许操作此应用，请本人在 Sine 的「电脑」中检查控制设置。")
      }
      if action.action == .press, let i = action.element {
        guard found.elements.indices.contains(i) else { return .denied("控件已失效。") }
        details += " · " + AXWindow.text(found.elements[i], kAXTitleAttribute)
      }
    } else if action.action != .apps {
      guard let name = action.app else { return .denied("需指定一个应用。") }
      // Stop before looking at any protected application's windows.
      if !Self.permitted(name)
        || NSWorkspace.shared.runningApplications.contains(where: {
          ($0.bundleIdentifier == name || $0.localizedName == name)
            && !Self.permitted($0.bundleIdentifier ?? "")
        })
      {
        begin(id, display: display, application: "受保护的应用", action: action.action)
        pause(sensitive: true)
        return .denied("受保护的应用，请本人接管。")
      }
      (app, launch) = destination(name)
      guard app != nil || (launch != nil && action.action == .open) else {
        return .denied("未找到唯一可用的目标应用，或此应用受保护。")
      }
    }
    begin(
      id, display: display,
      application: app?.localizedName ?? launch?.deletingPathExtension().lastPathComponent,
      action: action.action)
    if let app { target = (app.localizedName ?? "应用") + " · " + (app.bundleIdentifier ?? "") }
    if let launch { target = launch.path }
    if action.action == .apps {
      if continuous && MacControlAccess.current == .unavailable {
        return .denied("请本人在 Sine 的「电脑」中检查控制设置。")
      }
    } else if !action.action.usesObservation && (continuous || action.action != .open) {
      guard
        MacControlAccess.permits(
          app?.bundleIdentifier ?? launch.flatMap { Bundle(url: $0)?.bundleIdentifier })
      else {
        return .denied("系统未允许操作此应用，请本人在 Sine 的「电脑」中检查控制设置。")
      }
    }
    if action.action == .screenshot && !CGPreflightScreenCaptureAccess() {
      return .denied("请本人在 Sine 的「电脑」中检查屏幕录制权限。")
    }
    if let app, action.action == .inspect || action.action == .screenshot {
      preparing = (id, run)
      defer { if preparing?.id == id { preparing = nil } }
      do {
        view = try await Task.detached { try ObservedWindow.current(app, run: run) }.value
      } catch is ProtectedComputerStep {
        if preparing?.id == id { pause(sensitive: true) }
        return .denied("受保护的窗口或输入框，请本人接管。")
      } catch { return .denied("请打开普通窗口并离开受保护输入框，再试一次。") }
      guard preparing?.id == id, reviewing == nil, active == nil, inFlight == nil,
        owner.window.attachedSheet == nil,
        owner.privateForm == nil, !disabled, owner.online, owner.paired, !Task.isCancelled
      else { return .denied("此次请求已过期。") }
    }
    guard revision == permission.revision else { return .denied("授权范围已更改，请重新观察。") }
    if continuous {
      return stage(
        id: id, run: run, thread: thread, action: action, app: app, launch: launch, view: view,
        revision: revision, confirmedOnce: false)
    }
    let grant = ComputerWindowGrant(
      action.action, view, run: run, thread: thread, revision: revision)
    if let grant, grants.contains(where: { $0.covers(grant) }) {
      return stage(
        id: id, run: run, thread: thread, action: action, app: app, launch: launch, view: view,
        revision: revision, confirmedOnce: true)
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
    if grant != nil {
      alert.informativeText += "\n\n本轮授权仅对这位助手、这个窗口和当前读取方式生效，最多 10 分钟。点击和输入另行确认。"
      alert.addButton(withTitle: action.action == .inspect ? "本轮可读此窗口" : "本轮可截此窗口")
    }
    reviewing = (id, run, alert)
    show(id, .asking)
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
    let scoped =
      reply.rawValue == NSApplication.ModalResponse.alertFirstButtonReturn.rawValue + 3
      && grant != nil
    guard reply == .alertSecondButtonReturn || scoped, !disabled, permission.revision == revision,
      owner.paired, !Task.isCancelled
    else {
      grants.removeAll { $0.run == run }
      if denied.count > 256 { denied.removeAll() }
      denied.insert(run)
      observations[run] = nil
      return .denied("本人拒绝了电脑操作，请停止。")
    }
    let answer = stage(
      id: id, run: run, thread: thread, action: action, app: app, launch: launch, view: view,
      revision: revision, confirmedOnce: true)
    if scoped, let grant, answer.ok {
      grants.removeAll { $0.run == run && $0.kind == grant.kind }
      grants.append(grant)
      owner.updateComputerButton()
      Task { @MainActor [weak self] in
        try? await Task.sleep(for: .seconds(600))
        self?.grants.removeAll { $0.until <= ProcessInfo.processInfo.systemUptime }
        self?.owner?.updateComputerButton()
      }
    }
    return answer
  }

  private func stage(
    id: String, run: String, thread: String, action: ComputerActionRequest,
    app: NSRunningApplication?, launch: URL?, view: ObservedWindow?,
    revision: UUID, confirmedOnce: Bool
  ) -> ComputerResult {
    guard permission.permitsExecution(revision: revision, confirmedOnce: confirmedOnce),
      availableForForm, owner?.privateForm == nil, !Task.isCancelled
    else {
      return .denied("授权已改变。")
    }
    active = Operation(
      id: id, run: run, thread: thread, action: action, app: app, launch: launch, view: view,
      permissionRevision: revision, confirmedOnce: confirmedOnce, reviewed: Date())
    observations[run] = nil
    show(id, .ready)
    Task { @MainActor [weak self] in
      try? await Task.sleep(nanoseconds: 8_000_000_000)
      if !Task.isCancelled, self?.active?.id == id, self?.inFlight == nil { self?.cancel(id) }
    }
    return ComputerResult(text: "已确认此操作。")
  }

  private func authorized(_ item: Operation) -> Bool {
    guard let owner, owner.privateForm == nil, owner.window.attachedSheet == nil,
      !owner.window.isMiniaturized, owner.window.isVisible, owner.online, owner.paired,
      owner.session.online, !Task.isCancelled
    else { return false }
    if item.action.action == .apps {
      if continuous && MacControlAccess.current == .unavailable { return false }
    } else if continuous || item.action.action != .open {
      let bundle =
        item.app?.bundleIdentifier ?? item.launch.flatMap { Bundle(url: $0)?.bundleIdentifier }
      guard MacControlAccess.permits(bundle) else { return false }
    }
    return permission.permitsExecution(
      revision: item.permissionRevision, confirmedOnce: item.confirmedOnce)
  }

  private func execute(_ id: String) async -> ComputerResult {
    guard inFlight == nil, let item = active, item.id == id,
      Date().timeIntervalSince(item.reviewed) < 8,
      authorized(item)
    else {
      if inFlight == nil && active?.id == id {
        active = nil
        show(id, .denied)
      }
      return .denied("确认已过期。")
    }
    inFlight = id
    show(id, .working)
    defer {
      if active?.id == id { active = nil }
      if inFlight == id { inFlight = nil }
    }
    let mutates = !item.action.action.reads
    if mutates && !permission.beginAction(id, revision: item.permissionRevision) {
      pause()
      return .denied("未能保留操作记录，已暂停。")
    }
    let result = await perform(item)
    guard inFlight == id, active?.id == id, authorized(item) else {
      if mutates { pause() }
      show(id, .denied)
      return .denied("本次电脑操作已停止。")
    }
    if mutates {
      guard result.ok else {
        pause()
        return result
      }
      Task { @MainActor [weak self] in
        try? await Task.sleep(for: .seconds(95))
        if self?.permission.pending == id { self?.pause() }
      }
    }
    show(id, result.ok ? .done : .denied)
    if result.ok { owner?.computerDidAct(thread: item.thread) }
    return result
  }
  private func perform(_ item: Operation) async -> ComputerResult {
    func valid() -> Bool {
      inFlight == item.id && active?.id == item.id && authorized(item)
    }
    do {
      switch item.action.action {
      case .apps:
        let rows = candidates().filter {
          !continuous || MacControlAccess.permits($0.bundleIdentifier)
        }.map {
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
        guard focus.map({ !AXWindow.secured($0) }) ?? true else {
          throw ProtectedComputerStep.requiresOwner
        }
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
        guard let view = item.view, view.run == item.run, let app = item.app,
          Self.permitted(app.bundleIdentifier ?? "")
        else { throw DeskIssue.expired }
        try await ComputerInput.perform(item.action, in: view, on: app, current: valid)
        guard valid() else { throw DeskIssue.expired }
        return ComputerResult(text: "已执行一步，请重新查看应用核对结果。")
      }
    } catch is ProtectedComputerStep {
      if active?.id == item.id { pause(sensitive: true) }
      return .denied("受保护的窗口或输入框，请本人接管。")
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
    session.computer =
      pending
      ? "待确认"
      : computer.needsCheck
        ? "操作待核实"
        : computer.paused
          ? "已暂停" : computer.continuous ? "电脑 · 完整" : computer.readingWindow ? "电脑 · 本轮读取" : "电脑"
  }

  func computerDidAct(thread: String) {
    guard privateForm == nil, paired, online, UUID(uuidString: thread) != nil else { return }
    session.computerBeat = thread
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.8) { [weak self] in
      if self?.session.computerBeat == thread { self?.session.computerBeat = "" }
    }
  }

  @objc func stopComputer() { computer.pause() }
  @objc func showComputer() {
    guard window.attachedSheet == nil, privateForm == nil else { return }
    let alert = NSAlert()
    let paused = computer.paused
    let continuous = computer.continuous
    let revision = computer.permissionRevision
    alert.messageText = paused ? "电脑操作已暂停" : continuous ? "完整电脑操作已开启" : "电脑操作 · 逐次询问"
    let explanation =
      paused
      ? "所有助手均已暂停。恢复后逐次询问，完整权限需重新开启。"
      : continuous
        ? "所有获准使用电脑的助手可持续操作普通应用，窗口文字和截图会发到对应服务商。暂停将撤销完整权限。"
        : "每步操作前，Sine 都会请你核对目标。开启完整电脑操作后，Sine 将不再逐步询问。助手通道仍可能要求批准。"
    if let last = computer.activity {
      alert.informativeText = last.text + "\n\n" + explanation
    } else {
      alert.informativeText = explanation
    }
    let needsCheck = computer.needsCheck
    if needsCheck {
      alert.messageText = "上次电脑操作待核实"
      alert.informativeText = "操作可能已经生效。请先检查目标应用，确认是否已点击、输入或提交。恢复后逐次询问，不会重做上一步。"
    } else if computer.readingWindow {
      alert.informativeText += "\n\n本轮窗口读取已授权。暂停会立即撤销所有窗口授权。"
    }
    alert.addButton(withTitle: "完成")
    alert.addButton(withTitle: needsCheck ? "已核实，恢复询问" : paused ? "恢复询问" : "暂停所有操作")
    let toggle = paused ? nil : alert.addButton(withTitle: continuous ? "改为逐次询问" : "开启完整电脑操作…")
    alert.accessoryView = MacAccessView(enable: continuous ? nil : toggle)
    alert.beginSheetModal(for: window) { [weak self] result in
      guard let self, revision == self.computer.permissionRevision else { return }
      if result == .alertSecondButtonReturn {
        if paused { self.computer.resume(checked: needsCheck) } else { self.computer.pause() }
      } else if !paused && result == .alertThirdButtonReturn {
        if continuous {
          self.computer.resume()
        } else {
          self.reviewContinuous(revision)
        }
      }
    }
  }

  private func reviewContinuous(_ revision: UUID) {
    guard computer.permissionRevision == revision, privateForm == nil else { return }
    let alert = NSAlert()
    alert.alertStyle = .warning
    alert.messageText = "允许所有助手持续操作普通应用？"
    alert.informativeText = """
      从现在起，Codex、Antigravity 和已允许电脑操作的 API 助手都能在系统授权范围内打开应用、读取窗口、截图、点击和输入。操作可能发送消息或修改文件。窗口内容可发给对应服务商，请先关闭敏感页面。

      此选择跨对话和重启生效。系统授权窗口和可识别的密码框仍受保护。普通网页上的隐私内容可能无法识别。各助手自己的审批继续生效。

      随时点「电脑 · 完整」撤销，或在 Sine 按 ⌥⌘. 暂停并撤销。
      """
    alert.addButton(withTitle: "取消")
    alert.addButton(withTitle: "确认开启完整电脑操作")
    alert.beginSheetModal(for: window) { [weak self] choice in
      guard let self, choice == .alertSecondButtonReturn else { return }
      self.computer.enableContinuous(revision: revision)
    }
  }

}
