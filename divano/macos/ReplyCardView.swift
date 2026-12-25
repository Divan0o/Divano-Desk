import SineCards
import SwiftUI

/// Cache immutable presentation only. Re-evaluate route and permissions on every action.
@MainActor final class ReplyCache {
  @MainActor final class Entry {
    let body: String
    let bodyData: Data
    let card: ReplyCard?
    let blocked: Bool
    init(_ text: String) {
      body = text
      bodyData = Data(text.utf8)
      let candidate = ReplyCard(text)
      let sensitive = candidate.map { ReplyCardView.blockedLabels($0) } ?? false
      blocked = sensitive
      card = sensitive ? nil : candidate
    }
  }
  private let entries = NSCache<NSString, Entry>()
  private(set) var parseCount = 0
  init() { entries.countLimit = 96 }
  func entry(_ row: SineItem) -> Entry {
    let key = row.id as NSString
    if let hit = entries.object(forKey: key), hit.body.utf8.elementsEqual(row["body"].utf8) {
      return hit
    }
    let parsed = Entry(row["body"])
    parseCount += 1
    entries.setObject(parsed, forKey: key)
    return parsed
  }
  func reset() { entries.removeAllObjects() }
}

struct CardSource: Hashable {
  struct Identity: Hashable {
    let room, message: String
    let body: Data
  }
  let room, message, owner, member, model, body, route, assistant: String
  let previous, group: Bool
  var identity: Identity { Identity(room: room, message: message, body: Data(body.utf8)) }
  func identity(bodyData: Data) -> Identity { Identity(room: room, message: message, body: bodyData) }
  var redirect: Bool { !group && (owner != assistant || member + ":" + model != route) }
  @MainActor init?(_ session: SineSession, _ row: SineItem) {
    guard row.flag("replyCard"), row["role"] == "assistant", row["state"] == "completed",
      !row.flag("partial"), !row.flag("stale"), !row.flag("localOnly"),
      row["error"].isEmpty, row.items("requests").isEmpty, !row.id.isEmpty,
      !session.state.id.isEmpty, !session.state.flag("readonly"), !session.state.flag("archived"),
      !row["owner"].isEmpty, !row["member"].isEmpty, !row["model"].isEmpty,
      row["body"].utf8.count <= 16384
    else { return nil }
    room = session.state.id
    message = row.id
    owner = row["owner"]
    member = row["member"]
    model = row["model"]
    body = row["body"]
    route = session.modelID
    assistant = session.assistant
    group = session.state.flag("group")
    previous = row.flag("previousCard")
  }
}

extension SineSession {
  var cardBlockReason: String? {
    if !online || isAwaitingReconnectState { return "等待重新连接" }
    if hasCurrentOfflineConflict { return "请先核对离线草稿" }
    if staged != nil { return "请先处理暂存的技能草稿" }
    if context.hasSelections { return "请先核对或取消本轮交接" }
    if !draft.isEmpty { return "请先处理输入框里的草稿" }
    if skillMenu != nil { return "请先收起技能菜单" }
    if !canBrowseSkills || app.pendingTerminate { return "请先完成当前操作" }
    return nil
  }

  static func quoteCardDraft(_ text: String) -> String {
    let pattern = #"@|＠|【(?:codex|antigravity)】"#
    return text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline)
      .map { raw in
        let line = String(raw)
        guard line.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil,
          !line.drop(while: { $0 == " " || $0 == "\t" }).hasPrefix("> ")
        else { return line }
        return "> " + line
      }
      .joined(separator: "\n")
  }

  @discardableResult
  func useCard(_ source: CardSource, selected: Set<Int>, values: [Int: String], confirmed: Bool = false) -> Bool {
    guard cardBlockReason == nil, let row = rows.first(where: { $0.id == source.message }),
      CardSource(self, row) == source, row["body"].utf8.elementsEqual(source.body.utf8),
      confirmed || !(source.redirect || source.previous), let card = replyCache.entry(row).card,
      let answer = card.answer(selected: selected, values: values)
    else {
      note(cardBlockReason ?? "卡片或草稿已变化，请核对当前对话。", temporary: true)
      return false
    }
    replyToCard = source.message
    let name = row["name"].or(source.member)
    let caption = "回复「\(name)」的「\(card.title)」"
    refreshDraft(Self.quoteCardDraft(caption + "\n" + answer))
    clearCardDraft(source.identity)
    focus += 1
    return true
  }
}

