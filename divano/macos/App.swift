import AppKit
import WebKit

@main
@MainActor
struct Launcher {
  static func main() {
    let app = NSApplication.shared
    let delegate = Workbench()
    app.setActivationPolicy(.regular)
    app.delegate = delegate
    withExtendedLifetime(delegate) { app.run() }
  }
}

@MainActor
final class Workbench: NSObject, NSApplicationDelegate, NSWindowDelegate, NSToolbarDelegate {
  let service = DeskService()
  var window: NSWindow!
  var desk: WKWebView!
  var site: WKWebView?
  var siteID = ""
  var siteLink = DeskPaths.gemini
  var hosts = Set<String>()
  var busy = 0
  var paired = false
  var triedInitialPage = false
  var waitingForView = false
  var group = Walkthrough()
  var split = false
  var online = true
  var siteObservation: NSKeyValueObservation?
  var startupCheck: DispatchWorkItem?
  var downloads: [ObjectIdentifier: URL] = [:]
  let body = NSView()
  let panes = NSStackView()
  let rightPane = NSView()
  let overlay = NSView()
  let spinner = NSProgressIndicator()
  let loading = label("正在连接本机工作台…", size: 15, weight: .medium)
  let stateTitle = label("准备中", size: 13, weight: .semibold, color: .systemTeal)
  let stateDetail = label("", size: 12, color: .secondaryLabelColor)
  let connection = label("正在连接", size: 12, weight: .medium, color: .secondaryLabelColor)
  let originLabel = label(
    "gemini.google.com", size: 12, weight: .medium, color: .secondaryLabelColor)
  lazy var retry = iconButton(
    "重新连接", symbol: "arrow.clockwise", target: self, action: #selector(reconnect))
  lazy var browser = iconButton(
    "用 Chrome 打开", symbol: "arrow.up.right.square", target: self, action: #selector(external))
  lazy var bringBack = iconButton(
    "带回选中文字", symbol: "text.badge.plus", target: self, action: #selector(selection))
  lazy var together = iconButton(
    "并排", symbol: "rectangle.split.2x1", target: self, action: #selector(toggleSplit))
  lazy var goBack = iconButton(
    "返回工作台", symbol: "chevron.backward", target: self, action: #selector(hideSite))
  lazy var guide = iconButton(
    "协作指南", symbol: "questionmark.circle", target: self, action: #selector(help))
  lazy var diagnostics = iconButton("体检", symbol: "waveform.path.ecg", target: self, action: #selector(showMaintenance))
  lazy var tabs = NSSegmentedControl(
    labels: ["工作台", "协作群聊", "Gemini 主聊"], trackingMode: .selectOne, target: self,
    action: #selector(switchTab))
  lazy var bottom = bar([stateTitle, stateDetail, connection])
  lazy var tools = bar([goBack, originLabel, together, browser, bringBack], pad: 12)
  let emerald = NSColor(name: nil) { appearance in
    appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
      ? NSColor(srgbRed: 0.52, green: 0.86, blue: 0.73, alpha: 1)
      : NSColor(srgbRed: 0.02, green: 0.37, blue: 0.27, alpha: 1)
  }
  var showingSite: Bool { site != nil && !rightPane.isHidden }

  func applicationDidFinishLaunching(_ notification: Notification) {
    installMenu()
    let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
    let rect = NSRect(
      x: 0, y: 0, width: min(screen.width - 48, 1450), height: min(screen.height - 85, 920))
    window = NSWindow(
      contentRect: rect, styleMask: [.titled, .resizable, .closable, .miniaturizable],
      backing: .buffered, defer: false)
    window.title = "Divano Desk"
    window.titleVisibility = .visible
    window.isReleasedWhenClosed = false
    window.isRestorable = false
    window.delegate = self
    window.minSize = NSSize(width: 920, height: 610)
    window.tabbingMode = .disallowed
    window.toolbarStyle = .unified
    let toolbar = NSToolbar(identifier: "DivanoDesk")
    toolbar.displayMode = .iconOnly
    toolbar.delegate = self
    toolbar.centeredItemIdentifier = .init("tabs")
    window.toolbar = toolbar
    window.contentView = body
    window.center()
    window.setFrameAutosaveName("DeskMain")
    guard let page = makeDesk() else {
      let alert = NSAlert()
      alert.messageText = "找不到应用内的工作台组件，请重新安装。"
      alert.runModal()
      NSApp.terminate(nil)
      return
    }
    desk = page
    layout()
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    service.onStart = { [weak self] address in self?.openLocal(address) }
    service.onFailure = { [weak self] message in self?.failed(message) }
    service.onConnection = { [weak self] value in
      guard let self else { return }
      self.online = value
      self.updateGuide()
    }
    reconnect()
  }

  private func layout() {
    panes.translatesAutoresizingMaskIntoConstraints = false
    panes.orientation = .horizontal
    panes.spacing = 1
    panes.alignment = .top
    panes.distribution = .fillEqually
    panes.detachesHiddenViews = true
    panes.addArrangedSubview(desk)
    panes.addArrangedSubview(rightPane)
    rightPane.isHidden = true
    body.addSubview(panes)
    body.addSubview(bottom)
    let rule = NSBox()
    rule.boxType = .separator
    rule.translatesAutoresizingMaskIntoConstraints = false
    body.addSubview(rule)
    bottom.distribution = .fill
    tools.distribution = .fill
    stateDetail.setContentHuggingPriority(NSLayoutConstraint.Priority(10), for: .horizontal)
    stateDetail.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    stateTitle.setContentHuggingPriority(.required, for: .horizontal)
    connection.setContentHuggingPriority(.required, for: .horizontal)
    connection.setContentCompressionResistancePriority(.required, for: .horizontal)
    originLabel.setContentHuggingPriority(NSLayoutConstraint.Priority(10), for: .horizontal)
    originLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    rightPane.addSubview(tools)
    tools.spacing = 8
    bringBack.contentTintColor = emerald
    bringBack.toolTip = "仅将你在 Gemini 选中的文字带到导入预览，不会发送。"
    browser.toolTip = "打开已有的 Chrome 登录环境。可手动复制回复并返回本应用粘贴。"
    desk.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      panes.topAnchor.constraint(equalTo: body.topAnchor),
      panes.leadingAnchor.constraint(equalTo: body.leadingAnchor),
      panes.trailingAnchor.constraint(equalTo: body.trailingAnchor),
      panes.bottomAnchor.constraint(equalTo: rule.topAnchor),
      desk.heightAnchor.constraint(equalTo: panes.heightAnchor),
      rightPane.heightAnchor.constraint(equalTo: panes.heightAnchor),
      rule.leadingAnchor.constraint(equalTo: body.leadingAnchor),
      rule.trailingAnchor.constraint(equalTo: body.trailingAnchor),
      rule.bottomAnchor.constraint(equalTo: bottom.topAnchor),
      bottom.bottomAnchor.constraint(equalTo: body.bottomAnchor),
      bottom.leadingAnchor.constraint(equalTo: body.leadingAnchor),
      bottom.trailingAnchor.constraint(equalTo: body.trailingAnchor),
      bottom.heightAnchor.constraint(equalToConstant: 43),
      tools.topAnchor.constraint(equalTo: rightPane.topAnchor),
      tools.leadingAnchor.constraint(equalTo: rightPane.leadingAnchor),
      tools.trailingAnchor.constraint(equalTo: rightPane.trailingAnchor),
      tools.heightAnchor.constraint(equalToConstant: 46),
    ])
    pin(overlay, in: body)
    overlay.wantsLayer = true
    overlay.layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor
    let logo = NSImageView()
    logo.image = NSApp.applicationIconImage
    logo.imageScaling = .scaleProportionallyUpOrDown
    logo.heightAnchor.constraint(equalToConstant: 80).isActive = true
    spinner.style = .spinning
    spinner.controlSize = .small
    spinner.isDisplayedWhenStopped = false
    let stack = NSStackView(views: [
      logo, label("Divano Desk", size: 23, weight: .bold), loading, spinner, retry,
    ])
    stack.orientation = .vertical
    stack.alignment = .centerX
    stack.spacing = 13
    stack.translatesAutoresizingMaskIntoConstraints = false
    overlay.addSubview(stack)
    NSLayoutConstraint.activate([
      stack.centerXAnchor.constraint(equalTo: overlay.centerXAnchor),
      stack.centerYAnchor.constraint(equalTo: overlay.centerYAnchor),
    ])
  }

  @objc func reconnect() {
    startupCheck?.cancel()
    loading.stringValue = "正在连接本机工作台…"
    retry.isHidden = true
    spinner.startAnimation(nil)
    overlay.isHidden = false
    paired = false
    online = true
    tabs.isEnabled = false
    service.launch()
  }

  func openLocal(_ address: URL) {
    loading.stringValue = "正在载入工作台和助手状态…"
    waitingForView = true
    desk.load(URLRequest(url: address, cachePolicy: .reloadIgnoringLocalCacheData))
    startupCheck?.cancel()
    let check = DispatchWorkItem { [weak self] in
      if self?.waitingForView == true { self?.failed("工作台尚未就绪。请重新连接，已有会话会保留。") }
    }
    startupCheck = check
    DispatchQueue.main.asyncAfter(deadline: .now() + 45, execute: check)
  }

  func failed(_ message: String) {
    startupCheck?.cancel()
    waitingForView = false
    online = false
    if !paired {
      loading.stringValue = message
      retry.isHidden = false
      spinner.stopAnimation(nil)
      overlay.isHidden = false
    }
    updateGuide()
  }

  func connected() {
    startupCheck?.cancel()
    waitingForView = false
    paired = true
    online = true
    overlay.isHidden = true
    spinner.stopAnimation(nil)
    tabs.isEnabled = true
    if !triedInitialPage && desk.url?.path == "/" && (desk.url?.fragment ?? "").isEmpty {
      triedInitialPage = true
      publish(["type": "go", "id": "team"])
    }
    updateGuide()
  }

  func updateGuide() {
    let tip = group.tip
    tabs.selectedSegment = showingSite ? 2 : (group.isGroup ? 1 : 0)
    stateTitle.textColor = ["check", "approval"].contains(group.stage) ? .systemOrange : emerald
    stateTitle.stringValue = tip.0
    stateDetail.stringValue = tip.1
    if showingSite && !split {
      stateTitle.stringValue = "Gemini 官网"
      stateDetail.stringValue =
        hosts.contains(siteID)
        ? "在官网粘贴并发送。回复后选中文字，点击右上角按钮带回群聊。"
        : "使用你的 Google 账号。登录受限时可选「用 Chrome 打开」。"
    }
    connection.textColor = online ? .secondaryLabelColor : .systemOrange
    connection.stringValue = !online ? "本机连接中断" : busy > 0 ? "\(busy) 个任务进行中" : "本机已连接"
    if !online {
      stateTitle.stringValue = "连接中断"
      stateDetail.stringValue = "保留当前内容。恢复后先核对原会话，必要时使用「工作台 → 重新连接」。"
    }
    stateDetail.toolTip = stateDetail.stringValue
    if showingSite {
      bringBack.isHidden = !hosts.contains(siteID)
      bringBack.isEnabled = online && DeskPaths.chat(site?.url) != nil
      goBack.title = hosts.contains(siteID) ? "返回群聊" : "返回工作台"
      together.title = split ? "单窗" : "并排"
      together.isHidden = window.frame.width < 1180
      originLabel.isHidden = split
    }
  }

  func windowDidResize(_ notification: Notification) {
    guard desk != nil, showingSite else { return }
    if split && window.frame.width < 1180 {
      split = false
      desk.isHidden = true
    }
    updateGuide()
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool
  {
    window.makeKeyAndOrderFront(nil)
    return true
  }

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    if busy > 0 && service.ownsServer {
      let dialog = NSAlert()
      dialog.messageText = "还有任务在执行或等待审批"
      dialog.informativeText = "退出会关闭应用启动的本机服务，可能中断未完成的任务。关闭窗口可以让工作台继续运行。"
      dialog.addButton(withTitle: "继续运行")
      dialog.addButton(withTitle: "退出应用")
      if dialog.runModal() != .alertSecondButtonReturn { return .terminateCancel }
    }
    return .terminateNow
  }

  func applicationWillTerminate(_ notification: Notification) {
    service.stop()
  }
}
