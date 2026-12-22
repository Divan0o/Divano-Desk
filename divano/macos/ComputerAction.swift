import AppKit
import ApplicationServices
import ScreenCaptureKit

enum ComputerAction: String, Decodable {
  case apps, open, inspect, screenshot, press, click, double_click, right_click, move, drag, scroll,
    type, key
  var reads: Bool { self == .apps || self == .inspect || self == .screenshot }
  var usesObservation: Bool { !reads && self != .open }
  var label: String {
    switch self {
    case .apps: return "查看可用应用"
    case .open: return "打开或切换应用"
    case .inspect: return "读取前方窗口文字和控件"
    case .screenshot: return "截取一个窗口"
    case .press: return "按下控件"
    case .click: return "单击"
    case .double_click: return "双击"
    case .right_click: return "右键单击"
    case .move: return "移动指针"
    case .drag: return "拖动"
    case .scroll: return "滚动"
    case .type: return "输入文字"
    case .key: return "按键"
    }
  }
}

struct ComputerActionRequest: Decodable {
  let action: ComputerAction
  var app: String?
  var observation: String?
  var element: Int?
  var x: Int?
  var y: Int?
  var toX: Int?
  var toY: Int?
  var delta: Int?
  var text: String?
  var key: String?

  static let keys: [String: CGKeyCode] = [
    "return": 36, "escape": 53, "tab": 48, "shift+tab": 48, "backspace": 51, "space": 49,
    "up": 126, "down": 125, "left": 123, "right": 124, "home": 115, "end": 119,
    "pageup": 116, "pagedown": 121, "cmd+a": 0, "cmd+f": 3, "cmd+z": 6,
  ]
  static func parse(_ payload: DeskObject) throws -> Self {
    guard
      Set(payload.keys).isSubset(of: [
        "action", "app", "observation", "element", "x", "y", "toX", "toY", "delta", "text", "key",
      ])
    else { throw DeskIssue.invalid }
    let p = try deskDecode(Self.self, payload)
    let invalid = DeskIssue("操作参数无效，请重新查看目标窗口。")
    if p.action.usesObservation {
      guard let obs = p.observation, UUID(uuidString: obs) != nil else { throw invalid }
    }
    let expectedFieldCount: Int
    switch p.action {
    case .open, .inspect, .screenshot:
      guard let app = p.app, !app.isEmpty, app.unicodeScalars.count <= 100,
        app.range(of: #"^[\p{L}\p{M}\p{N}][- ._+\p{L}\p{M}\p{N}]*$"#, options: .regularExpression)
          != nil
      else { throw invalid }
      expectedFieldCount = 2
    case .press:
      guard let i = p.element, (0..<200).contains(i) else { throw invalid }
      expectedFieldCount = 3
    case .click, .double_click, .right_click, .move, .drag, .scroll:
      for coordinate in (p.action == .drag ? [p.x, p.y, p.toX, p.toY] : [p.x, p.y]) {
        guard let v = coordinate, (0...1000).contains(v) else { throw invalid }
      }
      if p.action == .scroll {
        guard let delta = p.delta, (-30...30).contains(delta), delta != 0 else { throw invalid }
        expectedFieldCount = 5
      } else {
        expectedFieldCount = p.action == .drag ? 6 : 4
      }
    case .key:
      guard let key = p.key, Self.keys[key] != nil else { throw invalid }
      expectedFieldCount = 3
    case .type:
      guard let text = p.text, !text.isEmpty, text.utf16.count <= 2000,
        text.unicodeScalars.allSatisfy({
          !CharacterSet.controlCharacters.union(.newlines).contains($0)
            && $0.properties.generalCategory != .format
        })
      else { throw DeskIssue("只支持 1 至 2,000 个字符的单行输入。请单独申请回车。") }
      expectedFieldCount = 3
    case .apps:
      expectedFieldCount = 1
    }
    guard payload.count == expectedFieldCount else { throw invalid }
    return p
  }

  var details: String {
    switch action {
    case .key: return key ?? ""
    case .type: return text ?? ""
    case .press: return "控件 \(element ?? -1)"
    case .click, .double_click, .right_click, .move, .scroll, .drag:
      var detail = "窗口位置 \(x ?? 0) ‰ × \(y ?? 0) ‰"
      if let toX, let toY, action == .drag { detail += " → \(toX) ‰ × \(toY) ‰" }
      if let delta, action == .scroll {
        detail += " · 向" + (delta > 0 ? "下" : "上") + " \(abs(delta)) 行"
      }
      return detail
    default: return ""
    }
  }
}

enum AXWindow {
  static func value(_ item: AXUIElement, _ attribute: String) -> CFTypeRef? {
    var result: CFTypeRef?
    guard AXUIElementCopyAttributeValue(item, attribute as CFString, &result) == .success else {
      return nil
    }
    return result
  }
  static func element(_ item: AXUIElement, _ attribute: String) -> AXUIElement? {
    guard let ref = value(item, attribute), CFGetTypeID(ref) == AXUIElementGetTypeID() else {
      return nil
    }
    return (ref as! AXUIElement)
  }
  static func text(_ item: AXUIElement, _ attribute: String) -> String {
    guard let text = value(item, attribute) as? String else { return "" }
    return String(text.prefix(150)).replacingOccurrences(of: "\n", with: " ")
  }
  static func secured(_ item: AXUIElement) -> Bool {
    let subrole = text(item, kAXSubroleAttribute)
    return subrole == kAXSecureTextFieldSubrole
      || (value(item, "AXProtectedContent") as? Bool) == true
  }
  static func frame(_ element: AXUIElement) throws -> CGRect {
    var at = CGPoint.zero
    var size = CGSize.zero
    guard let rawPoint = value(element, kAXPositionAttribute),
      let rawSize = value(element, kAXSizeAttribute),
      CFGetTypeID(rawPoint) == AXValueGetTypeID(), CFGetTypeID(rawSize) == AXValueGetTypeID(),
      AXValueGetValue((rawPoint as! AXValue), .cgPoint, &at),
      AXValueGetValue((rawSize as! AXValue), .cgSize, &size),
      size.width > 1, size.height > 1
    else { throw DeskIssue("无法确认窗口范围，请重新观察。") }
    return CGRect(origin: at, size: size)
  }
  static func focused(_ pid: pid_t, bundle: String) throws -> (AXUIElement, AXUIElement, CGRect) {
    guard MacControlAccess.permits(bundle) else { throw DeskIssue("系统未允许 Sine 操作此应用。") }
    let root = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(root, 0.5)
    guard let panel = element(root, kAXFocusedWindowAttribute) else {
      throw DeskIssue("未找到可操作的前方窗口，请先打开应用。")
    }
    guard !secured(panel), text(panel, kAXSubroleAttribute) != "AXSystemDialog" else {
      throw ProtectedComputerStep.requiresOwner
    }
    return (root, panel, try frame(panel))
  }
  static func outline(_ panel: AXUIElement) throws -> ([AXUIElement], String) {
    var items: [AXUIElement] = []
    var lines: [String] = []
    var visited = 0
    let start = ProcessInfo.processInfo.systemUptime
    func visit(_ node: AXUIElement, _ depth: Int) {
      guard depth <= 12, visited < 300, items.count < 160,
        ProcessInfo.processInfo.systemUptime - start < 3.5
      else { return }
      visited += 1
      guard !secured(node) else { return }
      let role = text(node, kAXRoleAttribute)
      let label = [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute].map {
        text(node, $0)
      }.filter { !$0.isEmpty }.joined(separator: " · ")
      if !label.isEmpty
        || ["AXButton", "AXTextField", "AXCheckBox", "AXTextArea", "AXLink", "AXPopUpButton"]
          .contains(role)
      {
        lines.append("\(items.count) \(role) " + String(label.prefix(180)))
        items.append(node)
      }
      var children: CFArray?
      if AXUIElementCopyAttributeValues(node, kAXChildrenAttribute as CFString, 0, 70, &children)
        == .success,
        let nodes = children as? [AXUIElement]
      {
        for child in nodes { visit(child, depth + 1) }
      }
    }
    visit(panel, 0)
    return (items, String(lines.joined(separator: "\n").prefix(7000)))
  }
}

struct ObservedWindow {
  let id = UUID().uuidString.lowercased()
  let run: String
  let date = Date()
  let pid: pid_t
  let bundleId: String
  let panel: AXUIElement
  let bounds: CGRect
  let elements: [AXUIElement]
  let focus: AXUIElement?
  let title: String

