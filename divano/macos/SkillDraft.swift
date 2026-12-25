import Foundation

// Never serialize recipients, unconfirmed forwarding choices or goal controls into chat.
// The ordinary draft is still there if the user removes this temporary skill.
struct SkillDraft {
  let skill: BuiltInSkill
  let scope: Scope
  struct Scope: Equatable {
    struct SourceIdentity: Equatable, Comparable {
      let source, id, name, provider, route, model, effort, endpoint, duty: String
      var options: [String] = []
      private var fields: [String] {
        [source, id, name, provider, route, model, effort, endpoint, duty] + options
      }
      static func < (lhs: Self, rhs: Self) -> Bool {
        lhs.fields.lexicographicallyPrecedes(rhs.fields)
      }
    }
    struct Member: Equatable {
      let id, selectedRoute, selectedEffort: String
      let sources: [SourceIdentity]
      var displayName: String {
        for key in ["roster", "people", "goalActors", "teamAgents"] {
          if let name = sources.first(where: { $0.source == key && !$0.name.isEmpty })?.name {
            return name
          }
        }
        return sources.first { !$0.name.isEmpty }?.name ?? ""
      }
    }
    let room, project, directory, assistant, model, effort, endpoint: String
    let assistantSources: [SourceIdentity]
    let recipients: [String]
    let members: [Member]
  }
  var text: String
  var needsRecheck = false
  var originDraft = ""
  var originDraftRevision = ""
  let payload: Payload
  enum Payload {
    case round(SineRoundDraft, [String: SineItem])
    case goal(actor: String, checks: String, budget: String)
    var recipients: Set<String> {
      switch self {
      case .round(let setup, _): return setup.selected
      case .goal(let actor, _, _): return actor.isEmpty ? [] : [actor]
      }
    }
  }
  var label: String {
    let base: String
    switch payload {
    case .goal: base = "目标待核对"
    case .round(let setup, let choices):
      if skill == .handoff, let recipient = setup.selected.first {
        let name = scope.members.first { $0.id == recipient }?.displayName ?? ""
        let target = name.or(Ink.letters[recipient] ?? "所选助手")
        base = "交接给 \(target) · \(choices[recipient]?.items("items").count ?? 0) 段"
      } else {
        base = skill.title + " · \(setup.selected.count) 位"
      }
    }
    return needsRecheck ? "需重新核对 · " + base : base
  }
}

extension SineSession {
  private func sourceIdentity(source: String, item: SineItem, fallbackID: String = "")
    -> SkillDraft.Scope.SourceIdentity
  {
    let provider = item["member"]
    let modelName = item["model"]
    let route = provider.isEmpty && modelName.isEmpty ? "" : item.routeID
    let available =
      route.isEmpty ? nil : models.first { $0.id == route && $0["member"] == provider }
    let resolvedEndpoint = item["endpoint"].or(available?["endpoint"] ?? "")
    var identity = SkillDraft.Scope.SourceIdentity(
      source: source, id: item.id.or(fallbackID), name: item["name"], provider: provider,
      route: route, model: modelName, effort: item["effort"], endpoint: resolvedEndpoint,
      duty: item["duty"])
    if let available {
      identity.options =
        [available["automatic"], available.flag("goals") ? "1" : "0"]
        + available.items("levels").map(\.id).sorted()
    }
    return identity
  }

