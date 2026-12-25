import Foundation
import SwiftUI

extension SineItem {
  var topicLabel: String { flag("private") ? "私密话题" : self["title"] }
}

struct ContactSection: Identifiable {
  let id: String
  let title: String
  let contacts: [SineContact]
}

// The sidebar is an index over room summaries, never a second message store.
struct SineContact: Identifiable {
  let id, name, section: String
  let isGroup, pinned, hidden, busy, canCreate, canHide: Bool
  let members, topics: [SineItem]
  let last, attention: SineItem?
  let recent: Double
  private let defaultLast: SineItem?
  private let defaultFallback: SineItem?
  private let lastID: String
  private let visited: Double
  private let maxTopicTime: Double

  var subtitle: String {
    if members.first?.flag("unbound") == true { return "未连接" }
    guard let last else { return canCreate ? "开始聊天" : "已移除" }
    if last.flag("private") { return "私密话题" }
    return (last.flag("draft") ? "草稿 · " : "") + last["title"].or("新话题")
  }

  private init(
    copying other: SineContact, last: SineItem?, defaultLast: SineItem?,
    lastID: String, visited: Double, recent: Double
  ) {
    id = other.id
    name = other.name
    section = other.section
    isGroup = other.isGroup
    pinned = other.pinned
    hidden = other.hidden
    busy = other.busy
    canCreate = other.canCreate
    canHide = other.canHide
    members = other.members
    topics = other.topics
    self.last = last
    attention = other.attention
    self.recent = recent
    self.defaultLast = defaultLast
    defaultFallback = other.defaultFallback
    self.lastID = lastID
    self.visited = visited
    maxTopicTime = other.maxTopicTime
  }

  init(_ entry: SineItem, topics: [SineItem], person: SineItem?, selected: String) {
    id = entry.id
    name = entry["name"]
    isGroup = entry.flag("group")
    pinned = entry.flag("pinned")
    section = entry["section"]
    members = person.map { [$0] } ?? entry.items("members")
    self.topics = topics
    let entryLastID = entry["last"]
    let entryVisited = entry.number("visited")
    var firstAvailable: SineItem?
    var current: SineItem?
    var lastMatch: SineItem?
    var bestReal: SineItem?
    var bestRealTime: Double = -.infinity
    var maxTime: Double = 0
    var isBusy = false
    var pendingAttn: SineItem?
    var otherAttn: SineItem?
    var hasNeedsAttention = false
    for topic in topics {
      if topic.flag("archived") { continue }
      if firstAvailable == nil { firstAvailable = topic }
      let tid = topic.id
      let t = topic.number("time")
      if t > maxTime { maxTime = t }
      if current == nil && tid == selected { current = topic }
      if !entryLastID.isEmpty && lastMatch == nil && tid == entryLastID { lastMatch = topic }
      if !tid.isEmpty && (bestReal == nil || bestRealTime < t) {
        bestReal = topic
        bestRealTime = t
      }
      if !isBusy && (topic.count("active") > 0 || topic["state"] == "running") { isBusy = true }
      if pendingAttn == nil && (topic.count("pending") > 0 || topic["state"] == "waiting") {
        pendingAttn = topic
      } else if otherAttn == nil && (topic.count("unresolved") > 0 || topic.flag("uncertain")) {
        otherAttn = topic
      }
      if !hasNeedsAttention && topic.needsAttention { hasNeedsAttention = true }
    }
    let fallback = bestReal ?? firstAvailable
    defaultFallback = fallback
    defaultLast = lastMatch ?? fallback
    last = current ?? defaultLast
    lastID = entryLastID
    visited = entryVisited
    maxTopicTime = maxTime
    recent = max(entryVisited, maxTime)
    canCreate = isGroup ? !topics.isEmpty : person != nil
    busy = isBusy
    attention = pendingAttn ?? otherAttn
    canHide = !isBusy && attention == nil && !hasNeedsAttention
    hidden = entry.flag("hidden") && canHide
  }

  func withVisitOrSelection(lastID nextLastID: String, visited nextVisited: Double, selected: String)
    -> (contact: SineContact, changed: Bool, recentChanged: Bool)
  {
    let nextDefaultLast: SineItem? = {
      if nextLastID == lastID { return defaultLast }
      if !nextLastID.isEmpty,
        let match = topics.first(where: { !$0.flag("archived") && $0.id == nextLastID })
      {
        return match
      }
      return defaultFallback
    }()
    let nextLast =
      topics.first(where: { !$0.flag("archived") && $0.id == selected }) ?? nextDefaultLast
    let nextRecent = max(nextVisited, maxTopicTime)
    let visitMetaChanged = nextLastID != lastID || nextVisited != visited
    let displayChanged =
      nextLast?.id != last?.id || nextDefaultLast?.id != defaultLast?.id || nextRecent != recent
    guard visitMetaChanged || displayChanged else { return (self, false, false) }
    return (
      SineContact(
        copying: self, last: nextLast, defaultLast: nextDefaultLast,
        lastID: nextLastID, visited: nextVisited, recent: nextRecent),
      true,
      nextRecent != recent
    )
  }