  static func current(_ app: NSRunningApplication, run: String) throws -> Self {
    guard !app.isTerminated, let bundle = app.bundleIdentifier else { throw DeskIssue.expired }
    let pid = app.processIdentifier
    let (root, panel, rect) = try AXWindow.focused(pid, bundle: bundle)
    let focused = AXWindow.element(root, kAXFocusedUIElementAttribute)
    guard focused.map({ !AXWindow.secured($0) }) ?? true else {
      throw ProtectedComputerStep.requiresOwner
    }
    return Self(
      run: run, pid: pid, bundleId: bundle, panel: panel, bounds: rect, elements: [],
      focus: focused, title: AXWindow.text(panel, kAXTitleAttribute))
  }

  func verified(_ app: NSRunningApplication) throws -> AXUIElement {
    guard !app.isTerminated, app.processIdentifier == pid, app.bundleIdentifier == bundleId,
      Date().timeIntervalSince(date) < 150
    else { throw DeskIssue.expired }
    let (root, current, rect) = try AXWindow.focused(pid, bundle: bundleId)
    guard CFEqual(current, panel), rect.equalTo(bounds),
      AXWindow.text(current, kAXTitleAttribute) == title
    else { throw DeskIssue("窗口已改变，请重新观察。") }
    guard
      AXWindow.element(root, kAXFocusedUIElementAttribute).map({ !AXWindow.secured($0) }) ?? true
    else { throw ProtectedComputerStep.requiresOwner }
    return root
  }

