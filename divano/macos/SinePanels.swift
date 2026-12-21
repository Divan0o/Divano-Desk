import AppKit
import SwiftUI

struct SinePanels: View {
  @ObservedObject var model: SineSession
  private let titles = [
    "context": "上下文", "skills": "内置技能",
    "settings": "设置", "connections": "模型连接", "api": "添加第三方 API", "people": "我的助手",
    "assistant": "助手设置", "tasks": "任务进度", "goal": "持续目标", "repair": "接着做",
    "teams": "团队与流程", "team": "编辑团队", "grants": "项目授权", "archive": "七天归档", "memory": "助手记忆",
    "round": "协作", "confirm": "核对本轮", "recent": "最近对话", "archived": "已归档", "running": "进行中",
    "oldDrafts": "旧版未发送的草稿", "steps": "本轮流程", "rename": "重命名",
  ]
  var id: String { model.panel?.id ?? "" }
  var back: String? {
    [
      "connections": "settings", "api": "connections", "people": "settings", "assistant": "people",
      "teams": "settings", "skills": "settings",
      "oldDrafts": "settings", "team": "teams", "grants": "settings", "archive": "settings",
    ][id]
  }
  var body: some View {
    let usable = NSScreen.main?.visibleFrame.size ?? NSSize(width: 1100, height: 800)
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 7) {
        if let back { SineGlyph("chevron.left", "返回") { model.show(back) } }
        Text(
          (id == "round"
            ? model.roundSkill?.title : id == "context" ? model.context.skill?.title : nil)
            ?? titles[id] ?? "Sine"
        ).font(.system(size: 21, weight: .semibold))
        Spacer()
        SineGlyph("xmark", "关闭") { model.closePanel() }.keyboardShortcut(.cancelAction)
      }.padding(.horizontal, 21).padding(.vertical, 15)
      Divider()
      if !model.message.isEmpty || !model.notice.isEmpty {
        NoticeBar(model: model).padding(.horizontal, 24).padding(.top, 12)
      }
      if id == "context" {
        ContextPanel(model: model)
      } else {
        ScrollView {
          content.id(id).padding(24).frame(maxWidth: .infinity, alignment: .leading)
        }.frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }.font(.system(size: 16)).foregroundStyle(Ink.text).background(Ink.page).tint(Ink.green)
      .frame(width: min(670, usable.width - 100), height: min(650, usable.height - 120))
      .interactiveDismissDisabled(id == "confirm" || id == "context" || !model.nonce.isEmpty)
  }
  @ViewBuilder var content: some View {
    switch id {
    case "tasks": TaskPanel(model: model)
    case "goal": GoalEditor(model: model)
    case "repair": RepairEditor(model: model)
    case "settings": settings
    case "skills": SkillSettings(model: model)
    case "connections": ConnectionList(model: model)
    case "api": ConnectionEditor(model: model)
    case "round": CollaborationPanel(model: model)
    case "confirm": RoundReview(model: model)
    case "people": PersonList(model: model)
    case "assistant": PersonEditor(model: model)
    case "teams": TeamList(model: model)
    case "team": TeamEditor(model: model)
    case "grants": grants
    case "archive": ArchivePanel(model: model)
    case "oldDrafts": oldDrafts
    case "memory": MemoryEditor(model: model)
    case "steps": steps
    case "running", "recent", "archived": ConversationList(model: model, mode: id)
    case "rename": RenamePanel(model: model)
    default: EmptyView()
    }
  }
  private var oldDrafts: some View {
    VStack(alignment: .leading, spacing: 16) {
      Text("原始记录仍留在本机。标记已处理后，对应对话才会参与七天归档。").foregroundStyle(Ink.sub)
      if model.state.items("oldDrafts").isEmpty { Text("草稿均已处理。") }
      ForEach(model.state.items("oldDrafts")) { draft in
        VStack(alignment: .leading, spacing: 8) {
          Text(draft["title"]).fontWeight(.medium)
          if draft.flag("attachment") { Text("附件引用保留在旧版记录里。").foregroundStyle(Ink.warning) }
          if model.oldDraft.id == draft.id {
            Text(verbatim: model.oldDraft["text"]).textSelection(.enabled).fixedSize(
              horizontal: false, vertical: true)
            Button("标记已处理") {
              model.send("oldDraft", ["id": draft.id, "reviewed": true])
              model.oldDraft = SineItem()
            }
          } else {
            Button("查看草稿") { model.send("oldDraft", ["id": draft.id]) }
          }
        }.card()
      }
    }
  }
  private var settings: some View {
    VStack(alignment: .leading, spacing: 11) {
      let drafts = model.state.items("oldDrafts")
      if !drafts.isEmpty {
        panelLink("square.and.pencil", "旧版未发送的草稿", "oldDrafts", String(drafts.count))
      }
      panelLink("person.crop.circle", "我的助手", "people")
      panelLink("point.3.connected.trianglepath.dotted", "模型连接", "connections")
      panelLink("person.2", "团队与流程", "teams")
      panelLink("square.grid.2x2", "内置技能", "skills", "输入 / 打开")
      panelLink("checkmark.shield", "项目授权", "grants", String(model.state.items("grants").count))
      panelLink("archivebox", "七天归档", "archive", model.archiveConsent == nil ? "关闭" : "已开启")
      Divider().padding(.vertical, 4)
      panelLink(
        "cursorarrow.motionlines", "电脑操作与权限", "computer",
        model.computer == "电脑" ? "逐次询问" : model.computer)
      panelLink("lock.rectangle", "安全表单", "form")
      panelLink("books.vertical", "本地知识库", "notes")
      panelLink("waveform.path.ecg", "应用体检与升级", "health")
      HStack {
        Text(
          "Sine "
            + (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
              ?? "")
        )
        .font(.system(size: 14)).foregroundStyle(Ink.sub)
        Spacer()
        Button("导入对话…") { model.importFile(team: false) }.buttonStyle(QuietButton(hot: true))
        Button("使用说明") { model.app.manual() }.buttonStyle(QuietButton(hot: true))
      }.padding(.top, 6)
    }
  }
  func panelLink(_ icon: String, _ name: String, _ id: String, _ detail: String = "") -> some View {
    Button {
      if ["notes", "computer", "form", "health"].contains(id) {
        model.jump(id)
      } else {
        model.show(id)
      }
    } label: {
      HStack(spacing: 12) {
        Image(systemName: icon).font(.system(size: 17)).foregroundStyle(Ink.green).frame(width: 23)
        Text(name)
        Spacer()
        if !detail.isEmpty { Text(detail).foregroundStyle(Ink.sub).font(.system(size: 14)) }
        Image(systemName: "chevron.right").font(.system(size: 12)).foregroundStyle(Ink.sub)
      }.padding(.vertical, 8).padding(.horizontal, 9).contentShape(Rectangle())
    }.buttonStyle(.plain)
  }
  private var grants: some View {
    VStack(alignment: .leading, spacing: 16) {
      Text("长期授权仅用于 Sine 的内置安装检查。服务商和 macOS 的授权仍在原处管理。").foregroundStyle(Ink.sub)
      if model.state.items("grants").isEmpty { Text("还没有长期授权。").card() }
      ForEach(model.state.items("grants")) { g in
        HStack {
          VStack(alignment: .leading, spacing: 6) {
            Text((Ink.letters[g["target"]] ?? "") + " 安装检查").fontWeight(.semibold)
            Text(g["assistant"] + " · " + (Ink.letters[g["member"]] ?? "") + " · " + g["project"])
            Text(g["path"]).font(.system(size: 14)).foregroundStyle(Ink.sub).textSelection(.enabled)
          }
          Spacer()
          Button("撤销") { model.send("revoke", ["grant": g.id]) }.buttonStyle(QuietButton(hot: true))
        }.card()
      }
    }
  }
  private var steps: some View {
    let book = model.state.child("book")
    let checked = model.state.raw["checked"] as? [Int] ?? []
    return VStack(alignment: .leading, spacing: 16) {
      Text(book["name"]).font(.system(size: 19, weight: .semibold))
      ForEach(Array(book.strings("steps").enumerated()), id: \.offset) { i, name in
        Toggle(
          name,
          isOn: Binding(
            get: { checked.contains(i) },
            set: { on in
              model.send(
                "steps",
                ["id": model.state.id, "checked": on ? checked + [i] : checked.filter { $0 != i }])
            }))
      }
      Text("验收标准").fontWeight(.semibold)
      Text(book["acceptance"]).textSelection(.enabled)
    }
  }
}