  func withSelected(_ selected: String) -> SineContact {
    withVisitOrSelection(lastID: lastID, visited: visited, selected: selected).contact
  }

  fileprivate var storedLastID: String { lastID }
  fileprivate var storedVisited: Double { visited }
}

final class DirectoryIdentity: Sendable {}

struct TopicDirectory {
  let all: [SineContact]
  let visible: [SineContact]
  let hidden: [SineContact]
  let sections: [ContactSection]
  let byId: [String: SineContact]
  let activeID: String
  let selectedID: String
  let version: UInt64
  let contentVersion: UInt64
  let versionIdentity: DirectoryIdentity
  let contentIdentity: DirectoryIdentity
  let rooms: [SineItem]
  let rawRoomItems: [SineItem]
  let rawRoomById: [String: SineItem]
  let recentRooms: [SineItem]
  let archivedRooms: [SineItem]
  let attentionRooms: [SineItem]
  let archivedCount: Int
  let busyCount: Int
  private let rawRooms: [DeskObject]?
  private let rawContacts: [DeskObject]?
  private let rawPeople: [DeskObject]?
  private let rawUnbound: [DeskObject]?
  private let roomGroups: [String: [SineItem]]
  private let summariesHash: String?
  private let contactsHash: String?
  private let blankDraft: Bool
  private let blankAssistant: String
  private let rawPrimary: String

  private static func validToken(_ raw: Any?) -> String? {
    guard let value = raw as? String, !value.isEmpty else { return nil }
    return value
  }

  private static func isBoolNumber(_ n: NSNumber) -> Bool {
    CFGetTypeID(n) == CFBooleanGetTypeID()
  }

  static func sameDeskValue(_ a: Any, _ b: Any) -> Bool {
    switch (a, b) {
    case let (sa as String, sb as String):
      return sa.utf8.elementsEqual(sb.utf8)
    case let (na as NSNumber, nb as NSNumber):
      let ba = isBoolNumber(na)
      let bb = isBoolNumber(nb)
      if ba || bb { return ba && bb && na.boolValue == nb.boolValue }
      let da = na.doubleValue
      let db = nb.doubleValue
      if da.isNaN || db.isNaN { return da.isNaN && db.isNaN }
      return da == db && na.compare(nb) == .orderedSame
    case let (da as DeskObject, db as DeskObject):
      guard da.count == db.count else { return false }
      for (k, va) in da {
        guard let vb = db[k], sameDeskValue(va, vb) else { return false }
      }
      return true
    case let (aa as [Any], ab as [Any]):
      guard aa.count == ab.count else { return false }
      for (va, vb) in zip(aa, ab) {
        if !sameDeskValue(va, vb) { return false }
      }
      return true
    case (_ as NSNull, _ as NSNull):
      return true
    default:
      return false
    }
  }

  static func sameDeskArray(_ a: [DeskObject]?, _ b: [DeskObject]?) -> Bool {
    guard let a, let b else { return a == nil && b == nil }
    guard a.count == b.count else { return false }
    if a.isEmpty { return true }
    let sameStorage = a.withUnsafeBufferPointer { ap in
      b.withUnsafeBufferPointer { bp in
        ap.baseAddress != nil && ap.baseAddress == bp.baseAddress
      }
    }
    if sameStorage { return true }
    for (da, db) in zip(a, b) {
      if !sameDeskValue(da, db) { return false }
    }
    return true
  }

  private struct BuiltRooms {
    let rooms: [SineItem]
    let rawRoomItems: [SineItem]
    let rawRoomById: [String: SineItem]
    let roomGroups: [String: [SineItem]]
    let recentRooms: [SineItem]
    let archivedRooms: [SineItem]
    let attentionRooms: [SineItem]
    let archivedCount: Int
    let busyCount: Int
  }

  private struct BuiltContacts {
    let all: [SineContact]
    let visible: [SineContact]
    let hidden: [SineContact]
    let sections: [ContactSection]
    let byId: [String: SineContact]
  }

  private static func buildRooms(
    from rawRoomArray: [DeskObject]?,
    blankDraft: Bool,
    blankAssistant: String,
    rawPrimary: String
  ) -> BuiltRooms {
    let baseRooms = (rawRoomArray ?? []).map(SineItem.init)
    var topics = baseRooms
    var recent: [SineItem] = []
    var archived: [SineItem] = []
    var attention: [SineItem] = []
    var byRoomId = [String: SineItem](minimumCapacity: baseRooms.count)
    var groups = [String: [SineItem]]()
    var busy = 0
    recent.reserveCapacity(baseRooms.count)
    if blankDraft {
      let key = "person:" + blankAssistant.or(rawPrimary)
      let synthetic = SineItem([
        "id": "", "contact": key, "title": "未发送的草稿", "draft": true,
      ])
      topics.insert(synthetic, at: 0)
      recent.append(synthetic)
      groups[key, default: []].append(synthetic)
    }
    for room in baseRooms {
      let rid = room.id
      if byRoomId[rid] == nil { byRoomId[rid] = room }
      groups[room["contact"], default: []].append(room)
      if room.flag("archived") {
        archived.append(room)
      } else {
        recent.append(room)
      }
      if room.needsAttention { attention.append(room) }
      busy += max(room.count("active"), room.count("pending"))
    }
    return BuiltRooms(
      rooms: topics,
      rawRoomItems: baseRooms,
      rawRoomById: byRoomId,
      roomGroups: groups,
      recentRooms: recent,
      archivedRooms: archived,
      attentionRooms: attention,
      archivedCount: archived.count,
      busyCount: busy
    )
  }

