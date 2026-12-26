import SwiftUI

private func shortUsage(_ info: SineItem) -> String {
  if info["kind"] == "api" { return "\(info.count("included")) 轮" }
  if info.raw["percent"] is NSNumber { return "\(info.count("percent"))%" }
  if info.raw["used"] is NSNumber { return "\(info.count("used").formatted()) token" }
  return info["kind"] == "unknown" ? "未知" : ""
}

func historyLabel(_ usage: SineItem, limit: Int = 12) -> String {
  let kept = min(limit, usage.count("included"))
  let lost = usage.count("included") + usage.count("omitted") - kept
  return "带入 \(kept) 轮" + (lost == 0 ? "" : " · 省略 \(lost) 轮")
}

struct ContextButton: View {
  @ObservedObject var model: SineSession
  var body: some View {
    let badge = model.contextBadge()
    let usage = badge.child("usage")
    let pinned = badge.count("count") > 0
    let measured = usage.raw["percent"] is NSNumber
    let limit = model.context.direct.count("limit")
    let history = historyLabel(usage, limit: limit > 0 ? limit : model.skillPreferences.history)
    let previous = usage["kind"] == "api" ? history : shortUsage(usage).or("暂无用量回报")
    let value =
      ["empty", "fresh"].contains(model.context.direct["mode"]) ? "本轮准备新开 · 跳过旧历史" : previous
    let label = "上下文 · " + value + (pinned ? " · 已固定 \(badge.count("count")) 条" : "")
    let tint = model.skillPreferences.warns(usage) ? Ink.green : Ink.shortMeter
    Button {
      model.openContext()
    } label: {
      ZStack {
        if measured {
          Circle().stroke(Ink.border, lineWidth: 3)
          Circle().trim(from: 0, to: min(1, max(0, usage.number("percent") / 100)))
            .stroke(tint, style: StrokeStyle(lineWidth: 3, lineCap: .round)).rotationEffect(
              .degrees(-90))
        } else {
          Circle().strokeBorder(
            Ink.sub.opacity(0.5), style: StrokeStyle(lineWidth: 1.5, dash: [3, 3]))
        }
        if pinned {
          Image(systemName: "pin.fill").font(.system(size: 11)).foregroundStyle(tint)
        } else if !measured {
          Image(systemName: usage["kind"] == "api" ? "text.alignleft" : "minus")
            .font(.system(size: 10, weight: .medium)).foregroundStyle(Ink.sub)
        }
      }.frame(width: 24, height: 24).frame(width: 32, height: 32).contentShape(Circle())
    }.buttonStyle(.plain).help(label + "  /context").accessibilityLabel(label)
      .disabled(!model.nonce.isEmpty || !model.online || model.model.empty)
  }
}

struct ContextPanel: View {
  @ObservedObject var model: SineSession
  var body: some View {
    if model.context.report.empty {
      VStack(spacing: 12) {
        if model.context.loading {
          ProgressView().controlSize(.small)
        } else {
          Button("重新读取") { model.readContext() }.buttonStyle(QuietButton(hot: true))
        }
      }.frame(maxWidth: .infinity, maxHeight: .infinity)
    } else {
      ContextEditor(model: model).id(model.context.report["token"])
    }
  }
}

private struct Boundary: Identifiable {
  let id = UUID()
  var text: String
}

private struct Fragment: Identifiable {
  var source: SineItem
  var text: String
  var id: String { source.id }
  init(_ item: SineItem) {
    source = item
    text = item["text"]
  }
  var wire: DeskObject {
    ["id": id, "version": source["version"], "anchor": source["anchor"], "text": text]
  }
}

