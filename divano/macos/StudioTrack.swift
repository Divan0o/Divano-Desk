import SwiftUI

private struct ScopeTrace: Shape {
  let waveform: String
  let phase: Double
  func path(in rect: CGRect) -> Path {
    var path = Path()
    let steps = max(40, Int(rect.width))
    for i in 0...steps {
      let u = Double(i) / Double(steps)
      let y = ScopeSignal.sample(waveform, at: 2 * u + phase)
      let p = CGPoint(x: rect.width * u, y: rect.height * (0.5 - y * 0.4))
      if i == 0 { path.move(to: p) } else { path.addLine(to: p) }
    }
    return path
  }
}

struct ScopeView: View {
  let waveform: String
  let tint: Color
  let animate: Bool
  #if SINE_CHECKS
    static var frames = 0
  #endif
  var body: some View {
    Group {
      if animate {
        TimelineView(.animation(minimumInterval: 1.0 / 18.0)) { time in
          let phase =
            time.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 2) / 2
          Canvas { context, bounds in
            #if SINE_CHECKS
              ScopeView.frames += 1
            #endif
            let trace = ScopeTrace(waveform: waveform, phase: phase)
            context.opacity = 0.78 + 0.22 * sin(phase * 2 * .pi)
            context.stroke(
              trace.path(in: CGRect(origin: .zero, size: bounds)), with: .color(tint),
              lineWidth: 1.7)
          }
        }
      } else {
        ScopeTrace(waveform: waveform, phase: 0).stroke(tint, lineWidth: 1.4)
      }
    }.accessibilityHidden(true)
  }
}

private struct ApprovalHatch: Shape {
  func path(in rect: CGRect) -> Path {
    var path = Path()
    for x in stride(from: -rect.height, to: rect.width, by: 9) {
      path.move(to: CGPoint(x: x, y: rect.maxY))
      path.addLine(to: CGPoint(x: x + rect.height, y: 0))
    }
    return path
  }
}

struct StudioTrack: View {
  let model: SineSession
  let bots: BotSlice
  let bot: SineItem
  let index: Int
  let jobs: [SineItem]
  let chosen: Bool
  @Binding var solo: String
  let animate: Bool
  @SineState private var archive = false
  private var paused: Bool { bot["status"] == "paused" }
  private var tint: Color { bot.trackColor }
  private var edges: [SineItem] { bots.handoffs.filter { $0["fromBot"] == bot.id } }
  var body: some View {
    HStack(spacing: 0) {
      Rectangle().fill(tint.opacity(chosen ? 1 : 0.4)).frame(width: 4)
      VStack(alignment: .leading, spacing: 8) {
        Button {
          bots.selectedBot = bot.id
        } label: {
          HStack(spacing: 7) {
            Text(String(format: "%02d", index)).font(StudioInk.label).foregroundStyle(tint)
            Text(verbatim: bot["name"]).font(.system(size: 14, weight: .semibold)).lineLimit(1)
            Spacer(minLength: 2)
            ScopeView(waveform: bot.synth["waveform"], tint: tint, animate: animate)
              .frame(width: 48, height: 17)
          }.contentShape(Rectangle())
        }.buttonStyle(.plain).help("选择此轨道，在下方编辑机架")
        HStack(spacing: 5) {
          toggle("M", paused, StudioInk.amber, paused ? "恢复轨道，按 ARM 状态继续自动触发" : "静音并停止接收新任务") {
            bots.setTrack(model, bot, paused ? "active" : "paused")
          }
          toggle("S", solo == bot.id, StudioInk.accent, "仅显示此轨道，再次点击恢复全部") {
            solo = solo == bot.id ? "" : bot.id
            bots.selectedBot = bot.id
          }
          TrackArm(model: model, bots: bots, bot: bot, compact: true)
          Spacer(minLength: 0)
          Menu {
            Button("派发任务或设置例程") {
              bots.selectedBot = bot.id
              bots.editor = nil
              model.show("bots")
            }.disabled(paused)
            Button("归档轨道…", role: .destructive) { archive = true }
          } label: {
            Image(systemName: "ellipsis")
          }
          .menuIndicator(.hidden).menuStyle(.borderlessButton).fixedSize()
        }
      }.padding(.horizontal, 12).frame(width: 200)
      Divider()
      if jobs.isEmpty {
        Button {
          bots.selectedBot = bot.id
          bots.editor = nil
          model.show("bots")
        } label: {
          Label(paused ? "轨道已静音" : "派发任务", systemImage: paused ? "pause.fill" : "plus")
            .font(.caption).foregroundStyle(StudioInk.sub)
        }.disabled(paused).buttonStyle(.plain).padding(.horizontal, 12)
          .frame(maxWidth: .infinity, alignment: .leading)
      } else {
        ScrollView(.horizontal, showsIndicators: false) {
          LazyHStack(spacing: 6) {
            ForEach(BotStudio.clipGroups(jobs)) { clip in
              let job = clip.job
              if clip.children.isEmpty {
                StudioClip(job: job, bot: bot, pending: bots.needsAttention(job.id), animate: animate) {
                  bots.openClip(model, job.id)
                }
              } else {
                TrialClips(model: model, bots: bots, bot: bot, root: job, children: clip.children)
              }
            }
          }.padding(.horizontal, 10)
        }
      }
      Divider()
      Button {
        bots.selectedBot = bot.id
        if let edge = edges.first, bots.jobs.contains(where: { $0.id == edge["toJob"] }) {
          bots.openClip(model, edge["toJob"])
        }
      } label: {
        VStack(spacing: 5) {
          Label(String(edges.count), systemImage: "arrow.turn.down.right").font(StudioInk.label)
          if let last = edges.first {
            Text(verbatim: bots.bots.first(where: { $0.id == last["toBot"] })?["name"] ?? "下游")
              .font(.caption).lineLimit(1)
          }
        }.frame(width: 82, height: 58).contentShape(Rectangle())
      }.buttonStyle(.plain).foregroundStyle(edges.isEmpty ? StudioInk.sub : tint)
    }.frame(height: 74)
      .background(chosen ? tint.opacity(0.104) : StudioInk.panel.opacity(0.72))
      .confirmationDialog("归档这条轨道？", isPresented: $archive, titleVisibility: .visible) {
        Button("归档并停止在途任务", role: .destructive) {
          if solo == bot.id { solo = "" }
          bots.setTrack(model, bot, "archived")
        }
      } message: {
        Text("同时停止子任务、撤销待审票据。已发出但没有回执的操作仍须在 Needs You 核对。")
      }
  }
  private func toggle(
    _ title: String, _ on: Bool, _ accent: Color, _ help: String, _ action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      Text(title).font(StudioInk.label).frame(width: 27, height: 24)
        .foregroundStyle(on ? Ink.inverse : StudioInk.sub)
        .background(on ? accent : StudioInk.accent.opacity(0.07), in: RoundedRectangle(cornerRadius: 5))
    }.buttonStyle(.plain).help(help).accessibilityLabel(help).accessibilityValue(on ? "开启" : "关闭")
  }
}