  private static func buildContacts(
    from rawContactArray: [DeskObject]?,
    groups: [String: [SineItem]],
    people: [SineItem],
    selectedID: String
  ) -> BuiltContacts {
    let names = Dictionary(people.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    var list = (rawContactArray ?? []).map { raw in
      let entry = SineItem(raw)
      return SineContact(
        entry, topics: groups[entry.id] ?? [], person: names[entry["assistant"]],
        selected: selectedID
      )
    }
    list.sort { $0.recent > $1.recent }
    var visibleList: [SineContact] = []
    var hiddenList: [SineContact] = []
    var contactMap = [String: SineContact](minimumCapacity: list.count)
    for contact in list {
      if contactMap[contact.id] == nil { contactMap[contact.id] = contact }
      if contact.hidden {
        hiddenList.append(contact)
      } else if contact.canCreate || contact.last != nil {
        visibleList.append(contact)
      }
    }
    return BuiltContacts(
      all: list,
      visible: visibleList,
      hidden: hiddenList,
      sections: buildSections(from: visibleList),
      byId: contactMap
    )
  }

  private static func activeContactID(
    for selectedID: String,
    blankDraft: Bool,
    blankAssistant: String,
    rawPrimary: String,
    rawRoomById: [String: SineItem]
  ) -> String {
    if selectedID.isEmpty {
      return blankDraft
        ? "person:" + blankAssistant.or(rawPrimary) : (rawRoomById[""]?["contact"] ?? "")
    }
    return rawRoomById[selectedID]?["contact"] ?? ""
  }

  static func buildSections(from visible: [SineContact]) -> [ContactSection] {
    var pinned: [SineContact] = []
    var recent: [SineContact] = []
    var customOrder: [String] = []
    var customMap: [String: [SineContact]] = [:]
    for contact in visible {
      if contact.pinned {
        pinned.append(contact)
        continue
      }
      let key = contact.section.trimmingCharacters(in: .whitespacesAndNewlines)
      if key.isEmpty || key == "最近" {
        recent.append(contact)
      } else {
        if customMap[key] == nil {
          customOrder.append(key)
          customMap[key] = []
        }
        customMap[key]?.append(contact)
      }
    }
    var result: [ContactSection] = []
    if !pinned.isEmpty {
      result.append(ContactSection(id: "pinned", title: "置顶", contacts: pinned))
    }
    if !recent.isEmpty {
      result.append(ContactSection(id: "recent", title: "最近", contacts: recent))
    }
    for title in customOrder {
      if let items = customMap[title], !items.isEmpty {
        result.append(ContactSection(id: "custom:\(title)", title: title, contacts: items))
      }
    }
    return result
  }

  init(state: SineItem = SineItem(), people: [SineItem] = []) {
    self.init(fullState: state, people: people, version: 1, contentVersion: 1)
  }

  private init(
    fullState state: SineItem, people: [SineItem], version: UInt64, contentVersion: UInt64
  ) {
    let rawRoomArray = state.raw["rooms"] as? [DeskObject]
    let rawContactArray = state.raw["contacts"] as? [DeskObject]
    rawRooms = rawRoomArray
    rawContacts = rawContactArray
    rawPeople = state.raw["people"] as? [DeskObject]
    rawUnbound = state.raw["unbound"] as? [DeskObject]
    summariesHash = Self.validToken(state.raw["summariesHash"])
    contactsHash = Self.validToken(state.raw["contactsHash"])
    blankDraft = state.flag("blankDraft")
    blankAssistant = state["blankAssistant"]
    rawPrimary = state["primary"]
    selectedID = state.id
    self.version = version
    self.contentVersion = contentVersion
    versionIdentity = DirectoryIdentity()
    contentIdentity = DirectoryIdentity()

    let builtRooms = Self.buildRooms(
      from: rawRoomArray, blankDraft: blankDraft, blankAssistant: blankAssistant,
      rawPrimary: rawPrimary)
    rooms = builtRooms.rooms
    rawRoomItems = builtRooms.rawRoomItems
    rawRoomById = builtRooms.rawRoomById
    roomGroups = builtRooms.roomGroups
    recentRooms = builtRooms.recentRooms
    archivedRooms = builtRooms.archivedRooms
    attentionRooms = builtRooms.attentionRooms
    archivedCount = builtRooms.archivedCount
    busyCount = builtRooms.busyCount

    let builtContacts = Self.buildContacts(
      from: rawContactArray, groups: builtRooms.roomGroups, people: people, selectedID: state.id)
    all = builtContacts.all
    visible = builtContacts.visible
    hidden = builtContacts.hidden
    sections = builtContacts.sections
    byId = builtContacts.byId
    activeID = Self.activeContactID(
      for: state.id, blankDraft: blankDraft, blankAssistant: blankAssistant,
      rawPrimary: rawPrimary, rawRoomById: builtRooms.rawRoomById)
  }

  private init(
    reusingRoomsFrom base: TopicDirectory,
    contacts built: BuiltContacts,
    rawContacts: [DeskObject]?,
    rawPeople: [DeskObject]?,
    rawUnbound: [DeskObject]?,
    contactsHash: String?,
    activeID: String,
    selectedID: String,
    version: UInt64,
    contentVersion: UInt64
  ) {
    all = built.all
    visible = built.visible
    hidden = built.hidden
    sections = built.sections
    byId = built.byId
    self.activeID = activeID
    self.selectedID = selectedID
    self.version = version
    self.contentVersion = contentVersion
    versionIdentity = version == base.version ? base.versionIdentity : DirectoryIdentity()
    contentIdentity =
      contentVersion == base.contentVersion ? base.contentIdentity : DirectoryIdentity()
    rooms = base.rooms
    rawRoomItems = base.rawRoomItems
    rawRoomById = base.rawRoomById
    roomGroups = base.roomGroups
    recentRooms = base.recentRooms
    archivedRooms = base.archivedRooms
    attentionRooms = base.attentionRooms
    archivedCount = base.archivedCount
    busyCount = base.busyCount
    rawRooms = base.rawRooms
    self.rawContacts = rawContacts
    self.rawPeople = rawPeople
    self.rawUnbound = rawUnbound
    summariesHash = base.summariesHash
    self.contactsHash = contactsHash
    blankDraft = base.blankDraft
    blankAssistant = base.blankAssistant
    rawPrimary = base.rawPrimary
  }

  private static func isVisitKey(_ key: String) -> Bool {
    key == "last" || key == "visited"
  }

  private static func isValidLastValue(_ value: Any?) -> Bool {
    value == nil || value is String
  }

  private static func isValidVisitedValue(_ value: Any?) -> Bool {
    guard let value else { return true }
    guard let n = value as? NSNumber, !isBoolNumber(n) else { return false }
    return !n.doubleValue.isNaN
  }

  private static func sameNonVisitFields(_ a: DeskObject, _ b: DeskObject) -> Bool {
    var aNonVisitCount = 0
    for (k, va) in a where !isVisitKey(k) {
      aNonVisitCount += 1
      guard let vb = b[k], sameDeskValue(va, vb) else { return false }
    }
    var bNonVisitCount = 0
    for k in b.keys where !isVisitKey(k) { bNonVisitCount += 1 }
    return aNonVisitCount == bNonVisitCount
  }

  private func applyingVisitOrSelection(
    visitChanges: [String: (last: String, visited: Double)],
    nextContacts: [DeskObject]?,
    nextSelected: String,
    nextActiveID: String
  ) -> (built: BuiltContacts, changed: Bool)? {
    var affected = Set(visitChanges.keys)
    if nextSelected != selectedID {
      if !activeID.isEmpty { affected.insert(activeID) }
      if !nextActiveID.isEmpty { affected.insert(nextActiveID) }
    }
    var replacements: [String: SineContact] = [:]
    var recentChanged = false
    for cid in affected {
      guard let existing = byId[cid] else { continue }
      let visit = visitChanges[cid]
      let result = existing.withVisitOrSelection(
        lastID: visit?.last ?? existing.storedLastID,
        visited: visit?.visited ?? existing.storedVisited,
        selected: nextSelected
      )
      if result.changed {
        replacements[cid] = result.contact
        if result.recentChanged { recentChanged = true }
      }
    }
    if replacements.isEmpty {
      return (
        BuiltContacts(all: all, visible: visible, hidden: hidden, sections: sections, byId: byId),
        false
      )
    }
    var nextById = byId
    for (cid, updated) in replacements { nextById[cid] = updated }
    if recentChanged {
      let sourceList = nextContacts ?? []
      var ordered: [SineContact] = []
      ordered.reserveCapacity(sourceList.count)
      for raw in sourceList {
        guard let id = raw["id"] as? String, let contact = nextById[id] else { return nil }
        ordered.append(contact)
      }
      ordered.sort { $0.recent > $1.recent }
      var nextVisible: [SineContact] = []
      var nextHidden: [SineContact] = []
      for contact in ordered {
        if contact.hidden {
          nextHidden.append(contact)
        } else if contact.canCreate || contact.last != nil {
          nextVisible.append(contact)
        }
      }
      let nextSections = Self.buildSections(from: nextVisible)
      return (
        BuiltContacts(
          all: ordered, visible: nextVisible, hidden: nextHidden, sections: nextSections,
          byId: nextById),
        true
      )
    }
    var nextAll = all
    for i in nextAll.indices {
      if let updated = replacements[nextAll[i].id] { nextAll[i] = updated }
    }
    var nextVisible = visible
    for i in nextVisible.indices {
      if let updated = replacements[nextVisible[i].id] { nextVisible[i] = updated }
    }
    var nextHidden = hidden
    for i in nextHidden.indices {
      if let updated = replacements[nextHidden[i].id] { nextHidden[i] = updated }
    }
    let nextSections = sections.map { section in
      var items = section.contacts
      var changed = false
      for i in items.indices {
        if let updated = replacements[items[i].id] {
          items[i] = updated
          changed = true
        }
      }
      return changed
        ? ContactSection(id: section.id, title: section.title, contacts: items) : section
    }
    return (
      BuiltContacts(
        all: nextAll, visible: nextVisible, hidden: nextHidden, sections: nextSections,
        byId: nextById),
      true
    )
  }

  private func tryVisitOnlyUpdate(
    nextContacts: [DeskObject]?,
    nextPeople: [DeskObject]?,
    nextUnbound: [DeskObject]?,
    nextContactsHash: String?,
    nextActiveID: String,
    nextSelected: String
  ) -> TopicDirectory? {
    let oldList = rawContacts ?? []
    let newList = nextContacts ?? []
    guard oldList.count == newList.count, byId.count == oldList.count else { return nil }
    var visitChanges: [String: (last: String, visited: Double)] = [:]
    for (oldRaw, newRaw) in zip(oldList, newList) {
      guard let oldID = oldRaw["id"] as? String,
        let newID = newRaw["id"] as? String,
        oldID == newID,
        Self.isValidLastValue(oldRaw["last"]),
        Self.isValidLastValue(newRaw["last"]),
        Self.isValidVisitedValue(oldRaw["visited"]),
        Self.isValidVisitedValue(newRaw["visited"]),
        Self.sameNonVisitFields(oldRaw, newRaw)
      else { return nil }
      let oldLast = (oldRaw["last"] as? String) ?? ""
      let newLast = (newRaw["last"] as? String) ?? ""
      let oldVisited = (oldRaw["visited"] as? NSNumber)?.doubleValue ?? 0
      let newVisited = (newRaw["visited"] as? NSNumber)?.doubleValue ?? 0
      if oldLast != newLast || oldVisited != newVisited {
        visitChanges[oldID] = (last: newLast, visited: newVisited)
      }
    }
    guard let applied = applyingVisitOrSelection(
      visitChanges: visitChanges, nextContacts: newList,
      nextSelected: nextSelected, nextActiveID: nextActiveID)
    else { return nil }
    let versionChanged = applied.changed || nextSelected != selectedID
    return TopicDirectory(
      reusingRoomsFrom: self, contacts: applied.built, rawContacts: nextContacts,
      rawPeople: nextPeople, rawUnbound: nextUnbound, contactsHash: nextContactsHash,
      activeID: nextActiveID, selectedID: nextSelected,
      version: versionChanged ? version &+ 1 : version, contentVersion: contentVersion)
  }

  func updating(state s: SineItem, people: [SineItem]) -> TopicDirectory {
    let nextRooms = s.raw["rooms"] as? [DeskObject]
    let nextContacts = s.raw["contacts"] as? [DeskObject]
    let nextPeople = s.raw["people"] as? [DeskObject]
    let nextUnbound = s.raw["unbound"] as? [DeskObject]
    let nextBlankDraft = s.flag("blankDraft")
    let nextBlankAssistant = s["blankAssistant"]
    let nextPrimary = s["primary"]
    let nextSummariesHash = Self.validToken(s.raw["summariesHash"])
    let nextContactsHash = Self.validToken(s.raw["contactsHash"])
    let nextSelected = s.id

    let sameBlank =
      blankDraft == nextBlankDraft
      && blankAssistant == nextBlankAssistant
      && rawPrimary == nextPrimary
    let sameRooms: Bool = {
      guard sameBlank else { return false }
      if let nextSummariesHash, let summariesHash {
        return nextSummariesHash == summariesHash
      }
      return Self.sameDeskArray(rawRooms, nextRooms)
    }()
    guard sameRooms else {
      return TopicDirectory(
        fullState: s, people: people, version: version &+ 1, contentVersion: contentVersion &+ 1)
    }

    let samePeople =
      rawPrimary == nextPrimary
      && Self.sameDeskArray(rawPeople, nextPeople)
      && Self.sameDeskArray(rawUnbound, nextUnbound)
    let sameContacts: Bool = {
      guard samePeople else { return false }
      if let nextContactsHash, let contactsHash {
        return nextContactsHash == contactsHash
      }
      return Self.sameDeskArray(rawContacts, nextContacts)
    }()
    let nextActiveID = Self.activeContactID(
      for: nextSelected, blankDraft: blankDraft, blankAssistant: blankAssistant,
      rawPrimary: rawPrimary, rawRoomById: rawRoomById)
    guard sameContacts else {
      if samePeople,
        let fast = tryVisitOnlyUpdate(
          nextContacts: nextContacts, nextPeople: nextPeople, nextUnbound: nextUnbound,
          nextContactsHash: nextContactsHash, nextActiveID: nextActiveID,
          nextSelected: nextSelected)
      {
        return fast
      }
      let built = Self.buildContacts(
        from: nextContacts, groups: roomGroups, people: people, selectedID: nextSelected)
      return TopicDirectory(
        reusingRoomsFrom: self, contacts: built, rawContacts: nextContacts,
        rawPeople: nextPeople, rawUnbound: nextUnbound, contactsHash: nextContactsHash,
        activeID: nextActiveID, selectedID: nextSelected, version: version &+ 1,
        contentVersion: contentVersion &+ 1)
    }

    guard nextSelected != selectedID else { return self }
    guard let applied = applyingVisitOrSelection(
      visitChanges: [:], nextContacts: rawContacts,
      nextSelected: nextSelected, nextActiveID: nextActiveID)
    else { return self }
    return TopicDirectory(
      reusingRoomsFrom: self, contacts: applied.built,
      rawContacts: rawContacts, rawPeople: rawPeople, rawUnbound: rawUnbound,
      contactsHash: contactsHash, activeID: nextActiveID, selectedID: nextSelected,
      version: version &+ 1, contentVersion: contentVersion)
  }

  func rooms(forMode mode: String) -> [SineItem] {
    switch mode {
    case "running": return attentionRooms
    case "archived": return archivedRooms
    default: return recentRooms
    }
  }

  func matches(_ room: SineItem, query: String) -> Bool {
    if query.isEmpty { return true }
    if byId[room["contact"]]?.name.localizedCaseInsensitiveContains(query) == true { return true }
    return !room.flag("private") && room["title"].localizedCaseInsensitiveContains(query)
  }
}

extension SineSession {
  var contacts: [SineContact] { directory.visible }
  var activeContact: SineContact? {
    directory.byId[state.id.isEmpty ? "person:" + assistant.or(primary) : directory.activeID]
  }
  var topicContact: SineContact? { directory.byId[contactSelection] }
  var currentTopicLabel: String {
    room.flag("private") ? "私密话题" : state["title"]
  }
  var canPickBlankAssistant: Bool { state.id.isEmpty && !state.flag("group") }
  func canUseMemory(_ owner: String) -> Bool {
    ["codex", "antigravity"].contains(owner)
      || people.contains {
        $0.id == owner && !$0.flag("unbound")
      }
  }
  func availableRoute(_ id: String, effort: String) -> SineItem? {
    guard let m = models.first(where: { $0.id == id }) else { return nil }
    var result: DeskObject = ["member": m["member"], "model": m["model"]]
    if !effort.isEmpty {
      guard m.items("levels").contains(where: { $0.id == effort }) else { return nil }
      result["effort"] = effort
    }
    return SineItem(result)
  }
  var primaryTopicRoute: SineItem? {
    if !state.flag("group"), assistant == primary,
      let own = availableRoute(modelID, effort: effort)
    {
      // A blank composer can display the first connected API as a fallback.
      // Only a saved primary route or a user's choice authorizes reusing it.
      if own["member"] != "api" || !state.id.isEmpty || routeWasExplicitlyChosen {
        return own
      }
    }
    let saved = state.child("primaryRoute")
    if let recent = availableRoute(saved.routeID, effort: saved["effort"]) { return recent }
    // A new API destination needs an explicit choice, even if it is the only one.
    guard let native = models.first(where: { $0["member"] != "api" }) else { return nil }
    return availableRoute(native.id, effort: "")
  }
  func modelCaption(_ person: SineItem) -> String {
    if person.flag("unbound") { return "" }
    if person.id == person["member"] { return "派单时选模型" }
    guard let m = models.first(where: { $0.id == person.routeID }) else {
      return person["model"].isEmpty ? "" : "模型不可用"
    }
    let service = m["service"] == m["name"] ? "" : m["service"]
    return [service, m["name"], m["endpoint"]].filter { !$0.isEmpty }.joined(separator: " · ")
  }
  var builtInMembers: [SineItem] {
    [
      SineItem([
        "id": "codex", "name": "Codex", "member": "codex", "wave": "triangle", "face": "tide",
      ]),
      SineItem([
        "id": "antigravity", "name": "Antigravity", "member": "antigravity", "wave": "pulse",
        "face": "ember",
      ]),
    ]
  }
  var groupChoices: [SineItem] {
    builtInMembers
      + people.map { p in
        if p.id != primary { return p }
        var item = p.raw
        item["unbound"] = models.isEmpty
        return SineItem(item)
      }
  }
  func startPerson(copying original: SineItem = SineItem()) {
    guard online, !isSwitching, !isCreating, nonce.isEmpty else { return }
    let copy = !original.id.isEmpty
    let source =
      copy ? (original.id == primary ? primaryTopicRoute ?? SineItem() : original) : model
    let taken = Set(people.map { $0["face"] + "/" + $0["wave"] })
    let index =
      (1..<(Ink.faces.count * Ink.waves.count)).first {
        let face = Ink.faces[$0 % Ink.faces.count].0
        let wave = Ink.waves[($0 + $0 / Ink.faces.count) % Ink.waves.count].0
        return !taken.contains(face + "/" + wave)
      } ?? people.count
    var seed: DeskObject = [
      "name": copy ? String(original["name"].prefix(12)) + " 副本" : "",
      "duty": original["duty"], "member": source["member"], "model": source["model"],
      "effort": copy ? source["effort"] : effort,
      "face": Ink.faces[index % Ink.faces.count].0,
      "wave": Ink.waves[(index + index / Ink.faces.count) % Ink.waves.count].0,
    ]
    if copy {
      var n = 2
      while people.contains(where: { $0["name"] == seed["name"] as? String }) {
        seed["name"] = String(original["name"].prefix(10)) + " 副本 \(n)"
        n += 1
      }
    }
    personSeed = SineItem(seed)
    show("quickPerson")
  }

