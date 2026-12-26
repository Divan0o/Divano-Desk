import SwiftUI

struct SynthRack: View {
  let model: SineSession
  @ObservedObject var bots: BotSlice
  let bot: SineItem
  let bank: Bool?
  @SineState private var change: RackChange?
  private var synth: SineItem { bot.synth }
  private var rules: [SineItem] { bots.routines.filter { $0["botId"] == bot.id } }
  private var links: [SineItem] { bots.handoffs.filter { $0["fromBot"] == bot.id } }
  var body: some View {
    VStack(spacing: 0) {
      EvoRack(model: model, bots: bots, bot: bot) {
        bots.clearTrials()
        bots.comparing = true
        bots.send(model, "harness.listTrials", ["botId": bot.id])
      }.padding(.horizontal, 8).padding(.top, 7)
      GeometryReader { bounds in
        let width = max(1, bounds.size.width - 40)
        let half = max(1, (bounds.size.width - 24) * 0.5)
        HStack(spacing: 8) {
          if bank != true {
            module("OSC · BOT", "waveform", bank == nil ? width * 0.29 : half) { oscillator }
            module("LFO · ROUTINE", "metronome", bank == nil ? width * 0.235 : half) { routines }
          }
          if bank != false {
            module("FILTER · GATE", "shield.lefthalf.filled", bank == nil ? width * 0.255 : half) {
              filter
            }
            module("SEND MATRIX", "arrow.triangle.branch", bank == nil ? width * 0.22 : half) {
              matrix
            }
          }
        }.frame(height: max(1, bounds.size.height - 16)).padding(8)
      }
    }
    .sheet(isPresented: $bots.comparing, onDismiss: { bots.clearTrials() }) {
      HarnessSheet(model: model, bots: bots, botId: bot.id)
    }
    .confirmationDialog(
      "确认更改 · " + bot["name"],
      isPresented: Binding(
        get: { change != nil }, set: { if !$0 { change = nil } }), titleVisibility: .visible,
      presenting: change
    ) { pending in
      Button("确认并应用") { bots.send(model, "bots.update", pending.fields) }
      Button("取消", role: .cancel) {}
    } message: { pending in
      Text(verbatim: pending.summary)
    }
  }
  private func module<Content: View>(
    _ title: String, _ icon: String, _ width: CGFloat,
    @ViewBuilder _ content: () -> Content
  ) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      Label(title, systemImage: icon).font(StudioInk.label).foregroundStyle(bot.trackColor)
        .padding(.horizontal, 12).frame(height: 32)
      Divider()
      ScrollView {
        VStack(alignment: .leading, spacing: 9) { content() }
          .frame(maxWidth: .infinity, alignment: .leading).padding(11)
      }
    }.frame(width: width).background(StudioInk.panel, in: RoundedRectangle(cornerRadius: 9))
      .overlay(RoundedRectangle(cornerRadius: 9).stroke(StudioInk.line))
  }
  private var oscillator: some View {
    Group {
      HStack(spacing: 5) {
        ForEach(["sine", "square", "sawtooth", "noise"], id: \.self) { wave in
          Button {
            bots.paint(model, bot, "waveform", wave)
          } label: {
            VStack(spacing: 3) {
              ScopeView(waveform: wave, tint: bot.trackColor, animate: false).frame(height: 19)
              Text(wave.capitalized).font(.system(size: 10)).lineLimit(1).minimumScaleFactor(0.8)
            }.padding(4).frame(maxWidth: .infinity)
              .background(
                synth["waveform"] == wave ? bot.trackColor.opacity(0.21) : StudioInk.desk,
                in: RoundedRectangle(cornerRadius: 5))
          }.buttonStyle(.plain).help("仅改变示波器外观")
        }
      }
      HStack {
        Text("WT POS").font(StudioInk.label)
        Picker(
          "推理档位",
          selection: Binding(
            get: { bot["thinking_level"] },
            set: { value in
              change = RackChange(bot, thinking: value)
            })
        ) {
          Text("低").tag("low")
          Text("中").tag("medium")
          Text("高").tag("high")
          Text("极高").tag("xhigh")
        }.labelsHidden()
      }.help("调整思考深度，可能改变推理时间和用量")
      Stepper(
        value: Binding(get: { bot.count("fanout") }, set: { change = RackChange(bot, fanout: $0) }),
        in: 1...8
      ) {
        Text("UNISON  ·  " + String(bot.count("fanout")) + " 路").font(StudioInk.label)
      }.help("同一根任务的 Worker 总预算，包含二级委派")
      HStack(spacing: 8) {
        ForEach(StudioInk.swatches.indices, id: \.self) { index in
          let swatch = StudioInk.swatches[index]
          let color = swatch.id
          Button {
            bots.paint(model, bot, "color", color)
          } label: {
            Circle().fill(swatch.tone).frame(width: 13, height: 13)
              .padding(2).overlay(
                Circle().stroke(
                  color == synth["color"].uppercased() ? StudioInk.accent : Color.clear))
          }.buttonStyle(.plain).accessibilityLabel("轨道灰阶 " + String(index + 1))
        }
      }
      Stepper(
        value: Binding(
          get: { synth.count("track_order") }, set: { bots.paint(model, bot, "track_order", $0) }),
        in: 0...9999
      ) {
        Text("排序  ·  " + String(synth.count("track_order"))).font(.caption)
      }.help("数值小的轨道在前，同序按创建时间排列")
    }
  }

  @ViewBuilder private var routines: some View {
    if rules.isEmpty { Text("尚未绑定例程").foregroundStyle(StudioInk.sub) }
    ForEach(rules) { rule in
      HStack {
        Text(verbatim: rule["name"]).lineLimit(1)
        Spacer(minLength: 0)
        RoutineSwitch(model:model, bots:bots, bot:bot, rule:rule).controlSize(.small)
      }
      if !rule.routineNotice.isEmpty { Text(verbatim: rule.routineNotice).font(.caption).foregroundStyle(StudioInk.amber) }
      let cron = rule["trigger_type"] == "cron"
      Text(
        verbatim: cron
          ? "Cron · " + rule["expression"] + " · " + rule["timezone"] : "FSEvents · 隔离收件目录"
      )
      .font(.caption).foregroundStyle(StudioInk.sub)
      let timestamps = bots.jobs.filter { $0["routineId"] == rule.id }.map {
        $0.number("createdAt")
      }
      TriggerTrace(times: timestamps).stroke(bot.trackColor, lineWidth: 1.4)
        .frame(height: 27).padding(4).background(StudioInk.desk)
      Text("近期触发 " + String(timestamps.count) + " 次").font(.caption).foregroundStyle(StudioInk.sub)
      if !rule.flag("enabled") {
        Text("已暂停").font(.caption)
      } else if bot.count("armed") == 0 || bot["status"] != "active" {
        Text("轨道未启用自动触发").font(.caption).foregroundStyle(StudioInk.amber)
      } else if cron && rule.number("next") > 0 {
        Text("下次 " + rule.date("next").formatted(date: .numeric, time: .shortened)).font(.caption)
      } else {
        Text("正在监听").font(.caption)
      }
      Divider()
    }
    Button("管理例程") {
      bots.selectedBot = bot.id
      bots.editor = nil
      model.show("bots")
    }.disabled(bot["status"] != "active")
  }
  private var filter: some View {
    VStack(alignment: .leading, spacing: 7) {
      ForEach(BotGate.allCases, id: \.self) { gate in
        let selected = bot.trackGate == gate
        Button {
          if !selected { change = RackChange(bot, gate: gate) }
        } label: {
          Label(gate.title, systemImage: selected ? "checkmark.circle.fill" : "circle")
            .foregroundStyle(selected ? bot.trackColor : StudioInk.sub)
            .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
        }.buttonStyle(.plain).help(gate.detail)
      }
      Text(bot.trackGate.detail).font(.caption).foregroundStyle(StudioInk.sub).fixedSize(
        horizontal: false, vertical: true)
      Divider()
      LockedDelivery()
    }
  }
  @ViewBuilder private var matrix: some View {
    if links.isEmpty { Text("暂无下游委派").foregroundStyle(StudioInk.sub) }
    ForEach(links) { edge in
      let target = bots.bots.first { $0.id == edge["toBot"] }
      Button {
        bots.openClip(model, edge["toJob"])
      } label: {
        HStack {
          Rectangle().fill(target?.trackColor ?? StudioInk.sub).frame(width: 3, height: 28)
          VStack(alignment: .leading, spacing: 3) {
            Text(verbatim: target?["name"] ?? "下游任务").lineLimit(1)
            let status = [
              "accepted": "已接收", "completed": "已完成", "dispatched": "已派发", "failed": "失败",
              "cancelled": "已取消",
            ]
            Text(
              verbatim: (status[edge["status"]] ?? "待核对") + " · "
                + edge.date("updatedAt").formatted(date: .omitted, time: .shortened)
            )
            .font(.caption).foregroundStyle(StudioInk.sub)
          }
          Spacer()
        }
      }.buttonStyle(.plain).disabled(!bots.jobs.contains(where: { $0.id == edge["toJob"] }))
    }
    Button("管理委派") { model.show("botJobs") }
  }
}

