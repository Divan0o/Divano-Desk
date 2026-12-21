import AppKit
import SwiftUI

// Keep IME composition, undo, selection and native line wrapping intact while streaming.
final class SineTextView: NSTextView {
  var onCommit: (() -> Void)?
  var onSkillKey: ((UInt16) -> Bool)?
  private(set) var pasting = false
  override func paste(_ sender: Any?) {
    guard isEditable else { return }
    pasting = true
    defer { pasting = false }
    super.paste(sender)
  }
  override func pasteAsPlainText(_ sender: Any?) {
    guard isEditable else { return }
    pasting = true
    defer { pasting = false }
    super.pasteAsPlainText(sender)
  }
  override func keyDown(with event: NSEvent) {
    if isEditable && !hasMarkedText(),
      event.modifierFlags.intersection([.shift, .option, .control, .command]).isEmpty,
      onSkillKey?(event.keyCode) == true
    {
      return
    }
    if (event.keyCode == 36 || event.keyCode == 76) && !hasMarkedText() {
      if !isEditable { return }
      if event.modifierFlags.contains(.shift) || event.modifierFlags.contains(.option) {
        insertNewlineIgnoringFieldEditor(nil)
        return
      }
      if !event.isARepeat { onCommit?() }
      return
    }
    super.keyDown(with: event)
  }
}
struct SineEditor: NSViewRepresentable {
  @ObservedObject var model: SineSession
  @Binding var height: CGFloat
  let fontSize: CGFloat
  func makeCoordinator() -> Coordinator { Coordinator(self) }
  func makeNSView(context: Context) -> NSScrollView {
    let scroll = NSScrollView()
    scroll.drawsBackground = false
    scroll.borderType = .noBorder
    scroll.hasVerticalScroller = true
    scroll.autohidesScrollers = true
    let text = SineTextView(frame: .zero)
    text.isRichText = false
    text.importsGraphics = false
    text.isEditable = true
    text.isSelectable = true
    text.drawsBackground = false
    text.textContainerInset = NSSize(width: 0, height: 3)
    text.textContainer?.lineFragmentPadding = 0
    text.autoresizingMask = [.width]
    text.minSize = NSSize(width: 0, height: 30)
    text.maxSize = NSSize(
      width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
    text.isVerticallyResizable = true
    text.isHorizontallyResizable = false
    text.textContainer?.containerSize = NSSize(width: 0, height: CGFloat.greatestFiniteMagnitude)
    text.textContainer?.widthTracksTextView = true
    text.allowsUndo = true
    text.font = NSFont.systemFont(ofSize: fontSize)
    text.textColor = NSColor.labelColor
    text.setAccessibilityLabel("发送消息")
    text.isAutomaticQuoteSubstitutionEnabled = false
    text.isAutomaticDashSubstitutionEnabled = false
    text.isAutomaticTextReplacementEnabled = false
    text.isAutomaticLinkDetectionEnabled = false
    text.isAutomaticSpellingCorrectionEnabled = false
    text.isContinuousSpellCheckingEnabled = false
    text.delegate = context.coordinator
    text.onCommit = { [weak model] in model?.sendMessage() }
    text.onSkillKey = { [weak model] code in model?.handleSkillKey(code) ?? false }
    scroll.documentView = text
    return scroll
  }
  func updateNSView(_ view: NSScrollView, context: Context) {
    guard let text = view.documentView as? SineTextView else { return }
    let c = context.coordinator
    c.parent = self
    let current = model.state.id
    let isStaged = model.staged != nil
    let change = c.lastRoom != current
    let bufferSwitch = c.lastStaged != isStaged
    if change || bufferSwitch {
      c.lastRoom = current
      c.lastStaged = isStaged
      c.savedSelection = nil
      c.endTransientSearch()
      text.unmarkText()
      c.draftUndoManager.removeAllActions()
      text.undoManager?.removeAllActions(withTarget: text)
    }
    if !text.hasMarkedText() {
      let searching = model.skillMenu?.command != nil
      let restored = searching ? nil : c.consumeSavedSelection(for: model)
      if text.string != model.composerText {
        c.setStringSilently(model.composerText, on: text)
        let target = restored ?? NSRange(location: text.string.utf16.count, length: 0)
        c.applySelection(target, on: text)
        c.measure(text)
      } else if let restored {
        c.applySelection(restored, on: text)
      }
      if !searching {
        c.endTransientSearch()
      }
    } else if model.skillMenu?.command == nil {
      c.savedSelection = nil
    }
    if text.font?.pointSize != fontSize {
      text.font = NSFont.systemFont(ofSize: fontSize)
      c.measure(text)
    }
    text.isEditable =
      model.online && model.nonce.isEmpty && !model.isSwitching
      && !model.state.flag("archived") && !model.state.flag("readonly")
    if c.focus != model.focus && model.panel == nil && model.online && text.isEditable {
      c.focus = model.focus
      DispatchQueue.main.async { [weak text] in
        guard let text, let win = text.window, win.attachedSheet == nil else { return }
        win.makeFirstResponder(text)
      }
    }
  }
  @MainActor final class Coordinator: NSObject, NSTextViewDelegate {
    struct SavedSelection {
      let room: String
      let isStaged: Bool
      let text: String
      let range: NSRange
    }
    var parent: SineEditor
    var lastRoom: String?
    var lastStaged = false
    var focus = -1
    let draftUndoManager = UndoManager()
    let transientUndoManager = UndoManager()
    var inTransientSearch = false
    var savedSelection: SavedSelection?
    init(_ value: SineEditor) { parent = value }
    func endTransientSearch() {
      inTransientSearch = false
      transientUndoManager.removeAllActions()
    }
    func consumeSavedSelection(for model: SineSession) -> NSRange? {
      defer { savedSelection = nil }
      guard let saved = savedSelection, saved.room == model.state.id,
        saved.isStaged == (model.staged != nil), saved.text == model.composerText
      else { return nil }
      return saved.range
    }
    func setStringSilently(_ value: String, on text: NSTextView) {
      text.breakUndoCoalescing()
      let active = inTransientSearch ? transientUndoManager : draftUndoManager
      active.disableUndoRegistration()
      defer { active.enableUndoRegistration() }
      text.string = value
    }
    func applySelection(_ range: NSRange, on text: NSTextView) {
      let maxLen = text.string.utf16.count
      let loc = min(max(0, range.location), maxLen)
      let len = min(max(0, range.length), maxLen - loc)
      text.setSelectedRange(NSRange(location: loc, length: len))
    }
    func undoManager(for view: NSTextView) -> UndoManager? {
      inTransientSearch ? transientUndoManager : draftUndoManager
    }
    func textView(
      _ textView: NSTextView,
      shouldChangeTextIn affectedCharRange: NSRange,
      replacementString: String?
    ) -> Bool {
      guard let text = textView as? SineTextView else { return true }
      let model = parent.model
      guard lastRoom == model.state.id, model.online, !model.isSwitching,
        model.nonce.isEmpty, !model.state.flag("archived"),
        !model.state.flag("readonly")
      else { return false }
      guard let replacementString else { return true }
      if !inTransientSearch && !text.hasMarkedText() && !text.pasting
        && model.canBrowseSkills && model.skillMenu?.command == nil
      {
        let nsText = text.string as NSString
        let start = affectedCharRange.location
        if start != NSNotFound && start >= 0 && affectedCharRange.length >= 0
          && affectedCharRange.length <= nsText.length - start
        {
          let candidate = nsText.replacingCharacters(
            in: affectedCharRange, with: replacementString)
          let base = model.staged?.text ?? model.draft
          if BuiltInSkill.isCommand(candidate) && text.string == base {
            text.breakUndoCoalescing()
            savedSelection = SavedSelection(
              room: model.state.id, isStaged: model.staged != nil,
              text: text.string, range: text.selectedRange())
            inTransientSearch = true
          }
        }
      }
      return true
    }
    func textDidChange(_ notification: Notification) {
      guard let text = notification.object as? SineTextView else { return }
      measure(text)
      let model = parent.model
      guard lastRoom == model.state.id, model.online, !model.isSwitching,
        model.nonce.isEmpty, !model.state.flag("archived"),
        !model.state.flag("readonly")
      else { return }
      if !text.hasMarkedText() {
        model.editComposer(text.string, typed: !text.pasting)
        if model.skillMenu?.command == nil && text.string == model.composerText {
          savedSelection = nil
          endTransientSearch()
        }
      }
    }
    func measure(_ text: NSTextView) {
      guard let manager = text.layoutManager, let container = text.textContainer else { return }
      manager.ensureLayout(for: container)
      let h = max(48, min(172, ceil(manager.usedRect(for: container).height) + 12))
      if parent.height != h { DispatchQueue.main.async { [weak self] in self?.parent.height = h } }
    }
  }
}

struct ModelPicker: View {
  let models: [SineItem]
  @Binding var selected: String
  @Binding var effort: String
  var compact = false
  var selectedModel: SineItem { models.first { $0.id == selected } ?? SineItem() }
  var label: String {
    let m = selectedModel
    if m.empty { return selected.isEmpty ? "选择模型" : "模型不可用" }
    if m["member"] == "api"
      || models.contains(where: { $0["member"] != m["member"] && $0["name"] == m["name"] })
    {
      return m["service"] + " · " + m["name"]
    }
    return m["name"]
  }
  var body: some View {
    HStack(spacing: 9) {
      Menu {
        ForEach(["codex", "antigravity", "api"], id: \.self) { id in
          let items = models.filter { $0["member"] == id }
          if !items.isEmpty {
            Section(Ink.letters[id] ?? id) {
              ForEach(items) { m in
                Button {
                  if selected != m.id {
                    selected = m.id
                    effort = ""
                  }
                } label: {
                  let title = (id == "api" ? m["service"] + " · " : "") + m["name"]
                  if m.id == selected {
                    Label(title, systemImage: "checkmark")
                  } else {
                    Text(title)
                  }
                }
              }
            }
          }
        }
        if models.isEmpty { Text("请先在设置中连接服务") }
      } label: {
        HStack(spacing: 5) {
          Text(label)
            .font(.system(size: 15, weight: .medium))
            .lineLimit(1).truncationMode(.middle)
          Image(systemName: "chevron.down").font(.system(size: 10, weight: .semibold))
        }.foregroundStyle(selectedModel.empty ? Ink.warning : Ink.text)
      }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize(
        horizontal: false, vertical: true
      )
      .frame(
        maxWidth: min(
          compact ? 228 : 315,
          max(
            95,
            (label as NSString).size(withAttributes: [
              .font: NSFont.systemFont(ofSize: 15, weight: .medium)
            ]).width + 40)), alignment: .leading
      ).accessibilityLabel("选择模型").help(
        [selectedModel["service"], selectedModel["name"], selectedModel["endpoint"]].filter {
          !$0.isEmpty
        }.joined(separator: " · "))
      let options = selectedModel.items("levels")
      if !options.isEmpty || !effort.isEmpty {
        Menu {
          Button(selectedModel["automatic"].or("模型默认")) { effort = "" }
          ForEach(options) { level in
            Button {
              effort = level.id
            } label: {
              if level.id == effort {
                Label(level["name"], systemImage: "checkmark")
              } else {
                Text(level["name"])
              }
            }
          }
        } label: {
          HStack(spacing: 4) {
            Image(systemName: "brain")
            Text(effort.isEmpty ? "默认" : options.first { $0.id == effort }?["name"] ?? "不可用")
            Image(systemName: "chevron.down").font(.system(size: 10))
          }.lineLimit(1).font(.system(size: 14)).foregroundStyle(Ink.sub)
        }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().accessibilityLabel("思考强度")
      }
    }
  }
}