  func createPerson(
    name: String, face: String, wave: String, route: String, effort: String, duty: String
  ) {
    guard panel?.id == "quickPerson", !isCreating, !name.trimmed.isEmpty else { return }
    var p: DeskObject = ["name": name.trimmed, "face": face, "wave": wave, "duty": duty]
    if let target = models.first(where: { $0.id == route }) {
      p["member"] = target["member"]
      p["model"] = target["model"]
      p["effort"] = effort
    } else if route.isEmpty {
      p["unbound"] = true
    } else {
      note("模型已变化，请重新选择。")
      return
    }
    message = ""
    send("savePerson", ["person": p])
  }

  func openContact(_ contact: SineContact) {
    guard let current = directory.byId[contact.id] else { return }
    if let room = current.last {
      select(room.id)
    } else if current.canCreate && current.topics.isEmpty {
      newTopic(for: current)
    } else {
      showTopics(current)
    }
  }

  func showTopics(_ contact: SineContact) {
    contactSelection = contact.id
    show("topics")
  }

  func openAttention(_ contact: SineContact) {
    guard let target = directory.byId[contact.id]?.attention else { return }
    if target.id == state.id {
      if ["search", "topics", "running", "recent", "archived"].contains(panel?.id) {
        closePanel()
      }
      focusAttention()
    } else {
      navigateToAttention(target.id)
    }
  }

