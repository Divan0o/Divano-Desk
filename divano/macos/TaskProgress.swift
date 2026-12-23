import SwiftUI

extension SineItem {
  var needsAttention: Bool {
    count("active") + count("pending") + count("unresolved") + count("openGoals") > 0
      || flag("uncertain")
  }
  var progressLabel: String {
    if flag("handled") { return "已处理" }
    if self["state"] == "completed" { return "已完成" }
    return Ink.status(self["state"]).or("待核实")
  }
  var problemOpen: Bool { !self["problem"].isEmpty && !flag("handled") }
}

struct TaskStrip: View {
  @ObservedObject var model: SineSession
  var body: some View {
    let room = model.room
    let goals = model.state.items("goals")
    let line = model.state["summary"]
    let first = goals.first { $0["status"] != "complete" }
    let label = first?.goalSummary ?? (goals.isEmpty ? "" : "目标已完成")
    let show = !line.isEmpty || !label.isEmpty || room.count("pending") > 0
    if show {
      let title = [label, line].filter { !$0.isEmpty }.joined(separator: " · ").or("需要你确认")
      let warning =
        room.count("pending") + room.count("unresolved") > 0 || first?.overBudget == true
      Button {
        model.show("tasks")
      } label: {
        HStack(spacing: 9) {
          Image(
            systemName: warning ? "exclamationmark.circle" : goals.isEmpty ? "person.2" : "target")
          Text(title).font(.system(size: 15, weight: .medium)).lineLimit(1)
          Spacer(minLength: 0)
          Text("核对进度").font(.system(size: 15, weight: .medium)).foregroundStyle(Ink.green)
            .fixedSize()
          Image(systemName: "chevron.right").font(.system(size: 12)).foregroundStyle(Ink.sub)
        }
        .padding(.horizontal, 10).padding(.vertical, 5)
        .foregroundStyle(warning ? Ink.warning : Ink.text).contentShape(Rectangle())
      }.buttonStyle(.plain).help(title)
    }
  }
}

struct TaskPanel: View {
  @ObservedObject var model: SineSession
  var body: some View {
    let rows = model.rows.filter { $0["role"] == "assistant" }
    let last = rows.last?["batch"] ?? ""
    let active = rows.filter {
      $0.id == rows.last?.id || (!last.isEmpty && $0["batch"] == last)
        || $0.flag("canStop") || ["stopping", "waiting"].contains($0["state"])
    }
    let older = rows.filter { item in item.problemOpen && !active.contains { $0.id == item.id } }
    VStack(alignment: .leading, spacing: 16) {
      HStack {
        Text(
          verbatim: model.room.flag("private")
            ? "私密话题" : model.state["summary"].or(model.currentTopicLabel)
        ).fontWeight(.medium).lineLimit(2)
        Spacer()
        Button {
          model.send("reconcile", ["id": model.state.id])
        } label: {
          Label(model.state.flag("reading") ? "核对中" : "核对进度", systemImage: "arrow.clockwise")
        }.buttonStyle(QuietButton(hot: true)).fixedSize()
          .disabled(model.state.flag("reading") || !model.online)
      }
      ForEach(model.state.items("goals")) { g in GoalCard(model: model, goal: g) }
      ForEach(active) { row in progress(row) }
      if !older.isEmpty {
        Text("此前待处理").font(.system(size: 17, weight: .semibold))
        ForEach(older) { row in progress(row) }
      }
      if rows.isEmpty { Text("还没有已发送的任务。").foregroundStyle(Ink.sub) }
    }
  }
  private func progress(_ row: SineItem) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack(spacing: 10) {
        PersonFace(person: row, size: 32, active: row.flag("canStop") && row["state"] != "waiting")
        Text(row["name"]).fontWeight(.semibold).lineLimit(1)
        Text(row.progressLabel).foregroundStyle(row.problemOpen ? Ink.warning : Ink.green)
        Spacer()
        Button(row["state"] == "waiting" ? "去确认" : "定位回复") {
          model.locate(row)
        }.buttonStyle(QuietButton(hot: true))
      }
      if !row["error"].isEmpty {
        Text(verbatim: row["error"]).lineLimit(3).foregroundStyle(Ink.warning)
      } else if !row["body"].isEmpty {
        Text(verbatim: row["body"]).lineLimit(3)
      }
      if row.flag("stale") {
        Text("连接待核实，当前显示上次记录。").foregroundStyle(Ink.warning)
      } else if row.number("checkedAt") > 0 {
        Text("最近核对　" + row.date("checkedAt").formatted(date: .abbreviated, time: .standard))
          .font(.system(size: 14)).foregroundStyle(Ink.sub)
      }
      if !row.strings("followUp").isEmpty {
        DisclosureGroup("助手提到的待办 · 待核实") {
          VStack(alignment: .leading, spacing: 6) {
            ForEach(row.strings("followUp"), id: \.self) { line in
              Text(verbatim: line).textSelection(.enabled)
            }
          }.frame(maxWidth: .infinity, alignment: .leading).padding(.top, 6)
        }.font(.system(size: 15))
      }
      if !row.child("evidence").empty { DeliveryEvidence(model: model, row: row) }
      RowRecovery(model: model, row: row)
    }.frame(maxWidth: .infinity, alignment: .leading).card()
  }
}

