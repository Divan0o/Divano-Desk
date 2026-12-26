import SwiftUI

struct BotEditor: View {
  let model: SineSession
  @ObservedObject var bots: BotSlice

  var body: some View {
    if let editor = bots.editor {
      BotSettings(model: model, bots: bots, current: editor).id(editor.id)
    } else {
      ResidentControl(model: model, bots: bots)
      RemoteApprovalControl(model:model, remote:bots.remote)
      Button("新建 Bot") { bots.editor = SineItem() }.buttonStyle(QuietButton(hot: true))
      ForEach(bots.bots) { bot in
        HStack {
          Button {
            bots.selectedBot = bot.id
          } label: {
            Label(bot["name"], systemImage: bots.selectedBot == bot.id ? "checkmark.circle.fill" : "circle")
          }.buttonStyle(.plain)
          Spacer()
          Text(verbatim: bot["model"]).foregroundStyle(Ink.sub)
          if bot["status"] == "archived" {
            Button("恢复为静音轨道") { bots.setTrack(model,bot,"paused") }
          } else {
            if bot["status"] == "paused" { Text("已静音").foregroundStyle(Ink.warning) }
            Button("编辑") { bots.editor = bot }.buttonStyle(QuietButton())
          }
        }.card(Ink.chip)
      }
      if let selected = bots.bots.first(where: { $0.id == bots.selectedBot && $0["status"] == "active" }) {
        Divider()
        Text(verbatim: "派给 " + selected["name"]).fontWeight(.medium)
        TextField("输入单次任务，最多 4096 个字符", text: $bots.prompt, axis: .vertical)
          .lineLimit(3...8).sineField()
        Text("只发送本次文字。请在 Needs You 核对后批准，任务不会调用脚本。")
          .foregroundStyle(Ink.sub)
        Button("手动派发") { bots.dispatch(model) }
          .buttonStyle(QuietButton(prominent: true, pad: 14))
          .disabled(bots.prompt.trimmed.isEmpty || bots.prompt.utf16.count > 4096)
        if selected.trackGate != .read {
          CodeJobControl(model: model, bots: bots, bot: selected).id(selected.id)
        }
        RoutineControls(model: model, bots: bots, bot: selected).id(selected.id)
      } else if !bots.bots.isEmpty {
        Text("选择一个 Bot 即可派发任务。").foregroundStyle(Ink.sub)
      }
    }
  }
}

private struct BotSettings: View {
  let model: SineSession
  @ObservedObject var bots: BotSlice
  let current: SineItem
  @SineState private var name = ""
  @SineState private var slug = ""
  @SineState private var selection = ""
  @SineState private var gate = BotGate.read
  @SineState private var fanout = 4
  @SineState private var confirm = false
  var choices: [SineItem] { model.models.filter { $0["member"] == "codex" } }
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      TextField("Bot 名称", text: $name).sineField()
      TextField("助手标识，小写字母、数字、下划线或短横线", text: $slug).sineField()
      Picker("Codex 模型", selection: $selection) {
        Text("请选择").tag("")
        ForEach(choices) { item in Text(verbatim: item["name"]).tag(item["model"]) }
      }
      Text("仅支持能核实账号的 Codex 连接。模型不可用时将暂停任务。").foregroundStyle(Ink.sub)
      Picker("自治等级", selection:$gate) {
        ForEach(BotGate.allCases,id:\.self) { item in Text(item.title).tag(item) }
      }
      Text(gate.detail).foregroundStyle(Ink.sub)
      LockedDelivery()
      Stepper("每个根任务最多委派 "+String(fanout)+" 次", value: $fanout, in: 1...8)
      if !current.id.isEmpty {
        Text("修改标识会保留原隔离目录。更改标识、权限、预算、账号或模型会停止在途任务、撤销审批并关闭自动触发。").foregroundStyle(Ink.warning)
      }
      HStack {
        Button("取消") { bots.editor = nil }.buttonStyle(QuietButton())
        Button("保存") { confirm = true }
          .buttonStyle(QuietButton(prominent: true))
          .disabled(name.trimmed.isEmpty || slug.trimmed.isEmpty || !choices.contains { $0["model"] == selection })
          .confirmationDialog("确认本次授权", isPresented: $confirm, titleVisibility: .visible) {
            Button("确认保存") {
              bots.send(model, current.id.isEmpty ? "bots.create" : "bots.update",
                ["botId":current.id, "generation":current.count("generation"), "name":name.trimmed,
                 "slug":slug.trimmed, "fanout":fanout, "provider":"codex", "model":selection]
                  .merging(gate.flags) { _, new in new })
            }
          } message: {
            Text(verbatim: "Codex · " + selection + "\n" + slug + "\n" + gate.comparison(from:current.trackGate))
          }
      }
    }.onAppear {
      name = current["name"]
      slug = current["slug"]
      gate = current.trackGate
      fanout = current.count("fanout") > 0 ? current.count("fanout") : 4
      selection = current["model"]
    }
  }
}

