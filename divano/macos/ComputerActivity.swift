import AppKit
import SwiftUI

// This is a display-only projection. The controller owns permission, the
// observed window, the request, and all input. None of those enter this model.
struct ComputerOperators {
  private var names: [UUID: (String, String)] = [:]

  mutating func replace(_ rows: [DeskObject]) {
    names.removeAll()
    guard rows.count <= 1024 else { return }
    var conflicted = Set<UUID>()
    for row in rows {
      guard let raw = row["thread"] as? String, let thread = UUID(uuidString: raw),
        let product = row["product"] as? String, ["api", "antigravity", "codex"].contains(product),
        let name = row["alias"] as? String, !name.isEmpty, name.utf16.count <= 30,
        !name.contains("@"), !name.contains("＠"), Self.alias(name) == name
      else { continue }
      if names[thread] != nil { conflicted.insert(thread) }
      names[thread] = (product, name)
    }
    for id in conflicted { names[id] = nil }
  }
  // Profile validation checks exact RGI sequences. At this display boundary
  // allow only joiners between pictographs, keeping the ordinary control and
  // whitespace checks on everything else, including the application name.
  private static let pictograph =
    #"(?:\p{Emoji_Modifier_Base}\p{Emoji_Modifier}|\p{Extended_Pictographic}\uFE0F|[\p{Extended_Pictographic}&&\p{Emoji_Presentation}])"#
  static func alias(_ text: String) -> String? {
    guard text.unicodeScalars.contains("\u{200D}") else { return plain(text) }
    let checked = text.replacingOccurrences(
      of: #"\#(pictograph)(?:\u200D\#(pictograph))+"#, with: "●", options: .regularExpression
    )
    return plain(checked) == nil ? nil : text
  }
  static func plain(_ text: String) -> String? {
    guard text == text.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty,
      text.unicodeScalars.allSatisfy({
        !CharacterSet.controlCharacters.union(.newlines).contains($0)
          && $0.properties.generalCategory != .format
      })
    else { return nil }
    return text
  }
  func label(thread: String, product: String) -> String {
    let fallback = product == "codex" ? "Codex" : product == "antigravity" ? "Antigravity" : "API"
    guard let id = UUID(uuidString: thread), let (origin, name) = names[id], origin == product,
      name != fallback
    else { return fallback }
    return name + " · " + fallback
  }
}

struct ComputerActivity {
  enum Phase: String {
    case preparing = "核对中"
    case asking = "待你确认"
    case ready = "已批准"
    case working = "操作中"
    case done = "最近一步"
    case denied = "已拦截"
    case stopped = "已接管"
    case protected = "请你接管"

    var live: Bool {
      switch self {
      case .preparing, .asking, .ready, .working: return true
      default: return false
      }
    }
    var paused: Bool { self == .stopped || self == .protected }
  }
  let id: String
  let actor: String
  let target: String
  let action: ComputerAction
  var phase: Phase
  init(
    id: String, actor: String, applicationName: String?, action: ComputerAction,
    phase: Phase = .preparing
  ) {
    self.id = id
    self.actor = ComputerOperators.alias(actor).map { String($0.prefix(52)) } ?? "当前助手"
    self.action = action
    self.phase = phase
    if action == .apps {
      target = "可用应用"
    } else if let name = applicationName, ComputerOperators.plain(name) != nil, !name.contains("/"),
      !name.contains("\\")
    {
      target = String(name.prefix(42))
    } else {
      target = "目标应用"
    }
  }
  var subtitle: String { actor + "   →   " + target + "   ·   " + action.label }
  var text: String { phase.rawValue + "　" + subtitle }
  // A delayed result cannot erase a manual stop or supersede a newer operation.
  mutating func transition(id expected: String, to next: Phase) -> Bool {
    guard expected == id, !phase.paused,
      next.paused || (phase.live && (next != .done || phase == .working))
    else { return false }
    phase = next
    return true
  }
}

enum ProtectedComputerStep: Error { case requiresOwner }

