import AppKit

struct DeskContext {
  var stage = "other"
  var panel = ""
}

@MainActor
func label(
  _ text: String, size: CGFloat = 13, weight: NSFont.Weight = .regular,
  color: NSColor = .labelColor
) -> NSTextField {
  let v = NSTextField(labelWithString: text)
  v.font = .systemFont(ofSize: size, weight: weight)
  v.textColor = color
  v.lineBreakMode = .byTruncatingTail
  v.maximumNumberOfLines = 1
  return v
}

@MainActor
func pin(_ view: NSView, in parent: NSView) {
  view.translatesAutoresizingMaskIntoConstraints = false
  parent.addSubview(view)
  NSLayoutConstraint.activate([
    view.topAnchor.constraint(equalTo: parent.topAnchor),
    view.bottomAnchor.constraint(equalTo: parent.bottomAnchor),
    view.leadingAnchor.constraint(equalTo: parent.leadingAnchor),
    view.trailingAnchor.constraint(equalTo: parent.trailingAnchor),
  ])
}

@MainActor
func iconButton(_ title: String, symbol: String, target: AnyObject, action: Selector) -> NSButton {
  let button = NSButton(title: title, target: target, action: action)
  button.bezelStyle = .rounded
  button.font = .systemFont(ofSize: 14, weight: .medium)
  button.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
  button.imagePosition = .imageLeading
  button.imageScaling = .scaleProportionallyDown
  button.setContentCompressionResistancePriority(.required, for: .horizontal)
  return button
}
