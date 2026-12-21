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
  @Published var skillMenu: SkillMenu?
  @Published var staged: SkillDraft?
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
  private var choosing: String?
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
    online && !draft.trimmed.isEmpty && nonce.isEmpty && !state.flag("archived")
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
  func send(_ op: String, _ input: DeskObject = [:]) {
    var body = input
    body["op"] = op
    let ok = post?(body) ?? app.service.send(body)
    if !ok && op != "draft" {
      context.saving = false
      context.loading = false
      message = "未连接本机服务，请重新连接。"
      nonce = ""
      prepared = false
      dispatched = false
    }
  }
  func show(_ id: String) {
    guard online || ["settings", "skills", "connections"].contains(id) else { return }
    cancelSkills()
    if id == "archive" { loadArchive() }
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
    oldDraft = SineItem()
    panel = nil
  }
  func refreshDraft(_ value: String) {
    skillMenu = nil
    draft = value
    if !updating { saveDraft() }
  }
  func saveDraft() {
    guard online, choosing == nil, nonce.isEmpty else { return }
    send(
      "draft",
      ["id": state.id, "text": draft, "route": route, "project": project, "assistant": assistant])
  }
  func select(_ id: String) {
    guard online, nonce.isEmpty, choosing == nil else { return }
    cancelSkills()
    saveDraft()
    panel = nil
    choosing = id
    send("select", ["id": id])
  }
  func newRoom() {
    if app.window?.attachedSheet != nil && panel == nil { return }
    archived = false
    select("")
  }
  func choosePerson(_ p: SineItem) {
    guard nonce.isEmpty else { return }
    if !state.id.isEmpty {
      personSeed = p
      select("")
      return
    }
    if assistant != p.id { dropContext(explain: true) }
    assistant = p.id
    if p.id != primary {
      modelID = p.routeID
      effort = p["effort"]
    }
    saveDraft()
    focus += 1
  }
  func chooseModel(_ id: String) {
    guard nonce.isEmpty else { return }
    if modelID != id { dropContext(explain: true) }
    modelID = id
    effort = ""
    saveDraft()
    focus += 1
  }
  func useTeam(_ id: String) {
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
    roundSkill = skill
    roundDraft = nil
    source = row
    teamID = ""
    intent = mode
    show("round")
  }
  func setState(_ s: SineItem) {
    let changed = state.id != s.id || !state.flag("ready") || choosing == s.id
    let fromSend = !nonce.isEmpty && (dispatched || !prepared) && state.id != s.id
    updating = true
    state = s
    if changed || s.flag("readonly") || s.flag("archived") {
      skillMenu = nil
      staged = nil
    }
    if changed {
      roundSkill = nil
      context = ContextSession()
      if roundDraft?.room != s.id { roundDraft = nil }
      choosing = nil
      showTail = false
      focusReply = ""
      draft = s["draft"]
      project = s["project"]
      assistant = s["assistant"].or(primary)
      archived = s.flag("archived")
      let pref = s.child("route")
      if !fromSend || modelID.isEmpty {
        modelID = pref.empty ? "" : pref.routeID
        effort = pref["effort"]
      }
      if !personSeed.empty && s.id.isEmpty && panel == nil {
        let p = personSeed
        personSeed = SineItem()
        assistant = p.id
        if p.id != primary {
          modelID = p.routeID
          effort = p["effort"]
        }
      }
      if intent == "new-team" && s.id.isEmpty {
        intent = "both"
        show("round")
      }
      focus += 1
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
        goalSeed = value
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
  func begin(_ fields: DeskObject) {
    guard online, nonce.isEmpty, choosing == nil else { return }
    if (panel?.id == "round" || (fields["goalAction"] as? String) == "set") && !validateStage() {
      return
    }
    cancelSkills()
    message = ""
    saveDraft()
    dispatched = false
    prepared = false
    nonce = UUID().uuidString
    sentDraft = draft
    var a: DeskObject = [
      "nonce": nonce, "id": state.id, "route": route, "project": project, "assistant": assistant,
    ]
    for (k, v) in fields { a[k] = v }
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
    guard nonce == preview["nonce"], !nonce.isEmpty, !dispatched, !prepared else { return }
    prepared = true
    send("confirm", ["nonce": nonce, "token": preview["token"], "picks": picks])
  }
  func abandon() {
    if !nonce.isEmpty && !dispatched { send("abandon", ["nonce": nonce]) }
    preview = SineItem()
    nonce = ""
    prepared = false
    dispatched = false
    if panel?.id == "confirm" { panel = nil }
  }
  func saveMemory(_ owner: String, text: String = "", route: String = "") {
    memoryRoute = route
    memory = SineItem(["owner": owner])
    memorySeed = text
    send("memory", ["owner": owner])
    show("memory")
  }
  func acceptPrepared(_ s: SineItem) throws {
    guard !nonce.isEmpty, s["nonce"] == nonce, s["origin"] == state.id, !dispatched, online,
      preview.empty || prepared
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
    online = false
    skillMenu = nil
    staged = nil
    roundSkill = nil
    context = ContextSession()
    epoch = UUID()
    roundDraft = nil
    nonce = ""
    locks = []
    preview = SineItem()
    dispatched = false
    prepared = false
    ticketByJob.removeAll()
    app.tickets.revoke()
    choosing = nil
    panel = nil
  }
  func handleReply(_ s: SineItem) {
    let id = s["message"]
    let generation = epoch
    let done: (Bool, String) -> Void = { [weak self] ok, text in
      guard let self, self.epoch == generation else { return }
      self.send(
        "apiResult", ["message": id, "id": s.id, "thread": s["thread"], "ok": ok, "text": text])
    }
    guard let ticket = ticketByJob.removeValue(forKey: id) else {
      done(false, "本次授权已经失效。")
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
      if s["nonce"] == context.request && s.id == state.id
        && (panel == nil || panel?.id == "context")
      {
        locate(SineItem(["id": s["anchor"]]))
      }
    case "issue":
      if ["context", "applyContext", "locateContext"].contains(s["op"]) {
        guard s["nonce"] == context.request else { return }
        context.loading = false
        context.saving = false
      }
      if s["nonce"] == nonce && !nonce.isEmpty { abandon() }
      choosing = nil
      if ["response", "checkDecision"].contains(s["op"]) { locks = [] }
      note(s["text"])
    case "notice": note(s["text"], temporary: true)
    case "oldDraft": if panel?.id == "oldDrafts" { oldDraft = s }
    case "folder":
      if project != s.id { dropContext(explain: true) }
      project = s.id
      saveDraft()
    case "prepared":
      do { try acceptPrepared(s) } catch {
        abandon()
        note(error.localizedDescription)
      }
    case "preview":
      guard s["nonce"] == nonce, !nonce.isEmpty, !dispatched else { return }
      preview = s
      show("confirm")
    case "sent":
      guard s["nonce"] == nonce else { return }
      roundDraft = nil
      staged = nil
      roundSkill = nil
      context = ContextSession()
      if s["text"] == sentDraft && draft == sentDraft { draft = "" }
      nonce = ""
      preview = SineItem()
      dispatched = false
      prepared = false
      panel = nil
      if state.id == s.id { saveDraft() }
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
