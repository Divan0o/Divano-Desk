import AppKit
import SwiftUI
import UniformTypeIdentifiers

// Dynamic values only at the private pipe boundary. Native controls choose the action and owner.
struct SineItem: Identifiable {
  let raw: DeskObject
  init(_ fields: DeskObject = [:]) { raw = fields }
  var id: String { self["id"] }
  var empty: Bool { raw.isEmpty }
  subscript(_ key: String) -> String { raw[key] as? String ?? "" }
  func flag(_ key: String) -> Bool { raw[key] as? Bool ?? false }
  func number(_ key: String) -> Double { (raw[key] as? NSNumber)?.doubleValue ?? 0 }
  func count(_ key: String) -> Int { Int(number(key)) }
  func child(_ key: String) -> SineItem { SineItem(raw[key] as? DeskObject ?? [:]) }
  func items(_ key: String) -> [SineItem] { (raw[key] as? [DeskObject] ?? []).map(SineItem.init) }
  func strings(_ key: String) -> [String] { raw[key] as? [String] ?? [] }
  var routeID: String { self["member"] + ":" + self["model"] }
  func date(_ key: String) -> Date { Date(timeIntervalSince1970: number(key) / 1000) }
}
extension String {
  func or(_ fallback: String) -> String { isEmpty ? fallback : self }
  var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}
struct SinePanel: Identifiable { let id: String }

