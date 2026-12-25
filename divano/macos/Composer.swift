import SwiftUI

struct Composer: View {
  @ObservedObject var model: SineSession
  let compact: Bool
  @SineState private var height: CGFloat = 48
  private var font: CGFloat { 17 * model.scale }
  var picking: Bool { model.skillMenu != nil }
  var ready: Bool {
    if picking {
      if model.draft.isEmpty && model.staged == nil,
        model.skillMenu?.isSystemRootCommand == true
      {
        return model.online && !model.isSwitching && model.nonce.isEmpty
          && !model.state.flag("archived") && !model.state.flag("readonly")
          && !model.projectInfo.empty && (model.state.flag("group") || !model.model.empty)
      }
      return model.activeSkill != nil
    }
    return model.staged == nil ? model.canSend : model.canBrowseSkills
  }
  var sendTitle: String {
    if picking {
      if model.draft.isEmpty && model.staged == nil,
        model.skillMenu?.isSystemRootCommand == true
      {
        return "发送"
      }
      if let active = model.activeSkill { return "打开" + active.title }
      return "打开技能"
    }
    if model.staged != nil { return "重新核对技能草稿" }
    if !model.replyToCard.isEmpty { return "核对卡片答复的接收人" }
    return model.state.flag("group") ? "核对本轮分工" : "发送"
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      if !model.replyToCard.isEmpty && model.staged == nil {
        HStack(spacing: 8) {
          Label("卡片答复 · 清空或转为普通草稿才解绑", systemImage: "person.crop.circle.badge.checkmark")
            .font(.system(size: 14)).foregroundStyle(Ink.sub)
          Spacer(minLength: 0)
          Button("转为普通草稿") {
            model.detachCardDraft()
          }.buttonStyle(QuietButton())
            .font(.system(size: 13))
            .disabled(!model.canEditDraft)
        }
      }
      if model.isSwitching {
        Label("正在切换对话…", systemImage: "arrow.triangle.2.circlepath")
          .font(.system(size: 14)).foregroundStyle(Ink.sub).accessibilityLabel("正在切换对话")
      }
      if !model.canPickProject && !model.projectInfo.flag("scratch") {
        Label(model.projectInfo["name"].or("项目不可用"), systemImage: "folder")
          .font(.system(size: 14)).foregroundStyle(Ink.sub).help(model.projectInfo["workspaceRoot"])
      }
      if let staged = model.staged {
        HStack(spacing: 6) {
          Button {
            model.editStage()
          } label: {
            Label(staged.label, systemImage: staged.skill.icon).lineLimit(1).help(staged.label)
          }.buttonStyle(QuietButton(hot: true))
          SineGlyph("xmark", "移除本轮技能，恢复原草稿") { model.clearStage() }
          Spacer()
          Text(staged.needsRecheck ? "范围已变化 · 请重新核对" : "仅本次 · 待核对")
            .font(.system(size: 14)).foregroundStyle(staged.needsRecheck ? Ink.warning : Ink.sub)
        }.disabled(
          !model.nonce.isEmpty || picking || model.isSwitching
            || model.state.flag("archived") || model.state.flag("readonly"))
      } else if !model.state.flag("group") && !model.context.direct.empty {
        HStack(spacing: 6) {
          Button {
            model.openContext()
          } label: {
            Label(contextSummary(model.context.direct), systemImage: "rectangle.stack.badge.plus")
          }.buttonStyle(QuietButton(hot: true))
          SineGlyph("xmark", "取消本轮交接，已保存的固定内容仍然保留") { model.dropContext() }
        }.disabled(
          !model.nonce.isEmpty || model.isSwitching
            || model.state.flag("archived") || model.state.flag("readonly"))
      }
      ZStack(alignment: .topLeading) {
        if model.composerText.isEmpty {
          Text(
            model.staged?.skill == .handoff
              ? "补充交接任务后再核对…"
              : model.staged != nil || model.state.flag("group")
                ? "写下本轮任务…" : "给\(model.person["name"])发消息…"
          )
          .font(.system(size: font)).foregroundStyle(Ink.sub.opacity(0.78)).padding(.top, 3)
          .allowsHitTesting(false)
        }
        if model.skillMenu?.command == "/" {
          Text("搜索技能…").font(.system(size: font)).foregroundStyle(Ink.sub.opacity(0.8))
            .padding(.leading, font * 0.74).padding(.top, 3).allowsHitTesting(false)
        }
        SineEditor(model: model, height: $height, fontSize: font)
      }.frame(height: height)
      HStack(spacing: compact ? 8 : 13) {
        Button {
          model.toggleSkills()
        } label: {
          Image(systemName: picking ? "xmark" : "plus").font(.system(size: 18, weight: .medium))
            .foregroundStyle(picking ? Ink.green : Ink.text)
            .frame(width: 32, height: 32).background(
              picking ? Ink.selected : Ink.chip, in: Circle())
        }.buttonStyle(.plain).help(picking ? "收起技能  Esc" : "内置技能与更多工具  /")
          .accessibilityLabel(picking ? "收起技能" : "内置技能与更多工具")
          .disabled(!model.canBrowseSkills)
        if model.staged != nil {
          Button {
            model.editStage()
          } label: {
            Label("核对并编辑", systemImage: "square.and.pencil")
          }
          .buttonStyle(QuietButton(hot: true)).disabled(picking || !model.canBrowseSkills)
        } else if model.state.flag("group") {
          Button {
            model.round("both")
          } label: {
            Label("选助手与分工", systemImage: "person.2")
          }
          .buttonStyle(QuietButton(hot: true)).disabled(!model.canBrowseSkills)
        } else {
          ModelPicker(
            models: model.models,
            selected: Binding(get: { model.modelID }, set: { model.chooseModel($0) }),
            effort: Binding(get: { model.effort }, set: { model.chooseEffort($0) }),
            compact: compact
          )
          .disabled(
            !model.online || !model.nonce.isEmpty || model.isSwitching
              || model.state.flag("archived") || model.state.flag("readonly"))
        }
        Spacer(minLength: 0)
        if model.canPickProject && model.staged == nil {
          Menu {
            ForEach(model.state.items("projects")) { p in
              Button {
                model.chooseProject(p.id)
              } label: {
                if p.id == model.project {
                  Label(p["name"], systemImage: "checkmark")
                } else {
                  Text(p["name"])
                }
              }
            }
            Divider()
            Button("选择项目文件夹…") { model.selectProject() }
          } label: {
            HStack(spacing: 4) {
              Image(systemName: "folder")
              if !compact || !model.projectInfo.flag("scratch") {
                Text(model.projectInfo["name"].or("选择项目")).lineLimit(1).truncationMode(.middle)
              }
            }.font(.system(size: 14)).foregroundStyle(Ink.sub).frame(
              maxWidth: 138, alignment: .trailing)
          }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize(
            horizontal: true, vertical: true
          )
          .help(model.projectInfo.flag("scratch") ? "临时工作区" : model.projectInfo["workspaceRoot"])
          .accessibilityLabel("选择项目")
          .disabled(
            !model.online || !model.nonce.isEmpty || model.isSwitching
              || model.state.flag("archived") || model.state.flag("readonly"))
        }
        if !model.state.flag("group") && model.skillPreferences.showMeter && model.staged == nil {
          ContextButton(model: model)
        }
        Button {
          model.sendMessage()
        } label: {
          Image(
            systemName: picking
              ? "return"
              : model.staged != nil
                ? "chevron.right" : model.state.flag("group") ? "person.2.fill" : "arrow.up"
          ).font(
            .system(size: 18, weight: .semibold)
          )
          .frame(width: 36, height: 36).foregroundStyle(Color.white)
          .background(ready ? Ink.onGreen : Ink.onGreen.opacity(0.42), in: Circle())
        }.buttonStyle(.plain).disabled(!ready)
          .help(sendTitle + "  ↩︎").accessibilityLabel(sendTitle)
      }
    }.padding(.horizontal, 18).padding(.top, 17).padding(.bottom, 13)
      .background(Ink.page, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 22, style: .continuous).stroke(Ink.border, lineWidth: 1)
      )
      .shadow(color: Color.black.opacity(0.045), radius: 10, x: 0, y: 3)
  }
}