struct DeliveryEvidence: View {
  @ObservedObject var model: SineSession
  let row: SineItem
  var body: some View {
    let evidence = row.child("evidence")
    let changes = evidence.count("changed")
    let checks = evidence.count("total")
    let failed = evidence.count("failed")
    let unknown = evidence.count("unavailable")
    let label = [
      changes > 0 ? "\(changes) 个文件" : "",
      checks > 0 ? "\(checks) 条命令" : "", failed > 0 ? "\(failed) 条有异常" : "",
      unknown > 0 ? "\(unknown) 条无退出码" : "",
    ].filter { !$0.isEmpty }.joined(separator: " · ")
    DisclosureGroup {
      VStack(alignment: .leading, spacing: 10) {
        ForEach(evidence.strings("files"), id: \.self) { file in
          Label(file, systemImage: "doc").textSelection(.enabled)
        }
        ForEach(evidence.items("checks")) { item in
          HStack(alignment: .top, spacing: 8) {
            Image(systemName: item.flag("ok") ? "checkmark.circle" : "exclamationmark.triangle")
              .foregroundStyle(item.flag("ok") ? Ink.green : Ink.warning)
            Text(verbatim: item["name"]).font(.system(size: 14, design: .monospaced)).textSelection(
              .enabled
            )
            .frame(maxWidth: .infinity, alignment: .leading)
            Text("退出码 \(item.count("code"))").fixedSize()
          }
        }
        if changes > 60 || checks > 20 { Text("最多列出 60 个文件和最近 20 条命令。") }
        Text("来自工具回执。退出码 0 仅代表该命令正常结束。").foregroundStyle(Ink.sub)
        if row["state"] == "completed" && !row["body"].isEmpty && !model.state.flag("readonly")
          && !model.state.flag("archived")
        {
          Button("请人评审回复…") { model.round("review", source: row) }
            .buttonStyle(QuietButton(hot: true))
        }
      }.padding(.top, 8).frame(maxWidth: .infinity, alignment: .leading)
    } label: {
      Text(label).foregroundStyle(failed > 0 ? Ink.warning : Ink.green)
    }
    .font(.system(size: 15))
  }
}

struct RowRecovery: View {
  @ObservedObject var model: SineSession
  let row: SineItem
  @SineState private var confirmation = ""
  @ViewBuilder var body: some View {
    if !row["stopNote"].isEmpty { Text(row["stopNote"]).foregroundStyle(Ink.sub) }
    if row.flag("handled") {
      Label("已处理", systemImage: "checkmark.circle").font(.system(size: 14)).foregroundStyle(Ink.sub)
    } else if row.problemOpen || row["state"] == "stopping" {
      HStack(spacing: 9) {
        if row.flag("canRepair") {
          Button(row.flag("resumable") ? "继续或补做…" : "准备补做…") {
            model.recoverySource = row
            model.show("repair")
          }.buttonStyle(QuietButton(hot: true))
        }
        if row["state"] == "unverified" || row.flag("stale") || row["state"] == "stopping" {
          Button("核对进度") { model.send("reconcile", ["id": model.state.id]) }
            .buttonStyle(QuietButton(hot: true)).disabled(model.state.flag("reading"))
        }
        if !row["issueToken"].isEmpty {
          Button("标记已处理") { confirmation = row["issueToken"] }.buttonStyle(QuietButton())
        }
      }.disabled(!model.online || !model.nonce.isEmpty)
        .alert(
          "已核实这项任务？",
          isPresented: Binding(
            get: { !confirmation.isEmpty },
            set: { if !$0 { confirmation = "" } }), presenting: confirmation
        ) { token in
          Button("取消", role: .cancel) {}
          Button("已核实，标记已处理") {
            model.send("resolve", ["id": model.state.id, "message": row.id, "token": token])
          }
        } message: { _ in
          Text("只关闭这条提醒。任务可能已产生操作或费用，标记不会撤销这些操作。符合条件后对话可归档。")
        }
    }
  }
}

struct RepairEditor: View {
  @ObservedObject var model: SineSession
  @SineState private var draft = ""
  var body: some View {
    let source = model.recoverySource
    VStack(alignment: .leading, spacing: 14) {
      Text("仅交给 \(source["name"]) · \(source["model"])").fontWeight(.semibold)
      if let row = model.rows.first(where: { $0.id == source.id }),
        row.flag("canRepair"), row["issueToken"] == source["issueToken"]
      {
        if row.flag("resumable") {
          Button("从原服务的中断处继续…") { prepare("resume") }
            .buttonStyle(QuietButton(hot: true))
          Divider()
        }
        Text("只补做未完成的部分").fontWeight(.medium)
        TextField("请写清剩下的任务，避免重复已生效的操作", text: $draft, axis: .vertical)
          .lineLimit(5...14).sineField()
        Text("补做会发起新一轮，可能再次计费。先核对外部操作和已有结果。")
          .foregroundStyle(Ink.warning)
        Button("核对补做内容") { prepare("repair") }
          .buttonStyle(QuietButton(prominent: true, pad: 15)).disabled(draft.trimmed.isEmpty)
      } else {
        Text("原任务已有变化，请重新核对。").foregroundStyle(Ink.warning)
      }
    }.disabled(!model.nonce.isEmpty || !model.online)
  }
  private func prepare(_ mode: String) {
    let row = model.recoverySource
    model.begin(["mode": mode, "message": row.id, "issueToken": row["issueToken"], "text": draft])
  }
}