private struct ContextEditor: View {
  @ObservedObject var model: SineSession
  @SineState private var mode = "continue"
  @SineState private var limit = 0
  @SineState private var pins: [Boundary] = []
  @SineState private var selection: [Fragment] = []
  @SineState private var browsing = false
  @SineState private var initialized = false
  @SineState private var rebind = false
  @FocusState private var editingPin: UUID?
  var action: BuiltInSkill? { model.context.skill }
  var compact: Bool { action == .compact }
  var options: [SineItem] {
    let all = report.items("items")
    return compact ? all.filter { !$0["short"].isEmpty } : all
  }
  var report: SineItem { model.context.report }
  var usage: SineItem { report.child("usage") }
  var muted: Bool { model.context.loading || model.context.saving }
  var canApply: Bool {
    !muted && (mode != "fresh" || !selection.isEmpty)
      && ((action != .handoff && !compact) || (mode != "empty" && !selection.isEmpty))
      && (mode != "continue" || !report.flag("accountChanged"))
      && (!report.flag("rebind") || rebind || pins.isEmpty)
      && !pins.contains { $0.text.trimmed.isEmpty || $0.text.utf16.count > 2000 }
      && (mode == "empty" || !selection.contains { $0.text.trimmed.isEmpty })
  }
  var body: some View {
    VStack(spacing: 0) {
      if browsing { library } else { overview }
      Divider()
      HStack(spacing: 12) {
        if browsing {
          Text("已选 \(selection.count) 段").foregroundStyle(Ink.sub)
          Spacer()
          Button("取消") { model.endContext() }.buttonStyle(QuietButton())
          Button("返回核对") { browsing = false }
            .buttonStyle(QuietButton(prominent: true, pad: 18))
        } else {
          Text(model.state.id.isEmpty ? "首轮发送后保存固定内容" : "只更新本地，不发送")
            .font(.system(size: 14)).foregroundStyle(Ink.sub)
          Spacer()
          Button("取消") { model.endContext() }.buttonStyle(QuietButton()).disabled(
            model.context.saving)
          Button("放入草稿") { apply() }.buttonStyle(QuietButton(prominent: true, pad: 18))
            .disabled(!canApply)
        }
      }.padding(.horizontal, 22).padding(.vertical, 14)
    }.onAppear(perform: restore)
  }
  private func restore() {
    guard !initialized else { return }
    initialized = true
    let pending = model.context.selection
    let valid = !pending.empty && pending["token"] == report["token"]
    let saved = valid && model.state.id.isEmpty ? pending : report
    pins = saved.items("pins").map { Boundary(text: $0["text"]) }
    if valid {
      mode = pending["mode"].or("continue")
      limit = pending.count("limit")
      selection = pending.items("items").map { item in
        var part = Fragment(item)
        if let original = report.items("items").first(where: {
          $0.id == item.id && $0["version"] == item["version"]
        }) {
          part.source = original
        }
        return part
      }
    }
    switch action {
    case .fresh: mode = "empty"
    case .pin:
      if pins.count < 8 {
        let new = Boundary(text: "")
        pins.append(new)
        editingPin = new.id
      } else {
        model.note("已固定八条，请先移除一条。")
      }
    case .handoff, .compact:
      if mode == "empty" { mode = "fresh" }
      browsing = selection.isEmpty && !report.flag("blocked") && !model.state.id.isEmpty
      if compact {
        for i in selection.indices {
          let source = selection[i].source
          if !source["short"].isEmpty && selection[i].text == source["text"] {
            selection[i].text = source["short"]
          }
        }
      }
    default: break
    }
    if !model.context.seed.isEmpty {
      if pins.count < 8 {
        pins.append(Boundary(text: model.context.seed))
      } else {
        model.note("已固定八条，请先移除一条。")
      }
    }
    let anchor = model.context.anchor
    if !anchor.isEmpty {
      if let reply = report.items("items").first(where: {
        $0["anchor"] == anchor && $0["kind"] == "reply"
      }) {
        if !selection.contains(where: { $0.id == reply.id }) { selection.append(Fragment(reply)) }
        if mode == "empty" { mode = "fresh" }
      } else {
        model.note("这条回复无法交接。请检查隐私标记和原回执。")
      }
    }
  }
  private func apply() {
    var fields: DeskObject = [
      "token": report["token"], "mode": mode, "rebind": rebind,
      "pins": pins.map { ["text": $0.text] },
      "items": mode == "empty" ? [] : selection.map(\.wire),
    ]
    if mode == "continue" && limit > 0 { fields["limit"] = limit }
    model.applyContext(fields)
  }

