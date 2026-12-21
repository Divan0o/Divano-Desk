import AppKit
import SwiftUI

// Selection stays local until the owner presses the quote button.
struct NoteTextView: NSViewRepresentable {
  let page: NotePage
  let line: Int?
  @Binding var range: NSRange

  class Selection: NSObject, NSTextViewDelegate {
    let value: Binding<NSRange>
    init(_ value: Binding<NSRange>) { self.value = value }
    func textViewDidChangeSelection(_ notification: Notification) {
      guard let view = notification.object as? NSTextView else { return }
      value.wrappedValue = view.selectedRange()
    }
  }
  func makeCoordinator() -> Selection { Selection($range) }

  func makeNSView(context: Context) -> NSScrollView {
    let scroll = NSScrollView()
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    let text = NSTextView(frame: scroll.contentView.bounds)
    text.isEditable = false
    text.isRichText = false
    text.isSelectable = true
    text.isAutomaticLinkDetectionEnabled = false
    text.drawsBackground = false
    text.textColor = .labelColor
    text.font = .systemFont(ofSize: 16)
    text.textContainerInset = NSSize(width: 14, height: 14)
    text.autoresizingMask = [.width]
    text.isVerticallyResizable = true
    text.isHorizontallyResizable = false
    text.maxSize = NSSize(
      width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
    text.textContainer?.widthTracksTextView = true
    text.textContainer?.containerSize = NSSize(width: 0, height: CGFloat.greatestFiniteMagnitude)
    text.string = page.text.isEmpty ? "空白笔记" : page.text
    text.setAccessibilityLabel("笔记原文")
    text.delegate = context.coordinator
    scroll.documentView = text
    if let line, line > page.startLine {
      let lines = page.text.components(separatedBy: "\n")
      let offset = lines.prefix(line - page.startLine).reduce(0) { $0 + $1.utf16.count + 1 }
      if offset < page.text.utf16.count {
        DispatchQueue.main.async { text.scrollRangeToVisible(NSRange(location: offset, length: 1)) }
      }
    }
    return scroll
  }
  func updateNSView(_ view: NSScrollView, context: Context) {}
}

extension SineSession {
  func appendCitation(_ excerpt: String, room: String) -> Bool {
    guard online, !isSwitching, state.id == room, nonce.isEmpty,
      !state.flag("archived"), !state.flag("readonly"), !excerpt.isEmpty
    else { return false }
    cancelSkills()
    let text = staged?.text ?? draft
    let next = (text.isEmpty ? "" : text + "\n\n") + excerpt + "\n"
    guard next.utf16.count <= 24000 else { return false }
    editComposer(next, typed: false)
    note("已加入草稿，发送前请核对选段和接收人。", temporary: true)
    focus += 1
    return true
  }
}
