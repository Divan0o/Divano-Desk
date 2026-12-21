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
  @Published var skillMenu: SkillMenu? {
    didSet {
      if !updating && (oldValue == nil) != (skillMenu == nil) { syncEditingState() }
    }
  }
  @Published var staged: SkillDraft? {
    didSet {
      if !updating && (oldValue == nil) != (staged == nil) { syncEditingState() }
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
  @Published var panel: SinePanel?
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
  @Published var teamSeed = SineItem()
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
  private struct PendingDraftFlush {
    let token: String
    let roomId: String
    let draftRevision: String
    let epoch: UUID
    let completion: (DraftFlushOutcome) -> Void
  }
  var draftRevision = ""
  private(set) var draftDirty = false
  private(set) var draftSaveFailed = false
  private var lastConfirmedDraftRevision = ""
  private var loadedDraftRevision = ""
  private var loadedDraftText = ""
  private var draftProjectChanged = false
  private var draftAssistantChanged = false
  private var draftRouteChanged = false
  private var draftFromSentClear = false
  private var preClearDraftRevision = ""
  private var preClearDraftText = ""
  private var awaitingReconnectState = false
  @Published private(set) var offlineDrafts: [String: OfflineDraft] = [:]
  @Published private(set) var offlineConflicts: Set<String> = []
  private var pendingDraftFlush: PendingDraftFlush?
  private var draftFlushTimeout: DispatchWorkItem?
  var hasUnconfirmedOfflineDrafts: Bool { !offlineDrafts.isEmpty }
  var hasUnconfirmedCurrentDraft: Bool {
    if draftDirty || draftSaveFailed { return true }
    return !draftRevision.isEmpty && draftRevision != lastConfirmedDraftRevision
  }
  var hasUnconfirmedDraft: Bool {
    hasUnconfirmedCurrentDraft || hasUnconfirmedOfflineDrafts
  }
  var canFlushDraft: Bool {
    online && choosing == nil && nonce.isEmpty && !state.flag("archived")
      && !state.flag("readonly") && !hasUnconfirmedOfflineDrafts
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
    if let title = rooms.first(where: { $0.id == roomId })?["title"].trimmed, !title.isEmpty {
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
    focus += 1
    if offlineDrafts.isEmpty {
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
      routeChanged: draftRouteChanged
    )
  }
  private func classifyOfflineDraft(_ offline: OfflineDraft, serverState s: SineItem)
    -> OfflineDraftResolution
  {
    let serverDraft = s["draft"]
    let serverRev = s["draftRevision"]
    if !offline.draftRevision.isEmpty && serverRev == offline.draftRevision
      && serverDraft == offline.text
    {
      return .alreadySaved
    }
    if offline.text.trimmed.isEmpty && serverDraft.trimmed.isEmpty && serverRev.isEmpty {
      if !offline.projectChanged && !offline.assistantChanged && !offline.routeChanged {
        return .alreadySaved
      }
      let projectOK = !offline.projectChanged || s["project"] == offline.project
      let assistantOK =
        !offline.assistantChanged || s["assistant"].or(primary) == offline.assistant
      let pref = s.child("route")
      let serverModelID = pref.empty ? "" : pref.routeID
      let routeOK =
        !offline.routeChanged
        || (serverModelID == offline.modelID && pref["effort"] == offline.effort)
      return (projectOK && assistantOK && routeOK) ? .alreadySaved : .restore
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
    if offline.projectChanged, s.items("projects").contains(where: { $0.id == offline.project }) {
      project = offline.project
    }
    if offline.assistantChanged,
      offline.assistant == primary
        || s.items("people").contains(where: { $0.id == offline.assistant })
    {
      assistant = offline.assistant
    }
    if offline.routeChanged, !offline.modelID.isEmpty,
      models.contains(where: { $0.id == offline.modelID })
    {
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
  @Published var archiveConsent = ArchiveConsent.current
  @Published var archiveRoot: KnowledgeStore?
  @Published var savedMemoryCounter = 0
  var post: ((DeskObject) -> Bool)?
  var ticketByJob = [String: String]()
  private var updating = false
  @Published private var choosing: String?
  var isSwitching: Bool { choosing != nil }
  private var sentDraft = ""
  private var dispatched = false
  private var prepared = false
  private var lastNotice: Task<Void, Never>?
  private var epoch = UUID()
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
  var people: [SineItem] { [primaryPerson] + state.items("people") }
  var person: SineItem {
    if let item = people.first(where: { $0.id == assistant }) { return item }
    let other = state.child("person")
    return other.empty ? primaryPerson : other
  }
  var projectInfo: SineItem { state.items("projects").first { $0.id == project } ?? SineItem() }
  var route: DeskObject {
    var fields: DeskObject = ["member": model["member"], "model": model["model"]]
    if !effort.isEmpty { fields["effort"] = effort }
    return fields
  }
  var canSend: Bool {
    online && !isSwitching && !draft.trimmed.isEmpty && nonce.isEmpty && !state.flag("archived")
      && !state.flag("readonly") && !projectInfo.empty && (state.flag("group") || !model.empty)
  }
  init(_ owner: Workbench, skillStore: UserDefaults? = SkillPreferences.standard) {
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
    let ok = post?(body) ?? app.service.send(body)
    if !ok {
      if op == "draft" {
        draftSaveFailed = true
        draftDirty = true
        note("草稿保存失败，当前文字已保留，请检查本机服务连接后重试。")
      } else if op == "editing" {
        if input["active"] as? Bool == true, reportedEditingRoom == input["id"] as? String {
          reportedEditingRoom = nil
        }
      } else if op == "select" {
        choosing = nil
        note("切换对话失败，当前内容已保留，请检查本机服务连接后重试。")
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
    guard online || ["settings", "skills", "connections"].contains(id) else { return }
    if id == "goal", blocksDirectContext(for: .goal) { return }
    if id == "round",
      blocksDirectContext(for: roundSkill ?? (intent == "review" ? .review : .team))
    {
      return
    }
    cancelSkills()
    if id == "archive" { loadArchive() }
    if id != "goal" {
      goalCommandDraft = ""
      goalCommandRevision = ""
    }
    panel = SinePanel(id: id)
  }
  func closePanel() {
    if panel?.id == "context" {
      endContext()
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
  @discardableResult
  private func markDraftChanged() -> Bool {
    guard !updating else { return false }
    draftFromSentClear = false
    preClearDraftRevision = ""
    preClearDraftText = ""
    draftRevision = UUID().uuidString.lowercased()
    draftDirty = true
    cancelDraftFlush(failReason: "草稿已再次修改，已取消退出。")
    return saveDraft()
  }
  func refreshDraft(_ value: String) {
    guard online, !isSwitching, nonce.isEmpty, !state.flag("archived"), !state.flag("readonly")
    else { return }
    skillMenu = nil
    let changed = value != draft
    draft = value
    if changed {
      goalCommandDraft = ""
      goalCommandRevision = ""
      if !updating { markDraftChanged() }
    }
  }
  @discardableResult
  func saveDraft() -> Bool {
    guard online, choosing == nil, nonce.isEmpty else { return false }
    if draftRevision.isEmpty { draftRevision = UUID().uuidString.lowercased() }
    let ok = send(
      "draft",
      [
        "id": state.id, "text": draft, "route": route, "project": project, "assistant": assistant,
        "draftRevision": draftRevision,
      ])
    if ok {
      draftSaveFailed = false
      draftDirty = false
    }
    return ok
  }
  func cancelDraftFlush(failReason: String? = nil) {
    draftFlushTimeout?.cancel()
    draftFlushTimeout = nil
    guard let pending = pendingDraftFlush else { return }
    pendingDraftFlush = nil
    if let failReason { pending.completion(.failed(failReason)) }
  }
  func flushDraftForTerminate(
    timeout: TimeInterval = 3.0,
    completion: @escaping (DraftFlushOutcome) -> Void
  ) {
    cancelDraftFlush(failReason: "已有新的退出保存请求，上一请求已取消。")
    guard hasUnconfirmedDraft else {
      completion(.flushed)
      return
    }
    guard canFlushDraft else {
      completion(.failed("当前状态无法立即向本机服务确认保存，草稿文字已保留。"))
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
      completion: completion
    )
    let ok = send(
      "draft",
      [
        "id": roomId,
        "text": draft,
        "route": route,
        "project": project,
        "assistant": assistant,
        "draftRevision": revision,
        "flushToken": token,
      ])
    guard ok else {
      draftSaveFailed = true
      draftDirty = true
      cancelDraftFlush(failReason: "无法发送草稿保存请求，当前文字已保留。")
      return
    }
    draftSaveFailed = false
    draftDirty = false
    let work = DispatchWorkItem { [weak self] in
      guard let self, self.pendingDraftFlush?.token == token else { return }
      self.draftSaveFailed = true
      self.draftDirty = true
      self.cancelDraftFlush(failReason: "等待草稿保存确认超时，当前文字已保留。")
    }
    draftFlushTimeout = work
    DispatchQueue.main.asyncAfter(deadline: .now() + timeout, execute: work)
  }
  func select(_ id: String) {
    guard online, nonce.isEmpty, choosing == nil else { return }
    cancelSkills()
    if draftDirty || draftSaveFailed {
      guard saveDraft() else { return }
    }
    panel = nil
    choosing = id
    if !send("select", ["id": id]) { choosing = nil }
  }
  func newRoom() {
    if app.window?.attachedSheet != nil && panel == nil { return }
    archived = false
    select("")
  }
  func chooseProject(_ id: String) {
    guard online, !isSwitching, nonce.isEmpty, !state.flag("archived"), !state.flag("readonly")
    else { return }
    guard project != id else { return }
    dropContext(explain: true)
    project = id
    draftProjectChanged = true
    markDraftChanged()
  }
  func choosePerson(_ p: SineItem) {
    guard online, !isSwitching, nonce.isEmpty else { return }
    if !state.id.isEmpty {
      personSeed = p
      select("")
      return
    }
    guard !state.flag("archived"), !state.flag("readonly") else { return }
    let assistantDidChange = assistant != p.id
    let routeDidChange = p.id != primary && (modelID != p.routeID || effort != p["effort"])
    let changed = assistantDidChange || routeDidChange
    if assistantDidChange { dropContext(explain: true) }
    assistant = p.id
    if p.id != primary {
      modelID = p.routeID
      effort = p["effort"]
    }
    if changed {
      if assistantDidChange { draftAssistantChanged = true }
      if routeDidChange { draftRouteChanged = true }
      markDraftChanged()
    }
    focus += 1
  }
  func chooseModel(_ id: String) {
    guard online, !isSwitching, nonce.isEmpty, !state.flag("archived"), !state.flag("readonly")
    else { return }
    let changed = modelID != id || !effort.isEmpty
    if modelID != id { dropContext(explain: true) }
    modelID = id
    effort = ""
    if changed {
      draftRouteChanged = true
      markDraftChanged()
    }
    focus += 1
  }
  func chooseEffort(_ value: String) {
    guard online, !isSwitching, nonce.isEmpty, !state.flag("archived"), !state.flag("readonly")
    else { return }
    guard effort != value else { return }
    dropContext(explain: true)
    effort = value
    draftRouteChanged = true
    markDraftChanged()
    focus += 1
  }
  func useTeam(_ id: String) {
    if state.id.isEmpty && blocksDirectContext(for: .team) { return }
    roundSkill = nil
    roundDraft = nil
    source = SineItem()
    teamID = id
    if !state.id.isEmpty {
      select("")
      intent = "new-team"
    } else {
      intent = "both"
      show("round")
    }
  }
  func round(_ mode: String, source row: SineItem = SineItem(), skill: BuiltInSkill? = nil) {
    guard staged == nil else {
      note("请先核对或移除当前技能草稿。", temporary: true)
      return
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
    let changed = state.id != s.id || !state.flag("ready") || choosing == s.id
    let reconnectingThisRoom = awaitingReconnectState && s.id == state.id
    let fromSend = !nonce.isEmpty && (dispatched || !prepared) && state.id != s.id
    let locked = s.flag("readonly") || s.flag("archived")
    let sameRoomOnline =
      online && !awaitingReconnectState && !changed && !reconnectingThisRoom && !locked
      && !isSwitching && state.id == s.id && state.flag("ready") && s.flag("ready")
    let shouldAbandon = locked && !nonce.isEmpty && !dispatched
    var offlineSuccessNotice: String?
    updating = true
    state = s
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
    if changed || reconnectingThisRoom {
      awaitingReconnectState = false
      if changed {
        cancelDraftFlush(failReason: "对话已切换，已取消退出。")
        roundSkill = nil
        context = ContextSession()
        if roundDraft?.room != s.id { roundDraft = nil }
        choosing = nil
        goalCommandDraft = ""
        goalCommandRevision = ""
        goalSeed = ""
        showTail = false
        focusReply = ""
      }
      draft = s["draft"]
      draftRevision = s["draftRevision"]
      lastConfirmedDraftRevision = s["draftRevision"]
      loadedDraftRevision = s["draftRevision"]
      loadedDraftText = s["draft"]
      draftDirty = false
      draftSaveFailed = false
      resetDraftChangeFlags()
      project = s["project"]
      assistant = s["assistant"].or(primary)
      let pref = s.child("route")
      if !fromSend || modelID.isEmpty {
        modelID = pref.empty ? "" : pref.routeID
        effort = pref["effort"]
      }
      var restoredOffline = false
      if let offline = offlineDrafts[s.id] {
        if locked {
          offlineConflicts.insert(s.id)
        } else {
          switch classifyOfflineDraft(offline, serverState: s) {
          case .alreadySaved:
            offlineDrafts.removeValue(forKey: s.id)
            offlineConflicts.remove(s.id)
          case .restore:
            restoredOffline = true
            offlineDrafts.removeValue(forKey: s.id)
            offlineConflicts.remove(s.id)
            applyOfflineDraft(offline, serverState: s)
            if offlineDrafts.isEmpty {
              offlineSuccessNotice = "已恢复离线草稿，尚未保存。"
            }
          case .conflict:
            offlineConflicts.insert(s.id)
          }
        }
      }
      if changed && !restoredOffline && !offlineConflicts.contains(s.id)
        && !personSeed.empty && s.id.isEmpty && panel == nil
      {
        let p = personSeed
        personSeed = SineItem()
        let assistantDidChange = assistant != p.id
        let routeDidChange = p.id != primary && (modelID != p.routeID || effort != p["effort"])
        let seedChanged = assistantDidChange || routeDidChange
        assistant = p.id
        if p.id != primary {
          modelID = p.routeID
          effort = p["effort"]
        }
        if seedChanged {
          if assistantDidChange { draftAssistantChanged = true }
          if routeDidChange { draftRouteChanged = true }
          draftRevision = UUID().uuidString.lowercased()
          draftDirty = true
        }
      }
      if changed && intent == "new-team" && s.id.isEmpty && !locked {
        intent = "both"
        show("round")
      }
      if changed { focus += 1 }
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
      refreshStageValidity()
    }
    if modelID.isEmpty || modelID == ":" {
      let pref = s.child("route")
      modelID = pref.empty ? models.first?.id ?? "" : pref.routeID
      effort = pref["effort"]
    }
    let valid = Set(
      rows.flatMap { $0.items("requests") }.map { $0["token"] }
        + rows.map { $0.child("localCheck")["token"] })
    locks.formIntersection(valid)
    updating = false
    syncEditingState()
    if let offlineSuccessNotice { note(offlineSuccessNotice, temporary: true) }
    if shouldAbandon { abandon() }
    app.busy = rooms.reduce(0) { $0 + max($1.count("active"), $1.count("pending")) }
    app.computer.replaceOperators(s.items("owners").map(\.raw))
    if app.waitingForView { app.connected() }
  }
  func sendMessage(preview: Bool = false) {
    guard canBrowseSkills else { return }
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
    guard online, nonce.isEmpty, choosing == nil, !state.flag("archived"), !state.flag("readonly")
    else { return }
    let mode = fields["mode"] as? String ?? ""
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
    cancelSkills()
    message = ""
    let includeGoalCommand =
      panel?.id == "goal" && isGoalSet && !goalCommandDraft.isEmpty
      && draft == goalCommandDraft
      && !goalCommandRevision.isEmpty && goalCommandRevision == draftRevision
    guard saveDraft() else { return }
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
      "nonce": nonce, "id": state.id, "route": route, "project": project, "assistant": assistant,
      "draftRevision": draftRevision,
    ]
    for (k, v) in fields { a[k] = v }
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
    memoryRoute = route
    memory = SineItem(["owner": owner])
    memorySeed = text
    send("memory", ["owner": owner, "requestId": UUID().uuidString.lowercased()])
    show("memory")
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
      awaitingReconnectState = true
    } else {
      draftRevision = ""
      lastConfirmedDraftRevision = ""
      loadedDraftRevision = ""
      loadedDraftText = ""
      draftDirty = false
      draftSaveFailed = false
      resetDraftChangeFlags()
      awaitingReconnectState = false
    }
    context = ContextSession()
    epoch = UUID()
    roundDraft = nil
    locks = []
    resetPendingTurn()
    ticketByJob.removeAll()
    app.tickets.revoke()
    choosing = nil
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
        payload["text"] = APIFailure(kind, status: status).message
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
    case "state": setState(s)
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
      if op == "draft" {
        guard s.id.isEmpty || s.id == state.id else { return }
        if !s["draftRevision"].isEmpty && s["draftRevision"] != draftRevision { return }
        draftSaveFailed = true
        draftDirty = true
        let text = s["text"].or("草稿保存失败，当前文字已保留，请重试。")
        note(text)
        cancelDraftFlush(failReason: text)
        return
      }
      if op == "select" {
        guard choosing != nil, s.id.isEmpty || s.id == choosing else { return }
        choosing = nil
        note(s["text"])
        return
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
      guard s.id == pending.roomId, state.id == pending.roomId else { return }
      guard !s["draftRevision"].isEmpty, s["draftRevision"] == pending.draftRevision,
        draftRevision == pending.draftRevision
      else { return }
      guard epoch == pending.epoch else { return }
      guard online, !isSwitching, !draftDirty, !draftSaveFailed else { return }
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
    case "folder": chooseProject(s.id)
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
      if !memory["owner"].isEmpty && memory["owner"] != s["owner"] { return }
      memory = s
      savedMemoryCounter += 1
    case "saved":
      personSeed = SineItem()
      if s["op"] == "team" { show("teams") } else { show("people") }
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