@MainActor final class SineSession: ObservableObject {
  unowned let app: Workbench
  @Published var state = SineItem()
  @Published var online = false
  @Published var draft = ""
  @Published var replyToCard = ""
  let replyCache = ReplyCache()
  @Published var skillMenu: SkillMenu? {
    didSet {
      if !updating && (oldValue == nil) != (skillMenu == nil) { syncEditingState() }
    }
  }
  @Published var staged: SkillDraft? {
    didSet {
      if !updating && (oldValue == nil) != (staged == nil) { syncEditingState() }
      if !updating {
        if let text = staged?.text, text.utf16.count > Self.maxDraftUTF16Length {
          note(draftOverLimitMessage(for: text))
        } else if (oldValue?.text.utf16.count ?? 0) > Self.maxDraftUTF16Length,
          !isDraftOverLimit
        {
          clearDraftLimitMessageIfNeeded()
        }
      }
    }
  }
  @Published var skillPreferences: SkillPreferences {
    didSet { skillPreferences.save(skillStore) }
  }
  private let skillStore: UserDefaults?
  var roundSkill: BuiltInSkill?
  @Published var project = ""
  @Published var assistant = ""
  @Published var modelID = ""
  @Published var effort = ""
  @Published var computer = "电脑"
  @Published var computerBeat = ""
  @Published var scale: CGFloat = 1
  @Published var archived = false
  @Published var panel: SinePanel? {
    // A new editor can have the same name as the one whose receipt is still in flight.
    didSet {
      pendingChoice = nil
      if panel?.id != "memory" { memoryRequest = nil }
    }
  }
  @Published var message = ""
  @Published var notice = ""
  @Published var profiles = [APIProfile]()
  @Published var previous = SineItem()
  @Published var oldDraft = SineItem()
  @Published var context = ContextSession()
  @Published var preview = SineItem()
  @Published var memory = SineItem()
  @Published var source = SineItem()
  @Published var memorySeed = ""
  var memoryRoute = ""
  var roundDraft: SineRoundDraft?
  var canEditRound: Bool {
    roundDraft?.room == state.id && panel?.id == "confirm" && !nonce.isEmpty && !prepared
      && !dispatched
  }
  func editRound() {
    guard canEditRound else { return }
    abandon()
    show("round")
  }
  @Published var personSeed = SineItem()
  private(set) var directory = TopicDirectory()
  var contactSelection = ""
  var isCreating: Bool {
    pendingChoice != nil || isSwitching || pendingDraftFlush != nil
  }
  struct TeamCreationDraft {
    let creationId: String
    let book: SineItem
  }
  @Published var teamSeed = SineItem()
  @Published var teamCreationDraft: TeamCreationDraft?
  var createdTeam: SineItem? {
    guard let draft = teamCreationDraft else { return nil }
    return state.items("teams").first { $0.id == draft.creationId }
  }
  @Published var teamID = ""
  @Published var intent = "both"
  @Published var nonce = ""
  @Published var locks = Set<String>()
  @Published var focus = 0
  @Published var scrollRequest = 0
  @Published var focusReply = ""
  @Published var recoverySource = SineItem()
  @Published var goalSeed = ""
  var goalCommandDraft = ""
  var goalCommandRevision = ""
  enum DraftFlushOutcome: Equatable {
    case flushed
    case failed(String)
  }
  struct OfflineDraft: Equatable {
    let roomId: String
    let baseDraftRevision: String
    let baseDraftText: String
    let fromSentClear: Bool
    let preClearRevision: String
    let preClearText: String
    let text: String
    let draftRevision: String
    let project: String
    let assistant: String
    let modelID: String
    let effort: String
    let projectChanged: Bool
    let assistantChanged: Bool
    let routeChanged: Bool
    var replyToCard: String = ""
  }
  struct OfflineDraftSnapshot: Equatable {
    let roomId: String
    let currentRoomId: String
    let epoch: UUID
    let offline: OfflineDraft
    let draft: String
    let draftRevision: String
    let online: Bool
    let canRestore: Bool
    let wasAuthorizingOrConfirming: Bool
    let wasLocked: Bool
  }
  private enum OfflineDraftResolution {
    case alreadySaved
    case restore
    case conflict
  }
  static let maxDraftUTF16Length = 100_000
  private static let draftOverLimitPrefix = "草稿超过上限 "
  private enum DraftFlushPurpose: Equatable {
    case terminate
    case action
  }
  private struct PendingDraftFlush {
    let token: String
    let roomId: String
    let draftRevision: String
    let epoch: UUID
    let purpose: DraftFlushPurpose
    let completion: (DraftFlushOutcome) -> Void
  }
  // Only one folder picker or editor can own the active UI at a time.
  private struct PendingChoice {
    let requestID = UUID().uuidString.lowercased()
    let op: String
    let origin: String
    let creationID: String?
  }
  private static let unavailableSelectedModelMessage =
    "已保留所选模型，但该模型暂不可用，请手动选择可用模型后再发送。"
  var draftRevision = ""
  private(set) var draftDirty = false
  private(set) var draftSaveFailed = false
  private var lastConfirmedDraftRevision = ""
  private var loadedDraftRevision = ""
  private var loadedDraftText = ""
  private var draftProjectChanged = false
  private var draftAssistantChanged = false
  private var draftRouteChanged = false
  private(set) var routeWasExplicitlyChosen = false
  private var draftFromSentClear = false
  private var preClearDraftRevision = ""
  private var preClearDraftText = ""
  private var awaitingReconnectState = false
  @Published private(set) var offlineDrafts: [String: OfflineDraft] = [:]
  @Published private(set) var offlineConflicts: Set<String> = []
  private var pendingDraftFlush: PendingDraftFlush?
  private var draftFlushTimeout: DispatchWorkItem?
  @Published private var pendingChoice: PendingChoice?
  var isDraftOverLimit: Bool { draft.utf16.count > Self.maxDraftUTF16Length }
  var isStagedOverLimit: Bool { (staged?.text.utf16.count ?? 0) > Self.maxDraftUTF16Length }
  var hasCurrentOfflineConflict: Bool { offlineConflicts.contains(state.id) }
  func draftOverLimitMessage(for value: String) -> String {
    let count = value.utf16.count
    let overflow = count - Self.maxDraftUTF16Length
    return
      "草稿超过上限 \(Self.maxDraftUTF16Length) 个字符单元（当前 \(count)，超出 \(overflow)）。内容已保留在输入框，可复制或删减后重试保存。"
  }
  var draftOverLimitMessage: String { draftOverLimitMessage(for: draft) }
  var hasUnconfirmedOfflineDrafts: Bool { !offlineDrafts.isEmpty }
  var hasUnconfirmedCurrentDraft: Bool {
    if draftDirty || draftSaveFailed { return true }
    return !draftRevision.isEmpty && draftRevision != lastConfirmedDraftRevision
  }
  var hasUnconfirmedDraft: Bool {
    hasUnconfirmedCurrentDraft || hasUnconfirmedOfflineDrafts
  }
  var canEditDraft: Bool {
    online && !isSwitching && nonce.isEmpty && !state.flag("archived")
      && !state.flag("readonly") && !hasCurrentOfflineConflict && !awaitingReconnectState
  }
  private var acceptsChoice: Bool {
    online && !awaitingReconnectState && !isSwitching && !app.pendingTerminate
      && !context.saving && !isAuthorizingOrConfirming && !isArchiveEditingOrPreparing
      && pendingDraftFlush == nil
  }
  var canPickProject: Bool { state.id.isEmpty || state.flag("provisional") }
  var canEditBlankProject: Bool {
    acceptsChoice && panel == nil && canPickProject && canEditDraft && staged == nil
  }
  private func choiceOrigin(_ op: String) -> String? {
    guard acceptsChoice else { return nil }
    switch op {
    case "folder": return canEditBlankProject ? project : nil
    case "savePerson" where panel?.id == "quickPerson": return ""
    case "savePerson", "deletePerson": return panel?.id == "assistant" ? personSeed.id : nil
    case "team": return panel?.id == "team" ? teamSeed.id : nil
    case "contact": return panel?.id == "section" ? contactSelection : nil
    default: return nil
    }
  }
  private func consumeChoice(_ reply: SineItem, op: String) -> Bool {
    guard let pending = pendingChoice, pending.op == op,
      reply["requestId"] == pending.requestID
    else { return false }
    if let id = pending.creationID, reply["creationId"] != id || reply.id != id { return false }
    pendingChoice = nil
    guard !reply.id.isEmpty, choiceOrigin(op) == pending.origin else { return false }
    return op == "folder" || pending.origin.isEmpty || reply.id == pending.origin
  }
  // Keep one creation identity until its receipt is known or the user starts over.
  // The next state already contains the team list, so recovery needs no write.
  func saveTeam(_ book: DeskObject) {
    guard !isCreating, choiceOrigin("team") != nil else { return }
    if !teamSeed.id.isEmpty {
      send("team", ["id": teamSeed.id, "book": book])
      return
    }
    guard createdTeam == nil else {
      note("团队已保存，可返回团队列表查看。")
      return
    }
    let id = teamCreationDraft?.creationId ?? UUID().uuidString.lowercased()
    teamCreationDraft = TeamCreationDraft(creationId: id, book: SineItem(book))
    send("team", ["creationId": id, "book": book])
  }
  private var canFlushCurrentDraft: Bool { canEditDraft && !isDraftOverLimit }
  var canFlushDraft: Bool {
    canFlushCurrentDraft && !hasUnconfirmedOfflineDrafts
  }
  var isAuthorizingOrConfirming: Bool {
    !nonce.isEmpty || panel?.id == "confirm"
  }
  var offlineDraftRoomIDs: [String] {
    guard !offlineDrafts.isEmpty else { return [] }
    let current = state.id
    return offlineDrafts.keys.sorted { a, b in
      if a == b { return false }
      if a == current { return true }
      if b == current { return false }
      if a.isEmpty { return true }
      if b.isEmpty { return false }
      return a < b
    }
  }
  var offlineDraftStatusText: String {
    guard !offlineDrafts.isEmpty else { return "" }
    if hasOfflineDraft(for: state.id) {
      if state.flag("archived") { return "当前对话已归档，有离线草稿" }
      if state.flag("readonly") { return "当前对话为只读，有离线草稿" }
      if offlineConflicts.contains(state.id) { return "有两个版本的草稿" }
      return "当前对话有离线草稿"
    }
    return "有 \(offlineDrafts.count) 份离线草稿"
  }
  func offlineDraftTitle(for roomId: String) -> String {
    if roomId.isEmpty { return "新对话" }
    if let title = rooms.first(where: { $0.id == roomId })?.topicLabel.trimmed, !title.isEmpty {
      return title
    }
    return "原对话"
  }
  func offlineDraftDisplayTitle(for roomId: String, maxLength: Int = 24) -> String {
    let raw = offlineDraftTitle(for: roomId)
    let singleLine = raw.split(whereSeparator: { $0.isWhitespace || $0.isNewline }).joined(
      separator: " ")
    let base = singleLine.isEmpty ? (roomId.isEmpty ? "新对话" : "原对话") : singleLine
    guard maxLength > 1, base.count > maxLength else { return base }
    return String(base.prefix(maxLength - 1)) + "…"
  }
  func canRestoreOfflineDraft(for roomId: String) -> Bool {
    online && !isSwitching && !isAuthorizingOrConfirming && state.id == roomId
      && state.flag("ready") && !state.flag("archived") && !state.flag("readonly")
      && offlineDrafts[roomId] != nil
  }
  func offlineDraftSnapshot(for roomId: String) -> OfflineDraftSnapshot? {
    guard let offline = offlineDrafts[roomId] else { return nil }
    return OfflineDraftSnapshot(
      roomId: roomId,
      currentRoomId: state.id,
      epoch: epoch,
      offline: offline,
      draft: draft,
      draftRevision: draftRevision,
      online: online,
      canRestore: canRestoreOfflineDraft(for: roomId),
      wasAuthorizingOrConfirming: isAuthorizingOrConfirming,
      wasLocked: state.flag("archived") || state.flag("readonly")
    )
  }
  func hasOfflineDraft(for roomId: String) -> Bool { offlineDrafts[roomId] != nil }
  @discardableResult
  func restoreOfflineDraft(for roomId: String, matching snapshot: OfflineDraftSnapshot? = nil)
    -> Bool
  {
    if let snapshot {
      guard snapshot.roomId == roomId,
        snapshot.canRestore,
        snapshot.currentRoomId == state.id,
        snapshot.epoch == epoch,
        snapshot.draft == draft,
        snapshot.draftRevision == draftRevision,
        offlineDrafts[roomId] == snapshot.offline
      else { return false }
    }
    guard online, !isSwitching, !isAuthorizingOrConfirming,
      state.id == roomId, state.flag("ready"),
      !state.flag("archived"), !state.flag("readonly"),
      let offline = offlineDrafts.removeValue(forKey: roomId)
    else { return false }
    offlineConflicts.remove(roomId)
    skillMenu = nil
    applyOfflineDraft(offline, serverState: state)
    if isDraftOverLimit {
      note(draftOverLimitMessage)
    } else if needsProjectSelection {
      note(Self.projectLostMessage)
    } else if hasUnavailableSelectedModel {
      note(Self.unavailableSelectedModelMessage)
    } else if offlineDrafts.isEmpty {
      note("已恢复离线草稿，尚未保存。", temporary: true)
    }
    return true
  }
  @discardableResult
  func discardOfflineDraft(for roomId: String, matching snapshot: OfflineDraftSnapshot? = nil)
    -> Bool
  {
    if let snapshot {
      guard snapshot.roomId == roomId,
        snapshot.currentRoomId == state.id,
        snapshot.epoch == epoch,
        snapshot.online == online,
        !isSwitching,
        snapshot.wasAuthorizingOrConfirming || !isAuthorizingOrConfirming,
        offlineDrafts[roomId] == snapshot.offline
      else { return false }
      if snapshot.roomId == state.id {
        let lockedNow = state.flag("archived") || state.flag("readonly")
        guard snapshot.draft == draft, snapshot.draftRevision == draftRevision,
          lockedNow == snapshot.wasLocked
        else { return false }
      }
    }
    let removed = offlineDrafts.removeValue(forKey: roomId) != nil
    offlineConflicts.remove(roomId)
    return removed
  }
  private func resetDraftChangeFlags() {
    draftProjectChanged = false
    draftAssistantChanged = false
    draftRouteChanged = false
    draftFromSentClear = false
    preClearDraftRevision = ""
    preClearDraftText = ""
  }
  private func stashOfflineDraft() {
    guard state.flag("ready"), !offlineConflicts.contains(state.id) else { return }
    let revision = draftRevision.isEmpty ? UUID().uuidString.lowercased() : draftRevision
    draftRevision = revision
    offlineDrafts[state.id] = OfflineDraft(
      roomId: state.id,
      baseDraftRevision: loadedDraftRevision,
      baseDraftText: loadedDraftText,
      fromSentClear: draftFromSentClear,
      preClearRevision: preClearDraftRevision,
      preClearText: preClearDraftText,
      text: draft,
      draftRevision: revision,
      project: project,
      assistant: assistant,
      modelID: modelID,
      effort: effort,
      projectChanged: draftProjectChanged,
      assistantChanged: draftAssistantChanged,
      routeChanged: draftRouteChanged, replyToCard: replyToCard
    )
  }
  private func classifyOfflineDraft(_ offline: OfflineDraft, serverState s: SineItem)
    -> OfflineDraftResolution
  {
    let serverDraft = s["draft"]
    let serverRev = s["draftRevision"]
    let pref = s.child("route")
    let serverModelID = pref.empty ? "" : pref.routeID
    let projectMatches = !offline.projectChanged || s["project"] == offline.project
    let assistantMatches =
      !offline.assistantChanged || s["assistant"].or(primary) == offline.assistant
    let routeMatches =
      !offline.routeChanged
      || (serverModelID == offline.modelID && pref["effort"] == offline.effort)
    let cardMatches = s["replyToCard"] == offline.replyToCard
    if !offline.draftRevision.isEmpty && serverRev == offline.draftRevision
      && serverDraft == offline.text
    {
      // Identical bytes are not a receipt for a different destination, route or card source.
      return (projectMatches && assistantMatches && routeMatches && cardMatches)
        ? .alreadySaved : .restore
    }
    if offline.text.trimmed.isEmpty && serverDraft.trimmed.isEmpty && serverRev.isEmpty {
      if !offline.projectChanged && !offline.assistantChanged && !offline.routeChanged {
        return cardMatches ? .alreadySaved : .restore
      }
      return (projectMatches && assistantMatches && routeMatches && cardMatches)
        ? .alreadySaved : .restore
    }
    if serverRev == offline.baseDraftRevision && serverDraft == offline.baseDraftText {
      return .restore
    }
    if offline.fromSentClear && !offline.preClearRevision.isEmpty
      && serverRev == offline.preClearRevision && serverDraft == offline.preClearText
    {
      return .restore
    }
    return .conflict
  }
  private func applyOfflineDraft(_ offline: OfflineDraft, serverState s: SineItem) {
    draft = offline.text
    replyToCard = offline.replyToCard
    draftRevision =
      (offline.draftRevision.isEmpty || offline.draftRevision == s["draftRevision"])
      ? UUID().uuidString.lowercased()
      : offline.draftRevision
    lastConfirmedDraftRevision = s["draftRevision"]
    loadedDraftRevision = s["draftRevision"]
    loadedDraftText = s["draft"]
    draftDirty = true
    draftSaveFailed = true
    draftFromSentClear = offline.fromSentClear
    preClearDraftRevision = offline.preClearRevision
    preClearDraftText = offline.preClearText
    draftProjectChanged = offline.projectChanged
    draftAssistantChanged = offline.assistantChanged
    draftRouteChanged = offline.routeChanged
    routeWasExplicitlyChosen = offline.routeChanged
    if offline.projectChanged && canPickProject {
      if !offline.project.isEmpty,
        s.items("projects").contains(where: { $0.id == offline.project })
      {
        project = offline.project
      } else {
        project = ""
      }
    }
    if offline.assistantChanged,
      offline.assistant == primary
        || s.items("people").contains(where: { $0.id == offline.assistant })
    {
      assistant = offline.assistant
    }
    if offline.routeChanged, Self.isValidRouteID(offline.modelID) {
      // Preserve the user's explicit model and effort even if currently unavailable.
      modelID = offline.modelID
      effort = offline.effort
    }
  }
  private var sentDraftRevision = ""
  private var sentOriginRoom = ""
  private var sentGoalCommand = false
  private var reportedEditingRoom: String?
  func locate(_ row: SineItem) {
    closePanel()
    focusReply = row.id
  }
  @Published var showTail = false
  @Published var selectedRoom = SineItem()
  @Published var choosingArchive = false
  let libraryFile: URL
  @Published var archiveConsent = ArchiveConsent.stored
  @Published var archiveRoot: KnowledgeStore?
  @Published var archivePaused = ArchiveConsent.suspended
  @Published var archiveDirty = false
  var archiveCanRestoreOnDiscard = false
  var archivePreparing: Bool { archivePrepareRequest != nil }
  @Published var archiveSummaryDraft = false
  @Published var archiveExcludedDraft = Set<String>()
  @Published var archivePanelOpen = false
  @Published var archiveClosePrompt = false
  let archiveWriteGate = ArchiveWriteGate()
  var archivePendingLeave: ArchiveLeaveAction?
  @Published var archivePrepareRequest: ArchivePrepareRequest?
  var archivePrepareTimeout: Task<Void, Never>?
  var archiveLoadToken = UUID()
  private static let memoryOps = ["memory", "saveMemory", "dropMemory"]
  // Only correlation metadata lives here. A snapshot must never replay a write.
  @Published private var memoryRequest: SineItem?
  var readingMemory: Bool { memoryRequest?["op"] == "memory" }
  private func consumeMemory(_ reply: SineItem) -> Bool {
    guard let request = memoryRequest, panel?.id == "memory", online,
      reply["owner"] == memory["owner"], reply["owner"] == request["owner"],
      reply["op"] == request["op"], reply["requestId"] == request["requestId"]
    else { return false }
    memoryRequest = nil
    return true
  }
  @Published var savedMemoryCounter = 0
  @Published var lastMemoryIssue = SineItem()
  @Published var memoryIssueCounter = 0
  var post: ((DeskObject) -> Bool)?
  var ticketByJob = [String: String]()
  private var updating = false
  private struct Navigation {
    let op: String
    let destination: String?
    let jumpToAttention: Bool
  }
  @Published private var choosing: Navigation?
  var isSwitching: Bool { choosing != nil }
  private var sentDraft = ""
  private var dispatched = false
  private var prepared = false
  private var lastNotice: Task<Void, Never>?
  private(set) var epoch = UUID()
  var primary: String { state["primary"].or("051e0000-0000-4000-8000-000000000001") }
  var models: [SineItem] { state.items("models") }
  var model: SineItem { models.first { $0.id == modelID } ?? SineItem() }
  var rooms: [SineItem] { state.items("rooms") }
  var room: SineItem { rooms.first { $0.id == state.id } ?? SineItem() }
  var rows: [SineItem] { state.items("rows") }
  var isWorking: Bool { ["running", "waiting"].contains(state["activity"]) }
  var primaryPerson: SineItem {
    SineItem(["id": primary, "name": "小弦", "wave": "sine", "face": "fern"])
  }
  var people: [SineItem] { [primaryPerson] + state.items("people") + state.items("unbound") }
  var person: SineItem {
    if let item = people.first(where: { $0.id == assistant }) { return item }
    let other = state.child("person")
    return other.empty ? primaryPerson : other
  }
  var projectInfo: SineItem { state.items("projects").first { $0.id == project } ?? SineItem() }
  var needsProjectSelection: Bool {
    canPickProject && state.raw["projects"] != nil && projectInfo.empty
      && !state.flag("archived") && !state.flag("readonly")
  }
  static func parseRouteID(_ id: String) -> (member: String, model: String)? {
    guard let colon = id.firstIndex(of: ":") else { return nil }
    let member = String(id[..<colon])
    let model = String(id[id.index(after: colon)...])
    guard ["codex", "antigravity", "api"].contains(member), !model.isEmpty else { return nil }
    if member == "api" {
      guard let slash = model.firstIndex(of: "/"),
        slash > model.startIndex,
        model.index(after: slash) < model.endIndex
      else { return nil }
    }
    return (member, model)
  }
  static func isValidRouteID(_ id: String) -> Bool { parseRouteID(id) != nil }
  var hasUnavailableSelectedModel: Bool {
    !state.flag("group") && !modelID.isEmpty && model.empty
  }
  var route: DeskObject {
    // A missing catalog entry is still an explicit draft choice, never a fallback.
    guard let selected = Self.parseRouteID(modelID) else { return [:] }
    var fields: DeskObject = ["member": selected.member, "model": selected.model]
    if !effort.isEmpty { fields["effort"] = effort }
    return fields
  }
  var canSend: Bool {
    canEditDraft && !isDraftOverLimit && !isStagedOverLimit && !draft.trimmed.isEmpty
      && !projectInfo.empty && (state.flag("group") || !model.empty)
  }
  init(
    _ owner: Workbench, skillStore: UserDefaults? = SkillPreferences.standard,
    libraryFile: URL = DeskPaths.base.appendingPathComponent("knowledge.json")
  ) {
    self.libraryFile = libraryFile
    app = owner
    self.skillStore = skillStore
    skillPreferences = .read(skillStore)
    let v = UserDefaults.standard.double(forKey: "deskTextScale")
    scale = min(1.5, max(1, v))
  }
  func note(_ text: String, temporary: Bool = false) {
    lastNotice?.cancel()
    if !temporary {
      message = text
      return
    }
    notice = text
    lastNotice = Task { [weak self] in
      try? await Task.sleep(for: .seconds(4))
      if !Task.isCancelled { self?.notice = "" }
    }
  }
  private func syncEditingState() {
    let active = online && !state.id.isEmpty && (staged != nil || skillMenu != nil)
    if active {
      if let oldRoom = reportedEditingRoom, oldRoom != state.id {
        reportedEditingRoom = nil
        send("editing", ["id": oldRoom, "active": false])
      }
      if reportedEditingRoom != state.id {
        reportedEditingRoom = state.id
        send("editing", ["id": state.id, "active": true])
      }
    } else if let oldRoom = reportedEditingRoom {
      reportedEditingRoom = nil
      if online { send("editing", ["id": oldRoom, "active": false]) }
    }
  }
  @discardableResult
  func send(_ op: String, _ input: DeskObject = [:]) -> Bool {
    var body = input
    body["op"] = op
    if Self.memoryOps.contains(op) {
      let req = SineItem(body)
      guard memoryRequest == nil, online, panel?.id == "memory",
        UUID(uuidString: req["requestId"]) != nil, !req["owner"].isEmpty,
        req["owner"] == memory["owner"], canUseMemory(req["owner"]),
        op == "memory" || (!memory["version"].isEmpty && req["version"] == memory["version"])
      else { return false }
      memoryRequest = SineItem(["op": op, "owner": req["owner"], "requestId": req["requestId"]])
    }
    if ["folder", "savePerson", "deletePerson", "team"].contains(op)
      || (op == "contact" && input["key"] as? String == "section")
    {
      // A single editor owns the receipt slot until it closes or gets an answer.
      guard pendingChoice == nil, let origin = choiceOrigin(op) else { return false }
      let creationID = op == "team" && origin.isEmpty ? (input["creationId"] as? String) : nil
      let request = PendingChoice(op: op, origin: origin, creationID: creationID)
      pendingChoice = request
      body["requestId"] = request.requestID
    }
    let ok = post?(body) ?? app.service.send(body)
    if !ok {
      if Self.memoryOps.contains(op) {
        memoryRequest = nil
        note("记忆操作未发送，请先检查本机服务连接。")
        return false
      }
      if let request = body["requestId"] as? String, pendingChoice?.requestID == request {
        pendingChoice = nil
      }
      if op == "draft" {
        draftSaveFailed = true
        draftDirty = true
        note("草稿保存失败，当前文字已保留，请检查本机服务连接后重试。")
      } else if op == "editing" {
        if input["active"] as? Bool == true, reportedEditingRoom == input["id"] as? String {
          reportedEditingRoom = nil
        }
      } else if op == choosing?.op {
        choosing = nil
        note("切换对话失败，当前内容已保留，请检查本机服务连接后重试。")
      } else if ["archive", "archivePreview", "archivePrepare"].contains(op) {
        pauseArchive()
        note("未连接本机服务，归档操作未确认，自动归档已暂停。")
      } else if op == "archiveAck" || op == "snapshot" {
        return false
      } else {
        context.saving = false
        context.loading = false
        message = "未连接本机服务，请重新连接。"
        resetPendingTurn()
      }
    }
    return ok
  }
  func show(_ id: String) {
    if context.saving {
      if id != panel?.id {
        note("正在保存上下文设置，请稍候。", temporary: true)
      }
      return
    }
    if isAuthorizingOrConfirming {
      let enteringConfirm =
        id == "confirm" && !nonce.isEmpty && !preview.empty && preview["nonce"] == nonce
      if !enteringConfirm {
        if id != panel?.id {
          note("本轮正在核对或授权，请先完成或取消。", temporary: true)
        }
        return
      }
    }
    if panel?.id == "archive", id != "archive", archiveDirty || archivePreparing {
      requestArchiveLeave(.back(id))
      return
    }
    if archivePreparing, id != "archive" {
      note("正在等待服务确认归档设置，请稍候。", temporary: true)
      return
    }
    guard online || ["settings", "skills", "connections"].contains(id) else { return }
    if ["goal", "round", "context"].contains(id), !validateDraft() { return }
    if id == "goal", blocksDirectContext(for: .goal) { return }
    if id == "round",
      blocksDirectContext(for: roundSkill ?? (intent == "review" ? .review : .team))
    {
      return
    }
    if panel?.id == "archive", id != "archive" { exitArchivePanel() }
    cancelSkills()
    if id == "archive" { openArchivePanel() }
    if id != "goal" {
      goalCommandDraft = ""
      goalCommandRevision = ""
    }
    panel = SinePanel(id: id)
  }
  func closePanel() {
    if context.saving {
      note("正在保存上下文设置，请稍候。", temporary: true)
      return
    }
    if panel?.id == "archive" {
      if archiveDirty || archivePreparing {
        requestArchiveLeave(.close)
        return
      }
      exitArchivePanel()
    }
    if panel?.id == "context" {
      endContext()
      return
    }
    if dispatched && !nonce.isEmpty {
      oldDraft = SineItem()
      panel = nil
      note("本轮已提交，正在等待服务回执。", temporary: true)
      return
    }
    if panel?.id == "round" || panel?.id == "confirm" { context.discardGroup() }
    if panel?.id == "confirm" || !preview.empty { abandon() }
    roundDraft = nil
    roundSkill = nil
    goalCommandDraft = ""
    goalCommandRevision = ""
    oldDraft = SineItem()
    panel = nil
  }
  private func validateDraft(allowConflict: Bool = false) -> Bool {
    if hasCurrentOfflineConflict && !allowConflict {
      note("当前对话有两个版本的草稿，请先核对。")
      return false
    }
    if isDraftOverLimit {
      note(draftOverLimitMessage)
      return false
    }
    if let text = staged?.text, isStagedOverLimit {
      note(draftOverLimitMessage(for: text))
      return false
    }
    return true
  }
  private func clearDraftLimitMessageIfNeeded() {
    if message.hasPrefix(Self.draftOverLimitPrefix) { message = "" }
  }
  private func sendDraftPayload(flushToken: String? = nil) -> Bool {
    guard !isDraftOverLimit else {
      draftSaveFailed = true
      draftDirty = true
      note(draftOverLimitMessage)
      return false
    }
    var payload: DeskObject = [
      "id": state.id, "text": draft, "project": project,
      "assistant": assistant, "draftRevision": draftRevision,
    ]
    let currentRoute = route
    if !currentRoute.isEmpty { payload["route"] = currentRoute }
    if !replyToCard.isEmpty { payload["replyToCard"] = replyToCard }
    if let flushToken { payload["flushToken"] = flushToken }
    if !send("draft", payload) { return false }
    draftSaveFailed = false
    draftDirty = false
    clearDraftLimitMessageIfNeeded()
    return true
  }
  private func reviseDraft() {
    draftFromSentClear = false
    preClearDraftRevision = ""
    preClearDraftText = ""
    draftRevision = UUID().uuidString.lowercased()
    draftDirty = true
  }
  private func markDraftChanged() {
    guard !updating else { return }
    reviseDraft()
    if pendingDraftFlush?.purpose == .terminate {
      cancelDraftFlush(failReason: "草稿已再次修改，已取消退出。")
    } else if pendingDraftFlush != nil {
      cancelDraftFlush(failReason: nil)
      note("草稿已再次修改，已取消待执行操作。", temporary: true)
    }
    saveDraft()
  }
  func refreshDraft(_ value: String) {
    guard canEditDraft else { return }
    skillMenu = nil
    let changed = !value.utf8.elementsEqual(draft.utf8)
    draft = value
    if value.trimmed.isEmpty { replyToCard = "" }
    if changed {
      goalCommandDraft = ""
      goalCommandRevision = ""
      if !updating { markDraftChanged() }
    }
  }
  @discardableResult
  func detachCardDraft() -> Bool {
    guard canEditDraft, staged == nil, !replyToCard.isEmpty else { return false }
    replyToCard = ""
    markDraftChanged()
    focus += 1
    return true
  }
  @discardableResult
  func saveDraft() -> Bool {
    guard canEditDraft else { return false }
    if draftRevision.isEmpty { draftRevision = UUID().uuidString.lowercased() }
    return sendDraftPayload()
  }
  func cancelDraftFlush(failReason: String? = nil) {
    draftFlushTimeout?.cancel()
    draftFlushTimeout = nil
    guard let pending = pendingDraftFlush else { return }
    pendingDraftFlush = nil
    if let failReason { pending.completion(.failed(failReason)) }
  }
  private func requestDraftFlush(
    purpose: DraftFlushPurpose,
    timeout: TimeInterval = 3.0,
    completion: @escaping (DraftFlushOutcome) -> Void
  ) {
    if purpose == .terminate {
      cancelDraftFlush(failReason: "已有新的退出保存请求，上一请求已取消。")
    } else if pendingDraftFlush != nil {
      completion(.failed("正在保存当前草稿，请稍候。"))
      return
    }
    if isDraftOverLimit {
      draftSaveFailed = true
      draftDirty = true
      let reason = draftOverLimitMessage
      note(draftOverLimitMessage)
      completion(.failed(reason))
      return
    }
    let allowed = purpose == .terminate ? canFlushDraft : canFlushCurrentDraft
    guard allowed else {
      completion(
        .failed(
          hasCurrentOfflineConflict
            ? "当前对话有两个版本的草稿，请先核对后再继续。"
            : "当前状态无法立即向本机服务确认保存，草稿文字已保留。"))
      return
    }
    let revision = draftRevision.isEmpty ? UUID().uuidString.lowercased() : draftRevision
    draftRevision = revision
    let token = UUID().uuidString.lowercased()
    let roomId = state.id
    let flushEpoch = epoch
    pendingDraftFlush = PendingDraftFlush(
      token: token,
      roomId: roomId,
      draftRevision: revision,
      epoch: flushEpoch,
      purpose: purpose,
      completion: completion
    )
    guard sendDraftPayload(flushToken: token) else {
      cancelDraftFlush(failReason: "无法发送草稿保存请求，当前文字已保留。")
      return
    }
    let work = DispatchWorkItem { [weak self] in
      guard let self, self.pendingDraftFlush?.token == token else { return }
      self.draftSaveFailed = true
      self.draftDirty = true
      self.cancelDraftFlush(failReason: "等待草稿保存确认超时，当前文字已保留。")
    }
    draftFlushTimeout = work
    DispatchQueue.main.asyncAfter(deadline: .now() + timeout, execute: work)
  }
  func flushDraftForTerminate(
    timeout: TimeInterval = 3.0,
    completion: @escaping (DraftFlushOutcome) -> Void
  ) {
    pendingChoice = nil
    if !hasUnconfirmedDraft {
      cancelDraftFlush(failReason: "已有新的退出保存请求，上一请求已取消。")
      completion(.flushed)
      return
    }
    requestDraftFlush(purpose: .terminate, timeout: timeout, completion: completion)
  }
  private func canNavigatePanel() -> Bool {
    if context.saving {
      note("正在保存上下文设置，请稍候。", temporary: true)
      return false
    }
    if isAuthorizingOrConfirming {
      note("本轮正在核对或授权，请先完成或取消。", temporary: true)
      return false
    }
    if isArchiveEditingOrPreparing {
      note("归档设置尚未保存或正在等待确认，请先处理后再切换。", temporary: true)
      return false
    }
    return true
  }
  private func afterSavingCurrentDraft(_ perform: @escaping () -> Void) {
    guard online, !isSwitching, !app.pendingTerminate, !awaitingReconnectState, canNavigatePanel()
    else { return }
    guard pendingDraftFlush == nil else {
      note("正在保存当前草稿，请稍候。", temporary: true)
      return
    }
    guard validateDraft(allowConflict: true) else { return }
    guard hasUnconfirmedCurrentDraft else {
      perform()
      return
    }
    let flushRoomId = state.id
    let flushEpoch = epoch
    requestDraftFlush(purpose: .action) { [weak self] outcome in
      guard let self else { return }
      switch outcome {
      case .flushed:
        guard self.online, !self.isSwitching, !self.app.pendingTerminate,
          self.state.id == flushRoomId, self.epoch == flushEpoch,
          !self.hasUnconfirmedCurrentDraft, self.canNavigatePanel()
        else { return }
        perform()
      case .failed(let reason):
        self.note(reason)
      }
    }
  }
  // Do not let a queued mutation change the room before the current draft is durable.
  private func navigate(
    _ action: String, _ fields: DeskObject, to destination: String?, jumpToAttention: Bool = false
  ) {
    let originPanel = panel?.id
    afterSavingCurrentDraft { [weak self] in
      guard let self, self.panel?.id == originPanel else { return }
      self.pendingChoice = nil
      self.choosing = Navigation(
        op: action, destination: destination, jumpToAttention: jumpToAttention)
      guard self.send(action, fields) else { return }
      self.cancelSkills()
      if self.panel?.id == "archive" { self.exitArchivePanel() }
      // Keep the form (and its selection) until storage accepts this exact group.
      if action == "newTopic" && ["newGroup", "primaryTopic"].contains(originPanel) { return }
      self.panel = nil
    }
  }
  static let cardDraftBusyMessage = "当前有卡片答复草稿，请先清空或转为普通草稿后再操作。"
  func select(_ id: String) {
    if id == state.id && state.flag("ready") {
      guard !isSwitching && canNavigatePanel() else { return }
      if panel != nil { closePanel() }
      focus += 1
      return
    }
    navigate("select", ["id": id], to: id)
  }
  func navigateToAttention(_ id: String) {
    navigate("select", ["id": id], to: id, jumpToAttention: true)
  }
  func createLocalTopic(_ options: DeskObject) {
    let id = UUID().uuidString.lowercased()
    var fields = options
    fields["origin"] = state.id
    fields["id"] = id
    navigate("newTopic", fields, to: id)
  }
  func restoreRoom(_ id: String) {
    navigate("restore", ["id": id], to: id)
  }
  func archiveRoom(_ id: String) {
    let fields: DeskObject = ["id": id, "key": "archived", "value": true]
    if state.id == id {
      navigate("flag", fields, to: "")
    } else {
      send("flag", fields)
    }
  }
  func importRoom(_ text: String) {
    navigate("import", ["kind": "room", "text": text], to: nil)
  }
  func newRoom() {
    if app.window?.attachedSheet != nil && panel == nil { return }
    if let editor = panel?.id,
      !["topics", "search", "recent", "running", "archived", "archive"].contains(editor)
    {
      return
    }
    if panel?.id == "archive", archiveDirty || archivePreparing {
      requestArchiveLeave(.newRoom)
      return
    }
    if let contact = activeContact, contact.canCreate {
      newTopic(for: contact)
    } else if !models.isEmpty && !directory.all.isEmpty {
      newDirectTopic(primary)
    } else {
      navigate("select", ["id": ""], to: "")
    }
  }
  static let projectLostMessage = "所选项目已不可用，草稿仍保留。请重新选择工作目录。"
  func chooseProject(_ id: String) {
    guard canEditBlankProject, !id.isEmpty,
      state.items("projects").contains(where: { $0.id == id })
    else { return }
    pendingChoice = nil
    guard project != id else { return }
    dropContext(explain: true)
    project = id
    if message == Self.projectLostMessage { message = "" }
    draftProjectChanged = true
    markDraftChanged()
  }
  // This menu only changes the addressee of the unsent blank draft. Contact
  // rows, including Settings → My Assistants, always resume a separate topic.
  func choosePerson(_ p: SineItem) {
    guard canPickBlankAssistant, canEditDraft, !p.id.isEmpty, !p.flag("unbound"),
      let target = people.first(where: { $0.id == p.id && !$0.flag("unbound") })
    else { return }
    let next = target.id == primary ? primaryTopicRoute : target
    guard let next, Self.isValidRouteID(next.routeID) else {
      note("请先为助手选择可用的模型。")
      return
    }
    let changedOwner = assistant != target.id
    let changedRoute = modelID != next.routeID || effort != next["effort"]
    if changedOwner || changedRoute {
      dropContext(explain: true)
      assistant = target.id
      modelID = next.routeID
      effort = next["effort"]
      if changedOwner { draftAssistantChanged = true }
      if changedRoute {
        draftRouteChanged = true
        routeWasExplicitlyChosen = true
      }
      markDraftChanged()
    }
    if message == Self.unavailableSelectedModelMessage, !model.empty { message = "" }
    focus += 1
  }
  func chooseModel(_ id: String) {
    guard canEditDraft, Self.isValidRouteID(id) else { return }
    let changed = modelID != id || !effort.isEmpty
    if modelID != id { dropContext(explain: true) }
    modelID = id
    effort = ""
    routeWasExplicitlyChosen = true
    if message == Self.unavailableSelectedModelMessage, !model.empty { message = "" }
    if changed {
      draftRouteChanged = true
      markDraftChanged()
    }
    focus += 1
  }
  func chooseEffort(_ value: String) {
    guard canEditDraft else { return }
    guard effort != value else { return }
    dropContext(explain: true)
    effort = value
    draftRouteChanged = true
    routeWasExplicitlyChosen = true
    markDraftChanged()
    focus += 1
  }
  func round(_ mode: String, source row: SineItem = SineItem(), skill: BuiltInSkill? = nil) {
    guard validateDraft() else { return }
    guard staged == nil else {
      note("请先核对或移除当前技能草稿。", temporary: true)
      return
    }
    if !replyToCard.isEmpty {
      guard state.flag("group"), mode == "both", skill == nil, row.empty else {
        note(Self.cardDraftBusyMessage, temporary: true)
        return
      }
    }
    let guardedSkill: BuiltInSkill? =
      skill
      ?? (mode == "review"
        ? .review
        : ["both", "split", "outline", "digest", "ask", "answer"].contains(mode) ? .team : nil)
    if let guardedSkill, blocksDirectContext(for: guardedSkill) { return }
    roundSkill = skill
    roundDraft = nil
    source = row
    teamID = ""
    intent = mode
    show("round")
  }
  func setState(_ s: SineItem) {
    let changed = state.id != s.id || !state.flag("ready") || choosing?.destination == s.id
    let reconnectingThisRoom = awaitingReconnectState && s.id == state.id
    let fromSend = !nonce.isEmpty && (dispatched || !prepared) && state.id != s.id
    let locked = s.flag("readonly") || s.flag("archived")
    let restoredFromArchived =
      !changed && !reconnectingThisRoom && !isSwitching
      && state.id == s.id && state.flag("ready") && state.flag("archived")
      && !locked && !hasUnconfirmedCurrentDraft
    let reloadDraft = changed || reconnectingThisRoom || restoredFromArchived
    let sameRoomOnline =
      online && !awaitingReconnectState && !changed && !reconnectingThisRoom && !locked
      && !isSwitching && state.id == s.id && state.flag("ready") && s.flag("ready")
    let shouldAbandon = locked && !nonce.isEmpty && !dispatched
    let shouldStashUnconfirmedOnReconnect =
      reconnectingThisRoom && !changed && !locked && hasUnconfirmedCurrentDraft
      && offlineDrafts[s.id] == nil && !offlineConflicts.contains(s.id)
    if shouldStashUnconfirmedOnReconnect {
      stashOfflineDraft()
    }
    let jumpToAttention = choosing?.destination == s.id && choosing?.jumpToAttention == true
    var offlineSuccessNotice: String?
    if changed || reconnectingThisRoom || locked { pendingChoice = nil }
    updating = true
    state = s
    directory = TopicDirectory(state: s, people: people)
    archived = s.flag("archived")
    if changed || locked {
      skillMenu = nil
      staged = nil
    }
    if locked {
      context = ContextSession()
      roundDraft = nil
      roundSkill = nil
      goalCommandDraft = ""
      goalCommandRevision = ""
      goalSeed = ""
      if ["context", "round", "goal", "confirm"].contains(panel?.id) { panel = nil }
    }
    if reloadDraft {
      awaitingReconnectState = false
      if changed {
        cancelDraftFlush(failReason: "对话已切换，已取消退出。")
        roundSkill = nil
        context = ContextSession()
        if roundDraft?.room != s.id { roundDraft = nil }
        if choosing?.op == "newTopic", choosing?.destination == s.id,
          ["newGroup", "primaryTopic"].contains(panel?.id)
        {
          panel = nil
        }
        choosing = nil
        goalCommandDraft = ""
        goalCommandRevision = ""
        goalSeed = ""
        showTail = false
        focusReply = ""
      }
      if changed { replyCache.reset() }
      draft = s["draft"]
      replyToCard = draft.trimmed.isEmpty ? "" : s["replyToCard"]
      draftRevision = s["draftRevision"]
      lastConfirmedDraftRevision = s["draftRevision"]
      loadedDraftRevision = s["draftRevision"]
      loadedDraftText = s["draft"]
      draftDirty = false
      draftSaveFailed = false
      resetDraftChangeFlags()
      routeWasExplicitlyChosen = false
      project = s["project"]
      assistant = s["assistant"].or(primary)
      let pref = s.child("route")
      if !fromSend || modelID.isEmpty {
        modelID = pref.empty ? "" : pref.routeID
        effort = pref["effort"]
      }
      if let offline = offlineDrafts[s.id] {
        if locked {
          offlineConflicts.insert(s.id)
        } else {
          switch classifyOfflineDraft(offline, serverState: s) {
          case .alreadySaved:
            offlineDrafts.removeValue(forKey: s.id)
            offlineConflicts.remove(s.id)
          case .restore:
            offlineDrafts.removeValue(forKey: s.id)
            offlineConflicts.remove(s.id)
            applyOfflineDraft(offline, serverState: s)
            if !isDraftOverLimit && !needsProjectSelection && offlineDrafts.isEmpty
              && !hasUnavailableSelectedModel
            {
              offlineSuccessNotice = "已恢复离线草稿，尚未保存。"
            }
          case .conflict:
            offlineConflicts.insert(s.id)
            skillMenu = nil
            staged = nil
          }
        }
      }
      if !isDraftOverLimit && !offlineConflicts.contains(s.id) {
        clearDraftLimitMessageIfNeeded()
      }
      if changed {
        focus += 1
        if jumpToAttention { focusAttention() }
      }
    } else if !locked {
      if sameRoomOnline,
        !draftDirty,
        !draftSaveFailed,
        !draftRevision.isEmpty,
        !offlineConflicts.contains(s.id),
        offlineDrafts[s.id] == nil,
        s["draftRevision"] == draftRevision,
        let serverDraft = s.raw["draft"] as? String,
        serverDraft == draft
      {
        loadedDraftRevision = draftRevision
        loadedDraftText = serverDraft
      }
      if canPickProject, !project.isEmpty, s.raw["projects"] != nil, projectInfo.empty {
        // Losing a folder is an explicit empty binding. Preserve it across
        // disconnects, even before the store has acknowledged the new choice.
        project = ""
        draftProjectChanged = true
        if !s["project"].isEmpty && !hasUnconfirmedCurrentDraft { reviseDraft() }
        note(Self.projectLostMessage)
      }
      refreshStageValidity()
    }
    if !Self.isValidRouteID(modelID) {
      let pref = s.child("route")
      let prefID = pref.empty ? "" : pref.routeID
      if Self.isValidRouteID(prefID) {
        modelID = prefID
        effort = pref["effort"]
      } else {
        modelID = models.first?.id ?? ""
        effort = ""
      }
    }
    let valid = Set(
      rows.flatMap { $0.items("requests") }.map { $0["token"] }
        + rows.map { $0.child("localCheck")["token"] })
    locks.formIntersection(valid)
    updating = false
    syncEditingState()
    let changedSelection = reloadDraft
    if changedSelection && needsProjectSelection { project = "" }
    if let offlineSuccessNotice { note(offlineSuccessNotice, temporary: true) }
    if changedSelection && isDraftOverLimit {
      note(draftOverLimitMessage)
    } else if changedSelection && needsProjectSelection {
      note(Self.projectLostMessage)
    } else if changedSelection && hasUnavailableSelectedModel {
      note(Self.unavailableSelectedModelMessage)
    } else if message == Self.projectLostMessage && !needsProjectSelection {
      message = ""
    } else if !changedSelection && message == Self.unavailableSelectedModelMessage
      && !model.empty
    {
      message = ""
    }
    if shouldAbandon { abandon() }
    app.busy = rooms.reduce(0) { $0 + max($1.count("active"), $1.count("pending")) }
    app.computer.replaceOperators(s.items("owners").map(\.raw))
    let finishedHandshake = app.waitingForView
    if finishedHandshake {
      app.connected()
      if archiveConsent != nil { verifyArchiveLibrary() }
    }
  }
  func sendMessage(preview: Bool = false) {
    guard canBrowseSkills, validateDraft() else { return }
    if staged != nil, skillMenu == nil {
      editStage()
      return
    }
    guard !interceptSkill(), canSend else { return }
    let parts = draft.trimmed.split(maxSplits: 1, whereSeparator: { $0.isWhitespace })
    if parts.first?.lowercased() == "/goal" {
      let value = parts.count == 2 ? String(parts[1]).trimmed : ""
      if value.isEmpty
        || ["pause", "clear", "resume", "status", "show"].contains(value.lowercased())
      {
        if state.items("goals").isEmpty {
          note("当前没有可查看的目标。请在输入框选择 /goal 设置持续目标。")
        } else {
          show("tasks")
        }
      } else {
        guard replyToCard.isEmpty else {
          note(Self.cardDraftBusyMessage, temporary: true)
          return
        }
        guard !blocksDirectContext(for: .goal) else { return }
        if draftRevision.isEmpty { draftRevision = UUID().uuidString }
        goalSeed = value
        goalCommandDraft = draft
        goalCommandRevision = draftRevision
        show("goal")
      }
      return
    }
    if state.flag("group") {
      round("both")
      return
    }
    begin(["mode": "direct", "preview": preview, "text": draft])
  }
  func inspect(_ target: String) {
    guard !model.empty else {
      note("请先连接助手。")
      return
    }
    begin([
      "mode": "check", "target": target,
      "text": target == "codex" ? "检查 Codex 的安装状态" : "检查 Antigravity 的安装状态",
    ])
  }
  private func resetPendingTurn() {
    preview = SineItem()
    nonce = ""
    sentDraft = ""
    sentDraftRevision = ""
    sentOriginRoom = ""
    sentGoalCommand = false
    prepared = false
    dispatched = false
  }
  func begin(_ fields: DeskObject) {
    guard canEditDraft, validateDraft() else { return }
    if needsProjectSelection {
      note(Self.projectLostMessage)
      return
    }
    if let text = fields["text"] as? String, text.utf16.count > Self.maxDraftUTF16Length {
      note(draftOverLimitMessage(for: text))
      return
    }
    let mode = fields["mode"] as? String ?? ""
    if ["direct", "check"].contains(mode), model.empty {
      note(Self.unavailableSelectedModelMessage)
      return
    }
    let goalAction = fields["goalAction"] as? String ?? ""
    let isGoalSet = mode == "goal" && goalAction == "set"
    let isGoalControl = mode == "goal" && ["pause", "resume", "clear"].contains(goalAction)
    let isRoundMode = ["both", "split", "outline", "digest", "review", "ask", "answer"].contains(
      mode)
    let isRoundSubmit = panel?.id == "round" || isRoundMode
    if isGoalSet && blocksDirectContext(for: .goal) { return }
    if isRoundMode
      && blocksDirectContext(
        for: mode == "review" ? .review : (roundSkill == .handoff ? .handoff : .team))
    {
      return
    }
    if let staged, !isGoalControl {
      switch staged.payload {
      case .goal(let actor, _, _):
        if isGoalSet {
          let target = (fields["assistant"] as? String) ?? assistant
          guard target == actor else {
            self.staged?.needsRecheck = true
            note("目标接收人已变化，编辑文字已保留。请重新核对并点击「放入草稿」后再发送。")
            return
          }
          guard validateStage() else { return }
        } else if isRoundSubmit {
          self.staged?.needsRecheck = true
          note("当前有待核对的技能草稿，请重新核对并点击「放入草稿」或先移除后再发送。")
          return
        }
      case .round(let setup, _):
        if isRoundSubmit {
          let targets = Set(fields["selected"] as? [String] ?? [])
          guard targets == setup.selected else {
            self.staged?.needsRecheck = true
            note("分工对象已变化，编辑文字已保留。请重新核对并点击「放入草稿」后再发送。")
            return
          }
          guard validateStage() else { return }
        } else if isGoalSet {
          self.staged?.needsRecheck = true
          note("当前有待核对的技能草稿，请重新核对并点击「放入草稿」或先移除后再发送。")
          return
        }
      }
    }
    let attachCardReply: Bool
    if !replyToCard.isEmpty {
      let isCardReplyMode = state.flag("group") ? mode == "both" : mode == "direct"
      let isUnrelated =
        ["direct", "both", "split", "outline", "digest", "review", "ask", "answer"].contains(mode)
        || isGoalSet
      if isCardReplyMode {
        guard staged == nil, let text = fields["text"] as? String, text == draft else {
          note(Self.cardDraftBusyMessage)
          return
        }
        attachCardReply = true
      } else if isUnrelated {
        note(Self.cardDraftBusyMessage)
        return
      } else {
        attachCardReply = false
      }
    } else {
      attachCardReply = false
    }
    cancelSkills()
    message = ""
    let includeGoalCommand =
      panel?.id == "goal" && isGoalSet && !goalCommandDraft.isEmpty
      && draft == goalCommandDraft
      && !goalCommandRevision.isEmpty && goalCommandRevision == draftRevision
    guard saveDraft() else { return }
    pendingChoice = nil
    dispatched = false
    prepared = false
    nonce = UUID().uuidString
    sentOriginRoom = state.id
    sentGoalCommand = includeGoalCommand
    if mode == "goal" {
      sentDraft = includeGoalCommand ? goalCommandDraft : ""
      sentDraftRevision = includeGoalCommand ? goalCommandRevision : ""
    } else {
      sentDraft = draft
      sentDraftRevision = draftRevision
    }
    var a: DeskObject = [
      "nonce": nonce, "id": state.id, "project": project, "assistant": assistant,
      "draftRevision": draftRevision,
    ]
    let currentRoute = route
    if !currentRoute.isEmpty { a["route"] = currentRoute }
    for (k, v) in fields { a[k] = v }
    if attachCardReply {
      a.removeValue(forKey: "requestCard")
      a["replyToCard"] = replyToCard
      a["preview"] = true
    } else {
      a.removeValue(forKey: "replyToCard")
      if ["direct", "both", "split"].contains(mode), SineRules.isLoaded,
        let text = fields["text"] as? String, text.trimmed.hasPrefix(SineRules.shared.uiPrompt)
      {
        a["requestCard"] = true
      }
    }
    if includeGoalCommand { a["goalCommandDraft"] = goalCommandDraft }
    a["historyLimit"] = skillPreferences.history
    let choices = context.forTurn(fields, owner: assistant)
    if !choices.isEmpty { a["contexts"] = choices }
    send("begin", a)
    let id = nonce
    Task { [weak self] in
      try? await Task.sleep(for: .seconds(182))
      guard let self, self.nonce == id else { return }
      self.abandon()
      self.note("本轮确认已超时。请核对对话，未自动重发。")
    }
  }
  func acceptPreview(_ picks: [String: [String]]) {
    guard online, !isSwitching, !state.flag("archived"), !state.flag("readonly"),
      nonce == preview["nonce"], !nonce.isEmpty, !dispatched, !prepared
    else { return }
    prepared = true
    send("confirm", ["nonce": nonce, "token": preview["token"], "picks": picks])
  }
  func abandon() {
    if !nonce.isEmpty && !dispatched { send("abandon", ["nonce": nonce]) }
    resetPendingTurn()
    if panel?.id == "confirm" { panel = nil }
  }
  func saveMemory(_ owner: String, text: String = "", route: String = "") {
    guard canUseMemory(owner) else {
      note("这位助手已移除或未连接，无法打开记忆。")
      return
    }
    show("memory")
    guard panel?.id == "memory", online else { return }
    memoryRequest = nil
    memoryRoute = route
    memory = SineItem(["owner": owner])
    memorySeed = text
    reloadMemory()
  }
  func reloadMemory() {
    send("memory", ["owner": memory["owner"], "requestId": UUID().uuidString.lowercased()])
  }
  func acceptPrepared(_ s: SineItem) throws {
    guard !nonce.isEmpty, s["nonce"] == nonce, s["origin"] == state.id, !dispatched, online,
      !state.flag("archived"), !state.flag("readonly"), preview.empty || prepared
    else { throw DeskIssue.expired }
    let turns = try deskDecode([APITurn].self, s.raw["turns"] as Any)
    if !turns.isEmpty {
      let saved = try APIConnections.load()
      guard saved == profiles else { throw DeskIssue.expired }
      let ticket = try app.tickets.stage(turns, profiles: saved)
      guard app.tickets.decide(ticket, allow: true) else { throw DeskIssue.expired }
      for turn in turns { ticketByJob[turn.id] = ticket }
    }
    dispatched = true
    send("dispatch", ["nonce": nonce, "token": s["token"]])
  }
  func disconnect() {
    lastNotice?.cancel()
    lastNotice = nil
    online = false
    reportedEditingRoom = nil
    skillMenu = nil
    staged = nil
    roundSkill = nil
    goalCommandDraft = ""
    goalCommandRevision = ""
    goalSeed = ""
    if hasUnconfirmedCurrentDraft && !state.flag("archived") && !state.flag("readonly") {
      draftDirty = true
      draftSaveFailed = true
      stashOfflineDraft()
    } else {
      draftRevision = ""
      lastConfirmedDraftRevision = ""
      loadedDraftRevision = ""
      loadedDraftText = ""
      draftDirty = false
      draftSaveFailed = false
      resetDraftChangeFlags()
      routeWasExplicitlyChosen = false
    }
    awaitingReconnectState = state.flag("ready")
    context = ContextSession()
    epoch = UUID()
    roundDraft = nil
    locks = []
    resetPendingTurn()
    ticketByJob.removeAll()
    app.tickets.revoke()
    choosing = nil
    disconnectArchiveState()
    pendingChoice = nil
    panel = nil
    cancelDraftFlush(failReason: "连接已断开，草稿尚未确认保存。")
  }
  func handleReply(_ s: SineItem) {
    let id = s["message"]
    let generation = epoch
    let done: (APIOutcome) -> Void = { [weak self] outcome in
      guard let self, self.epoch == generation else { return }
      var payload: DeskObject = [
        "message": id,
        "id": s.id,
        "thread": s["thread"],
        "ok": outcome.ok,
      ]
      if outcome.ok {
        payload["text"] = outcome.text
      } else {
        let kind = outcome.failure ?? .unknown
        let status = outcome.status.flatMap { APIFailure.isAllowedStatus($0, for: kind) ? $0 : nil }
        payload["failure"] = kind.rawValue
        if let status { payload["status"] = status }
      }
      self.send("apiResult", payload)
    }
    guard let ticket = ticketByJob.removeValue(forKey: id) else {
      done(.fail(APIFailure(.local, message: "本次授权已经失效。")))
      return
    }
    app.runAPI(id, ticket: ticket, completion: done)
  }
  func receive(_ event: String, _ data: DeskObject) {
    let s = SineItem(data)
    switch event {
    case "state":
      // Ignore stale or premature snapshots while disconnected outside an active handshake.
      guard online || app.waitingForView else { return }
      setState(s)
    case "snapshotLost":
      pendingChoice = nil
      choosing = nil
      let contextAffected = context.loading || context.saving
      context.loading = false
      context.saving = false
      context.request = ""
      // Preserve a visible review, and never replay an operation already dispatched.
      let cancelUnsent =
        !nonce.isEmpty && !dispatched
        && (prepared || preview.empty || preview["nonce"] != nonce)
      if cancelUnsent { abandon() }
      // DeskService already coalesces malformed frames until a valid state arrives.
      let refreshing = send("snapshot")
      var detail = "有一条本机响应无法读取。"
      if contextAffected { detail += "上下文更改未确认，请复查。" }
      if let pending = memoryRequest {
        memoryRequest = nil
        memory = SineItem(["owner": pending["owner"]])
        lastMemoryIssue = pending
        memoryIssueCounter += 1
        detail += "请重新读取记忆并核对结果。"
      }
      if cancelUnsent { detail += "已取消未派单的请求。" }
      detail += refreshing ? "正在刷新，未重发任务。" : "请重新连接，未重发任务。"
      note(detail, temporary: true)
    case "context", "contextApplied": receiveContext(event, s)
    case "contextLocated":
      if !context.request.isEmpty, s["nonce"] == context.request, s.id == state.id,
        panel == nil || panel?.id == "context"
      {
        locate(SineItem(["id": s["anchor"]]))
      }
    case "issue":
      let op = s["op"]
      if ["context", "applyContext", "locateContext"].contains(op) {
        guard !context.request.isEmpty, s["nonce"] == context.request,
          s.id.isEmpty || s.id == state.id
        else { return }
        context.loading = false
        context.saving = false
        note(s["text"])
        return
      }
      if ["begin", "confirm", "dispatch", "abandon"].contains(op) {
        guard !nonce.isEmpty, s["nonce"] == nonce else { return }
        abandon()
        note(s["text"])
        return
      }
      if op == "archivePrepare" {
        let nonce = s["nonce"]
        guard let request = archivePrepareRequest, !nonce.isEmpty, nonce == request.nonce else {
          return
        }
        failArchivePrepare(
          nonce: nonce,
          message: s["text"].or("无法保存归档设置，自动归档已暂停。请稍后重试。"))
        return
      }
      if op == "draft" {
        if let issueRoom = s.raw["id"] as? String {
          guard issueRoom == state.id else { return }
        } else if s.raw["id"] != nil {
          return
        }
        if !s["draftRevision"].isEmpty && s["draftRevision"] != draftRevision { return }
        draftSaveFailed = true
        draftDirty = true
        let text = s["text"].or("草稿保存失败，当前文字已保留，请重试。")
        note(text)
        cancelDraftFlush(failReason: text)
        return
      }
      if let current = choosing, op == current.op {
        if ["select", "newTopic"].contains(op), !s.id.isEmpty, s.id != current.destination {
          return
        }
        choosing = nil
        note(s["text"])
        return
      }
      if ["select", "newTopic"].contains(op) { return }
      if Self.memoryOps.contains(op) {
        guard consumeMemory(s) else { return }
        lastMemoryIssue = s
        memoryIssueCounter += 1
        note(s["text"])
        return
      }
      if ["savePerson", "deletePerson", "team", "folder", "contact"].contains(op)
        && !s["requestId"].isEmpty
      {
        guard pendingChoice?.op == op, pendingChoice?.requestID == s["requestId"] else { return }
        pendingChoice = nil
      }
      if !s["nonce"].isEmpty && s["nonce"] != nonce { return }
      if s["nonce"] == nonce && !nonce.isEmpty { abandon() }
      if ["response", "checkDecision"].contains(op) {
        if !s.id.isEmpty && s.id != state.id { return }
        let token = s["token"]
        if token.isEmpty { locks = [] } else { locks.remove(token) }
      }
      note(s["text"])
    case "draftFlushed":
      guard let pending = pendingDraftFlush else { return }
      guard !s["flushToken"].isEmpty, s["flushToken"] == pending.token else { return }
      guard s.raw["text"] == nil else { return }
      guard s.raw["id"] as? String == pending.roomId, state.id == pending.roomId else { return }
      guard !s["draftRevision"].isEmpty, s["draftRevision"] == pending.draftRevision,
        draftRevision == pending.draftRevision
      else { return }
      guard epoch == pending.epoch else { return }
      guard online, !isSwitching, !draftDirty, !draftSaveFailed, !hasCurrentOfflineConflict,
        !isDraftOverLimit
      else { return }
      if let rawRouteSaved = s.raw["routeSaved"] {
        guard let routeSaved = rawRouteSaved as? Bool else {
          draftSaveFailed = true
          draftDirty = true
          let reason = "草稿回执格式异常，当前内容已保留，请重试。"
          note(reason)
          cancelDraftFlush(failReason: reason)
          return
        }
        if !routeSaved {
          routeWasExplicitlyChosen = false
          let canFinishEmptyUnavailableRoute =
            draft.trimmed.isEmpty && Self.isValidRouteID(modelID)
            && hasUnavailableSelectedModel
          if !canFinishEmptyUnavailableRoute {
            draftSaveFailed = true
            draftDirty = true
            let reason = Self.unavailableSelectedModelMessage
            note(reason)
            cancelDraftFlush(failReason: reason)
            return
          }
        }
      }
      let completion = pending.completion
      cancelDraftFlush()
      lastConfirmedDraftRevision = pending.draftRevision
      loadedDraftRevision = draft.trimmed.isEmpty ? "" : pending.draftRevision
      loadedDraftText = draft.trimmed.isEmpty ? "" : draft
      resetDraftChangeFlags()
      if !offlineConflicts.contains(pending.roomId) {
        offlineDrafts.removeValue(forKey: pending.roomId)
      }
      completion(.flushed)
    case "notice": note(s["text"], temporary: true)
    case "oldDraft": if panel?.id == "oldDrafts" { oldDraft = s }
    case "folder":
      if consumeChoice(s, op: "folder") { chooseProject(s.id) }
    case "prepared":
      guard !nonce.isEmpty, s["nonce"] == nonce, s["origin"] == state.id, !dispatched, online,
        !state.flag("archived"), !state.flag("readonly"), preview.empty || prepared
      else { return }
      do { try acceptPrepared(s) } catch {
        abandon()
        note(error.localizedDescription)
      }
    case "preview":
      guard !nonce.isEmpty, s["nonce"] == nonce, !dispatched, !prepared, online, !isSwitching,
        !state.flag("archived"), !state.flag("readonly"),
        s["origin"].isEmpty || s["origin"] == state.id,
        s.id.isEmpty || s.id == state.id
      else { return }
      preview = s
      show("confirm")
    case "sent":
      guard !nonce.isEmpty, s["nonce"] == nonce else { return }
      if !s["origin"].isEmpty && s["origin"] != state.id && s.id != state.id { return }
      let shouldClearDraft =
        sentGoalCommand
        ? (state.id == sentOriginRoom
          && (s["origin"].isEmpty || s["origin"] == sentOriginRoom)
          && (s.id.isEmpty || s.id == sentOriginRoom)
          && !sentDraft.isEmpty && s["text"] == sentDraft && draft == sentDraft
          && !sentDraftRevision.isEmpty && draftRevision == sentDraftRevision)
        : (!sentDraft.isEmpty && s["text"] == sentDraft && draft == sentDraft
          && (sentDraftRevision.isEmpty || draftRevision == sentDraftRevision))
      roundDraft = nil
      staged = nil
      roundSkill = nil
      goalCommandDraft = ""
      goalCommandRevision = ""
      context = ContextSession()
      if shouldClearDraft {
        preClearDraftRevision = draftRevision
        preClearDraftText = draft
        draftFromSentClear = true
        draftProjectChanged = false
        draftAssistantChanged = false
        draftRouteChanged = false
        draft = ""
        replyToCard = ""
        draftRevision = UUID().uuidString.lowercased()
        draftDirty = true
        cancelDraftFlush(failReason: "消息已发送并更新草稿，请重新确认退出。")
      }
      resetPendingTurn()
      panel = nil
      if state.id == s.id && shouldClearDraft { saveDraft() }
      focus += 1
      scrollRequest += 1
    case "api": handleReply(s)
    case "cancelAPI":
      app.apiTasks[s["message"]]?.cancel()
      app.computer.cancelRun(s["message"])
    case "memory":
      guard consumeMemory(s) else { return }
      memory = s
      savedMemoryCounter += 1
    case "saved":
      let op = s["op"]
      guard op != "folder", consumeChoice(s, op: op) else { return }
      if op == "contact" {
        closePanel()
      } else if op == "savePerson" && (panel?.id == "quickPerson" || personSeed.flag("unbound")) {
        personSeed = SineItem()
        closePanel()
        if s.flag("unbound") {
          note("助手已保存。点侧栏头像，选好模型后即可聊天。", temporary: true)
        } else {
          newDirectTopic(s.id)
        }
      } else if op == "team" {
        if !s["creationId"].isEmpty && teamCreationDraft?.creationId == s["creationId"] {
          teamCreationDraft = nil
        }
        teamSeed = SineItem()
        show("teams")
      } else {
        personSeed = SineItem()
        show("people")
      }
    case "archivePrepared": handleArchivePrepared(s)
    case "archiveWrite": writeArchive(data)
    case "inspect": readInstallation(s)
    case "export": exportFile(s)
    case "login":
      if let u = URL(string: s["url"]), u.scheme == "https", let host = u.host,
        ["accounts.google.com", "auth.openai.com", "auth0.openai.com", "chatgpt.com"].contains(host)
      {
        NSWorkspace.shared.open(u)
      }
    default: break
    }
  }
}
