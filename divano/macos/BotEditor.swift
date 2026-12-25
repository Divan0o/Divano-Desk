import SwiftUI

struct BotEditor: View {
  let model: SineSession
  @ObservedObject var bots: BotSlice

  var body: some View {
    if let editor = bots.editor {
      BotSettings(model: model, bots: bots, current: editor).id(editor.id)
    } else {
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
          Button("编辑") { bots.editor = bot }.buttonStyle(QuietButton())
        }.card(Ink.chip)
      }
      if let selected = bots.bots.first(where: { $0.id == bots.selectedBot }) {
        Divider()
        Text(verbatim: "派给 " + selected["name"]).fontWeight(.medium)
        TextField("输入单次任务，最多 4096 个字符", text: $bots.prompt, axis: .vertical)
          .lineLimit(3...8).sineField()
        Text("只发送本次文字。请在 Needs You 核对后批准，任务不会调用脚本。")
          .foregroundStyle(Ink.sub)
        Button("手动派发") { bots.dispatch(model) }
          .buttonStyle(QuietButton(prominent: true, pad: 14))
          .disabled(bots.prompt.trimmed.isEmpty || bots.prompt.utf16.count > 4096)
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
  @SineState private var files = false
  @SineState private var confirm = false
  var choices: [SineItem] { model.models.filter { $0["member"] == "codex" } }
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      TextField("Bot 名称", text: $name).sineField()
      TextField("隔离目录名，小写字母、数字、下划线或短横线", text: $slug).sineField()
      Picker("Codex 模型", selection: $selection) {
        Text("请选择").tag("")
        ForEach(choices) { item in Text(verbatim: item["name"]).tag(item["model"]) }
      }
      Text("仅支持能核实账号的 Codex 连接。模型不可用时将暂停任务。").foregroundStyle(Ink.sub)
      Toggle("允许隔离文件读写（L1a）", isOn: $files)
      Text(files ? "完成后在隔离目录保存 result.md 并追加 RUNLOG.md。" : "只在任务库保留回执和回复，不写入工作文件。")
        .foregroundStyle(Ink.sub)
      if !current.id.isEmpty {
        Text("更改目录、权限、账号或模型会撤销在途审批。").foregroundStyle(Ink.warning)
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
                 "slug":slug.trimmed, "files":files, "provider":"codex", "model":selection])
            }
          } message: {
            Text(verbatim: "Codex · " + selection + "\n" + slug + (files ? " · 允许隔离文件读写" : " · 只读"))
          }
      }
    }.onAppear {
      name = current["name"]
      slug = current["slug"]
      files = current["tier"] == "L1A_FILE_IO"
      selection = current["model"]
    }
  }
}
