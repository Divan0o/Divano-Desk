import AppKit
import WebKit

#if !SINE_CHECKS
  @main
#endif
@MainActor
struct Launcher {
  static func main() {
    signal(SIGPIPE, SIG_IGN)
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
  let tickets = APITickets()
  var apiTasks: [String: Task<String, Error>] = [:]
  var editingConnection = false
  var privateForm: FormSession?
  lazy var computer = ComputerController(owner: self)
  lazy var computerStrip = ComputerStrip(self)
  var window: NSWindow!
  var desk: WKWebView!
  var busy = 0
  var paired = false
  var waitingForView = false
  var group = DeskContext()
  var online = true
  var startupCheck: DispatchWorkItem?
  var downloads: [ObjectIdentifier: URL] = [:]
  let body = NSView()
  let overlay = NSView()
  let spinner = NSProgressIndicator()
  let loading = label("正在连接本机工作台…", size: 15, weight: .medium)
  let connection = label("正在连接", size: 14, weight: .medium, color: .secondaryLabelColor)
  lazy var retry = iconButton(
    "重新连接", symbol: "arrow.clockwise", target: self, action: #selector(reconnect))
  lazy var computerButton = iconButton(
    "电脑", symbol: "cursorarrow.motionlines", target: self, action: #selector(showComputer))
  lazy var diagnostics = iconButton(
    "体检", symbol: "waveform.path.ecg", target: self, action: #selector(showMaintenance))
  func applicationDidFinishLaunching(_ notification: Notification) {
    installMenu()
    let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
    let rect = NSRect(
      x: 0, y: 0, width: min(screen.width - 48, 1450), height: min(screen.height - 85, 920))
    window = WorkbenchWindow(
      contentRect: rect, styleMask: [.titled, .resizable, .closable, .miniaturizable],
      backing: .buffered, defer: false)
    window.title = "Sine"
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
    window.toolbar = toolbar
    updateComputerButton()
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
    let scale = UserDefaults.standard.double(forKey: "deskTextScale")
    if (1.0...1.5).contains(scale) { desk.pageZoom = scale }
    layout()
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    service.onComputer = { [weak self] request in self?.computer.receive(request) }
    service.onStart = { [weak self] address in self?.openLocal(address) }
    service.onFailure = { [weak self] message in self?.failed(message) }
    service.onConnection = { [weak self] value in
      guard let self else { return }
      self.online = value
      if !value { self.computer.reset(keepingDenials: true) }
      self.updateGuide()
    }
    reconnect()
  }

  private func layout() {
    body.addSubview(computerStrip)
    desk.translatesAutoresizingMaskIntoConstraints = false
    body.addSubview(desk)
    NSLayoutConstraint.activate([
      computerStrip.topAnchor.constraint(equalTo: body.topAnchor),
      computerStrip.leadingAnchor.constraint(equalTo: body.leadingAnchor),
      computerStrip.trailingAnchor.constraint(equalTo: body.trailingAnchor),
      desk.topAnchor.constraint(equalTo: computerStrip.bottomAnchor),
      desk.leadingAnchor.constraint(equalTo: body.leadingAnchor),
      desk.trailingAnchor.constraint(equalTo: body.trailingAnchor),
      desk.bottomAnchor.constraint(equalTo: body.bottomAnchor),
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
      logo, label("Sine", size: 23, weight: .bold), loading, spinner, retry,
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
    releaseIntegrations()
    startupCheck?.cancel()
    loading.stringValue = "正在连接本机工作台…"
    retry.isHidden = true
    spinner.startAnimation(nil)
    overlay.isHidden = false
    paired = false
    online = true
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
    releaseIntegrations()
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
    updateGuide()
  }

  func updateGuide() {
    connection.textColor = online ? .secondaryLabelColor : .systemOrange
    let status = !online ? "连接中断" : busy > 0 ? "\(busy) 个进行中" : "本机已连接"
    connection.stringValue = status
    connection.toolTip = !online ? "请在工作台菜单中重新连接" : "只在本机运行"
    connection.sizeToFit()
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool
  {
    window.makeKeyAndOrderFront(nil)
    return true
  }

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    if (busy > 0 && service.ownsServer) || !apiTasks.isEmpty {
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
    releaseIntegrations()
    service.stop()
  }
}
