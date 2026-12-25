import SwiftUI

struct SkillPalette: View {
  @ObservedObject var model: SineSession
  let menu: SkillMenu
  let available: CGFloat

  private var rowHeight: CGFloat {
    let preferred = min(52, 46 * model.scale)
    return menu.catalog ? 42 : min(preferred, max(40, floor((available - 104) / 6)))
  }
  private var heading: String {
    menu.catalog ? "全部技能" : menu.query.isEmpty ? "常用技能" : "匹配技能"
  }
  private var bodyHeight: CGFloat {
    let contents =
      rowHeight * CGFloat(max(1, model.skillResults.count))
      + (menu.catalog ? CGFloat(BuiltInSkill.groups.count * 34) : 0)
    return min(contents, max(rowHeight, available - (available >= 235 ? 100 : 60)))
  }
  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 6) {
        if menu.catalog {
          SineGlyph("chevron.left", "返回匹配列表", size: 14) { model.toggleCatalog() }
        }
        Text(heading).font(.system(size: 15, weight: .semibold)).foregroundStyle(Ink.sub)
        Spacer(minLength: 0)
        if !menu.catalog {
          Button {
            model.toggleCatalog()
          } label: {
            HStack(spacing: 3) {
              Text("全部技能")
              Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold))
            }
          }.buttonStyle(QuietButton(hot: true))
        }
        if model.staged == nil { ComposerActions(model: model) }
        SineGlyph("slider.horizontal.3", "内置技能设置") { model.show("skills") }
      }.padding(.leading, 14).padding(.trailing, 6).frame(height: 44)
      ScrollViewReader { scroll in
        ScrollView {
          VStack(spacing: 0) {
            if menu.catalog {
              ForEach(BuiltInSkill.groups, id: \.0) { group in
                Text(group.0).font(.system(size: 14, weight: .medium)).foregroundStyle(Ink.sub)
                  .padding(.leading, 14).frame(
                    maxWidth: .infinity, minHeight: 34, alignment: .leading)
                ForEach(group.1) { skill in row(skill) }
              }
            } else if model.skillResults.isEmpty {
              Text("没有匹配的技能").foregroundStyle(Ink.sub).frame(height: rowHeight)
            } else {
              ForEach(model.skillResults) { skill in row(skill) }
            }
          }
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(height: bodyHeight)
        .onChange(of: model.activeSkill) { _, selected in
          if let selected { scroll.scrollTo(selected) }
        }
      }
      if available >= 235 {
        Divider().padding(.horizontal, 10).padding(.top, 6)
        HStack(spacing: 18) {
          Text("↑ ↓ 选择")
          Text("↵ 打开")
          Text("Esc 收起")
          Spacer()
          if menu.catalog {
            Text("上下滚动").foregroundStyle(Ink.sub)
          }
          SineGlyph("xmark", "收起技能", size: 12) { model.cancelSkills() }
        }.font(.system(size: 14)).foregroundStyle(Ink.sub)
          .padding(.leading, 14).padding(.trailing, 5).frame(height: 36)
      }
    }.padding(7).frame(maxWidth: 510)
      .background(Ink.page, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).stroke(Ink.border))
      .shadow(color: .black.opacity(0.12), radius: 17, x: 0, y: 5)
      .accessibilityElement(children: .contain).accessibilityLabel(heading)
  }

  private func row(_ skill: BuiltInSkill) -> some View {
    let current = model.activeSkill == skill
    return Button {
      model.openSkill(skill)
    } label: {
      HStack(spacing: 13) {
        Image(systemName: skill.icon).frame(width: 24)
          .font(.system(size: 18, weight: .medium)).foregroundStyle(current ? Ink.green : Ink.sub)
        Text(skill.title).font(.system(size: min(21, 17 * model.scale), weight: .medium))
          .foregroundStyle(current ? Ink.green : Ink.text)
        Spacer()
        Text(verbatim: skill.command).font(.system(size: 14, design: .monospaced))
          .foregroundStyle(current ? Ink.green : Ink.sub)
      }
      .padding(.horizontal, 16).frame(height: rowHeight)
      .background(current ? Ink.selected : Color.clear, in: RoundedRectangle(cornerRadius: 12))
      .contentShape(Rectangle())
    }.buttonStyle(.plain).focusable(false).id(skill)
      .accessibilityLabel(skill.title + " " + skill.command)
      .accessibilityAddTraits(current ? [.isSelected] : [])
      .onContinuousHover { phase in
        if case .active = phase, !current, let index = model.skillResults.firstIndex(of: skill) {
          model.skillMenu?.index = index
        }
      }
  }
}

