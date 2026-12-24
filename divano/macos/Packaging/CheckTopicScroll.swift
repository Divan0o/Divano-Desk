import AppKit
import SwiftUI

// Run in a separate process per sample. This isolates native layout, not network latency.
@main @MainActor struct CheckTopicScroll {
  static func scroll(_ v: NSView) -> NSScrollView? {
    if let s = v as? NSScrollView { return s }
    for child in v.subviews { if let s = scroll(child) { return s } }
    return nil
  }

  static func main() throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let host = Workbench()
    let m = SineSession(host, skillStore: nil)
    let rooms: [DeskObject] = (0..<500).map { i in
      [
        "id": "test-\(i)", "title": "界面测试任务 · 第 \(i) 个话题", "contact": "one", "draft": i % 9 == 0,
        "pending": i % 13 == 0 ? 1 : 0,
      ]
    }
    m.post = { _ in true }
    m.online = true
    m.setState(SineItem(["id": "test-1", "rooms": rooms]))
    let v = NSHostingView(
      rootView: ScrollView { ConversationList(model: m, mode: "recent").padding(24) })
    let w = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 760, height: 670), styleMask: [.titled],
      backing: .buffered, defer: false)
    w.contentView = v
    func layout() {
      v.layoutSubtreeIfNeeded()
      w.layoutIfNeeded()
    }
    func ms(_ action: () -> Void) -> Double {
      let t = CACurrentMediaTime()
      action()
      layout()
      return (CACurrentMediaTime() - t) * 1000
    }
    let first = ms({})
    RunLoop.main.run(until: Date().addingTimeInterval(0.1))
    layout()
    guard let sv = scroll(v), let d = sv.documentView else { fatalError("missing document") }
    let height = d.bounds.height - sv.contentSize.height
    precondition(height > 18000)
    func p95(_ x: [Double]) -> Double { x.sorted()[Int(ceil(Double(x.count) * 0.95)) - 1] }
    let switching = (0..<21).map { i in
      ms { m.state = SineItem(["id": "test-\(i)", "rooms": rooms]) }
    }
    let jumps = (0..<36).map { i in
      ms {
        sv.contentView.scroll(to: NSPoint(x: 0, y: height * CGFloat((i * 11 + 1) % 36) / 35))
        sv.reflectScrolledClipView(sv.contentView)
        d.layoutSubtreeIfNeeded()
      }
    }
    print("bench", first, p95(switching), p95(jumps), height, sv.contentView.bounds.minY)
    if let dir = CommandLine.arguments.dropFirst().first {
      for percent in [100, 50, 0] {
        sv.contentView.scroll(
          to: NSPoint(x: 0, y: (d.bounds.height - sv.contentSize.height) * CGFloat(percent) / 100))
        sv.reflectScrolledClipView(sv.contentView)
        layout()
        RunLoop.main.run(until: Date().addingTimeInterval(0.12))
        layout()
        let bitmap = v.bitmapImageRepForCachingDisplay(in: v.bounds)!
        v.cacheDisplay(in: v.bounds, to: bitmap)
        try bitmap.representation(using: .png, properties: [:])!.write(
          to: URL(fileURLWithPath: dir).appendingPathComponent("page-\(percent).png"))
      }
    }
    withExtendedLifetime(host) {}
  }
}
