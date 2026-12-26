import SwiftUI

extension SineItem {
  var routineNotice: String {
    switch self["paused_reason"] {
    case "revoked": return "助手配置已变更，需重新核对授权。"
    case "invalid": return "规则已暂停，请检查时间、技能或隔离目录。"
    default: break
    }
    switch self["last_outcome"] {
    case "skipped": return "已按漏跑策略跳过本次触发。"
    case "busy": return "上次任务尚未结束，已跳过本次定时触发。"
    case "deferred": return "文件正在等待上次任务结束。"
    case "rejected": return "文件未派发。请检查权限、内容与合计长度。"
    default: return ""
    }
  }

  func renewedPlan(for bot: SineItem, skill: String, prompt: String) -> DeskObject? {
    guard self["paused_reason"] == "revoked", self["botId"] == bot.id,
      bot["status"] == "active", count("generation") < bot.count("generation"),
      self["trigger_type"] != "fsevents" || bot.trackGate != .read,
      !skill.isEmpty || !prompt.trimmed.isEmpty, prompt.utf16.count <= 3600,
      skill.isEmpty || skill != self["skillId"] else { return nil }
    var fields = bot.ownerFields
    for key in ["name","trigger_type","expression","timezone","missed_run_policy"] {
      fields[key] = self[key]
    }
    fields["id"] = id
    fields["supersedes"] = count("generation")
    fields["enabled"] = true
    fields["skillId"] = skill
    fields["prompt"] = prompt
    return fields
  }
}

// Both the compact rack and the editor review the exact same rule and
// generation. A live track change must not retarget an open confirmation.
struct RoutineSwitch: View {
  let model: SineSession
  @ObservedObject var bots: BotSlice
  let bot: SineItem
  let rule: SineItem
  @SineState private var review: SineItem?
  private var stale: Bool { rule["paused_reason"] == "revoked" }

  var body: some View {
    Button(stale ? "重新授权…" : rule.flag("enabled") ? "暂停" : "启用") {
      if stale {
        review = SineItem(["id":rule.id, "bot":bot.raw, "rule":rule.raw])
      } else {
        bots.send(model, "routines.setEnabled", ["id":rule.id,"enabled":!rule.flag("enabled")])
      }
    }
    .disabled(bot["status"] != "active" || bots.busy || !model.online)
    .sheet(item:$review) { context in
      RenewRoutine(model:model, bots:bots, bot:context.child("bot"), rule:context.child("rule"))
    }
  }
}

private struct RenewRoutine: View {
  let model: SineSession
  @ObservedObject var bots: BotSlice
  let bot: SineItem
  let rule: SineItem
  @Environment(\.dismiss) private var dismiss
  @SineState private var skill = ""
  @SineState private var prompt = ""
  private var available: [SineItem] { bots.skills.filter { $0["botId"] == bot.id } }
  private var plan: DeskObject? {
    guard bots.bots.contains(where: {
      $0.id == bot.id && $0["status"] == "active" && $0.count("generation") == bot.count("generation")
    }), skill.isEmpty || available.contains(where: { $0.id == skill }) else { return nil }
    return rule.renewedPlan(for:bot, skill:skill, prompt:prompt)
  }
  var body: some View {
    VStack(alignment:.leading, spacing:12) {
      Text("重新授权例程").font(.title2.bold())
      Text(verbatim: rule["name"] + " · " + bot["name"]).font(.headline)
      Text(verbatim: bot["model"] + " · " + bot.trackGate.title + " · 并行上限 " + String(bot.count("fanout")))
      Text(verbatim: bot.trackGate.detail)
      if rule["trigger_type"] == "fsevents" {
        Text(bot.trackGate == .read ? "当前只读权限不能启用目录监听。" : "将读取隔离收件目录内的文本文件。")
          .foregroundStyle(Ink.warning)
      } else {
        Text(verbatim: rule["expression"] + " · " + rule["timezone"])
      }
      if !rule["skillId"].isEmpty {
        Text("原技能授权已失效。请选择当前授权下保存的技能，或仅使用下方说明。")
          .foregroundStyle(Ink.warning)
      }
      Picker("技能",selection:$skill) {
        Text("不使用技能").tag("")
        ForEach(available) { item in Text(verbatim:item["title"]).tag(item.id) }
      }
      TextField("任务说明",text:$prompt,axis:.vertical).lineLimit(2...7).sineField()
      Text("仅启用这条规则。自动触发开关保持原状，每次外发仍需在 Needs You 单独批准。")
        .font(.callout).foregroundStyle(Ink.sub)
      HStack {
        Spacer()
        Button("取消") { dismiss() }.keyboardShortcut(.cancelAction)
        Button("确认权限并启用") {
          guard let plan else { return }
          bots.send(model,"routines.upsert",plan)
          dismiss()
        }.disabled(plan == nil || bots.busy || !model.online)
      }
    }
    .padding(24).frame(width:480)
    .onAppear { prompt = rule["prompt"] }
  }
}