private struct ResidentControl: View {
  let model: SineSession
  @ObservedObject var bots: BotSlice
  @SineState private var confirm = false
  var body: some View {
    if bots.residentRepair {
      Text(bots.resident ? "登录项指向旧位置。请先停用，再用当前位置启用。" : "登录项未加载。当前服务随应用退出，可重新启用或移除旧记录。").foregroundStyle(Ink.warning)
    }
    Button(bots.resident ? "停用常驻服务…" : bots.residentRepair ? "修复登录项…" : "启用常驻服务…") { confirm = true }
      .confirmationDialog("服务会重启，请先保存工作并等待任务结束。", isPresented: $confirm, titleVisibility: .visible) {
        Button(bots.resident ? "卸载登录项，随应用退出" : "添加登录项，退出应用后继续运行") {
          bots.send(model, "daemon.setResident", ["enabled": !bots.resident])
        }
        if bots.residentRepair && !bots.resident {
          Button("移除未加载的登录项", role: .destructive) {
            bots.send(model, "daemon.setResident", ["enabled": false])
          }
        }
      }
  }
}

private struct RoutineControls: View {
  let model: SineSession
  @ObservedObject var bots: BotSlice
  let bot: SineItem
  @SineState private var name = ""
  @SineState private var expression = "0 9 * * *"
  @SineState private var zone = TimeZone.current.identifier
  @SineState private var policy = "coalesce"
  @SineState private var skill = ""
  @SineState private var prompt = ""
  @SineState private var files = false
  private var armed: Bool { bot.count("armed") == 1 }
  var body: some View {
    Divider()
    HStack {
      Text("自动触发").font(.headline)
      Spacer()
      TrackArm(model:model,bots:bots,bot:bot)
    }
    Text("触发后仍需在 Needs You 批准。上次任务结束前不会重复排队。").foregroundStyle(Ink.sub)
    ForEach(bots.routines.filter { $0["botId"] == bot.id }) { rule in
      VStack(alignment: .leading, spacing: 6) {
        Text(verbatim: rule["name"])
        if !rule.routineNotice.isEmpty { Text(verbatim: rule.routineNotice).font(.caption).foregroundStyle(Ink.warning) }
        Text(verbatim: rule["trigger_type"] == "cron" ? rule["expression"] + " · " + rule["timezone"] : "隔离目录 · inbox")
        HStack {
          RoutineSwitch(model:model, bots:bots, bot:bot, rule:rule)
          Button("立即触发") {
            bots.send(model, "routines.triggerNow", ["id":rule.id,"key":UUID().uuidString.lowercased()])
          }.disabled(!armed || !rule.flag("enabled"))
        }
      }.card(Ink.chip)
    }
    DisclosureGroup("新增 Routine") { form }
  }
  private var form: some View {
    VStack(alignment: .leading, spacing: 10) {
      TextField("任务名称", text: $name).sineField()
      if bot.trackGate != .read {
        Toggle("监听隔离目录中的 inbox", isOn: $files)
      }
      if files {
        Text("仅处理稳定的 txt 和 md 文件。审批卡会展示将发送的文件正文。")
      } else {
        TextField("五段 Cron 表达式", text: $expression).sineField()
        TextField("IANA 时区", text: $zone).sineField()
        Picker("漏跑时", selection: $policy) {
          Text("跳过").tag("skip")
          Text("合并到最近一次").tag("coalesce")
          Text("补跑最早一次").tag("run_once")
        }
      }
      Picker("技能", selection: $skill) {
        Text("不使用").tag("")
        ForEach(bots.skills.filter { $0["botId"] == bot.id }) { item in
          Text(verbatim: item["title"]).tag(item.id)
        }
      }
      TextField("任务说明", text: $prompt, axis: .vertical).sineField()
      Button("保存并启用规则") {
        bots.send(model, "routines.upsert", ["name":name,"botId":bot.id,"generation":bot.count("generation"),
          "enabled":true,"trigger_type":files ? "fsevents":"cron","expression":expression,
          "timezone":zone,"missed_run_policy":policy,"prompt":prompt,"skillId":skill])
      }.disabled(name.trimmed.isEmpty || (skill.isEmpty && prompt.trimmed.isEmpty))
    }
  }
}

private struct CodeJobControl: View {
  let model: SineSession
  @ObservedObject var bots: BotSlice
  let bot: SineItem
  @SineState private var command = "lint"
  var body: some View {
    DisclosureGroup("独立工作树检查") {
      VStack(alignment: .leading, spacing: 8) {
        Text("选择干净的 Git 仓库。仅在独立分支内检查，产生改动后请前往 Needs You 核对。").foregroundStyle(Ink.sub)
        Picker("检查方式", selection: $command) {
          Text("静态检查 index.js").tag("lint")
          Text("运行 test.mjs").tag("test")
          Text("构建 build.mjs").tag("build")
        }
        Button("选择仓库并派发…") {
          let picker = NSOpenPanel()
          picker.canChooseFiles = false
          picker.canChooseDirectories = true
          picker.allowsMultipleSelection = false
          picker.prompt = "派发到独立工作树"
          guard picker.runModal() == .OK, let repo = picker.url?.path else { return }
          bots.send(model, "jobs.dispatchCode", ["repo":repo, "botId":bot.id, "check":command,
            "key":UUID().uuidString.lowercased()])
        }
      }
    }
  }
}