  func focusAttention() {
    if let target = rows.first(where: {
      !$0.items("requests").isEmpty || !$0.child("localCheck").empty
    })
      ?? rows.first(where: { $0.problemOpen || $0["state"] == "waiting" })
    {
      focusReply = target.id
    }
  }

  func newTopic(for contact: SineContact) {
    guard let current = directory.byId[contact.id], current.canCreate else {
      note("此助手已移除，原话题仍可查看。")
      return
    }
    if current.isGroup {
      guard let source = current.last ?? current.topics.first else { return }
      createLocalTopic(["source": source.id, "contact": current.id])
    } else if let person = current.members.first {
      if person.flag("unbound") {
        personSeed = person
        show("assistant")
      } else {
        newDirectTopic(person.id)
      }
    }
  }

  func newDirectTopic(_ id: String) {
    var fields: DeskObject = ["assistant": id]
    if id == primary {
      guard let choice = primaryTopicRoute else {
        show(models.isEmpty ? "connections" : "primaryTopic")
        return
      }
      fields["route"] = choice.raw
    }
    createLocalTopic(fields)
  }

  func createGroup(
    name: String, members: [String], primaryModel: String = "", primaryEffort: String = ""
  ) {
    guard panel?.id == "newGroup", !isCreating, !name.trimmed.isEmpty,
      members.count >= 2, Set(members).count == members.count
    else { return }
    var fields: DeskObject = ["name": name.trimmed, "members": members]
    if members.contains(primary) {
      guard let explicit = availableRoute(primaryModel, effort: primaryEffort) else {
        note("请为小弦选择本群使用的模型。")
        return
      }
      fields["route"] = explicit.raw
    }
    message = ""
    createLocalTopic(fields)
  }

