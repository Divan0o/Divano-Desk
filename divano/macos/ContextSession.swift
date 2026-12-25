import Foundation

// A handoff lives only in this editor and the explicit dispatch that follows.
// Durable task boundaries are kept by the local store, separate from chat.
struct ContextSession {
  var choices: [String: SineItem] = [:]
  var direct: SineItem { choices["direct"] ?? SineItem() }
  var request = ""
  var slot = "direct"
  var query: DeskObject = [:]
  var report = SineItem()
  var skill: BuiltInSkill?
  var seed = ""
  var anchor = ""
  var loading = false
  var saving = false
  var locating = false
  var group: Bool { slot != "direct" }
  var hasSelections: Bool { choices.values.contains { !$0.empty } }
  var selection: SineItem { choices[slot] ?? SineItem() }

  mutating func resetEditor() {
    let keep = choices
    self = ContextSession(choices: keep)
  }
  mutating func discardGroup() {
    choices = choices.filter { $0.key == "direct" }
  }

  func forTurn(_ fields: DeskObject, owner: String) -> DeskObject {
    let action = SineItem(fields)
    if action["mode"] == "direct" {
      return direct.empty ? [:] : [owner: direct.raw]
    }
    guard ["both", "split"].contains(action["mode"]) else { return [:] }
    var result: DeskObject = [:]
    for id in action.strings("selected") {
      if let choice = choices[id], !choice.empty { result[id] = choice.raw }
    }
    return result
  }
}

extension SineSession {
  func openContext(
    owner: String = "direct", fields: DeskObject = [:], seed: String = "", anchor: String = "",
    skill: BuiltInSkill? = nil
  ) {
    guard online, !isSwitching, !app.pendingTerminate, !context.saving, !context.locating,
      !isAuthorizingOrConfirming, !isArchiveEditingOrPreparing,
      !state.flag("archived"), !state.flag("readonly")
    else { return }
    if hasCurrentOfflineConflict {
      note("当前对话有两个版本的草稿，请先核对。")
      return
    }
    guard canEditDraft else { return }
    if isDraftOverLimit {
      note(draftOverLimitMessage)
      return
    }
    if let text = staged?.text, isStagedOverLimit {
      note(draftOverLimitMessage(for: text))
      return
    }
    if !replyToCard.isEmpty {
      note(Self.cardDraftBusyMessage, temporary: true)
      return
    }
    if owner == "direct" && staged != nil {
      note("请先核对或移除当前技能草稿。", temporary: true)
      return
    }
    if owner != "direct" && !context.direct.empty {
      note("请先核对或移除这轮的上下文，避免把材料带给其他助手。", temporary: true)
      return
    }
    if owner == "direct" && state.flag("group") {
      round("both")
      return
    }
    let priorContext = context
    let priorMessage = message
    show("context")
    guard panel?.id == "context" else {
      context = priorContext
      message = priorMessage
      return
    }
    message = ""
    context.resetEditor()
    context.slot = owner
    context.skill = skill
    context.seed = seed
    context.anchor = anchor
    context.query = [
      "id": state.id, "assistant": assistant, "project": project, "route": route, "mode": "direct",
      "text": draft,
    ].merging(fields) { _, next in next }
    readContext(anchor: anchor)
  }

  func readContext(offset: Int = 0, anchor: String = "") {
    guard panel?.id == "context", !context.saving, !context.locating else { return }
    context.request = UUID().uuidString
    context.loading = true
    var query = context.query
    query["nonce"] = context.request
    query["offset"] = offset
    if !anchor.isEmpty { query["anchor"] = anchor }
    send("context", query)
  }

  func applyContext(_ choice: DeskObject) {
    guard panel?.id == "context", nonce.isEmpty, !context.loading, !context.saving,
      !context.locating, !context.report.empty
    else { return }
    context.request = UUID().uuidString
    context.saving = true
    var query = context.query
    query["nonce"] = context.request
    query["choice"] = choice
    send("applyContext", query)
  }

  func receiveContext(_ event: String, _ s: SineItem) {
    guard panel?.id == "context", s.id == state.id, !context.request.isEmpty,
      s["nonce"] == context.request
    else { return }
    if event == "context" && context.loading {
      context.loading = false
      context.request = ""
      let previous = context.selection
      if (!previous.empty && previous["token"] != s["token"])
        || (!context.report.empty && context.report["token"] != s["token"])
      {
        context.choices[context.slot] = nil
        note("上下文已变化，请重新选择本轮材料。")
      }
      context.report = s
    } else if event == "contextApplied" && context.saving {
      let choice = s.child("choice")
      context.saving = false
      context.request = ""
      let once =
        choice["mode"] != "continue" || !choice.items("items").isEmpty
        || choice.count("limit") > 0 || (state.id.isEmpty && choice.count("count") > 0)
      context.choices[context.slot] = once ? choice : nil
      endContext()
    }
  }

  func endContext() {
    guard !context.saving else { return }
    let group = context.group
    context.resetEditor()
    message = ""
    if group {
      show("round")
    } else {
      panel = nil
      focus += 1
    }
  }

  func dropContext(_ key: String = "direct", explain: Bool = false) {
    if context.choices.removeValue(forKey: key) != nil && explain {
      note("接收设置已变化，本轮交接已取消。", temporary: true)
    }
  }

  func contextBadge(owner: String? = nil, routeID: String? = nil) -> SineItem {
    let current = routeID ?? modelID
    let key = (owner ?? assistant) + ":" + current + (owner == nil ? "" : ":team")
    return state.items("contexts").first { $0.id == key } ?? SineItem()
  }

  func goToSource(_ id: String) {
    guard !id.isEmpty, !context.saving, !context.loading, !context.locating else { return }
    if rows.contains(where: { $0.id == id }) {
      focusReply = id
    } else {
      guard !state.id.isEmpty else { return }
      let request = UUID().uuidString
      context.request = request
      context.locating = true
      send("locateContext", ["id": state.id, "anchor": id, "nonce": request])
    }
  }

  func locateSource(_ id: String) {
    guard !id.isEmpty, !context.group, !context.saving, !context.loading, !context.locating
    else { return }
    if rows.contains(where: { $0.id == id }) {
      locate(SineItem(["id": id]))
    } else {
      guard !state.id.isEmpty else { return }
      let request = UUID().uuidString
      context.request = request
      context.locating = true
      send("locateContext", ["id": state.id, "anchor": id, "nonce": request])
    }
  }
}

func contextMode(_ value: String) -> String {
  switch value {
  case "fresh": return "带交接新开"
  case "empty": return "不带历史新开"
  default: return "继续原会话"
  }
}

func contextSummary(_ choice: SineItem) -> String {
  var parts: [String] = []
  if choice["mode"] != "continue" { parts.append(contextMode(choice["mode"])) }
  if choice.count("count") > 0 { parts.append("固定 \(choice.count("count")) 条") }
  if !choice.items("items").isEmpty { parts.append("交接 \(choice.items("items").count) 段") }
  if choice.count("limit") > 0 { parts.append("最近 \(choice.count("limit")) 轮") }
  return parts.joined(separator: " · ")
}