  private func memberSources(
    for id: String, teamBook: SineItem, includePerson: Bool = false, explicitRoute: String = ""
  )
    -> [SkillDraft.Scope.SourceIdentity]
  {
    var list = [SkillDraft.Scope.SourceIdentity]()
    for (key, items) in [
      ("roster", state.items("roster")),
      ("people", state.items("people")),
      ("goalActors", state.items("goalActors")),
      ("teamAgents", teamBook.items("agents")),
    ] {
      for item in items where item.id == id {
        list.append(sourceIdentity(source: key, item: item, fallbackID: id))
      }
    }
    if ["codex", "antigravity"].contains(id) {
      let snapshot = memberRoute(id)
      if let snapshot {
        list.append(sourceIdentity(source: "memberRoute", item: snapshot, fallbackID: id))
      }
      // A new recommendation must not invalidate an explicit choice. The chosen
      // model disappearing or changing its thinking levels must invalidate it.
      let route = snapshot?.routeID ?? explicitRoute
      let choice =
        route.isEmpty
        ? recommendedModel(for: id) : models.first { $0.id == route && $0["member"] == id }
      if let choice {
        list.append(
          sourceIdentity(
            source: route.isEmpty ? "recommended" : "chosen", item: choice, fallbackID: id))
      }
    }
    if includePerson {
      let current = state.child("person")
      if !current.empty && (current.id == id || current.id.isEmpty) {
        list.append(sourceIdentity(source: "person", item: current, fallbackID: id))
      }
    }
    if !teamBook[id].isEmpty {
      list.append(
        SkillDraft.Scope.SourceIdentity(
          source: "teamDuty", id: id, name: "", provider: "", route: "", model: "", effort: "",
          endpoint: "", duty: teamBook[id]))
    }
    return list.sorted()
  }

  func skillScope(_ payload: SkillDraft.Payload) -> SkillDraft.Scope {
    let teamBook: SineItem
    let setupRoutes: [String: String]
    let setupEfforts: [String: String]
    switch payload {
    case .round(let setup, _):
      setupRoutes = setup.routes
      setupEfforts = setup.efforts
      if !state.id.isEmpty {
        teamBook = state.child("book")
      } else if !setup.template.isEmpty {
        teamBook =
          state.items("teams").first { $0.id == setup.template }?.child("book") ?? SineItem()
      } else {
        teamBook = SineItem()
      }
    case .goal:
      setupRoutes = [:]
      setupEfforts = [:]
      teamBook = state.child("book")
    }
    let recipients = payload.recipients.sorted()
    let members = recipients.map { id in
      let explicitRoute = setupRoutes[id] ?? ""
      return SkillDraft.Scope.Member(
        id: id, selectedRoute: explicitRoute, selectedEffort: setupEfforts[id] ?? "",
        sources: memberSources(for: id, teamBook: teamBook, explicitRoute: explicitRoute))
    }
    var assistantSources =
      assistant.isEmpty
      ? [] : memberSources(for: assistant, teamBook: teamBook, includePerson: true)
    // A direct goal follows the current composer, even for a saved assistant
    // whose default model differs from the one chosen for this conversation.
    if case .goal = payload, !state.flag("group"),
      let selected = models.first(where: { $0.id == modelID })
    {
      assistantSources.append(sourceIdentity(source: "directGoal", item: selected))
    }
    return .init(
      room: state.id, project: project, directory: projectInfo["workspaceRoot"],
      assistant: assistant, model: modelID, effort: effort, endpoint: model["endpoint"],
      assistantSources: assistantSources, recipients: recipients, members: members)
  }

  func refreshStageValidity() {
    guard let current = staged else { return }
    if current.scope != skillScope(current.payload) {
      staged?.needsRecheck = true
    }
  }

  func validateStage() -> Bool {
    guard let current = staged else { return true }
    guard !current.needsRecheck, current.scope == skillScope(current.payload) else {
      staged?.needsRecheck = true
      note("接收人、模型、职责或工作目录已变化，编辑文字已保留。请重新核对并点击「放入草稿」后再发送。")
      return false
    }
    return true
  }

  @discardableResult
  private func stage(
    _ skill: BuiltInSkill, text: String, payload: SkillDraft.Payload,
    originDraft: String = "", originDraftRevision: String = ""
  ) -> Bool {
    guard online, !isSwitching, nonce.isEmpty, !state.flag("archived"),
      !state.flag("readonly"), context.direct.empty, replyToCard.isEmpty
    else { return false }
    staged = SkillDraft(
      skill: skill, scope: skillScope(payload), text: text, needsRecheck: false,
      originDraft: originDraft, originDraftRevision: originDraftRevision, payload: payload)
    closePanel()
    focus += 1
    return true
  }