struct ReplyCardView: View {
  let model: SineSession
  @ObservedObject private var cardState: CardSlice
  let source: CardSource
  let card: ReplyCard
  let identity: CardSource.Identity
  init(
    model: SineSession, source: CardSource, card: ReplyCard,
    identity: CardSource.Identity? = nil
  ) {
    self.model = model
    _cardState = ObservedObject(wrappedValue: model.cardSlice)
    self.source = source
    self.card = card
    self.identity = identity ?? source.identity
  }
  private var currentDraft: CardDraft {
    cardState.drafts[identity.room]?[identity] ?? CardDraft()
  }
  private func heading(for draft: CardDraft) -> String {
    switch card.kind {
    case .Choice: return "选择方案"
    case .Form: return "填写参数"
    case .Tasks: return "任务清单 · 已选 \(draft.selected.count)/\(card.items.count)"
    }
  }

  static func blockedLabels(_ card: ReplyCard) -> Bool {
    !SineRules.isLoaded || (card.labels + [card.intro]).contains(where: SineRules.isPrivateLabel)
  }

  static func previewHeading(_ title: String, scale: CGFloat) -> some View {
    Text(verbatim: title).font(.system(size: 18 * scale, weight: .semibold))
      .fixedSize(horizontal: false, vertical: true)
  }

  static func sanitizeEndpoint(_ raw: String) -> String? {
    let trimmed = raw.trimmed
    guard !trimmed.isEmpty else { return nil }
    let candidate = trimmed.contains("://") ? trimmed : "https://" + trimmed
    guard let components = URLComponents(string: candidate),
      let scheme = components.scheme?.lowercased(),
      scheme == "http" || scheme == "https",
      let rawHost = components.host?.lowercased(),
      !rawHost.isEmpty
    else { return nil }
    let unbracketed =
      rawHost.hasPrefix("[") && rawHost.hasSuffix("]")
      ? String(rawHost.dropFirst().dropLast()) : rawHost
    guard !rawHost.contains("@"), !rawHost.contains("/"),
      !rawHost.contains("?"), !rawHost.contains("#"),
      !rawHost.contains(where: \.isWhitespace),
      readableName(unbracketed) != nil,
      !unbracketed.split(separator: ".").contains(where: { label in
        label.range(
          of: #"^(?:sk-|rk-|gh[pousr]_|github_pat_|aiza|akia|xox[baprs]-)"#,
          options: [.regularExpression, .caseInsensitive]) != nil
      })
    else { return nil }
    let host = unbracketed.contains(":") ? "[\(unbracketed)]" : unbracketed
    if let port = components.port {
      let isDefault = (scheme == "http" && port == 80) || (scheme == "https" && port == 443)
      return isDefault ? host : "\(host):\(port)"
    }
    return host
  }

  static func readableName(_ value: String) -> String? {
    let text = value.trimmed
    guard !text.isEmpty, UUID(uuidString: text) == nil,
      !text.contains("://"),
      text.range(
        of: #"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"#,
        options: [.regularExpression, .caseInsensitive]) == nil,
      text.range(
        of: #"(?:sk-|rk-|gh[pousr]_|github_pat_|AIza|AKIA|xox[baprs]-)[\w-]{5,}"#,
        options: [.regularExpression, .caseInsensitive]) == nil
    else { return nil }
    return text
  }

  static func serviceName(_ member: String) -> String {
    Ink.letters[member] ?? readableName(member) ?? "助手"
  }

  static func readableModel(
    member: String, model slug: String, route: String, models: [SineItem]
  ) -> String {
    if let item = models.first(where: { $0.id == route }),
      let name = readableName(item["name"])
    {
      return name
    }
    if member == "api", let slash = slug.firstIndex(of: "/"),
      UUID(uuidString: String(slug[..<slash])) != nil
    {
      return readableName(String(slug[slug.index(after: slash)...])) ?? serviceName(member)
    }
    return readableName(slug) ?? serviceName(member)
  }

