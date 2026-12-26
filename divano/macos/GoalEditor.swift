import SwiftUI

func goalActionTitle(_ action: String) -> String {
  ["set": "设置目标", "pause": "暂停目标", "resume": "继续目标", "clear": "清除目标"][action] ?? "操作"
}

extension SineItem {
  var overBudget: Bool {
    number("budget") > 0 && number("used") >= number("budget")
  }
  var goalSummary: String {
    if !flag("verified") { return "目标待核实" }
    if overBudget && self["status"] != "complete" { return "目标用量达到提醒值" }
    if self["status"] == "active" && !flag("working") { return "目标等待手动推进" }
    return [
      "active": "目标进行中", "complete": "目标已完成", "paused": "目标已暂停", "blocked": "目标受阻",
      "budget_limited": "目标达到预算", "usage_limited": "额度受限",
    ][self["status"]] ?? "目标待核实"
  }
  var goalRoute: DeskObject {
    var value: DeskObject = ["member": self["member"], "model": self["model"]]
    if !self["effort"].isEmpty { value["effort"] = self["effort"] }
    return value
  }
}

struct GoalCard: View {
  @ObservedObject var model: SineSession
  let goal: SineItem
  @SineState private var reconfirm: String?
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Label(goal.goalSummary, systemImage: "target")
        .font(.system(size: 17, weight: .semibold))
        .foregroundStyle(goal.overBudget || !goal.flag("verified") ? Ink.warning : Ink.green)
      Text(goal["name"] + " · " + goal["model"]).foregroundStyle(Ink.sub)
      if !goal["text"].isEmpty {
        Text(verbatim: goal["text"]).textSelection(.enabled).fixedSize(
          horizontal: false, vertical: true)
      }
      if goal.raw["used"] is NSNumber {
        Text(
          "已用 \(goal.count("used")) tokens"
            + (goal.count("budget") > 0 ? " · 提醒值 \(goal.count("budget"))" : "")
            + (goal.count("limit") > 0 ? " · 服务上限 \(goal.count("limit"))" : "")
        )
        .font(.system(size: 15, weight: goal.overBudget ? .semibold : .regular))
        .foregroundStyle(goal.overBudget ? Ink.green : Ink.sub)
      }
      if goal["status"] == "changed" {
        Text("服务中的目标与原记录不一致。请到原服务核对，Sine 已停用控制。").foregroundStyle(Ink.warning)
      } else if !goal["rebindToken"].isEmpty {
        Text("Codex 登录已更新，请核对原目标。").foregroundStyle(Ink.warning)
        Button("核对并恢复控制…") { reconfirm = goal["rebindToken"] }
          .buttonStyle(QuietButton(hot: true)).disabled(
            !model.online || !model.nonce.isEmpty || model.isSwitching
              || model.state.flag("archived") || model.state.flag("readonly"))
          .alert(
            "恢复这项目标的控制？",
            isPresented: Binding(get: { reconfirm != nil }, set: { if !$0 { reconfirm = nil } }),
            presenting: reconfirm
          ) { token in
            Button("取消", role: .cancel) {}
            Button("确认恢复控制") {
              model.send("rebindGoal", ["id": model.state.id, "thread": goal.id, "token": token])
            }
          } message: { _ in
            Text("将重新核对原 Codex 账号和工作区。不会继续任务或更改已授予的权限。")
          }
      } else if !goal.flag("verified") {
        Text("请先核对原账号、模型和待审批项。").foregroundStyle(Ink.warning)
      } else if goal.flag("canControl") {
        HStack(spacing: 10) {
          if goal["status"] == "active" { control("pause") }
          if ["paused", "blocked", "budget_limited", "usage_limited"].contains(goal["status"]) {
            control("resume")
          }
          control("clear")
        }.disabled(
          !model.online || !model.nonce.isEmpty || model.isSwitching
            || model.state.flag("archived") || model.state.flag("readonly"))
      } else if goal["member"] == "antigravity" {
        Text("Antigravity 只支持设置目标。可在原回复停止本轮，目标以原服务状态为准。")
          .foregroundStyle(Ink.sub)
      }
    }.frame(maxWidth: .infinity, alignment: .leading).card()
  }
  func control(_ action: String) -> some View {
    Button(goalActionTitle(action) + "…") {
      model.begin([
        "mode": "goal", "goalAction": action, "assistant": goal["owner"],
        "route": goal.goalRoute, "thread": goal.id, "goalKey": goal["key"], "text": "",
      ])
    }.buttonStyle(QuietButton(hot: action != "clear"))
  }
}