struct ComposerActions: View {
  @ObservedObject var model: SineSession
  var body: some View {
    Menu {
      if model.canPickBlankAssistant {
        Menu("和谁聊") {
          ForEach(model.people.filter { !$0.flag("unbound") }) { p in
            Button {
              model.cancelSkills()
              model.choosePerson(p)
            } label: {
              if model.assistant == p.id {
                Label(p["name"], systemImage: "checkmark")
              } else {
                Text(p["name"])
              }
            }
          }
        }
      }
      if model.canPickProject {
        Button("选择项目文件夹…") {
          model.cancelSkills()
          model.selectProject()
        }
      }
      if !model.state.flag("group") {
        Menu("内置安装检查") {
          Button("Antigravity") { model.inspect("antigravity") }
          Button("Codex CLI") { model.inspect("codex") }
        }
        Button("上下文与交接…") { model.openContext() }
        Button("预览消息与记忆") {
          model.cancelSkills()
          model.sendMessage(preview: true)
        }.disabled(!model.canSend)
        if model.canUseMemory(model.assistant) {
          Button("助手记忆…") { model.saveMemory(model.assistant) }
        }
      }
      Divider()
      Button("持续目标…") {
        guard !model.blocksDirectContext(for: .goal) else { return }
        guard model.replyToCard.isEmpty else {
          model.note(SineSession.cardDraftBusyMessage, temporary: true)
          return
        }
        model.goalSeed = ""
        model.goalCommandDraft = ""
        model.goalCommandRevision = ""
        model.show("goal")
      }
      Button("选择多人或分开写…") { model.round("both") }
      Button("请主持拆分…") { model.round("outline") }
      if !model.rows.isEmpty {
        Button("请主持汇总…") { model.round("digest") }
        Button("交叉评审…") { model.round("review") }
      }
      Button("团队与流程…") { model.show("teams") }
      Button("管理助手…") { model.show("people") }
      Divider()
      Button("本地知识库…") {
        model.cancelSkills()
        model.app.showKnowledge()
      }
      Button("安全表单…") {
        model.cancelSkills()
        model.app.showPrivateForm()
      }
      Button("电脑操作与权限…") {
        model.cancelSkills()
        model.app.showComputer()
      }
      Button("应用体检与升级…") {
        model.cancelSkills()
        model.app.showMaintenance()
      }
    } label: {
      HStack(spacing: 3) {
        Text("更多工具").font(.system(size: 14, weight: .medium))
        Image(systemName: "chevron.down").font(.system(size: 10, weight: .semibold))
      }.foregroundStyle(Ink.sub)
    }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().help("助手、协作和工具")
      .accessibilityLabel("更多工具").disabled(
        !model.online || !model.nonce.isEmpty || model.isSwitching
          || model.state.flag("archived") || model.state.flag("readonly"))
  }
}