  private var overview: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 19) {
        ContextStatus(report: report, warning: model.skillPreferences.warns(usage))
        if action == .pin { boundaries }
        VStack(alignment: .leading, spacing: 8) {
          Picker("接续方式", selection: $mode) {
            Text(usage["kind"] == "new" ? "直接对话" : "继续原会话").tag("continue")
            Text("带交接新开").tag("fresh").disabled(report.flag("blocked") || model.state.id.isEmpty)
            Text("不带历史新开").tag("empty")
          }.labelsHidden().pickerStyle(.segmented)
          Text(explanation).font(.system(size: 14)).foregroundStyle(
            report.flag("accountChanged") && mode == "continue" ? Ink.warning : Ink.sub
          )
          .fixedSize(horizontal: false, vertical: true)
        }
        if mode == "continue" && usage["kind"] == "api" { history }
        if action != .pin { boundaries }
        if mode != "empty" { handoff }
        if mode == "continue" && (!report.strings("notes").isEmpty || report.flag("noteChange")) {
          DisclosureGroup("助手记忆 · \(report.strings("notes").count) 条") {
            if report.flag("noteChange") {
              Text("接收账号或模型已变更。发送时可以重新选择记忆。").foregroundStyle(Ink.sub)
            }
            ForEach(Array(report.strings("notes").enumerated()), id: \.offset) { _, text in
              Text(verbatim: text).textSelection(.enabled).frame(
                maxWidth: .infinity, alignment: .leading)
            }
          }.font(.system(size: 15))
        }
        if report.flag("blocked") {
          Label("隐私、附件或敏感内容受保护，已关闭本对话的交接。", systemImage: "lock")
            .font(.system(size: 14)).foregroundStyle(Ink.sub)
        }
      }.padding(22).frame(maxWidth: .infinity, alignment: .leading)
    }.frame(maxHeight: .infinity)
  }

  var explanation: String {
    switch mode {
    case "empty": return "新开服务会话，只带当前输入、助手职责和固定边界。原对话保留。"
    case "fresh": return "新开服务会话，附上固定边界和下方选段。跳过旧历史与可选记忆。"
    default:
      if report.flag("accountChanged") { return "接收账号已变化，请核对后新开服务会话。" }
      if usage["kind"] == "new" { return "这位助手首次使用此模型，未带入其他助手的对话。" }
      if usage["kind"] == "api" { return "只回带同一连接的完整问答。其他助手的内容需另选。" }
      return "只接续这位助手的会话。取消附加内容无法撤回服务已收到的信息。"
    }
  }
  private var history: some View {
    let total = usage.count("included") + usage.count("omitted")
    let normal = model.skillPreferences.history
    let kept = min(limit > 0 ? limit : normal, usage.count("included"))
    return HStack {
      Text("带入 \(kept) 轮 · 省略 \(total-kept) 轮").foregroundStyle(kept == 0 ? Ink.warning : Ink.text)
      Spacer()
      Picker("本轮历史", selection: $limit) {
        Text("默认 · 最多 \(normal) 轮").tag(0)
        ForEach(1..<13) { n in Text("最多 \(n) 轮").tag(n) }
      }.labelsHidden().fixedSize()
    }.font(.system(size: 15))
  }
  private var boundaries: some View {
    VStack(alignment: .leading, spacing: 9) {
      HStack {
        Label("固定边界", systemImage: "pin").fontWeight(.semibold)
        Text("仅此对话和接收人").font(.system(size: 14)).foregroundStyle(Ink.sub)
        Spacer()
        Button("＋ 添加") { pins.append(Boundary(text: "")) }.buttonStyle(QuietButton(hot: true))
          .disabled(pins.count >= 8)
      }
      ForEach($pins) { $pin in
        HStack(alignment: .top, spacing: 5) {
          TextField("例如，只做评审，不改文件", text: $pin.text, axis: .vertical)
            .lineLimit(1...8).sineField().focused($editingPin, equals: pin.id)
          SineGlyph("minus.circle", "取消固定") { pins.removeAll { $0.id == pin.id } }
        }
        if pin.text.utf16.count > 2000 {
          Text("这条超过 2,000 个 UTF-16 单元。").foregroundStyle(Ink.warning)
        }
      }
      if report.flag("rebind") && !pins.isEmpty {
        Toggle("连接已变化。我确认将上述内容固定给当前接收人。", isOn: $rebind)
      }
    }
  }
  private var handoff: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Label("交接材料", systemImage: "arrow.right.doc").fontWeight(.semibold)
        Text("仅本轮").font(.system(size: 14)).foregroundStyle(Ink.sub)
        Spacer()
        Button("选择材料…") { browsing = true }.buttonStyle(QuietButton(hot: true))
          .disabled(report.flag("blocked") || model.state.id.isEmpty)
      }
      if selection.isEmpty && !report.flag("blocked") {
        Text(mode == "fresh" ? "请至少选择一段材料。" : "本轮未附加交接材料。")
          .font(.system(size: 14)).foregroundStyle(mode == "fresh" ? Ink.warning : Ink.sub)
      }
      ForEach($selection) { $part in
        VStack(alignment: .leading, spacing: 6) {
          HStack {
            Text(verbatim: part.source["label"]).font(.system(size: 14, weight: .medium))
              .foregroundStyle(Ink.green)
            Spacer()
            if !part.source["short"].isEmpty && part.text == part.source["text"] {
              Button("本机精简") { part.text = part.source["short"] }.buttonStyle(
                QuietButton(hot: true))
            } else if part.text != part.source["text"] && !part.source["text"].isEmpty {
              Button("恢复原文") { part.text = part.source["text"] }.buttonStyle(QuietButton(hot: true))
            }
            SineGlyph("xmark", "移除材料") { selection.removeAll { $0.id == part.id } }
          }
          if !part.source["short"].isEmpty && part.text == part.source["short"] {
            Text("已精简，省略处用 … 标记。").font(.system(size: 14)).foregroundStyle(Ink.sub)
          }
          TextField("可编辑本次引文", text: $part.text, axis: .vertical).lineLimit(2...8).sineField()
        }
      }
    }
  }
  private var library: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Text((compact ? "勾选长文，在本机精简后核对 · " : "只把勾选的材料带给 ") + report["name"]).fontWeight(.medium)
        Spacer()
        if muted { ProgressView().controlSize(.small) }
      }.padding(.horizontal, 22).padding(.top, 15)
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 12) {
          ForEach(options) { item in
            let selected = selection.contains { $0.id == item.id }
            VStack(alignment: .leading, spacing: 7) {
              HStack {
                Toggle(
                  isOn: Binding(
                    get: { selected },
                    set: { checked in
                      if checked {
                        var fragment = Fragment(item)
                        if compact { fragment.text = item["short"] }
                        selection.append(fragment)
                      } else {
                        selection.removeAll { $0.id == item.id }
                      }
                    })
                ) { Text(verbatim: item["label"]).fontWeight(.medium) }
                .disabled(!selected && selection.count >= 16)
                Spacer()
                if !model.context.group {
                  Button("定位原消息") { model.locateSource(item["anchor"]) }.buttonStyle(
                    QuietButton(hot: true)
                  )
                  .help("离开本次编辑，回到原对话")
                }
              }
              ExpandableQuote(item: item)
            }.card(selected ? Ink.selected : Ink.chip)
          }
          if options.isEmpty {
            Text(compact ? "这几轮没有可精简的长文。原文保持不变。" : "这几轮暂无可交接的内容。").foregroundStyle(Ink.sub)
          }
          HStack {
            if report.count("earlier") > 0 {
              Button("更早的材料") { model.readContext(offset: report.count("nextOffset")) }.buttonStyle(
                QuietButton(hot: true))
            }
            Spacer()
            if report.count("offset") > 0 {
              Button("较新材料") { model.readContext(offset: report.count("previousOffset")) }
                .buttonStyle(QuietButton(hot: true))
            }
          }
        }.padding(.horizontal, 22).padding(.bottom, 16)
      }.id(report.count("offset")).disabled(muted)
    }
  }
}

