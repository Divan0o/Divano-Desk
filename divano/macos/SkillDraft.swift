import Foundation

// Never serialize recipients, unconfirmed forwarding choices or goal controls into chat.
// The ordinary draft is still there if the user removes this temporary skill.
struct SkillDraft {
  let skill: BuiltInSkill
  let scope: Scope
  struct Scope: Equatable {
    let room, project, directory, assistant, model, effort, endpoint: String
    struct Member: Equatable {
      let id, name, provider, model, effort, duty: String
    }
    let members: [Member]
  }
  var text: String
  let payload: Payload
  enum Payload {
    case round(SineRoundDraft, [String: SineItem])
    case goal(actor: String, checks: String, budget: String)
    var recipients: Set<String> {
      switch self {
      case .round(let setup, _): return setup.selected
      case .goal(let actor, _, _): return [actor]
      }
    }
  }
  var label: String {
    switch payload {
    case .goal: return "目标待核对"
    case .round(let setup, let choices):
      if skill == .handoff, let recipient = setup.selected.first {
        let name = scope.members.first { $0.id == recipient }?.name ?? ""
        let target = name.or(Ink.letters[recipient] ?? "所选助手")
        return "交接给 \(target) · \(choices[recipient]?.items("items").count ?? 0) 段"
      }
      return skill.title + " · \(setup.selected.count) 位"
    }
  }
}

extension SineSession {
  private func skillScope(_ payload: SkillDraft.Payload) -> SkillDraft.Scope {
    let ids = payload.recipients
    let roster = state.items("roster") + state.items("people") + state.items("goalActors")
    let members = roster.filter { ids.contains($0.id) }.map { person in
      SkillDraft.Scope.Member(
        id: person.id, name: person["name"], provider: person["member"], model: person["model"],
        effort: person["effort"], duty: person["duty"])
    }
    return .init(
      room: state.id, project: project, directory: projectInfo["workspaceRoot"],
      assistant: assistant, model: modelID, effort: effort, endpoint: model["endpoint"],
      members: members)
  }

  func validateStage() -> Bool {
    guard let staged else { return true }
    guard staged.scope == skillScope(staged.payload) else {
      if panel?.id == "round" || panel?.id == "goal" { closePanel() }
      clearStage()
      note("接收人、模型或工作目录已变化，请重新选择。原草稿已恢复。", temporary: true)
      return false
    }
    return true
  }

  private func stage(_ skill: BuiltInSkill, text: String, payload: SkillDraft.Payload) {
    guard validateStage(), context.direct.empty else { return }
    staged = SkillDraft(skill: skill, scope: skillScope(payload), text: text, payload: payload)
    closePanel()
    focus += 1
  }

  func canStageHandoff(_ recipients: Set<String>) -> Bool {
    guard recipients.count == 1, let id = recipients.first, id != "direct",
      let choice = context.choices[id]
    else { return false }
    return !choice.items("items").isEmpty
  }

  func stageRound() {
    guard panel?.id == "round", nonce.isEmpty, let setup = roundDraft, setup.room == state.id,
      let skill = roundSkill, [.handoff, .team, .review].contains(skill)
    else { return }
    let choices = context.choices.filter { setup.selected.contains($0.key) && $0.key != "direct" }
    if skill == .handoff && !canStageHandoff(setup.selected) { return }
    stage(skill, text: setup.goal, payload: .round(setup, choices))
  }

  func stageGoal(_ text: String, actor: String, checks: String, budget: String) {
    guard panel?.id == "goal", nonce.isEmpty else { return }
    stage(.goal, text: text, payload: .goal(actor: actor, checks: checks, budget: budget))
  }

  func editStage() {
    guard canBrowseSkills, let staged, validateStage() else { return }
    switch staged.payload {
    case .goal:
      goalSeed = staged.text
      show("goal")
    case .round(var setup, let choices):
      guard setup.room == state.id else {
        clearStage()
        return
      }
      setup.goal = staged.text
      roundDraft = setup
      intent = setup.mode
      roundSkill = staged.skill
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
