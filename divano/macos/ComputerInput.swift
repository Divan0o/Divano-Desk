import AppKit
import ApplicationServices

@MainActor
enum ComputerInput {
  // Each short chunk goes through the same live permission and focus check as a key press.
  static func typeChunks(_ text: String, send: ([UniChar]) throws -> Void) async throws {
    var units: [UniChar] = []
    for scalar in text.unicodeScalars {
      let next = Array(scalar.utf16)
      if units.count + next.count > 18 {
        try send(units)
        try await Task.sleep(nanoseconds: 12_000_000)
        units = []
      }
      units.append(contentsOf: next)
    }
    if !units.isEmpty { try send(units) }
  }
  static func perform(
    _ p: ComputerActionRequest, in view: ObservedWindow, on app: NSRunningApplication,
    current: () -> Bool
  ) async throws {
    guard current(), !app.isTerminated, app.activate(options: []) else {
      throw DeskIssue("无法激活应用。")
    }
    for _ in 0..<24 where !app.isActive {
      guard current() else { throw DeskIssue.expired }
      try await Task.sleep(nanoseconds: 25_000_000)
    }
    let root = try view.verified(app)
    func check() throws {
      try Task.checkCancellation()
      guard current(), app.isActive, !app.isTerminated,
        NSWorkspace.shared.frontmostApplication?.processIdentifier == view.pid,
        MacControlAccess.permits(view.bundleId),
        let window = AXWindow.element(root, kAXFocusedWindowAttribute),
        CFEqual(window, view.panel)
      else { throw DeskIssue("前台窗口或授权已改变，已停止。") }
      if let focus = AXWindow.element(root, kAXFocusedUIElementAttribute), AXWindow.secured(focus) {
        throw ProtectedComputerStep.requiresOwner
      }
    }
    try check()
    func keyboardFocus() throws {
      try check()
      guard let focus = AXWindow.element(root, kAXFocusedUIElementAttribute),
        !AXWindow.secured(focus),
        let seen = view.focus, CFEqual(focus, seen),
        let window = AXWindow.element(focus, kAXWindowAttribute), CFEqual(window, view.panel)
      else { throw DeskIssue("输入焦点已改变，或目标是受保护输入框。") }
    }
    let source = CGEventSource(stateID: .privateState)
    func key(_ code: CGKeyCode, flags: CGEventFlags = [], units: [UniChar] = []) throws {
      try keyboardFocus()
      guard let down = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: true),
        let up = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false)
      else { throw DeskIssue.invalid }
      for event in [down, up] {
        event.flags = flags
        if !units.isEmpty {
          event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
        }
        event.postToPid(view.pid)
      }
    }
    func mouse(_ type: CGEventType, _ point: CGPoint, count: Int = 1, button: CGMouseButton = .left)
      throws
    {
      guard
        let event = CGEvent(
          mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: button
        )
      else { throw DeskIssue.invalid }
      event.flags = []
      event.setIntegerValueField(.mouseEventClickState, value: Int64(count))
      event.postToPid(view.pid)
    }
    switch p.action {
    case .press:
      guard let index = p.element, view.elements.indices.contains(index) else {
        throw DeskIssue.invalid
      }
      let element = view.elements[index]
      guard !AXWindow.secured(element) else { throw ProtectedComputerStep.requiresOwner }
      guard let window = AXWindow.element(element, kAXWindowAttribute),
        CFEqual(window, view.panel),
        AXUIElementPerformAction(element, kAXPressAction as CFString) == .success
      else { throw DeskIssue("无法按下这个控件，请重新查看窗口。") }
    case .key:
      guard let name = p.key, let code = ComputerActionRequest.keys[name] else {
        throw DeskIssue.invalid
      }
      let flags: CGEventFlags =
        name.hasPrefix("cmd+") ? .maskCommand : name.hasPrefix("shift+") ? .maskShift : []
      try key(code, flags: flags)
    case .type:
      guard let text = p.text else { throw DeskIssue.invalid }
      try await typeChunks(text) { try key(0, units: $0) }
    case .move, .click, .double_click, .right_click, .drag, .scroll:
      let point = try view.point(p.x, p.y)
      let destination = p.action == .drag ? try view.point(p.toX, p.toY) : point
      try check()
      switch p.action {
      case .move: try mouse(.mouseMoved, point)
      case .scroll:
        guard let delta = p.delta,
          let event = CGEvent(
            scrollWheelEvent2Source: source, units: .line, wheelCount: 1, wheel1: Int32(-delta),
            wheel2: 0, wheel3: 0)
        else { throw DeskIssue.invalid }
        event.location = point
        event.postToPid(view.pid)
      case .drag:
        var position = point
        try mouse(.leftMouseDown, point)
        defer { try? mouse(.leftMouseUp, position) }
        for step in 1...15 {
          try await Task.sleep(nanoseconds: 14_000_000)
          try check()
          let fraction = CGFloat(step) / 15
          position = CGPoint(
            x: point.x + (destination.x - point.x) * fraction,
            y: point.y + (destination.y - point.y) * fraction)
          try mouse(.leftMouseDragged, position)
        }
      case .right_click:
        try mouse(.rightMouseDown, point, button: .right)
        try mouse(.rightMouseUp, point, button: .right)
      default:
        try mouse(.leftMouseDown, point)
        try mouse(.leftMouseUp, point)
        if p.action == .double_click {
          try await Task.sleep(nanoseconds: 50_000_000)
          try check()
          _ = try view.point(p.x, p.y)
          try mouse(.leftMouseDown, point, count: 2)
          try mouse(.leftMouseUp, point, count: 2)
        }
      }
    default: throw DeskIssue.invalid
    }
  }
}