  func canStageHandoff(_ recipients: Set<String>) -> Bool {
    guard recipients.count == 1, let id = recipients.first, id != "direct",
      let choice = context.choices[id]
    else { return false }
    return !choice.items("items").isEmpty
  }

  func stageRound() {
    guard panel?.id == "round", nonce.isEmpty, !isSwitching, !state.flag("archived"),
      !state.flag("readonly"), let setup = roundDraft, setup.room == state.id,
      let skill = roundSkill, [.handoff, .team, .review].contains(skill),
      !blocksDirectContext(for: skill)
    else { return }
    guard replyToCard.isEmpty else {
      note(Self.cardDraftBusyMessage, temporary: true)
      return
    }
    let choices = context.choices.filter { setup.selected.contains($0.key) && $0.key != "direct" }
    if skill == .handoff && !canStageHandoff(setup.selected) { return }
    stage(skill, text: setup.goal, payload: .round(setup, choices))
  }

  func stageGoal(_ text: String, actor: String, checks: String, budget: String) {
    guard panel?.id == "goal", nonce.isEmpty, !isSwitching, !state.flag("archived"),
      !state.flag("readonly"), !blocksDirectContext(for: .goal)
    else { return }
    guard replyToCard.isEmpty else {
      note(Self.cardDraftBusyMessage, temporary: true)
      return
    }
    let target = state.flag("group") ? actor : assistant
    guard !target.isEmpty else { return }
    let keepOrigin =
      !goalCommandDraft.isEmpty && draft == goalCommandDraft
      && !goalCommandRevision.isEmpty && goalCommandRevision == draftRevision
    let originDraft = keepOrigin ? goalCommandDraft : ""
    let originRevision = keepOrigin ? goalCommandRevision : ""
    if stage(
      .goal, text: text, payload: .goal(actor: target, checks: checks, budget: budget),
      originDraft: originDraft, originDraftRevision: originRevision)
    {
      goalCommandDraft = ""
      goalCommandRevision = ""
    }
  }

  func editStage() {
    guard canBrowseSkills, let current = staged else { return }
    guard current.scope.room == state.id else {
      clearStage()
      return
    }
    if current.needsRecheck || current.scope != skillScope(current.payload) {
      staged?.needsRecheck = true
      note("接收人、模型、职责或工作目录已变化，编辑文字已保留，请核对后重新放入草稿。")
    }
    switch current.payload {
    case .goal:
      let matchesOrigin =
        !current.originDraft.isEmpty && current.originDraft == draft
        && !current.originDraftRevision.isEmpty && current.originDraftRevision == draftRevision
      goalCommandDraft = matchesOrigin ? current.originDraft : ""
      goalCommandRevision = matchesOrigin ? current.originDraftRevision : ""
      goalSeed = current.text
      show("goal")
    case .round(var setup, let choices):
      guard setup.room == state.id else {
        clearStage()
        return
      }
      setup.goal = current.text
      roundDraft = setup
      intent = setup.mode
      roundSkill = current.skill
      context.discardGroup()
      context.choices.merge(choices) { _, item in item }
      show("round")
    }
  }

  func clearStage() {
    staged = nil
    context.discardGroup()
    focus += 1
  }
}

extension SkillDraft {
  struct BotSteps {
    let jobId: String
    var title, steps: String
    let requiredTools: [String]
    init(_ item: SineItem) {
      jobId = item["jobId"]
      title = item["title"]
      steps = item["steps"]
      requiredTools = item.strings("required_tools")
    }
    var canSave: Bool {
      !title.trimmed.isEmpty && title.utf16.count <= 64 && !steps.trimmed.isEmpty &&
        steps.utf16.count <= 3600 && !steps.contains("〔已隐藏") && requiredTools == ["provider.send"]
    }
    var fields: DeskObject {
      ["jobId": jobId, "title": title, "steps": steps, "required_tools": requiredTools]
    }
  }
}
