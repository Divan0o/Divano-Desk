import AppKit
import ApplicationServices

/// System permissions and the owner's Sine preference are independent.
/// On macOS 27.3 a positive legacy query can describe just one permitted app.
enum MacControlAccess: Equatable {
  case unavailable, limited, all

  static var modern: Bool {
    if #available(macOS 27.3, *) { return true }
    return false
  }
  static func classify(any: Bool, all: Bool) -> Self {
    if all { return .all }
    return any ? .limited : .unavailable
  }
  static var current: Self {
    if #available(macOS 27.3, *) {
      let all = trusted(kAXTrustedCheckTargetAllApplications)
      return classify(any: all || AXIsProcessTrusted(), all: all)
    }
    return AXIsProcessTrusted() ? .all : .unavailable
  }
  // Query the actual destination again at use time. This check never asks for a grant.
  static func permits(_ bundle: String?) -> Bool {
    guard let bundle, !bundle.isEmpty else { return false }
    if #available(macOS 27.3, *) {
      return trusted(bundle as CFString)
    }
    return AXIsProcessTrusted()
  }
  @available(macOS 27.3, *)
  private static func trusted(_ target: CFString) -> Bool {
    let options: [String: Any] = [
      kAXTrustedCheckOptionTargetBundleIdentifier as String: target,
      kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: false,
    ]
    return AXIsProcessTrustedWithOptions(options as CFDictionary)
  }
  var label: String {
    switch self {
    case .unavailable: return "待开启"
    case .limited: return "按 App 授权"
    case .all: return Self.modern ? "已允许所有 App" : "已授权"
    }
  }
}

// A sheet stays on screen while the owner uses System Settings. Recheck on
// return, or on explicit refresh. Neither path requests new system permissions.
@MainActor final class MacAccessView: NSView {
  private weak var enable: NSButton?
  private static let granted = NSColor(name: nil) { appearance in
    if appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua {
      return NSColor(srgbRed: 0.32, green: 0.87, blue: 0.63, alpha: 1)
    }
    return NSColor(srgbRed: 0.02, green: 0.42, blue: 0.27, alpha: 1)
  }
  private let control = label("", size: 14, weight: .medium)
  private let screen = label("", size: 14, weight: .medium)
  private let guide = NSTextField(wrappingLabelWithString: "")
  private let readControl: () -> MacControlAccess
  private let readRecording: () -> Bool
  init(
    enable: NSButton?, readControl: @escaping () -> MacControlAccess = { .current },
    readRecording: @escaping () -> Bool = { CGPreflightScreenCaptureAccess() }
  ) {
    self.enable = enable
    self.readControl = readControl
    self.readRecording = readRecording
    super.init(frame: NSRect(x: 0, y: 0, width: 360, height: 167))
    row("控制应用", control, "控制设置", #selector(showAccess), y: 133)
    row("截取窗口", screen, "录屏设置", #selector(showRecording), y: 96)
    let refresh = NSButton(title: "重新检查", target: self, action: #selector(recheck))
    refresh.bezelStyle = .rounded
    refresh.frame = NSRect(x: 250, y: 0, width: 110, height: 32)
    addSubview(refresh)
    guide.font = .systemFont(ofSize: 13)
    guide.textColor = .secondaryLabelColor
    guide.frame = NSRect(x: 4, y: 32, width: 352, height: 57)
    addSubview(guide)
    let stop = label("在 Sine 按 ⌥⌘. 暂停", size: 13, color: .secondaryLabelColor)
    stop.frame = NSRect(x: 4, y: 7, width: 235, height: 20)
    addSubview(stop)
    NotificationCenter.default.addObserver(
      self, selector: #selector(reactivated(_:)), name: NSApplication.didBecomeActiveNotification,
      object: NSApp)
    recheck()
  }
  required init?(coder: NSCoder) { return nil }

  private func row(
    _ title: String, _ value: NSTextField, _ text: String, _ action: Selector, y: CGFloat
  ) {
    let item = label(title, size: 15, weight: .medium)
    item.frame = NSRect(x: 4, y: y + 6, width: 80, height: 23)
    value.frame = NSRect(x: 92, y: y + 6, width: 152, height: 23)
    let button = NSButton(title: text, target: self, action: action)
    button.bezelStyle = .rounded
    button.frame = NSRect(x: 250, y: y, width: 110, height: 32)
    addSubview(item)
    addSubview(value)
    addSubview(button)
  }
  @objc private func reactivated(_ note: Notification) {
    if window?.isVisible == true { recheck() }
  }
  @objc func recheck() {
    let access = readControl()
    let recording = readRecording()
    control.stringValue = access.label
    control.textColor = access == .all ? Self.granted : .labelColor
    screen.stringValue = recording ? "已授权" : "待开启 · 仅截图需要"
    screen.textColor = recording ? Self.granted : .labelColor
    enable?.isEnabled = access != .unavailable
    if access == .limited {
      guide.stringValue = "只可操作系统允许的 App。你可以在「系统与 App 保护覆盖」中核对 Sine 的范围。"
    } else if access == .unavailable {
      let pane = MacControlAccess.modern ? "系统与 App 保护覆盖" : "辅助功能"
      guide.stringValue = "在「" + pane + "」中核对 Sine。若已有条目仍未生效，请在任务结束后重开 Sine。"
    } else {
      guide.stringValue =
        recording ? "系统授权已就绪。助手自己的工具审批仍然生效。" : "控件操作和安全表单不需要录屏。开启录屏后，系统可能要求退出并重新打开 Sine。"
    }
  }
  @objc private func showAccess() {
    if !MacControlAccess.modern && !AXIsProcessTrusted() {
      let key = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
      _ = AXIsProcessTrustedWithOptions([key: true] as CFDictionary)
    }
    openPrivacy("Accessibility")
  }
  @objc private func showRecording() {
    if !readRecording() { _ = CGRequestScreenCaptureAccess() }
    openPrivacy("ScreenCapture")
  }
  private func openPrivacy(_ pane: String) {
    if let url = URL(
      string: "x-apple.systempreferences:com.apple.preference.security?Privacy_" + pane)
    {
      NSWorkspace.shared.open(url)
    }
  }
}
