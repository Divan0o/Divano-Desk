import AppKit
import Network
import SwiftUI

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
final class Workbench: NSObject, NSApplicationDelegate, NSWindowDelegate {
  let service = DeskService()
  let tickets = APITickets()
  var apiTasks: [String: Task<String, Error>] = [:]
  var editingConnection = false
  var privateForm: FormSession?
  lazy var computer = ComputerController(owner: self)
  lazy var computerStrip = ComputerStrip(self)
  var window: NSWindow!
  lazy var session = SineSession(self)
  var desk: NSHostingView<SineHome>!
  var busy = 0
  var paired = false
  private let network = NWPathMonitor()
  private var reachable: Bool?
  var waitingForView = false
  var online = true
  var startupCheck: DispatchWorkItem?
  let body = NSView()
  let overlay = NSView()
  let spinner = NSProgressIndicator()
  let loading = label("正在连接本机工作台…", size: 15, weight: .medium)
  lazy var retry = iconButton(
    "重新连接", symbol: "arrow.clockwise", target: self, action: #selector(reconnect))
  func applicationDidFinishLaunching(_ notification: Notification) {
    installMenu()
    let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
    let rect = NSRect(
      x: 0, y: 0, width: min(screen.width - 48, 1280), height: min(screen.height - 85, 860))
    window = WorkbenchWindow(
      contentRect: rect, styleMask: [.titled, .resizable, .closable, .miniaturizable],
      backing: .buffered, defer: false)
    window.title = "Sine"
    window.titleVisibility = .hidden
    window.titlebarAppearsTransparent = true
    window.titlebarSeparatorStyle = .none
    window.isReleasedWhenClosed = false
    window.isRestorable = false
    window.delegate = self
    window.minSize = NSSize(width: 854, height: 594)
    window.tabbingMode = .disallowed
    updateComputerButton()
    window.contentView = body
    window.center()
    window.setFrameAutosaveName("DeskMain")
    desk = NSHostingView(rootView: SineHome(model: session))
    desk.sizingOptions = []
    NSWorkspace.shared.notificationCenter.addObserver(
      self, selector: #selector(wake), name: NSWorkspace.didWakeNotification, object: nil)
    NSWorkspace.shared.notificationCenter.addObserver(
      self, selector: #selector(willSleep), name: NSWorkspace.willSleepNotification, object: nil)
    network.pathUpdateHandler = { [weak self] path in
      let online = path.status == .satisfied
      Task { @MainActor in
        guard let self else { return }
        if self.paired && self.reachable != online {
          self.service.send(["op": "network", "online": online])
        }
        self.reachable = online
      }
    }
    network.start(queue: .main)
    layout()
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    service.onComputer = { [weak self] request in self?.computer.receive(request) }
    service.onStart = { [weak self] in self?.openLocal() }
    service.onDesktop = { [weak self] event, data in self?.session.receive(event, data) }
    service.onFailure = { [weak self] message in self?.failed(message) }
    service.onConnection = { [weak self] value in
      guard let self else { return }
      self.online = value
      if !value {
        self.session.disconnect()
        self.computer.reset(keepingDenials: true)
      }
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
    session.disconnect()
    service.launch()
  }

  @objc func willSleep() { computer.prepareForSleep() }
  @objc func wake() { if paired { service.send(["op": "wake"]) } }

  func openLocal() {
    loading.stringValue = "正在载入工作台和助手状态…"
    waitingForView = true
    session.hello()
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
    if reachable == false { service.send(["op": "network", "online": false]) }
    overlay.isHidden = true
    spinner.stopAnimation(nil)
    updateGuide()
  }

  func updateGuide() {
    session.online = online && paired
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
    network.cancel()
    session.saveDraft()
    NSWorkspace.shared.notificationCenter.removeObserver(self)
    releaseIntegrations()
    service.stop()
  }
}