private struct StudioClip: View {
  let job: SineItem
  let bot: SineItem
  let pending: Bool
  let animate: Bool
  let action: () -> Void
  private var approval: Bool { pending && job["status"] == "needs_approval" }
  private var running: Bool { job["status"] == "running" }
  private var tint: Color {
    if approval || job["status"] == "failed" { return StudioInk.alert }
    if job["status"] == "needs_verification" { return StudioInk.amber }
    return running || job["status"] == "completed" ? bot.trackColor : StudioInk.sub
  }
  private var status: String {
    if approval { return "待审批" }
    return [
      "running": "执行中", "completed": "已完成", "cancelled": "已取消", "failed": "失败",
      "blocked": "受阻", "expired": "已过期", "needs_verification": "待核对", "queued": "排队中",
    ][job["status"]] ?? "等待同步"
  }
  var body: some View {
    Button(action: action) {
      VStack(alignment: .leading, spacing: 7) {
        HStack(spacing: 5) {
          Circle().fill(tint).frame(width: 7, height: 7)
          Text(status).font(.system(size: 11, weight: .semibold))
          Spacer()
          if running {
            ScopeView(waveform: bot.synth["waveform"], tint: tint, animate: animate).frame(
              width: 50, height: 14)
          } else {
            Text(job.date("updatedAt").formatted(date: .omitted, time: .shortened)).font(
              StudioInk.label)
          }
        }.foregroundStyle(tint)
        Text(verbatim: job["prompt"]).lineLimit(1)
      }.padding(.horizontal, 10).frame(width: 161, height: 56)
        .background {
          tint.opacity(0.115)
          if approval { ApprovalHatch().stroke(tint.opacity(0.13), lineWidth: 3) }
        }.clipShape(RoundedRectangle(cornerRadius: 6))
        .overlay(RoundedRectangle(cornerRadius: 6).stroke(tint.opacity(approval ? 0.7 : 0.35)))
    }.buttonStyle(.plain).help("打开完整任务和审批记录")
  }
}
