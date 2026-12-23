import SwiftUI

extension SineItem {
  var topicLabel: String { flag("private") ? "私密话题" : self["title"] }
}

// The sidebar is an index over room summaries, never a second message store.
struct SineContact: Identifiable {
  let id, name, section: String
  let isGroup, pinned, hidden, busy, canCreate, canHide: Bool
  let members, topics: [SineItem]
  let last, attention: SineItem?
  let recent: Double

  var subtitle: String {
    if members.first?.flag("unbound") == true { return "未连接" }
    guard let last else { return canCreate ? "开始聊天" : "已移除" }
    if last.flag("private") { return "私密话题" }
    return (last.flag("draft") ? "草稿 · " : "") + last["title"].or("新话题")
  }

  init(_ entry: SineItem, topics: [SineItem], person: SineItem?, selected: String) {
    id = entry.id
    name = entry["name"]
    isGroup = entry.flag("group")
    pinned = entry.flag("pinned")
    section = entry["section"]
    members = person.map { [$0] } ?? entry.items("members")
    self.topics = topics
    let available = topics.filter { !$0.flag("archived") }
    let current = available.first { $0.id == selected }
    let lastID = entry["last"]
    let realAvailable = available.filter { !$0.id.isEmpty }
    last =
      current
      ?? (lastID.isEmpty ? nil : available.first { $0.id == lastID })
      ?? realAvailable.max {
        $0.number("time") < $1.number("time")
      }
      ?? available.first
    recent = max(entry.number("visited"), available.map { $0.number("time") }.max() ?? 0)
    canCreate = isGroup ? !topics.isEmpty : person != nil
    busy = available.contains { $0.count("active") > 0 || $0["state"] == "running" }
    attention =
      available.first { $0.count("pending") > 0 || $0["state"] == "waiting" }
      ?? available.first { $0.count("unresolved") > 0 || $0.flag("uncertain") }
    canHide = !busy && attention == nil && !available.contains(where: \.needsAttention)
    hidden = entry.flag("hidden") && canHide
  }
}

struct TopicDirectory {
  let all: [SineContact]
  let visible: [SineContact]
  let byId: [String: SineContact]
  let activeID: String
  let rooms: [SineItem]

  init(state: SineItem = SineItem(), people: [SineItem] = []) {
    var topics = state.items("rooms")
    if state.flag("blankDraft") {
      let key = "person:" + state["blankAssistant"].or(state["primary"])
      topics.insert(SineItem(["id": "", "contact": key, "title": "未发送的草稿", "draft": true]), at: 0)
    }
    rooms = topics
    let groups = Dictionary(grouping: topics, by: { $0["contact"] })
    let names = Dictionary(people.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    var list = state.items("contacts").map { entry in
      SineContact(
        entry, topics: groups[entry.id] ?? [], person: names[entry["assistant"]], selected: state.id
      )
    }
    list.sort { $0.recent > $1.recent }
    all = list
    visible = list.filter { !$0.hidden && ($0.canCreate || $0.last != nil) }
    byId = Dictionary(list.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    activeID = topics.first(where: { $0.id == state.id })?["contact"] ?? ""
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
      if room.id == state.id {
        closePanel()
        focus += 1
      } else {
        select(room.id)
      }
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
      VStack(alignment: .leading, spacing: 16) {
        TextField("分区名，留空移回最近", text: $section).sineField()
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
          if section.trimmed == "置顶" {
            Text("「置顶」是内置分区").font(.system(size: 14)).foregroundStyle(Ink.warning)
          }
          Button("保存分区") {
            model.message = ""
            model.send(
              "contact", ["contact": contact.id, "key": "section", "value": section.trimmed])
          }.buttonStyle(QuietButton(prominent: true, pad: 12)).disabled(
            model.isCreating || section.trimmed == "置顶" || section.trimmed.utf16.count > 24)
        }
      }.disabled(model.isCreating).onAppear { section = contact.section }
    }
  }
}

struct TopicBrowser: View {
  @ObservedObject var model: SineSession
  let scoped: Bool
  @SineState private var text = ""
  @FocusState private var focused: Bool
  private var results: [SineItem] {
    let rooms = scoped ? model.topicContact?.topics ?? [] : model.directory.rooms
    return rooms.filter { model.directory.matches($0, query: text.trimmed) }
  }
  private var people: [SineContact] {
    guard !scoped else { return [] }
    return model.directory.all.filter {
      text.trimmed.isEmpty || $0.name.localizedCaseInsensitiveContains(text.trimmed)
        || $0.section.localizedCaseInsensitiveContains(text.trimmed)
    }
  }
  var body: some View {
    LazyVStack(alignment: .leading, spacing: 8) {
      if scoped, let current = model.topicContact {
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
          if let contact = people.first {
            model.openContact(contact)
          } else if let room = results.first {
            model.select(room.id)
          }
        }
      let contacts = people
      if !contacts.isEmpty {
        Text("助手与群聊").font(.system(size: 15, weight: .medium)).foregroundStyle(Ink.sub).padding(
          .top, 12)
        ForEach(contacts) { contact in
          HStack {
            ContactRow(model: model, contact: contact)
            if contact.hidden {
              Button("恢复显示") { model.hideContact(contact) }.buttonStyle(QuietButton(hot: true))
            } else {
              Button("话题 \(contact.topics.count)") { model.showTopics(contact) }.buttonStyle(
                QuietButton(hot: true))
            }
          }
        }
      }
      let topics = results
      if !topics.isEmpty {
        Text("话题").font(.system(size: 15, weight: .medium)).foregroundStyle(Ink.sub).padding(
          .top, 12)
        ForEach(topics) { room in
          HStack {
            ConversationLink(model: model, room: room)
            if !scoped, let contact = model.directory.byId[room["contact"]] {
              Text(verbatim: contact.name).font(.system(size: 14)).foregroundStyle(Ink.sub)
                .lineLimit(1)
            }
          }
        }
      } else if contacts.isEmpty {
        Text("没有匹配的话题").foregroundStyle(Ink.sub).padding(.top, 16)
      }
    }.onAppear { focused = true }
  }
}
