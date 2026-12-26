import SwiftUI

// Read-only evidence. All actions, including re-approval after a conflict, stay in BotInbox.
struct ModelTrialReport: View {
  let report: SineItem
  @SineState private var selectedRound = 0
  @SineState private var selectedOutput = ""

  var body: some View {
    let rounds = report.items("rounds")
    let winner = report.count("selectedRound") > 0 ? report.count("selectedRound") : rounds.count
    let active = selectedRound > 0 ? selectedRound : winner
    if let r = rounds.first(where: { $0.count("round") == active }) ?? rounds.last {
      VStack(alignment: .leading, spacing: 9) {
        HStack(spacing: 8) {
          Image(systemName: "text.magnifyingglass").foregroundStyle(StudioInk.accent)
          Text("模型行为对照").font(.callout.weight(.semibold))
          Text((winner == r.count("round") ? "最终采用" : "本轮判定") + TrialClips.label(r["adopted"]))
            .font(.caption.weight(.medium))
            .foregroundStyle(StudioInk.accent)
          Spacer()
          if report["authorizationStatus"] == "approved" {
            Label("已批准外发", systemImage: "lock.shield").font(.caption).foregroundStyle(StudioInk.sub)
          }
          if rounds.count > 1 {
            Picker(
              "对照轮次",
              selection: Binding(
                get: { r.count("round") },
                set: {
                  selectedRound = $0
                  selectedOutput = ""
                })
            ) {
              ForEach(1...rounds.count, id: \.self) { Text("第 \($0) 轮").tag($0) }
            }.pickerStyle(.segmented).labelsHidden().controlSize(.small)
          }
        }
        ScrollView {
          VStack(alignment: .leading, spacing: 10) {
            if rounds.count > 1 {
              block("跨轮对照 · 最终采用第 \(winner) 轮", report["summary"])
            }
            HStack(alignment: .top, spacing: 14) {
              block("通用策略", r["general"])
              Divider()
              block("领域策略", r["domain"])
            }.padding(10).background(StudioInk.panel, in: RoundedRectangle(cornerRadius: 6))
            outputs(r)
            block("判定依据", r["rationale"])
            if r.count("round") == winner {
              if !report["lesson"].isEmpty {
                Divider()
                block(report["proposalKind"].isEmpty ? "反思建议" : "改进提案", report["lesson"])
              }
              let notices = report["summary"].split(separator: "\n").dropFirst(2)
              if rounds.count == 1 && !notices.isEmpty {
                Text(verbatim: notices.joined(separator: "\n")).font(.caption)
                  .foregroundStyle(StudioInk.amber)
              }
            }
          }.font(.callout).textSelection(.enabled).padding(.trailing, 4)
        }.id(r.count("round"))
      }.padding(14)
    }
  }

  private func block(_ title: String, _ text: String) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(verbatim: title).font(StudioInk.label).foregroundStyle(StudioInk.sub)
      Text(verbatim: text).fixedSize(horizontal: false, vertical: true)
    }.frame(maxWidth: .infinity, alignment: .leading)
  }

  @ViewBuilder private func outputs(_ round: SineItem) -> some View {
    let variants = round.items("variants")
    if let active = variants.first(where: { $0.id == selectedOutput }) ?? variants.last {
      Picker(
        "回答原文",
        selection: Binding(
          get: { active.id }, set: { selectedOutput = $0 })
      ) {
        ForEach(variants) { v in
          Text(verbatim: v.id == "combined" ? "合成终稿" : TrialClips.label(v.id)).tag(v.id)
        }
      }.pickerStyle(.segmented).labelsHidden()
      Text(verbatim: active["output"]).fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading).padding(10)
        .background(StudioInk.panel, in: RoundedRectangle(cornerRadius: 6))
    }
  }
}

struct InterruptedTrialReport: View {
  let report: SineItem

  private func stage(_ step: SineItem) -> String {
    let phase = step["phase"]
    let name = ["propose": "提出策略", "compose": "对照评判", "reflect": "反思"][phase]
      ?? TrialClips.label(phase)
    return "第 \(step.count("round")) 轮 · " + name
  }

  static func receipt(_ step: SineItem) -> String {
    [
      "confirmed_success": "已确认", "confirmed_failed": "失败", "outcome_unknown": "待核对",
      "not_sent": "未发出", "cancelled": "已终止",
    ][step["status"]] ?? "未核实"
  }

  var body: some View {
    let steps = report.items("progress")
    VStack(alignment: .leading, spacing: 10) {
      Label("未完成 · 只读进度", systemImage: "pause.circle")
        .font(.callout.weight(.semibold)).foregroundStyle(StudioInk.amber)
      Text(report["status"] == "cancelled" ? "试验已取消，不生成结论或提案。" : "试验已中断，不生成结论或提案。")
        .font(.caption).foregroundStyle(StudioInk.sub)
      if steps.contains(where: { $0["status"] == "outcome_unknown" }) {
        Text("部分请求可能已发出，请在 Needs You 核对。不会自动重发。")
          .font(.caption).foregroundStyle(StudioInk.amber)
      }
      ScrollView {
        VStack(alignment: .leading, spacing: 8) {
          if steps.isEmpty {
            Text("暂无可核实的调用记录。").foregroundStyle(StudioInk.sub)
          }
          ForEach(steps.indices, id: \.self) { index in
            let step = steps[index]
            VStack(alignment: .leading, spacing: 5) {
              HStack {
                Text(verbatim: stage(step))
                Spacer()
                Text(verbatim: Self.receipt(step)).font(.caption.weight(.medium))
                  .foregroundStyle(step["status"] == "confirmed_success" ? StudioInk.accent : StudioInk.amber)
              }
              if !step["output"].isEmpty {
                Text(verbatim: step["output"]).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
              }
            }.padding(9).background(StudioInk.panel, in: RoundedRectangle(cornerRadius: 6))
          }
        }.font(.callout).frame(maxWidth: .infinity, alignment: .leading).padding(.trailing, 4)
      }
    }.padding(14)
  }
}