struct SkillSettings: View {
  @ObservedObject var model: SineSession
  var favorites: [BuiltInSkill] { model.skillPreferences.favorites }
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Text("常用技能").font(.system(size: 18, weight: .semibold))
        Text("\(favorites.count) / 6").foregroundStyle(Ink.sub).monospacedDigit()
        Spacer()
        Button("恢复默认顺序") { model.skillPreferences.resetFavorites() }
          .buttonStyle(QuietButton(hot: true))
      }
      VStack(spacing: 0) {
        ForEach(favorites + BuiltInSkill.allCases.filter { !favorites.contains($0) }) { item in
          favorite(item)
        }
      }
      Divider()
      BotSkillList(model: model, bots: model.botSlice)
      Text("上下文管理").font(.system(size: 18, weight: .semibold)).padding(.top, 2)
      Toggle("在输入框显示用量环", isOn: $model.skillPreferences.showMeter).toggleStyle(.switch)
      HStack {
        Text("用量提醒")
        Spacer()
        Picker("用量提醒", selection: $model.skillPreferences.reminder) {
          Text("80%").tag(80)
          Text("90%").tag(90)
          Text("关闭").tag(0)
        }.labelsHidden().frame(width: 146)
      }.help("仅按服务实际回报的百分比变色，不自动精简或切换会话")
      HStack {
        Text("API 默认历史")
        Spacer()
        Picker("API 默认历史", selection: $model.skillPreferences.history) {
          ForEach([3, 6, 12], id: \.self) { limit in Text("最近 \(limit) 轮").tag(limit) }
        }.labelsHidden().frame(width: 146)
      }.help("仅第三方 API 使用。每轮可在上下文中单独调整")
    }
  }
  private func favorite(_ item: BuiltInSkill) -> some View {
    let chosen = favorites.contains(item)
    return HStack(spacing: 12) {
      Toggle(
        item.title,
        isOn: Binding(
          get: { model.skillPreferences.favorites.contains(item) },
          set: { model.skillPreferences.set(item, enabled: $0) }
        )
      ).toggleStyle(.checkbox).labelsHidden().accessibilityLabel("常用 · " + item.title)
        .disabled(chosen ? favorites.count <= 1 : favorites.count >= 6)
      Image(systemName: item.icon).foregroundStyle(chosen ? Ink.green : Ink.sub).frame(width: 22)
      Text(item.title)
      Spacer()
      Text(verbatim: item.command).font(.system(size: 14, design: .monospaced)).foregroundStyle(
        Ink.sub)
      HStack(spacing: 2) {
        if chosen {
          SineGlyph("chevron.up", "上移" + item.title, size: 13) {
            model.skillPreferences.move(item, by: -1)
          }
          .disabled(favorites.first == item)
          SineGlyph("chevron.down", "下移" + item.title, size: 13) {
            model.skillPreferences.move(item, by: 1)
          }
          .disabled(favorites.last == item)
        }
      }.frame(width: 66)
    }.frame(height: 36)
  }
}

struct BotSkillEditor: View {
  let model: SineSession
  @ObservedObject var bots: BotSlice
  let initial: SkillDraft.BotSteps

  var body: some View {
    if let draft = Binding($bots.draft), draft.wrappedValue.jobId == initial.jobId {
      VStack(alignment: .leading, spacing: 8) {
        Text("技能草案").fontWeight(.medium)
        TextField("技能名称", text: draft.title).sineField()
        TextField("确认可复用的步骤", text: draft.steps, axis: .vertical).lineLimit(3...12).sineField()
        Text("仅允许审批后发送文字。请移除单次任务的私密细节。").foregroundStyle(Ink.sub)
        HStack {
          Button("放弃") { bots.draft = nil }
          Button("核对权限并保存") { bots.send(model, "skills.save", draft.wrappedValue.fields) }
            .disabled(!draft.wrappedValue.canSave)
        }
      }.card(Ink.chip)
    }
  }
}

private struct BotSkillList: View {
  let model: SineSession
  @ObservedObject var bots: BotSlice
  var body: some View {
    if !bots.skills.isEmpty {
      Text("Bot 技能").font(.headline)
      ForEach(bots.skills) { skill in
        Button {
          bots.selectedBot = skill["botId"]
          model.show("bots")
        } label: {
          Label(skill["title"], systemImage: "clock.arrow.circlepath")
        }.buttonStyle(QuietButton())
      }
      Divider()
    }
  }
}
