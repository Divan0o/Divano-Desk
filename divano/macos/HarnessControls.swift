import SwiftUI

struct EvoControl {
  let fields: DeskObject
  let message: String
  let enabled: Bool
  init(_ bot: SineItem, enabled: Bool) {
    self.enabled = enabled
    fields = bot.ownerFields.merging(["enabled": enabled]) { _, value in value }
    message =
      enabled
      ? "只在你点击“开始对照”时运行，预计消耗普通任务 3–4 倍额度。改进需在 Needs You 中单独审批后才会生效。"
      : "停用将取消进行中的试验并撤回待审批提案，已保存的经验仍会保留。"
  }
}

@MainActor
struct EvoRack: View {
  let model: SineSession
  @ObservedObject var bots: BotSlice
  let bot: SineItem
  let open: () -> Void
  @SineState private var pending: EvoControl?
  var body: some View {
    let on = bot.count("evo_enabled") == 1
    let inactive = bot["status"] == "paused" || bot["status"] == "archived"
    let canToggle = model.online && !bots.busy && (on || !inactive)
    let binding = Binding<Bool>(
      get: { on },
      set: { next in
        guard model.online, !bots.busy, next != on, !next || !inactive else { return }
        pending = EvoControl(bot, enabled: next)
      })
    HStack(spacing: 8) {
      Image(systemName: "waveform.path.ecg").foregroundStyle(on ? StudioInk.accent : StudioInk.sub)
      Text("EVO · HARNESS²").foregroundStyle(on ? Color.primary : StudioInk.sub).fixedSize()
      Toggle("EVO 试验开关", isOn: binding).labelsHidden().toggleStyle(.switch).controlSize(.mini)
        .tint(StudioInk.accent).disabled(!canToggle)
        .accessibilityLabel("EVO 对照试验").accessibilityValue(on ? "已启用" : "已停用")
        .help(
          !model.online
            ? "离线不可切换"
            : bots.busy ? "处理中" : (!on && inactive ? "已暂停或归档不可启用" : (on ? "点击停用" : "点击启用")))
      ViewThatFits(in: .horizontal) {
        Text("手动启动 · 预计 3–4 倍额度 · 写入需审批").fixedSize()
        Text("3–4 倍额度 · 写入需审批").fixedSize()
        Text("3–4×").fixedSize()
      }.foregroundStyle(StudioInk.sub)
      Spacer(minLength: 6)
      Button(action: open) {
        HStack(spacing: 4) {
          Text("行为对照与报告")
          Image(systemName: "chevron.right")
        }
        .foregroundStyle(StudioInk.accent).padding(.horizontal, 8).padding(.vertical, 4)
        .background(StudioInk.desk, in: RoundedRectangle(cornerRadius: 5))
        .overlay(RoundedRectangle(cornerRadius: 5).stroke(StudioInk.line, lineWidth: 1))
      }.buttonStyle(.plain).fixedSize().accessibilityLabel("行为对照与报告")
    }
    .font(StudioInk.label).padding(.horizontal, 10).frame(maxWidth: .infinity).frame(height: 38)
    .background(StudioInk.panel, in: RoundedRectangle(cornerRadius: 7))
    .overlay(RoundedRectangle(cornerRadius: 7).stroke(StudioInk.line, lineWidth: 1))
    .confirmationDialog(
      pending?.enabled == true ? "启用 EVO 对照试验" : "停用 EVO 对照试验",
      isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
      titleVisibility: .visible, presenting: pending
    ) { control in
      Button(control.enabled ? "确认启用" : "确认停用", role: control.enabled ? nil : .destructive) {
        bots.send(model, "bots.setEvoEnabled", control.fields)
        pending = nil
      }
      Button("取消", role: .cancel) { pending = nil }
    } message: {
      Text($0.message)
    }
  }
}

@MainActor
struct TrialClips: View {
  let model: SineSession
  let bots: BotSlice
  let bot: SineItem
  let root: SineItem
  let children: [SineItem]
  var body: some View {
    let approval = bots.needsAttention(root.id) && root["status"] == "needs_approval"
    let rootText = approval ? "待审批" : statusText(root["status"])
    let rootColor = approval ? StudioInk.alert : statusColor(root["status"])
    VStack(alignment: .leading, spacing: 4) {
      Button {
        bots.openClip(model, root.id)
      } label: {
        HStack(spacing: 5) {
          Image(systemName: "arrow.triangle.branch").foregroundStyle(bot.trackColor)
          Text("行为对照").foregroundStyle(Color.primary).fixedSize()
          Spacer(minLength: 4)
          Circle().fill(rootColor).frame(width: 6, height: 6)
          Text(rootText).foregroundStyle(rootColor).fixedSize()
        }.contentShape(Rectangle())
      }.buttonStyle(.plain).accessibilityLabel("行为对照，\(rootText)").help("打开行为对照 · \(rootText)")
      HStack(spacing: 0) {
        ForEach(Array(children.prefix(3).enumerated()), id: \.element.id) { index, child in
          if index > 0 { Rectangle().fill(StudioInk.line).frame(width: 6, height: 1) }
          clip(child)
        }
      }
    }
    .font(StudioInk.label).padding(.horizontal, 8).padding(.vertical, 5).frame(
      width: 276, height: 56
    )
    .background(StudioInk.panel, in: RoundedRectangle(cornerRadius: 7))
    .overlay(
      RoundedRectangle(cornerRadius: 7).stroke(
        approval ? StudioInk.alert : bot.trackColor.opacity(0.65), lineWidth: 1))
  }
  private func clip(_ item: SineItem) -> some View {
    let role = Self.label(item["variant"])
    let text = statusText(item["status"])
    let color = statusColor(item["status"])
    return Button {
      bots.openClip(model, item.id)
    } label: {
      HStack(spacing: 4) {
        Circle().fill(color).frame(width: 5, height: 5)
        Text(role).foregroundStyle(Color.primary).fixedSize()
      }
      .frame(maxWidth: .infinity, minHeight: 21)
      .background(StudioInk.desk, in: RoundedRectangle(cornerRadius: 4))
      .overlay(RoundedRectangle(cornerRadius: 4).stroke(StudioInk.line, lineWidth: 1))
    }.buttonStyle(.plain).accessibilityLabel("\(role) 对照片段").accessibilityValue(text).help(
      "\(role) · \(text)")
  }
  static func label(_ role: String) -> String {
    ["reference": "Ref", "general": "通用", "domain": "领域"][role] ?? role
  }
  private func statusText(_ raw: String) -> String {
    [
      "running": "运行中", "queued": "排队中", "completed": "已完成", "failed": "已失败", "blocked": "已阻塞",
      "needs_verification": "待核对", "needs_approval": "等待同步", "cancelled": "已取消", "expired": "已过期",
    ][raw] ?? "待处理"
  }
  private func statusColor(_ raw: String) -> Color {
    raw == "failed"
      ? StudioInk.alert
      : (raw == "needs_verification" || raw == "blocked")
        ? StudioInk.amber
        : (raw == "running" || raw == "completed") ? StudioInk.accent : StudioInk.sub
  }
}