struct ConversationList: View {
  @ObservedObject var model: SineSession
  let mode: String
  @SineState private var text = ""
  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      TextField("搜索标题", text: $text).sineField()
      let entries = model.rooms.filter { room in
        (mode == "running"
          ? room.needsAttention
          : room.flag("archived") == (mode == "archived"))
          && (text.isEmpty || room["title"].localizedCaseInsensitiveContains(text))
      }
      if entries.isEmpty { Text("没有匹配的对话").foregroundStyle(Ink.sub).padding(.top, 20) }
      ForEach(entries) { r in ConversationLink(model: model, room: r) }
    }
  }
}
struct RenamePanel: View {
  @ObservedObject var model: SineSession
  @SineState private var text = ""
  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      TextField("对话名称", text: $text).sineField()
      Button("保存") {
        model.send("rename", ["id": model.selectedRoom.id, "title": text])
        model.panel = nil
      }
      .buttonStyle(QuietButton(prominent: true)).disabled(text.trimmed.isEmpty || text.count > 100)
      .keyboardShortcut(.defaultAction)
    }.onAppear { text = model.selectedRoom["title"] }
  }
}

struct ArchivePanel: View {
  @ObservedObject var model: SineSession
  @SineState private var summary = false
  @SineState private var excluded = Set<String>()
  private static let genericBlockReason = "可能含敏感信息或附件，保留在本机。"
  private static let genericError = ArchiveFailure.other.message
  private static let blockReasons: Set<String> = [
    "含笔记引用或安全表单",
    "含凭据或密钥特征",
    "含命令行或证书头",
    "含附件或内嵌资源",
    "含本机文件路径",
    "含电话、号码或邮箱",
    "含验证码特征",
  ]
  private static let currentErrorMessages: Set<String> = Set(ArchiveFailure.allCases.map(\.message))
  private static let legacyErrorMappings: [String: String] = [
    "归档文件或目录权限已变化，请恢复为仅本人可读写（0600 或 0400）后重试。原对话已保留。":
      ArchiveFailure.permissions.message,
    "归档文件内容已被修改或与记录不一致，已停止覆盖。原对话已保留。":
      ArchiveFailure.changed.message,
    "归档未完成，原对话已保留。可在设置中重试。":
      ArchiveFailure.other.message,
  ]
  private static func displayReason(_ value: String) -> String {
    blockReasons.contains(value) ? value : genericBlockReason
  }
  static func displayError(_ value: String) -> String {
    if currentErrorMessages.contains(value) { return value }
    return legacyErrorMappings[value] ?? genericError
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 17) {
      HStack {
        Text("超过 168 小时无新消息或结果").font(.system(size: 18, weight: .semibold))
        Spacer()
        Text(model.archiveConsent == nil ? "未开启" : "已开启").foregroundStyle(Ink.green)
      }
      Text("只在本机写入 Markdown，回读成功才移出最近列表。置顶、私密、草稿和未结束的对话会跳过。").fixedSize(
        horizontal: false, vertical: true)
      if model.choosingArchive {
        ProgressView("核对知识库…")
      } else if let folder = model.archiveRoot {
        VStack(alignment: .leading, spacing: 8) {
          Text("仅可新增到下面的月份目录").fontWeight(.medium)
          Text(verbatim: folder.root + "/raw/inbox/Sine/YYYY-MM/").textSelection(.enabled).font(
            .system(size: 14))
          Text("笔记不自动加入助手记忆。其他获准读取此库的工具可以看到笔记。").foregroundStyle(Ink.warning).font(
            .system(size: 14)
          )
          .fixedSize(horizontal: false, vertical: true)
        }.frame(maxWidth: .infinity, alignment: .leading).card()
        Picker("保存内容", selection: $summary) {
          Text("脱敏问答与摘要").tag(false)
          Text("仅摘要").tag(true)
        }.pickerStyle(.segmented)
        let candidates = model.state.items("candidates")
        Text("本次预览 · \(candidates.count) 段").font(.system(size: 17, weight: .semibold))
        if candidates.isEmpty { Text("现在没有到期的对话。").foregroundStyle(Ink.sub) }
        ForEach(candidates) { r in
          HStack {
            VStack(alignment: .leading, spacing: 6) {
              Text(r["title"]).lineLimit(2)
              if r.flag("blocked") {
                Text(Self.displayReason(r["reason"])).foregroundStyle(Ink.warning).font(
                  .system(size: 14))
              }
              if !r["error"].isEmpty {
                Text(Self.displayError(r["error"])).foregroundStyle(Ink.warning).font(
                  .system(size: 14))
              }
            }
            Spacer()
            Toggle(
              "排除",
              isOn: Binding(
                get: { excluded.contains(r.id) },
                set: { v in
                  if v { excluded.insert(r.id) } else { excluded.remove(r.id) }
                })
            ).toggleStyle(.checkbox)
          }.card()
        }
        HStack {
          Button(model.archiveConsent == nil ? "授权并开启归档" : "保存设置并复查") {
            model.enableArchive(summary, exclude: excluded)
          }
          .buttonStyle(QuietButton(prominent: true, pad: 13))
          if model.archiveConsent != nil {
            Button("重试归档") { model.send("scan") }.buttonStyle(QuietButton(hot: true))
          }
        }
      } else {
        Text("请先选择本地知识库文件夹，再核对归档权限。").foregroundStyle(Ink.sub)
        Button("打开本地知识库") { model.jump("notes") }.buttonStyle(QuietButton(hot: true))
      }
      if model.archiveConsent != nil {
        Button("关闭自动归档") { model.disableArchive() }.buttonStyle(QuietButton())
      }
    }.onAppear { summary = model.archiveConsent?.summary ?? false }
  }
}