// The dialog retains the reviewed generation and exact change, even if a delta arrives.
struct RackChange {
  let fields: DeskObject
  let summary: String
  init(_ bot: SineItem, gate: BotGate? = nil, thinking: String? = nil, fanout: Int? = nil) {
    let old = bot.trackGate
    fields = bot.trackSettings(
      gate: gate ?? old, thinking: thinking ?? bot["thinking_level"],
      fanout: fanout ?? bot.count("fanout"))
    if let gate {
      summary = gate.comparison(from: old) + "\n" + BotGate.revokeNotice
    } else if let thinking {
      summary =
        "推理档位 " + bot["thinking_level"] + " → " + thinking + "。可能改变时间和用量。\n" + BotGate.revokeNotice
    } else {
      summary =
        "每个根任务的委派总预算 " + String(bot.count("fanout")) + " → " + String(fanout ?? 4) + "。\n"
        + BotGate.revokeNotice
    }
  }
}

// Use actual trigger times from this projection, including repeated events in one interval.
private struct TriggerTrace: Shape {
  let times: [Double]
  func path(in rect: CGRect) -> Path {
    let lo = times.min() ?? 0
    let hi = times.max() ?? 0
    var path = Path()
    path.move(to: CGPoint(x: 0, y: rect.maxY))
    for t in times.sorted() {
      let x = 4 + (rect.width - 8) * (hi == lo ? 0.5 : (t - lo) / (hi - lo))
      path.addLine(to: CGPoint(x: x - 3, y: rect.maxY))
      path.addLine(to: CGPoint(x: x, y: 1))
      path.addLine(to: CGPoint(x: x + 3, y: rect.maxY))
    }
    path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
    return path
  }
}