  func pinContact(_ c: SineContact) {
    send("contact", ["contact": c.id, "key": "pinned", "value": !c.pinned])
  }
  func hideContact(_ c: SineContact) {
    guard c.canHide else {
      note("请先处理进行中的任务和待确认事项。")
      return
    }
    send("contact", ["contact": c.id, "key": "hidden", "value": !c.hidden])
  }
  func editSection(_ c: SineContact) {
    contactSelection = c.id
    show("section")
  }
}

struct ContactSectionEditor: View {
  @ObservedObject var model: SineSession
  @SineState private var section = ""
  var body: some View {
    if let contact = model.topicContact {
      let validationError = SineSession.sectionValidationError(section)
      let busy = model.isCreating
      VStack(alignment: .leading, spacing: 16) {
        TextField("分区名，留空移回最近", text: $section)
          .sineField()
          .onChange(of: section) { _, value in
            model.saveSectionDraft(value, for: contact.id)
          }
        if let validationError {
          Text(verbatim: validationError)
            .font(.system(size: 14))
            .foregroundStyle(Ink.warning)
            .fixedSize(horizontal: false, vertical: true)
        }
        let choices = Set(model.directory.all.map(\.section)).subtracting([""]).sorted()
        if !choices.isEmpty {
          Picker("已有分区", selection: $section) {
            Text("最近").tag("")
            ForEach(choices, id: \.self) { Text($0).tag($0) }
            if !section.isEmpty && !choices.contains(section) { Text("新分区").tag(section) }
          }
        }
        HStack {
          Spacer()
          Button("移回最近") { section = "" }.buttonStyle(QuietButton())
          Button("保存分区") {
            guard validationError == nil, model.online, !busy else { return }
            model.message = ""
            let value = section.isEmpty ? "" : section.trimmed
            model.saveSectionDraft(section, for: contact.id)
            _ = model.send("contact", ["contact": contact.id, "key": "section", "value": value])
          }
          .buttonStyle(QuietButton(prominent: true, pad: 12))
          .disabled(busy || !model.online || validationError != nil)
        }
      }
      .disabled(busy)
      .onAppear { section = model.initialSectionDraft(for: contact) }
      .onChange(of: contact.id) { _, _ in
        section = model.initialSectionDraft(for: contact)
      }
    }
  }
}

final class TopicFilterCache: ObservableObject {
  private var contentVersion: UInt64 = 0
  private var selectionVersion: UInt64 = 0
  private var contentIdentity: DirectoryIdentity?
  private var versionIdentity: DirectoryIdentity?
  private var scoped = false
  private var contactID = ""
  private var query = ""
  private var contacts: [SineContact] = []
  private var topics: [SineItem] = []