struct GoalEditor: View {
  @ObservedObject var model: SineSession
  @SineState private var selection = ""
  @SineState private var objective = ""
  @SineState private var checks = ""
  @SineState private var budget = ""
  var group: Bool { model.state.flag("group") }
  var actors: [SineItem] { model.state.items("goalActors") }
  var actor: SineItem { actors.first { $0.id == selection } ?? SineItem() }
  var route: SineItem { group ? actor : SineItem(model.route) }
  var capable: Bool { model.models.contains { $0.id == route.routeID && $0.flag("goals") } }
  var validBudget: Bool {
    budget.trimmed.isEmpty || (1...100_000_000).contains(Int(budget.trimmed) ?? 0)
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      if group {
        Picker("目标交给", selection: $selection) {
          Text("选择一位助手").tag("")
          ForEach(actors) { person in
            Text(person["name"] + " · " + person["model"]).tag(person.id)
          }
        }.pickerStyle(.menu)
      } else {
        Label(model.person["name"] + " · " + model.model["name"], systemImage: "target")
          .fontWeight(.semibold)
      }
      if capable {
        if route["member"] == "antigravity" {
          Text("本连接支持设置目标。需要停下时，可以在原回复中停止本轮。").foregroundStyle(Ink.sub)
        }
        TextField("希望完成什么", text: $objective, axis: .vertical).lineLimit(3...9).sineField()
        TextField("满足哪些条件才算完成", text: $checks, axis: .vertical).lineLimit(3...7).sineField()
        if route["member"] == "codex" {
          TextField("用量提醒，单位为 token，可留空", text: $budget).sineField()
          Text(validBudget ? "按服务实际返回的用量提醒，达到提醒值后仍可继续执行。" : "请填写 1 到 100000000 之间的整数。")
            .font(.system(size: 15, weight: validBudget ? .regular : .semibold))
            .foregroundStyle(validBudget ? Ink.sub : Ink.warning)
        }
        if model.staged?.needsRecheck == true {
          Text("接收人、模型、职责或工作目录已变化，编辑文字已保留。请核对后重新放入草稿。")
            .font(.system(size: 15)).foregroundStyle(Ink.warning)
        }
        Text("仅授权这位助手推进当前目标。需要审批时会等你确认。")
          .foregroundStyle(Ink.sub)
        HStack {
          if model.context.direct.empty {
            Button("放入草稿") {
              model.stageGoal(
                objective, actor: group ? selection : model.assistant, checks: checks,
                budget: budget)
            }.buttonStyle(QuietButton(hot: true, pad: 16))
          }
          Button("核对目标") {
            let amount = route["member"] == "codex" ? Int(budget.trimmed) ?? 0 : 0
            model.begin([
              "mode": "goal", "goalAction": "set", "assistant": group ? selection : model.assistant,
              "route": route.goalRoute, "text": objective, "acceptance": checks, "budget": amount,
            ])
          }.buttonStyle(QuietButton(prominent: true, pad: 16))
        }.disabled(
          objective.trimmed.isEmpty || checks.trimmed.isEmpty || (group && selection.isEmpty)
            || (!validBudget && route["member"] == "codex") || !model.nonce.isEmpty
            || !model.online || model.isSwitching || model.state.flag("archived")
            || model.state.flag("readonly"))
      } else if !group || !selection.isEmpty || actors.isEmpty {
        Text("当前连接未报告持续目标能力。可继续普通对话，或重新核对模型连接。")
          .foregroundStyle(Ink.sub)
        Button("核对模型连接") { model.send("models") }.buttonStyle(QuietButton(hot: true))
      }
      if !model.state.items("goals").isEmpty {
        Divider()
        Button("查看已有目标…") { model.show("tasks") }.buttonStyle(QuietButton(hot: true))
      }
    }.onAppear {
      objective = model.goalSeed
      if case .goal(let actor, let savedChecks, let savedBudget) = model.staged?.payload {
        if group { selection = actor }
        checks = savedChecks
        budget = savedBudget
      }
    }
  }
}
