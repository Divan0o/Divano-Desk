import AppKit
import ApplicationServices

// Compare a fresh observation after the confirmation. No field contents are part
// of the identity. Window and element handles are also checked by CFEqual.
struct PrivateFieldContext: Equatable {
  let pid: pid_t
  let bundle: String
  let bounds: CGRect
  let title: String
  let label: String
  let rect: CGRect
  let document: URL?

  func validate(_ current: Self, sameWindow: Bool, sameField: Bool, samePage: Bool) throws {
    guard self == current, sameWindow, sameField, samePage else { throw PrivateDestination.changed }
  }
}

// A form is filled by assigning AXValue to one specific, verified empty field.
// There is no fallback to keyboard emulation, pasteboard, scripts or a submit action.
struct PrivateDestination {
  let app: NSRunningApplication
  let window: ObservedWindow
  let field: AXUIElement
  let rect: CGRect
  let label: String
  let document: URL?
  let webArea: AXUIElement?

  static let changed = DeskIssue("输入框、页面或应用已变化，未自动重试。")
  static var noField: DeskIssue { DeskIssue("请选中一个可编辑的空白单行输入框。密码框、地址栏和无法核对的网页不能填写。") }

  static func allowed(_ bundleID: String) -> Bool {
    ComputerController.permitted(bundleID)
      && ![
        "com.apple.finder", "com.apple.mail", "com.apple.messages", "com.apple.ichat",
        "com.apple.shortcuts",
        "com.apple.spotlight", "com.apple.notificationcenterui", "com.apple.dt.xcode",
        "com.microsoft.vscode",
      ].contains(bundleID.lowercased())
  }

  static func origin(_ url: URL) throws -> String {
    guard let c = URLComponents(url: url, resolvingAgainstBaseURL: false),
      c.scheme == "https", c.password == nil, c.user == nil,
      let host = url.host(percentEncoded: true), !host.isEmpty,
      host.range(of: #"^[a-zA-Z0-9.-]+$"#, options: .regularExpression) != nil,
      !host.lowercased().split(separator: ".").contains(where: { $0.hasPrefix("xn--") })
    else { throw DeskIssue("仅支持可核实 HTTPS 域名的网页。请本人检查网址并手动填写。") }
    return "https://" + host.lowercased() + (c.port.map { ":\($0)" } ?? "")
  }

  private static func enclosingPage(_ item: AXUIElement, window: AXUIElement, bundle: String) throws
    -> (URL?, AXUIElement?)
  {
    var page: URL?
    var area: AXUIElement?
    var node: AXUIElement? = item
    let started = ProcessInfo.processInfo.systemUptime
    for _ in 0..<36 {
      guard let current = node, ProcessInfo.processInfo.systemUptime - started < 2 else {
        throw noField
      }
      if CFEqual(window, current) {
        let key = bundle.lowercased()
        if page == nil
          && [
            "chrome", "safari", "chromium", "firefox", "brave", "edgemac", "browser", "vivaldi",
            "opera", "company.thebrowser", "orion",
          ].contains(where: key.contains)
        {
          throw noField
        }
        return (page, area)
      }
      let role = AXWindow.text(current, kAXRoleAttribute)
      guard !AXWindow.secured(current),
        !["AXToolbar", "AXSearchField", "AXMenu", "AXMenuBar", "AXSheet"].contains(role)
      else { throw noField }
      if role == "AXWebArea" {
        guard area == nil, let value = AXWindow.value(current, kAXURLAttribute) else {
          throw noField
        }
        guard let url = (value as? URL) ?? (value as? String).flatMap({ URL(string: $0) }) else {
          throw noField
        }
        _ = try origin(url)
        page = url
        area = current
      }
      node = AXWindow.element(current, kAXParentAttribute)
    }
    throw noField
  }

  static func capture(_ app: NSRunningApplication) throws -> Self {
    let pid = app.processIdentifier
    guard !app.isTerminated, app.isActive, let bundle = app.bundleIdentifier, allowed(bundle),
      NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
    else { throw changed }
    let (root, panel, bounds) = try AXWindow.focused(pid, bundle: bundle)
    guard let item = AXWindow.element(root, kAXFocusedUIElementAttribute),
      !AXWindow.secured(item),
      AXWindow.text(item, kAXRoleAttribute) == kAXTextFieldRole,
      !["AXSearchField", "AXSecureTextField"].contains(AXWindow.text(item, kAXSubroleAttribute)),
      let containing = AXWindow.element(item, kAXWindowAttribute), CFEqual(containing, panel),
      AXWindow.value(item, kAXEnabledAttribute) as? Bool == true,
      AXWindow.value(item, kAXValueAttribute) as? String == ""
    else { throw noField }
    var editable = DarwinBoolean(false)
    guard
      AXUIElementIsAttributeSettable(item, kAXValueAttribute as CFString, &editable) == .success,
      editable.boolValue
    else { throw noField }
    let fieldRect = try AXWindow.frame(item)
    guard bounds.contains(fieldRect) else { throw noField }
    let (page, area) = try enclosingPage(item, window: panel, bundle: bundle)
    let names = [kAXTitleAttribute, kAXDescriptionAttribute, "AXPlaceholderValue"].map {
      AXWindow.text(item, $0)
    }
    let label = String((names.first(where: { !$0.isEmpty }) ?? "空白单行输入框").prefix(72))
    let view = ObservedWindow(
      run: "private", pid: pid, bundleId: bundle, panel: panel, bounds: bounds, elements: [],
      focus: item, title: AXWindow.text(panel, kAXTitleAttribute))
    return Self(
      app: app, window: view, field: item, rect: fieldRect, label: label, document: page,
      webArea: area)
  }
  private var context: PrivateFieldContext {
    PrivateFieldContext(
      pid: window.pid, bundle: window.bundleId, bounds: window.bounds, title: window.title,
      label: label, rect: rect, document: document)
  }
  private func verify() throws {
    let current = try Self.capture(app)
    let samePage: Bool
    switch (current.webArea, webArea) {
    case (.some(let a), .some(let b)): samePage = CFEqual(a, b)
    case (.none, .none): samePage = true
    default: samePage = false
    }
    try context.validate(
      current.context, sameWindow: CFEqual(current.window.panel, window.panel),
      sameField: CFEqual(current.field, field), samePage: samePage)
  }
  @MainActor func deliver(_ fill: SingleFill) throws {
    try verify()
    guard app.isActive, !Task.isCancelled else { throw Self.changed }
    let text = try fill.take()
    guard
      AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, text as CFString)
        == .success
    else {
      throw DeskIssue("应用没有确认接收。请核对输入框，Sine 未重试。")
    }
  }
}