  func point(_ x: Int?, _ y: Int?) throws -> CGPoint {
    guard let x, let y else { throw DeskIssue.invalid }
    let pt = CGPoint(
      x: bounds.minX + CGFloat(x) * (bounds.width - 1) / 1000,
      y: bounds.minY + CGFloat(y) * (bounds.height - 1) / 1000)
    var hit: AXUIElement?
    guard bounds.contains(pt),
      AXUIElementCopyElementAtPosition(
        AXUIElementCreateSystemWide(), Float(pt.x), Float(pt.y), &hit) == .success, let hit,
      let window = AXWindow.element(hit, kAXWindowAttribute),
      CFEqual(window, panel)
    else { throw DeskIssue("指定位置不属于已确认的窗口，已停止。") }
    guard !AXWindow.secured(hit) else { throw ProtectedComputerStep.requiresOwner }
    return pt
  }
}

enum MacWindowCapture {
  static func capture(_ pid: pid_t, bounds: CGRect, title: String) async throws -> String {
    guard CGPreflightScreenCaptureAccess() else { throw DeskIssue("请先在 macOS 中允许 Sine 录制屏幕。") }
    let available = try await SCShareableContent.excludingDesktopWindows(
      true, onScreenWindowsOnly: true)
    let windows = available.windows.filter {
      $0.owningApplication?.processID == pid && $0.windowLayer == 0
        && $0.frame.integral.equalTo(bounds.integral)
    }
    let matches =
      windows.count == 1 ? windows : windows.filter { $0.title == title && !title.isEmpty }
    guard matches.count == 1, let item = matches.first else {
      throw DeskIssue("无法唯一匹配当前窗口，请重试。")
    }
    let config = SCStreamConfiguration()
    let scale = min(1.5, 1600 / max(bounds.width, bounds.height))
    config.width = max(2, Int(bounds.width * scale))
    config.height = max(2, Int(bounds.height * scale))
    config.showsCursor = false
    config.ignoreShadowsSingleWindow = true
    let image = try await SCScreenshotManager.captureImage(
      contentFilter: SCContentFilter(desktopIndependentWindow: item), configuration: config)
    guard
      let data = NSBitmapImageRep(cgImage: image).representation(
        using: .jpeg, properties: [.compressionFactor: 0.83]), data.count < 3_400_000
    else { throw DeskIssue("截图过大，请缩小窗口。") }
    return data.base64EncodedString()
  }
}