  static func describeRoute(
    member: String, model slug: String, route: String, models: [SineItem]
  ) -> (routeLabel: String, missingConnection: Bool) {
    if let entry = models.first(where: { $0.id == route }) {
      let service = readableName(entry["service"]) ?? serviceName(member)
      let modelName = readableName(entry["name"])
        ?? readableModel(member: member, model: slug, route: route, models: models)
      let endpoint = sanitizeEndpoint(entry["endpoint"])
      var parts = [service]
      if modelName != service { parts.append(modelName) }
      if let endpoint, endpoint != service, endpoint != modelName { parts.append(endpoint) }
      return (parts.joined(separator: " · "), false)
    }
    let service = serviceName(member)
    let modelLabel = readableModel(member: member, model: slug, route: route, models: models)
    let base = modelLabel == service ? service : "\(service) / \(modelLabel)"
    if member == "api" {
      if let slash = slug.firstIndex(of: "/") {
        let profileID = String(slug[..<slash])
        if UUID(uuidString: profileID) != nil {
          let prefix = profileID.lowercased() + "/"
          if let current = models.first(where: {
            $0["member"] == "api" && $0["model"].lowercased().hasPrefix(prefix)
          }) {
            let configName = readableName(current["service"]) ?? service
            let endpoint = sanitizeEndpoint(current["endpoint"])
            var parts = [configName]
            if modelLabel != service, modelLabel != configName { parts.append(modelLabel) }
            if let endpoint, endpoint != configName, endpoint != modelLabel {
              parts.append(endpoint)
            }
            return ("\(parts.joined(separator: " · "))（原连接已变更，无法核实）", true)
          }
        }
      }
      return ("\(base)（原连接已删除，无法核实）", true)
    }
    return (base, false)
  }

  static func endpointSummary(
    displayName: String?, member: String, model slug: String, route: String, models: [SineItem]
  ) -> String {
    let service = serviceName(member)
    let info = describeRoute(member: member, model: slug, route: route, models: models)
    guard let name = displayName.flatMap(readableName), name != service else {
      return info.routeLabel
    }
    return "\(name) · \(info.routeLabel)"
  }

  private var sourceSummary: String {
    let rowName = model.rows.first(where: { $0.id == source.message }).flatMap {
      Self.readableName($0["name"])
    }
    let ownerName = model.people.first(where: { $0.id == source.owner }).flatMap {
      Self.readableName($0["name"])
    }
    return Self.endpointSummary(
      displayName: rowName ?? ownerName,
      member: source.member, model: source.model,
      route: source.member + ":" + source.model, models: model.models)
  }

  private var targetSummary: String {
    let parsed = SineSession.parseRouteID(source.route)
    let member = parsed?.member ?? ""
    let slug = parsed?.model ?? ""
    let currentName = Self.readableName(
      model.person.id == source.assistant ? model.person["name"] : "")
    let listedName = model.people.first(where: { $0.id == source.assistant }).flatMap {
      Self.readableName($0["name"])
    }
    return Self.endpointSummary(
      displayName: currentName ?? listedName,
      member: member, model: slug, route: source.route, models: model.models)
  }