// A compact native strip above the conversation stays separate from chat content.
// A temporary menu bar item keeps the stop control reachable in the other app.
@MainActor final class ComputerStrip: NSView {
  private let dot = NSImageView(
    image: NSImage(systemSymbolName: "circle.fill", accessibilityDescription: nil)!)
  private let state = label("", size: 14, weight: .semibold)
  private let detail = label("", size: 15, weight: .medium)
  private lazy var takeover = iconButton(
    "我来接管", symbol: "stop.fill", target: self, action: #selector(stop))
  private lazy var dismiss = NSButton(
    image: NSImage(systemSymbolName: "xmark", accessibilityDescription: "关闭最近一步")!, target: self,
    action: #selector(hideStep))
  private let menuBar: NSStatusBar?
  private var item: NSStatusItem?
  private var timer: Task<Void, Never>?
  private weak var owner: Workbench?
  private var displayed: ComputerActivity?
  private lazy var height = heightAnchor.constraint(equalToConstant: 0)

  init(_ desk: Workbench, menuBar: NSStatusBar? = .system) {
    self.menuBar = menuBar
    super.init(frame: .zero)
    owner = desk
    wantsLayer = true
    translatesAutoresizingMaskIntoConstraints = false
    let bar = NSStackView(views: [dot, state, detail, takeover, dismiss])
    bar.translatesAutoresizingMaskIntoConstraints = false
    bar.orientation = .horizontal
    bar.alignment = .centerY
    dot.imageScaling = .scaleProportionallyDown
    dot.widthAnchor.constraint(equalToConstant: 10).isActive = true
    bar.setCustomSpacing(7, after: dot)
    bar.spacing = 15
    bar.distribution = .fill
    addSubview(bar)
    detail.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    detail.setContentHuggingPriority(.defaultLow, for: .horizontal)
    state.setContentCompressionResistancePriority(.required, for: .horizontal)
    dismiss.isBordered = false
    dismiss.toolTip = "关闭最近一步"
    takeover.contentTintColor = .labelColor
    takeover.toolTip = "暂停所有助手的电脑操作，撤销持续授权"
    NSLayoutConstraint.activate([
      height, bar.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 18),
      bar.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -15),
      bar.centerYAnchor.constraint(equalTo: centerYAnchor),
    ])
    isHidden = true
  }
  required init?(coder: NSCoder) { nil }
  override func updateLayer() {
    let urgent =
      displayed?.phase == .asking || displayed?.phase == .protected || displayed?.phase == .denied
    let tint =
      urgent
      ? NSColor(Ink.green)
      : displayed?.phase == .stopped ? NSColor.secondaryLabelColor : NSColor(Ink.sub)
    dot.contentTintColor = tint
    layer?.backgroundColor =
      NSColor.windowBackgroundColor.blended(withFraction: 0.08, of: tint)?.cgColor
  }
  override var wantsUpdateLayer: Bool { true }
  @objc private func stop() { owner?.stopComputer() }
  @objc private func hideStep() { show(nil) }
  func show(_ value: ComputerActivity?) {
    timer?.cancel()
    timer = nil
    displayed = value
    let visible = value != nil
    height.constant = visible ? 44 : 0
    isHidden = !visible
    if value == nil || value?.phase.paused == true, let item {
      menuBar?.removeStatusItem(item)
      self.item = nil
    }
    guard let value else {
      state.stringValue = ""
      detail.stringValue = ""
      detail.toolTip = nil
      return
    }
    state.stringValue = value.phase.rawValue
    detail.stringValue = value.subtitle
    detail.toolTip = value.text
    dismiss.isHidden = value.phase.live
    takeover.isHidden = value.phase.paused
    needsDisplay = true
    if !value.phase.paused {
      if item == nil {
        item = menuBar?.statusItem(withLength: NSStatusItem.variableLength)
      }
      if let button = item?.button {
        let image = NSImage(systemSymbolName: "stop.circle.fill", accessibilityDescription: nil)
        image?.isTemplate = true
        button.image = image
        button.imagePosition = .imageLeading
        button.title = " 接管"
        button.target = self
        button.action = #selector(stop)
        button.toolTip = "Sine · " + value.text + "\n点此暂停所有助手的电脑操作"
        button.setAccessibilityLabel("接管 Sine 电脑操作，" + value.text)
      }
    }
    if !value.phase.live && !value.phase.paused {
      timer = Task { @MainActor [weak self] in
        try? await Task.sleep(nanoseconds: 18_000_000_000)
        if !Task.isCancelled, self?.displayed?.id == value.id { self?.show(nil) }
      }
    }
  }
}
