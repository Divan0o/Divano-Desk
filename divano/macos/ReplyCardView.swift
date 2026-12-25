import SineCards
import SwiftUI

/// Cache immutable presentation only. Re-evaluate route and permissions on every action.
@MainActor final class ReplyCache {
  final class Entry {
    let body: String
    let bodyData: Data
    let card: ReplyCard?
    let blocked: Bool
    init(_ text: String) {
      body = text
      bodyData = Data(text.utf8)
      let candidate = ReplyCard(text)
      let sensitive = candidate.map { card in
        !SineRules.isLoaded || (card.labels + [card.intro]).contains(where: SineRules.isPrivateLabel)
      } ?? false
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
    if !online { return "等待重新连接" }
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
    focus += 1
    return true
  }
}

struct ReplyCardView: View {
  let model: SineSession
  @ObservedObject private var cardState: CardSlice
  let source: CardSource
  let card: ReplyCard
  @SineState private var selected = Set<Int>()
  @SineState private var values = [Int: String]()
  @SineState private var confirming = false
  init(model: SineSession, source: CardSource, card: ReplyCard) {
    self.model = model
    _cardState = ObservedObject(wrappedValue: model.cardSlice)
    self.source = source
    self.card = card
  }
  private var heading: String {
    switch card.kind {
    case .Choice: return "选择方案"
    case .Form: return "填写参数"
    case .Tasks: return "任务清单 · 已选 \(selected.count)/\(card.items.count)"
    }
  }

  private func readableName(_ value: String) -> String? {
    let text = value.trimmed
    guard !text.isEmpty, UUID(uuidString: text) == nil else { return nil }
    return text
  }

  private func serviceName(_ member: String) -> String {
    Ink.letters[member] ?? readableName(member) ?? "助手"
  }

  private func readableModel(member: String, model slug: String, route: String) -> String {
    if let item = model.models.first(where: { $0.id == route }),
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

  private var sourceSummary: String {
    let service = serviceName(source.member)
    let rowName = model.rows.first(where: { $0.id == source.message }).flatMap {
      readableName($0["name"])
    }
    let ownerName = model.people.first(where: { $0.id == source.owner }).flatMap {
      readableName($0["name"])
    }
    let name = rowName ?? ownerName ?? service
    let modelLabel = readableModel(
      member: source.member, model: source.model, route: source.member + ":" + source.model)
    let routeLabel = modelLabel == service ? service : "\(service) / \(modelLabel)"
    return name == service ? routeLabel : "\(name) · \(routeLabel)"
  }

  private var targetSummary: String {
    let parsed = SineSession.parseRouteID(source.route)
    let member = parsed?.member ?? ""
    let slug = parsed?.model ?? ""
    let service = serviceName(member)
    let currentName = readableName(model.person.id == source.assistant ? model.person["name"] : "")
    let listedName = model.people.first(where: { $0.id == source.assistant }).flatMap {
      readableName($0["name"])
    }
    let name = currentName ?? listedName ?? service
    let modelLabel = readableModel(member: member, model: slug, route: source.route)
    let routeLabel = modelLabel == service ? service : "\(service) / \(modelLabel)"
    return name == service ? routeLabel : "\(name) · \(routeLabel)"
  }

  private func apply(_ confirmed: Bool) {
    if model.useCard(source, selected: selected, values: values, confirmed: confirmed) {
      selected.removeAll()
      values.removeAll()
    }
  }
  var body: some View {
    let issue = cardState.blockReason
    let scale = cardState.scale
    let valid = card.answer(selected: selected, values: values) != nil
    let caption = source.previous ? "历史卡片 · 再次使用" :
      source.redirect ? "当前接收人或模型不同" : "仅填草稿，发送前核对"
    let needsCheck = source.previous || source.redirect
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Label(heading, systemImage: card.kind == .Tasks ? "checklist" : "rectangle.on.rectangle")
          .foregroundStyle(Ink.green).font(.system(size: 15, weight: .medium))
        Spacer()
        if !selected.isEmpty || !values.isEmpty {
          Button("重置") {
            selected.removeAll()
            values.removeAll()
          }.buttonStyle(QuietButton())
        }
      }
      Text(verbatim: card.title).font(.system(size: 18 * scale, weight: .semibold))
        .fixedSize(horizontal: false, vertical: true)
      if card.kind == .Form {
        Text("只填普通参数。密码、手机号和验证码请用安全表单。")
          .foregroundStyle(Ink.sub).fixedSize(horizontal: false, vertical: true)
        ForEach(card.fields.indices, id: \.self) { index in
          input(index, card.fields[index])
        }
      } else {
        ForEach(card.items.indices, id: \.self) { index in option(index) }
      }
      Divider()
      HStack {
        Text(issue ?? (valid ? caption : card.kind == .Form ? "请核对表单，至少填写一项" : "请先选择"))
          .foregroundStyle(Ink.sub).fixedSize(horizontal: false, vertical: true)
        Spacer()
        Button(needsCheck ? "核对后使用" : "放入草稿") {
          if needsCheck { confirming = true } else { apply(false) }
        }.buttonStyle(QuietButton(prominent: true, pad: 14))
          .disabled(issue != nil || !valid)
          .confirmationDialog("核对卡片来源", isPresented: $confirming, titleVisibility: .visible) {
            Button("仍放入草稿") { apply(true) }
            Button("取消", role: .cancel) {}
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
      .onChange(of: source) { _, _ in confirming = false }
  }

  private func option(_ index: Int) -> some View {
    let checked = selected.contains(index)
    let mark = card.kind == .Tasks ? "square" : "circle"
    return Button {
      if card.kind == .Choice {
        selected = [index]
      } else if checked {
        selected.remove(index)
      } else {
        selected.insert(index)
      }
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
    }.buttonStyle(.plain).accessibilityValue(checked ? "已选" : "未选")
  }

  private func input(_ index: Int, _ field: ReplyCard.Field) -> some View {
    let value = Binding(get: { values[index] ?? "" }, set: { values[index] = $0.isEmpty ? nil : $0 })
    return VStack(alignment: .leading, spacing: 5) {
      Text(verbatim: field.label + (field.required == false ? "（选填）" : ""))
        .fixedSize(horizontal: false, vertical: true)
      if let options = field.options {
        Picker(field.label, selection: value) {
          Text("请选择").tag("")
          ForEach(options, id: \.self) { option in Text(verbatim: option).tag(option) }
        }.labelsHidden().frame(maxWidth: .infinity, alignment: .leading)
        if !value.wrappedValue.isEmpty {
          Text(verbatim: value.wrappedValue).foregroundStyle(Ink.sub)
            .fixedSize(horizontal: false, vertical: true)
        } else if field.required != false {
          Text("必填").font(.system(size: 13)).foregroundStyle(Ink.sub)
        }
      } else {
        TextField(field.type == .number ? "输入数字" : "最多 240 字", text: value)
          .sineField().accessibilityLabel(field.label)
        if !value.wrappedValue.isEmpty, let message = field.error(for: value.wrappedValue) {
          Text(verbatim: message).foregroundStyle(Ink.warning)
        } else if value.wrappedValue.isEmpty && field.required != false {
          Text("必填").font(.system(size: 13)).foregroundStyle(Ink.sub)
        }
      }
    }
  }
}