private struct ExpandableQuote: View {
  let item: SineItem
  @SineState private var expanded = false
  var body: some View {
    let raw = item["text"]
    VStack(alignment: .leading, spacing: 6) {
      Text(verbatim: expanded ? raw : String(raw.prefix(210)))
        .font(.system(size: 15)).textSelection(.enabled).lineLimit(expanded ? nil : 5)
        .lineSpacing(3).fixedSize(horizontal: false, vertical: true)
      HStack {
        Text(item.date("time").formatted(.dateTime.month().day().hour().minute()))
          .font(.system(size: 13)).foregroundStyle(Ink.sub)
        if raw.utf16.count > 110 || raw.prefix(211).contains("\n") {
          Button(expanded ? "收起" : "展开核对") { expanded.toggle() }.buttonStyle(QuietButton(hot: true))
        }
      }
    }.padding(.leading, 21)
  }
}

private struct ContextStatus: View {
  let report: SineItem
  let warning: Bool
  var usage: SineItem { report.child("usage") }
  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 7) {
        Image(systemName: "person.crop.circle").foregroundStyle(Ink.green)
        Text(report["name"]).fontWeight(.semibold)
        Text("· " + report["service"] + " · " + report["model"]).foregroundStyle(Ink.sub).lineLimit(
          1)
        Spacer()
        if usage["kind"] == "service" {
          Text(shortUsage(usage)).font(.system(size: 18, weight: warning ? .bold : .semibold))
            .monospacedDigit()
            .foregroundStyle(Ink.green)
        }
      }
      if usage.raw["percent"] is NSNumber {
        ProgressView(value: min(1, usage.number("percent") / 100)).tint(
          warning ? Ink.green : Ink.shortMeter)
      }
      HStack {
        Text(status)
        Spacer()
        Text(report["project"] + (report["branch"].isEmpty ? "" : " · " + report["branch"]))
          .lineLimit(1).truncationMode(.middle).help(report["workspace"])
      }.font(.system(size: 14)).foregroundStyle(Ink.sub)
      if !report["endpoint"].isEmpty {
        Text(verbatim: report["endpoint"]).font(.system(size: 14)).foregroundStyle(Ink.sub)
          .textSelection(.enabled)
      }
    }.card()
  }
  var status: String {
    let time =
      usage.number("time") > 0
      ? " · " + usage.date("time").formatted(.dateTime.month().day().hour().minute()) : ""
    let last =
      usage.number("last") > 0
      ? " · " + usage.date("last").formatted(.dateTime.month().day().hour().minute()) : ""
    switch usage["kind"] {
    case "service":
      let amount =
        usage.count("max") > 0
        ? " \(usage.count("used").formatted()) / \(usage.count("max").formatted()) token"
        : " · 上限未知"
      return "上次回报" + amount + time
    case "api": return "历史问答 · 本机统计" + last
    case "unknown": return "用量未知 · 请核对连接" + last
    default: return "新会话 · 尚无回报"
    }
  }
}
