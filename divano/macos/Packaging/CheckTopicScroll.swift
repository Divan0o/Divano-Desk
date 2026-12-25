import AppKit
import CryptoKit
import SwiftUI

// Run in a separate process per sample. This isolates native layout, not network latency.
@main @MainActor struct CheckTopicScroll {
  static func scroll(_ v: NSView) -> NSScrollView? {
    if let s = v as? NSScrollView { return s }
    for child in v.subviews { if let s = scroll(child) { return s } }
    return nil
  }

  struct Panel: View {
    @ObservedObject var model: SineSession
    let search: Bool
    var body: some View {
      if search { TopicBrowser(model: model, scoped: false).padding(24) }
      else { ConversationList(model: model, mode: "recent").padding(24) }
    }
  }
  static func main() throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let host = Workbench()
    let m = SineSession(host, skillStore: nil)
    let search = CommandLine.arguments.contains("--search")
    let accessible = CommandLine.arguments.contains("--accessible")
    let contactsMode = CommandLine.arguments.contains("--contacts")
    let freshMode = CommandLine.arguments.contains("--fresh")
    let rooms: [DeskObject] = (0..<500).map { i in
      [
        "id": "test-\(i)", "title": "界面测试任务 · 第 \(i) 个话题",
        "contact": contactsMode ? "contact-\(i % 50)" : "one", "draft": i % 9 == 0,
        "pending": i % 13 == 0 ? 1 : 0,
      ]
    }
    m.post = { _ in true }
    m.online = true
    TopicScrollMode.forceAccessible = accessible
    let mode =
      (search ? "search" : "recent") + (contactsMode ? "-contacts" : "")
      + (freshMode ? "-fresh" : "")
      + (accessible ? "-accessible" : "")
    let contacts: [DeskObject] =
      contactsMode
      ? (0..<50).map { i in
        [
          "id": "contact-\(i)", "name": "验收助手 \(i)", "assistant": "a-\(i)", "canCreate": true,
          "visited": 500 - i,
        ]
      }
      : [["id": "one", "name": "验收助手", "assistant": "a", "canCreate": true]]
    let sample = "```a2ui\n" + #"{"version":"1.0","createSurface":{"surfaceId":"reply","catalogId":"sine.cards.v1","components":[{"id":"root","component":"Choice","title":"测试卡片","items":["一","二"]}]}}"# + "\n```"
    func sha256Hex(_ data: Data) -> String {
      SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
    var freshSummariesHash = ""
    var freshContactsHash = ""
    if freshMode {
      var joined = Data()
      for room in rooms {
        if !joined.isEmpty { joined.append(0x0a) }
        joined.append(try JSONSerialization.data(withJSONObject: room, options: [.sortedKeys]))
      }
      freshSummariesHash = sha256Hex(joined)
      freshContactsHash = sha256Hex(
        try JSONSerialization.data(withJSONObject: contacts, options: [.sortedKeys]))
    }
    func rawSnapshot(_ i: Int) -> DeskObject {
      let owner = contactsMode ? "a-\(i % 50)" : "a"
      let row: DeskObject = [
        "id":"answer-\(i)", "role":"assistant", "state":"completed", "replyCard":true,
        "owner":owner, "member":"codex", "model":"demo", "body":sample, "name":"验收助手",
      ]
      var raw: DeskObject = [
        "id":"test-\(i)", "ready":true, "rooms":rooms, "contacts":contacts,
        "rows":[row], "assistant":owner, "route":["member":"codex", "model":"demo"],
      ]
      if freshMode {
        raw["summariesHash"] = freshSummariesHash
        raw["contactsHash"] = freshContactsHash
      }
      return raw
    }
    func snapshot(_ i: Int) -> SineItem { SineItem(rawSnapshot(i)) }
    func decodeFresh(_ i: Int) throws -> (item: SineItem, rooms: NSArray, contacts: NSArray) {
      let data = try JSONSerialization.data(withJSONObject: rawSnapshot(i), options: [])
      guard let decoded = try JSONSerialization.jsonObject(with: data, options: []) as? DeskObject,
        let roomsObj = decoded["rooms"] as? NSArray,
        let contactsObj = decoded["contacts"] as? NSArray
      else { fatalError("invalid fresh snapshot") }
      return (SineItem(decoded), roomsObj, contactsObj)
    }
    let initialDecoded = freshMode ? try decodeFresh(1) : nil
    let switchDecoded = freshMode ? try (0..<21).map { try decodeFresh($0) } : []
    if let initialDecoded {
      let all = [initialDecoded] + switchDecoded
      precondition(Set(all.map { ObjectIdentifier($0.rooms) }).count == all.count)
      precondition(Set(all.map { ObjectIdentifier($0.contacts) }).count == all.count)
    }
    let initialSnapshot = initialDecoded?.item ?? snapshot(1)
    let switchSnapshots = freshMode ? switchDecoded.map(\.item) : (0..<21).map { snapshot($0) }
    m.setState(initialSnapshot)
    let stream = NSHostingView(rootView: ConversationStream(model: m))
    stream.frame = NSRect(x: 0, y: 0, width: 750, height: 600)
    let v = NSHostingView(
      rootView: Panel(model: m, search: search))
    let w = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 760, height: 670), styleMask: [.titled],
      backing: .buffered, defer: false)
    w.contentView = v
    func layout() {
      v.layoutSubtreeIfNeeded()
      w.layoutIfNeeded()
      stream.layoutSubtreeIfNeeded()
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
    if accessible {
      RunLoop.main.run(until: Date().addingTimeInterval(1.0 / 60.0))
      layout()
    }
    guard let sv = scroll(v), let d = sv.documentView else { fatalError("missing document") }
    let height = d.bounds.height - sv.contentSize.height
    guard height > 18000 else {
      print("incomplete", height, type(of: d), (d as? NSTableView)?.numberOfRows ?? -1)
      exit(1)
    }
    guard m.directory.rooms.count == 500 else {
      print("incomplete-rooms", m.directory.rooms.count)
      exit(1)
    }
    if contactsMode && m.directory.all.count != 50 {
      print("incomplete-contacts", m.directory.all.count)
      exit(1)
    }
    func p95(_ x: [Double]) -> Double { x.sorted()[Int(ceil(Double(x.count) * 0.95)) - 1] }
    let switching = (0..<21).map { i in
      let next = switchSnapshots[i]
      let expectedContact = contactsMode ? "contact-\(i % 50)" : "one"
      return ms {
        m.select(next.id)
        precondition(m.isSwitching)
        m.setState(next)
        precondition(
          !m.isSwitching && m.state.id == next.id && m.directory.activeID == expectedContact)
      }
    }
    let initial = m.replyCache.parseCount
    var typing = [Double]()
    for _ in 0..<12 {
      let sampleMs = ms {
        m.refreshDraft("临时输入")
        layout()
        m.refreshDraft("")
      }
      if contactsMode { typing.append(sampleMs) }
    }
    precondition(initial > 0 && m.replyCache.parseCount == initial)
    let jumps = (0..<36).map { i in
      ms {
        let span = accessible ? max(0, d.bounds.height - sv.contentSize.height) : height
        sv.contentView.scroll(to: NSPoint(x: 0, y: span * CGFloat((i * 11 + 1) % 36) / 35))
        sv.reflectScrolledClipView(sv.contentView)
        d.layoutSubtreeIfNeeded()
        if accessible {
          RunLoop.main.run(until: Date().addingTimeInterval(1.0 / 60.0))
          layout()
        }
      }
    }
    let dir = CommandLine.arguments.dropFirst().first(where: { $0.hasPrefix("/") })
    var reachedBottom = false
    var bottomMinY: CGFloat = -1
    if !accessible {
      if contactsMode {
        print(
          "bench", mode, first, p95(switching), p95(jumps), height, sv.contentView.bounds.minY,
          "cached", initial, "contacts", m.directory.all.count, "typingP95Ms", p95(typing))
      } else {
        print("bench", mode, first, p95(switching), p95(jumps), height, sv.contentView.bounds.minY, "cached", initial)
      }
    }
    if accessible || dir != nil {
      for percent in [100, 50, 0] {
        sv.contentView.scroll(
          to: NSPoint(x: 0, y: (d.bounds.height - sv.contentSize.height) * CGFloat(percent) / 100))
        sv.reflectScrolledClipView(sv.contentView)
        layout()
        RunLoop.main.run(until: Date().addingTimeInterval(0.12))
        layout()
        if accessible && percent == 100 {
          for _ in 0..<4 {
            let maxY = max(0, d.bounds.height - sv.contentSize.height)
            if abs(sv.contentView.bounds.minY - maxY) <= 2 { break }
            sv.contentView.scroll(to: NSPoint(x: 0, y: maxY))
            sv.reflectScrolledClipView(sv.contentView)
            layout()
            RunLoop.main.run(until: Date().addingTimeInterval(1.0 / 60.0))
            layout()
          }
          let maxY = max(0, d.bounds.height - sv.contentSize.height)
          guard maxY > 18000, sv.contentView.bounds.minY >= maxY - 2 else {
            print("scroll-failed", "bottom", maxY, sv.contentView.bounds.minY)
            exit(1)
          }
          bottomMinY = sv.contentView.bounds.minY
          reachedBottom = true
        }
        if let dir {
          let bitmap = v.bitmapImageRepForCachingDisplay(in: v.bounds)!
          v.cacheDisplay(in: v.bounds, to: bitmap)
          try bitmap.representation(using: .png, properties: [:])!.write(
            to: URL(fileURLWithPath: dir).appendingPathComponent("page-\(percent).png"))
        }
      }
    }
    if accessible {
      guard reachedBottom else { fatalError("did not reach bottom") }
      print(
        "verify", mode, "functional-only", "not-for-perf-comparison",
        "rooms", m.directory.rooms.count, "firstMs", first,
        "switchP95Ms", p95(switching), "jumpP95Ms", p95(jumps),
        "height", d.bounds.height - sv.contentSize.height,
        "bottomMinY", bottomMinY, "minY", sv.contentView.bounds.minY,
        "reachedBottom", reachedBottom, "cached", initial)
    }
    #if !SINE_LEGACY_BASELINE
      // Independent isolation assertions: typing and showTail must not re-filter lists or rebuild cards.
      let parseBefore = m.replyCache.parseCount
      let cardBuildsBefore = StreamSlice.cardSourceBuildCount
      let convFiltersBefore = ConversationList.filterCount
      let browserFiltersBefore = TopicBrowser.filterCount
      for value in ["输入1", "输入12", "输入123", ""] {
        m.refreshDraft(value)
        layout()
      }
      m.showTail = true
      layout()
      m.showTail = false
      layout()
      precondition(m.replyCache.parseCount == parseBefore)
      precondition(StreamSlice.cardSourceBuildCount == cardBuildsBefore)
      precondition(ConversationList.filterCount == convFiltersBefore)
      precondition(TopicBrowser.filterCount == browserFiltersBefore)
      if let cardRow = m.rows.first, let beforeCard = m.streamSlice.cachedCard(for: cardRow.id),
        let beforeSource = beforeCard.source, let beforeIdentity = beforeCard.identity
      {
        precondition(!beforeSource.redirect)
        m.chooseModel("antigravity:test")
        layout()
        guard let afterCard = m.streamSlice.cachedCard(for: cardRow.id),
          let afterSource = afterCard.source, let afterIdentity = afterCard.identity
        else { fatalError("missing rebound card") }
        precondition(afterSource.redirect && afterIdentity == beforeIdentity)
        precondition(m.replyCache.parseCount == parseBefore)
      }
      print("PASS isolation typing/showTail/card-identity")
    #endif
    withExtendedLifetime(host) {}
  }
}
