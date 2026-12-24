import SineCards
import SwiftUI

/// Scope form edits to one displayed answer, even across reconnects and route changes.
struct CardSource: Hashable {
  let room, message, owner, member, model, body, route: String
  @MainActor init?(_ session: SineSession, _ row: SineItem) {
    guard row.flag("replyCard"), row["role"] == "assistant", row["state"] == "completed",
      !row.flag("partial"), !row.flag("stale"), !row.flag("localOnly"),
      row["error"].isEmpty, row.items("requests").isEmpty, !row.id.isEmpty,
      !session.state.id.isEmpty, !session.state.flag("readonly"), !session.state.flag("archived"),
      row["body"].utf8.count <= 16384
    else { return nil }
    room = session.state.id
    message = row.id
    owner = row["owner"]
    member = row["member"]
    model = row["model"]
    body = row["body"]
    route = session.modelID
  }
}

extension SineSession {
  var acceptsCardDraft: Bool {
    canBrowseSkills && staged == nil && skillMenu == nil && draft.isEmpty && !app.pendingTerminate
  }

  @discardableResult
  func useCard(_ source: CardSource, selected: Set<Int>, values: [Int: String]) -> Bool {
    guard acceptsCardDraft, let row = rows.first(where: { $0.id == source.message }),
      CardSource(self, row) == source, let card = ReplyCard(source.body),
      let answer = card.answer(selected: selected, values: values)
    else {
      note("卡片或草稿已变化，请核对当前对话。", temporary: true)
      return false
    }
    refreshDraft(answer)
    focus += 1
    return true
  }
}

struct ReplyCardView: View {
  @ObservedObject var model: SineSession
  let source: CardSource
  let card: ReplyCard
  @SineState private var selected = Set<Int>()
  @SineState private var values = [Int: String]()
  private var heading: String {
    switch card.kind {
    case .Choice: return "选择方案"
    case .Form: return "填写参数"
    case .Tasks: return "任务清单 · 已选 \(selected.count)/\(card.items.count)"
    }
  }

  var body: some View {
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
      Text(verbatim: card.title).font(.system(size: 18 * model.scale, weight: .semibold))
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
        Text(model.draft.isEmpty ? "核对后手动发送" : "请先处理输入框里的草稿")
          .foregroundStyle(Ink.sub).fixedSize(horizontal: false, vertical: true)
        Spacer()
        Button("放入草稿") {
          if model.useCard(source, selected: selected, values: values) {
            selected.removeAll()
            values.removeAll()
          }
        }.buttonStyle(QuietButton(prominent: true, pad: 14))
          .disabled(
            !model.acceptsCardDraft || card.answer(selected: selected, values: values) == nil)
      }
    }.font(.system(size: 16 * model.scale)).padding(16)
      .background(Ink.page, in: RoundedRectangle(cornerRadius: 16))
      .overlay(RoundedRectangle(cornerRadius: 16).stroke(Ink.border))
      .tint(Ink.green)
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
    let value = Binding(get: { values[index] ?? "" }, set: { values[index] = $0 })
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
        }
      } else {
        TextField(field.type == .number ? "输入数字" : "最多 240 字", text: value)
          .sineField().accessibilityLabel(field.label)
        let entry = value.wrappedValue.trimmed
        if entry.count > 240 {
          Text("请缩短到 240 字以内").foregroundStyle(Ink.warning)
        } else if field.type == .number && !entry.isEmpty && Double(entry)?.isFinite != true {
          Text("请输入有效数字").foregroundStyle(Ink.warning)
        }
      }
    }
  }
}