  private func apply(_ confirmed: Bool, draft: CardDraft) {
    _ = model.useCard(source, selected: draft.selected, values: draft.values, confirmed: confirmed)
  }
  var body: some View {
    let issue = cardState.blockReason
    let editable = cardState.isEditable
    let scale = cardState.scale
    let draft = currentDraft
    let valid = card.answer(selected: draft.selected, values: draft.values) != nil
    let caption = source.previous ? "历史卡片 · 再次使用" :
      source.redirect ? "当前接收人或模型不同" : "仅填草稿，发送前核对"
    let needsCheck = source.previous || source.redirect
    let dialogPresented = Binding(
      get: { draft.confirmingSource == source && issue == nil },
      set: { active in model.setCardConfirming(source, active: active) }
    )
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Label(heading(for: draft), systemImage: card.kind == .Tasks ? "checklist" : "rectangle.on.rectangle")
          .foregroundStyle(Ink.green).font(.system(size: 15, weight: .medium))
        Spacer()
        if draft.hasInput || draft.confirmingSource != nil {
          Button(card.kind == .Form ? "清空" : "重置") {
            model.clearCardDraft(identity)
          }.buttonStyle(QuietButton())
        }
      }
      Self.previewHeading(card.title, scale: scale)
      if card.kind == .Form {
        Text("只填普通参数。密码、手机号和验证码请用安全表单。")
          .foregroundStyle(Ink.sub).fixedSize(horizontal: false, vertical: true)
        ForEach(card.fields.indices, id: \.self) { index in
          input(index, card.fields[index], draft: draft, editable: editable)
        }
      } else {
        ForEach(card.items.indices, id: \.self) { index in
          option(index, draft: draft, editable: editable)
        }
      }
      Divider()
      HStack {
        Text(issue ?? (valid ? caption : card.kind == .Form ? "请核对表单，至少填写一项" : "请先选择"))
          .foregroundStyle(Ink.sub).fixedSize(horizontal: false, vertical: true)
        Spacer()
        Button(needsCheck ? "核对后使用" : "放入草稿") {
          if needsCheck { model.setCardConfirming(source, active: true) } else { apply(false, draft: draft) }
        }.buttonStyle(QuietButton(prominent: true, pad: 14))
          .disabled(issue != nil || !valid)
          .confirmationDialog("核对卡片来源", isPresented: dialogPresented, titleVisibility: .visible) {
            Button("仍放入草稿") { apply(true, draft: draft) }
            Button("取消", role: .cancel) { model.setCardConfirming(source, active: false) }
          } message: {
            Text(verbatim: (source.previous ? "这是旧回合的卡片。\n" : "") +
              "来源为 \(sourceSummary)\n" +
              (source.group ? "请在分工面板中指定接收人。" : "当前接收人为 \(targetSummary)"))
          }
      }
    }.font(.system(size: 16 * scale)).padding(16)
      .background(Ink.page, in: RoundedRectangle(cornerRadius: 16))
      .overlay(RoundedRectangle(cornerRadius: 16).stroke(Ink.border))
      .tint(Ink.green)
      .onChange(of: source) { oldValue, _ in
        model.setCardConfirming(oldValue, active: false)
        model.setCardConfirming(source, active: false)
      }
      .onChange(of: cardState.blockReason) { _, reason in
        if reason != nil { model.setCardConfirming(source, active: false) }
      }
  }

  private func option(_ index: Int, draft: CardDraft, editable: Bool) -> some View {
    let checked = draft.selected.contains(index)
    let mark = card.kind == .Tasks ? "square" : "circle"
    return Button {
      var next = draft.selected
      if card.kind == .Choice {
        next = [index]
      } else if checked {
        next.remove(index)
      } else {
        next.insert(index)
      }
      model.setCardSelected(source, selected: next)
    } label: {
      HStack(alignment: .firstTextBaseline, spacing: 10) {
        Image(systemName: checked ? "checkmark." + mark + ".fill" : mark)
          .foregroundStyle(checked ? Ink.green : Ink.sub).accessibilityHidden(true)
        Text(verbatim: card.items[index]).multilineTextAlignment(.leading)
          .fixedSize(horizontal: false, vertical: true)
        Spacer(minLength: 0)
      }.padding(12).background(
        checked ? Ink.selected : Ink.chip, in: RoundedRectangle(cornerRadius: 10)
      )
      .contentShape(Rectangle())
    }.buttonStyle(.plain).disabled(!editable).accessibilityValue(checked ? "已选" : "未选")
  }

  private func input(
    _ index: Int, _ field: ReplyCard.Field, draft: CardDraft, editable: Bool
  ) -> some View {
    let value = Binding(
      get: { draft.values[index] ?? "" },
      set: { model.setCardFieldValue(source, index: index, value: $0) }
    )
    return VStack(alignment: .leading, spacing: 5) {
      Text(verbatim: field.label + (field.required == false ? "（选填）" : ""))
        .fixedSize(horizontal: false, vertical: true)
      if let options = field.options {
        Picker(field.label, selection: value) {
          Text("请选择").tag("")
          ForEach(options, id: \.self) { option in Text(verbatim: option).tag(option) }
        }.labelsHidden().frame(maxWidth: .infinity, alignment: .leading).disabled(!editable)
        if !value.wrappedValue.isEmpty {
          Text(verbatim: value.wrappedValue).foregroundStyle(Ink.sub)
            .fixedSize(horizontal: false, vertical: true)
        } else if field.required != false {
          Text("必填").font(.system(size: 13)).foregroundStyle(Ink.sub)
        }
      } else {
        TextField(field.type == .number ? "输入数字" : "最多 240 字", text: value)
          .sineField().disabled(!editable).accessibilityLabel(field.label)
        if !value.wrappedValue.isEmpty, let message = field.error(for: value.wrappedValue) {
          Text(verbatim: message).foregroundStyle(Ink.warning)
        } else if value.wrappedValue.isEmpty && field.required != false {
          Text("必填").font(.system(size: 13)).foregroundStyle(Ink.sub)
        }
      }
    }
  }
}