  @MainActor func resolve(
    directory: TopicDirectory, scoped: Bool, contactID: String, query: String
  ) -> (contacts: [SineContact], topics: [SineItem]) {
    let scopeKey = scoped ? contactID : ""
    if query.isEmpty {
      let c = scoped ? [] : directory.all
      let t = scoped ? (directory.byId[contactID]?.topics ?? []) : directory.rooms
      return (c, t)
    }
    if contentIdentity === directory.contentIdentity
      && contentVersion == directory.contentVersion && self.scoped == scoped
      && self.contactID == scopeKey && self.query == query
    {
      if versionIdentity !== directory.versionIdentity || selectionVersion != directory.version {
        if contacts.count == 1, let only = contacts.first {
          contacts = [directory.byId[only.id] ?? only]
        } else if !contacts.isEmpty {
          let matchedIDs = Set(contacts.map(\.id))
          contacts = directory.all.filter { matchedIDs.contains($0.id) }
        }
        selectionVersion = directory.version
        versionIdentity = directory.versionIdentity
      }
      return (contacts, topics)
    }
    #if SINE_CHECKS
      TopicBrowser.filterCount += 1
    #endif
    let sourceRooms = scoped ? (directory.byId[contactID]?.topics ?? []) : directory.rooms
    let nextTopics = sourceRooms.filter { directory.matches($0, query: query) }
    let nextContacts: [SineContact] =
      scoped
      ? []
      : directory.all.filter {
        $0.name.localizedCaseInsensitiveContains(query)
          || $0.section.localizedCaseInsensitiveContains(query)
      }
    contentVersion = directory.contentVersion
    selectionVersion = directory.version
    contentIdentity = directory.contentIdentity
    versionIdentity = directory.versionIdentity
    self.scoped = scoped
    self.contactID = scopeKey
    self.query = query
    contacts = nextContacts
    topics = nextTopics
    return (nextContacts, nextTopics)
  }
}

struct TopicBrowser: View {
  #if SINE_CHECKS
    @MainActor static var filterCount = 0
  #endif
  let model: SineSession
  @ObservedObject private var dir: DirectorySlice
  let scoped: Bool
  @SineState private var text = ""
  @FocusState private var focused: Bool
  @StateObject private var filterCache = TopicFilterCache()
  init(model: SineSession, scoped: Bool) {
    self.model = model
    self.scoped = scoped
    _dir = ObservedObject(wrappedValue: model.directorySlice)
  }
  var body: some View {
    let directory = dir.directory
    let query = text.trimmed
    let filtered = filterCache.resolve(
      directory: directory, scoped: scoped, contactID: dir.contactSelection, query: query)
    let contacts = filtered.contacts
    let topics = filtered.topics
    VStack(alignment: .leading, spacing: 8) {
      if scoped, let current = directory.byId[dir.contactSelection] {
        HStack {
          ContactFace(contact: current, size: 36)
          Text(verbatim: current.name).font(.system(size: 18, weight: .semibold))
          Spacer()
          if current.canCreate {
            Button("新话题") { model.newTopic(for: current) }.buttonStyle(
              QuietButton(prominent: true, pad: 12))
          }
        }.padding(.bottom, 10)
      }
      TextField(scoped ? "搜索当前话题标题" : "搜助手、群聊、分区或话题", text: $text)
        .sineField().focused($focused).onSubmit {
          if let contact = contacts.first {
            model.openContact(contact)
          } else if let room = topics.first {
            model.select(room.id)
          }
        }
      TopicScroller { native in
        if !contacts.isEmpty {
          Text("助手与群聊").font(.system(size: 15, weight: .medium)).foregroundStyle(Ink.sub).padding(
            .top, 12)
          ContactRows(
            model: model, contacts: contacts, native: native,
            directory: directory, selectedID: dir.selectedID, scale: dir.scale)
        }
        if !topics.isEmpty {
          Text("话题").font(.system(size: 15, weight: .medium)).foregroundStyle(Ink.sub).padding(
            .top, 12)
          TopicRows(
            model: model, rooms: topics, current: dir.selectedID, scale: dir.scale, native: native,
            showContact: !scoped, directory: directory)
        } else if contacts.isEmpty {
          Text("没有匹配的话题").foregroundStyle(Ink.sub).padding(.top, 16)
        }
      }
    }.onAppear { focused = true }
  }
}
