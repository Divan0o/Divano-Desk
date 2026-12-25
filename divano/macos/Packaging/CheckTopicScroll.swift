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
    let args = Array(CommandLine.arguments.dropFirst())
    func optionValue(_ name: String) -> String? {
      if let idx = args.firstIndex(of: name), idx + 1 < args.count { return args[idx + 1] }
      let prefix = name + "="
      if let hit = args.first(where: { $0.hasPrefix(prefix) }) {
        return String(hit.dropFirst(prefix.count))
      }
      return nil
    }
    let search = args.contains("--search")
    let accessible = args.contains("--accessible")
    let contactsMode = args.contains("--contacts")
    let freshMode = args.contains("--fresh")
    let diagnose = args.contains("--diagnose")
    let dynamicMode = args.contains("--dynamic")
    let defaultContactCount = contactsMode ? 50 : 1
    let contactCount: Int
    if let rawCount = optionValue("--contact-count") {
      guard let parsed = Int(rawCount), [1, 12, 13, 50].contains(parsed) else {
        print("invalid --contact-count (expected 1, 12, 13, or 50):", rawCount)
        exit(1)
      }
      contactCount = parsed
    } else {
      contactCount = defaultContactCount
    }
    let customTargetY: CGFloat?
    if let rawTarget = optionValue("--target-y") {
      guard let parsed = Double(rawTarget), parsed.isFinite, parsed >= 0 else {
        print("invalid --target-y (expected non-negative number):", rawTarget)
        exit(1)
      }
      customTargetY = CGFloat(parsed)
    } else {
      customTargetY = nil
    }
    let multiContact = contactsMode || contactCount != 1
    let rooms: [DeskObject] = (0..<500).map { i in
      [
        "id": "test-\(i)", "title": "界面测试任务 · 第 \(i) 个话题",
        "contact": multiContact ? "contact-\(i % contactCount)" : "one", "draft": i % 9 == 0,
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
      multiContact
      ? (0..<contactCount).map { i in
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
    func contactsDigest(_ list: [DeskObject]) throws -> String {
      sha256Hex(try JSONSerialization.data(withJSONObject: list, options: [.sortedKeys]))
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
      freshContactsHash = try contactsDigest(contacts)
    } else if dynamicMode {
      freshContactsHash = try contactsDigest(contacts)
    }
    func rawSnapshot(
      _ i: Int,
      contactsList: [DeskObject]? = nil,
      contactsHashOverride: String? = nil
    ) -> DeskObject {
      let owner = multiContact ? "a-\(i % contactCount)" : "a"
      let row: DeskObject = [
        "id":"answer-\(i)", "role":"assistant", "state":"completed", "replyCard":true,
        "owner":owner, "member":"codex", "model":"demo", "body":sample, "name":"验收助手",
      ]
      var raw: DeskObject = [
        "id":"test-\(i)", "ready":true, "rooms":rooms, "contacts":contactsList ?? contacts,
        "rows":[row], "assistant":owner, "route":["member":"codex", "model":"demo"],
      ]
      if freshMode {
        raw["summariesHash"] = freshSummariesHash
        raw["contactsHash"] = contactsHashOverride ?? freshContactsHash
      } else if let contactsHashOverride {
        raw["contactsHash"] = contactsHashOverride
      }
      return raw
    }
    func snapshot(_ i: Int, contactsHashOverride: String? = nil) -> SineItem {
      SineItem(rawSnapshot(i, contactsHashOverride: contactsHashOverride))
    }
    func decodeFresh(
      _ i: Int,
      contactsList: [DeskObject]? = nil,
      contactsHashOverride: String? = nil
    ) throws -> (item: SineItem, rooms: NSArray, contacts: NSArray) {
      let data = try JSONSerialization.data(
        withJSONObject: rawSnapshot(
          i, contactsList: contactsList, contactsHashOverride: contactsHashOverride),
        options: [])
      guard let decoded = try JSONSerialization.jsonObject(with: data, options: []) as? DeskObject,
        let roomsObj = decoded["rooms"] as? NSArray,
        let contactsObj = decoded["contacts"] as? NSArray
      else { fatalError("invalid fresh snapshot") }
      return (SineItem(decoded), roomsObj, contactsObj)
    }
    var dynamicContacts = contacts
    var dynamicHashes = [String]()
    var dynamicVisited = [Int]()
    let initialDecoded = freshMode ? try decodeFresh(1) : nil
    let switchDecoded: [(item: SineItem, rooms: NSArray, contacts: NSArray)]
    if dynamicMode {
      var prevHash = freshContactsHash
      var built = [(item: SineItem, rooms: NSArray, contacts: NSArray)]()
      for i in 0..<21 {
        let targetIdx = multiContact ? (i % contactCount) : 0
        let visited = 1000 + i * 10
        dynamicContacts[targetIdx]["last"] = "test-\(i)"
        dynamicContacts[targetIdx]["visited"] = visited
        let nextHash = try contactsDigest(dynamicContacts)
        precondition(nextHash != prevHash)
        prevHash = nextHash
        dynamicHashes.append(nextHash)
        dynamicVisited.append(visited)
        if freshMode {
          built.append(
            try decodeFresh(i, contactsList: dynamicContacts, contactsHashOverride: nextHash))
        } else {
          let raw = rawSnapshot(i, contactsList: dynamicContacts, contactsHashOverride: nextHash)
          built.append((SineItem(raw), [] as NSArray, [] as NSArray))
        }
      }
      switchDecoded = built
    } else if freshMode {
      switchDecoded = try (0..<21).map { try decodeFresh($0) }
    } else {
      switchDecoded = []
    }
    if freshMode, let initialDecoded {
      let all = [initialDecoded] + switchDecoded
      precondition(Set(all.map { ObjectIdentifier($0.rooms) }).count == all.count)
      precondition(Set(all.map { ObjectIdentifier($0.contacts) }).count == all.count)
    }
    let initialSnapshot =
      initialDecoded?.item
      ?? snapshot(1, contactsHashOverride: dynamicMode ? freshContactsHash : nil)
    let switchSnapshots =
      (freshMode || dynamicMode) ? switchDecoded.map(\.item) : (0..<21).map { snapshot($0) }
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
    if multiContact && m.directory.all.count != contactCount {
      print("incomplete-contacts", m.directory.all.count)
      exit(1)
    }
    func p95(_ x: [Double]) -> Double { x.sorted()[Int(ceil(Double(x.count) * 0.95)) - 1] }
    let switching = (0..<21).map { i in
      let next = switchSnapshots[i]
      let expectedContact = multiContact ? "contact-\(i % contactCount)" : "one"
      let elapsed = ms {
        m.select(next.id)
        precondition(m.isSwitching)
        m.setState(next)
        precondition(
          !m.isSwitching && m.state.id == next.id && m.directory.activeID == expectedContact)
      }
      if dynamicMode {
        let expectedVisited = dynamicVisited[i]
        guard let updated = m.directory.byId[expectedContact] else {
          fatalError("dynamic missing contact \(expectedContact)")
        }
        precondition(updated.last?.id == next.id)
        precondition(updated.recent == Double(expectedVisited))
        let allContacts = m.directory.all
        precondition(allContacts.first?.id == expectedContact)
        for pair in zip(allContacts, allContacts.dropFirst()) {
          precondition(pair.0.recent >= pair.1.recent)
        }
        let visibleContacts = m.directory.visible
        precondition(visibleContacts.first?.id == expectedContact)
        for pair in zip(visibleContacts, visibleContacts.dropFirst()) {
          precondition(pair.0.recent >= pair.1.recent)
        }
      }
      return elapsed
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
    var diagRecords = [(index: Int, step: Int, targetY: CGFloat, minY: CGFloat, ms: Double)]()
    if diagnose { diagRecords.reserveCapacity(36) }
    let jumps: [Double] = (0..<36).map { i in
      let step = (i * 11 + 1) % 36
      let span = accessible ? max(0, d.bounds.height - sv.contentSize.height) : height
      let targetY = span * CGFloat(step) / 35
      let elapsed = ms {
        sv.contentView.scroll(to: NSPoint(x: 0, y: targetY))
        sv.reflectScrolledClipView(sv.contentView)
        d.layoutSubtreeIfNeeded()
        if accessible {
          RunLoop.main.run(until: Date().addingTimeInterval(1.0 / 60.0))
          layout()
        }
      }
      if diagnose {
        diagRecords.append((i, step, targetY, sv.contentView.bounds.minY, elapsed))
      }
      return elapsed
    }
    let dir = args.first(where: { $0.hasPrefix("/") })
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
    if dynamicMode {
      print(
        "PASS dynamic", mode, "contacts", m.directory.all.count,
        "switches", switching.count, "uniqueHashes", Set(dynamicHashes).count,
        "switchP95Ms", p95(switching), "topContact", m.directory.all.first?.id ?? "")
    }
    if diagnose {
      let viewport = sv.contentSize.height
      let topicsHeight: CGFloat = 500 * (41 + 8) - 8
      let contactEnd: CGFloat = search ? max(0, d.bounds.height - topicsHeight) : 0
      func zone(minY: CGFloat) -> String {
        guard search, contactEnd > 0 else { return "topics" }
        if minY + viewport <= contactEnd { return "contacts" }
        if minY >= contactEnd { return "topics" }
        return "boundary"
      }
      func fmt(_ value: CGFloat) -> String { String(format: "%.1f", Double(value)) }
      func fmtMs(_ value: Double) -> String { String(format: "%.3f", value) }
      print(
        "diagnose-meta", mode, "contacts", m.directory.all.count,
        "docH", fmt(d.bounds.height), "viewport", fmt(viewport),
        "span", fmt(max(0, d.bounds.height - viewport)), "contactEnd", fmt(contactEnd),
        "p95Ms", fmtMs(p95(jumps)))
      var byZone = [String: [Double]]()
      for rec in diagRecords {
        let z = zone(minY: rec.minY)
        byZone[z, default: []].append(rec.ms)
        print(
          "diagnose-jump", "i=\(rec.index)", "step=\(rec.step)",
          "targetY=\(fmt(rec.targetY))", "minY=\(fmt(rec.minY))",
          "zone=\(z)", "ms=\(fmtMs(rec.ms))")
      }
      for z in ["contacts", "boundary", "topics"] {
        if let values = byZone[z], !values.isEmpty {
          print(
            "diagnose-zone", z, "count=\(values.count)",
            "p95Ms=\(fmtMs(p95(values)))", "maxMs=\(fmtMs(values.max() ?? 0))")
        }
      }
      let liveSpan = max(0, d.bounds.height - viewport)
      func clampY(_ y: CGFloat) -> CGFloat { min(max(0, y), liveSpan) }
      var probes = [(label: String, y: CGFloat, fromY: CGFloat)]()
      if search && contactEnd > 0 {
        probes.append(("contacts-top", 0, liveSpan))
        probes.append(("contacts-mid", clampY((contactEnd - viewport) * 0.5), liveSpan))
        probes.append(("boundary", clampY(contactEnd - viewport * 0.5), liveSpan))
        probes.append(("topics-top", clampY(contactEnd + 16), 0))
      }
      probes.append(("topics-mid", clampY(liveSpan * 0.5), 0))
      probes.append(("topics-bottom", liveSpan, 0))
      if let customTargetY {
        let clamped = clampY(customTargetY)
        let fromY: CGFloat = clamped < liveSpan * 0.5 ? liveSpan : 0
        probes.append(("fixed", clamped, fromY))
      }
      func jumpOnce(_ y: CGFloat) -> Double {
        ms {
          sv.contentView.scroll(to: NSPoint(x: 0, y: y))
          sv.reflectScrolledClipView(sv.contentView)
          d.layoutSubtreeIfNeeded()
          if accessible {
            RunLoop.main.run(until: Date().addingTimeInterval(1.0 / 60.0))
            layout()
          }
        }
      }
      for probe in probes {
        _ = jumpOnce(probe.fromY)
        let jumpMs = jumpOnce(probe.y)
        let actualY = sv.contentView.bounds.minY
        let repeatMs = jumpOnce(probe.y)
        print(
          "diagnose-probe", probe.label,
          "fromY=\(fmt(probe.fromY))", "targetY=\(fmt(probe.y))",
          "minY=\(fmt(actualY))", "zone=\(zone(minY: actualY))",
          "jumpMs=\(fmtMs(jumpMs))", "repeatMs=\(fmtMs(repeatMs))")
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
