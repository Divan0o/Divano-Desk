import AppKit
import SwiftUI

struct SineHome: View {
  @ObservedObject var model: SineSession
  var body: some View {
    GeometryReader { box in
      Group {
        if model.studioOpen {
          BotStudio(model: model, bots: model.botSlice)
        } else {
          classic(box)
        }
      }.font(.system(size: 16)).foregroundStyle(Ink.text).tint(Ink.green)
        .sheet(
          isPresented: Binding(
            get: { model.panel != nil }, set: { value in if !value { model.closePanel() } }),
          onDismiss: { if !model.studioOpen && model.canEditDraft && model.panel == nil { model.focus += 1 } }
        ) {
          SinePanels(model: model)
        }
    }
  }
  private func classic(_ box: GeometryProxy) -> some View {
      HStack(spacing: 0) {
        SineSidebar(model: model).frame(width: min(288, max(242, box.size.width * 0.23)))
        Rectangle().fill(Ink.hairline).frame(width: 1)
        VStack(spacing: 0) {
          header
          if !model.online {
            HStack {
              Text("连接中断，正在恢复。不会重发任务或代为审批。")
              Button("重新连接") { model.app.refresh() }.buttonStyle(QuietButton(hot: true))
            }.font(.system(size: 14)).foregroundStyle(Ink.warning).padding(.top, 8)
          }
          VStack(spacing: 0) {
            if model.rows.isEmpty {
              welcome
            } else {
              ConversationStream(model: model).id(model.state.id)
            }
            VStack(spacing: 12) {
              OfflineDraftBar(model: model)
              NoticeBar(model: model)
              if !model.state.flag("archived") && !model.state.flag("readonly") {
                TaskStrip(model: model)
              }
            }.frame(maxWidth: 792).padding(.horizontal, box.size.width < 1020 ? 23 : 39)
              .padding(.top, 12)
          }.frame(maxWidth: .infinity, maxHeight: .infinity)
            .overlay {
              if let menu = model.skillMenu, model.canBrowseSkills {
                GeometryReader { area in
                  ZStack(alignment: .bottom) {
                    Color.clear.contentShape(Rectangle()).onTapGesture { model.cancelSkills() }
                    SkillPalette(model: model, menu: menu, available: area.size.height - 10)
                      .frame(maxWidth: 792, alignment: .leading)
                      .padding(.horizontal, box.size.width < 1020 ? 23 : 39)
                  }.padding(.bottom, 2)
                }
              }
            }
          VStack(spacing: 0) {
            if model.state.flag("archived") && !model.state.flag("readonly") {
              HStack {
                Image(systemName: "archivebox")
                Text("这段对话已归档").font(.system(size: 16))
                Spacer()
                Button("恢复对话") { model.restoreRoom(model.state.id) }.buttonStyle(
                  QuietButton(prominent: true, pad: 15))
              }.card()
            } else if model.state.flag("readonly") {
              HStack {
                Text("仅供查看的历史记录")
                Spacer()
                Button("新对话") { model.newRoom() }
              }.card()
            } else {
              Composer(model: model, compact: box.size.width < 1050)
            }
          }.frame(maxWidth: 792).padding(.horizontal, box.size.width < 1020 ? 23 : 39)
            .padding(.top, 12).padding(.bottom, box.size.height < 655 ? 17 : 28)
        }.frame(maxWidth: .infinity, maxHeight: .infinity).background(Ink.page)
      }
  }
  private var header: some View {
    HStack(spacing: 12) {
      if let contact = model.activeContact {
        let topicTitle = model.currentTopicLabel.or("新话题")
        Button {
          model.showTopics(contact)
        } label: {
          HStack(spacing: 10) {
            ContactFace(contact: contact, size: 32, active: contact.busy)
            VStack(alignment: .leading, spacing: 1) {
              HStack(spacing: 5) {
                Text(contact.name)
                  .font(.system(size: 17, weight: .semibold))
                  .foregroundStyle(Ink.text)
                  .lineLimit(1)
                  .truncationMode(.tail)
                if !model.state.id.isEmpty && model.room.flag("private") {
                  Image(systemName: "lock")
                    .font(.system(size: 11))
                    .foregroundStyle(Ink.sub)
                }
              }
              HStack(spacing: 4) {
                Text(topicTitle)
                  .font(.system(size: 14))
                  .foregroundStyle(Ink.sub)
                  .lineLimit(1)
                  .truncationMode(.tail)
                Image(systemName: "chevron.down")
                  .font(.system(size: 9.5, weight: .semibold))
                  .foregroundStyle(Ink.sub)
              }
            }
          }
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help("查看\(contact.name)的话题")
        .accessibilityLabel("\(contact.name)，\(topicTitle)，查看话题")
        if !model.state.id.isEmpty && !model.state.child("book").empty {
          Button {
            model.show("steps")
          } label: {
            Label("流程", systemImage: "checklist")
          }.buttonStyle(QuietButton(hot: true))
        }
      } else if !model.state.id.isEmpty {
        Text(verbatim: model.currentTopicLabel).font(.system(size: 18, weight: .semibold))
          .lineLimit(1)
          .truncationMode(.tail).help(model.currentTopicLabel)
        if model.room.flag("private") {
          Image(systemName: "lock").font(.system(size: 13)).foregroundStyle(Ink.sub)
        }
        if !model.state.child("book").empty {
          Button {
            model.show("steps")
          } label: {
            Label("流程", systemImage: "checklist")
          }.buttonStyle(QuietButton(hot: true))
        }
      }
      Spacer(minLength: 8)
      TailJumpButton(tail: model.tailSlice) { model.scrollRequest += 1 }
      if model.computer != "电脑" {
        Button {
          model.app.showComputer()
        } label: {
          Label(model.computer, systemImage: "cursorarrow.motionlines")
        }
        .buttonStyle(QuietButton(hot: true)).help("查看电脑操作权限")
      }
      if let contact = model.activeContact {
        Button {
          model.showTopics(contact)
        } label: {
          Label("话题", systemImage: "clock.arrow.circlepath")
        }
        .buttonStyle(QuietButton(pad: 9))
        .help("查看话题")
        .accessibilityLabel("话题")
      }
      if !model.state.id.isEmpty {
        Menu {
          if !model.state.flag("readonly") && !model.state.flag("archived") {
            Button("任务进度…") { model.show("tasks") }
          }
          ConversationCommands(model: model, room: model.room)
        } label: {
          Image(systemName: "ellipsis").font(.system(size: 18)).frame(width: 30, height: 30)
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().accessibilityLabel("对话选项")
      }
    }.padding(.horizontal, 24).frame(height: 60)
  }
  private var welcome: some View {
    VStack(spacing: 15) {
      Spacer()
      Text(model.state.flag("group") ? "想和大家讨论什么？" : "想和\(model.person["name"])聊什么？")
        .font(.system(size: 29 * min(model.scale, 1.22), weight: .semibold)).multilineTextAlignment(
          .center
        )
        .lineLimit(3).padding(.horizontal, 24)
      if model.state.flag("group") {
        Text("写好消息后，选择本轮收件人。").foregroundStyle(Ink.sub)
      }
      if model.online && model.models.isEmpty {
        Button("查看模型连接") { model.show("connections") }.buttonStyle(QuietButton(hot: true))
      }
      Spacer()
    }.frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}
struct ConversationCommands: View {
  @ObservedObject var model: SineSession
  let room: SineItem
  private var isReadOnly: Bool {
    room.flag("readonly") || (room.id == model.state.id && model.state.flag("readonly"))
  }
  var body: some View {
    if !isReadOnly {
      if room.flag("archived") {
        Button("恢复对话") { model.restoreRoom(room.id) }
      } else {
        Button(room.flag("pinned") ? "取消置顶" : "置顶") { change("pinned") }
        Button("重命名…") {
          model.selectedRoom = room
          model.show("rename")
        }
        Button(room.flag("private") ? "取消私密" : "设为私密，不自动归档") { change("private") }
        Button(room.flag("excluded") ? "恢复自动归档" : "排除自动归档") { change("excluded") }
        Divider()
        Button("移到已归档，仅本机") { model.archiveRoom(room.id) }.disabled(
          room.needsAttention)
      }
    }
    if !room.flag("provisional") {
      Button("导出对话引用…") { model.send("export", ["id": room.id, "kind": "room"]) }
    }
  }
  func change(_ key: String) {
    guard !isReadOnly else { return }
    model.send("flag", ["id": room.id, "key": key, "value": !room.flag(key)])
  }
}

private struct TailJumpButton: View {
  @ObservedObject var tail: TailSlice
  let onJump: () -> Void
  var body: some View {
    if tail.showTail {
      SineGlyph("arrow.down.to.line", "回到最新消息", action: onJump)
    }
  }
}

struct SineSidebar: View {
  let model: SineSession
  @ObservedObject private var dir: DirectorySlice
  @SineState private var assistantRevision: UInt64 = 0
  init(model: SineSession) {
    self.model = model
    _dir = ObservedObject(wrappedValue: model.directorySlice)
  }
  var body: some View {
    let directory = dir.directory
    let groups = directory.sections
    let primary = model.primary
    let scale = dir.scale
    let selectedContactID = dir.selectedID.isEmpty
      ? (directory.byId["person:" + model.assistant.or(primary)]?.id ?? "")
      : directory.activeID
    let _ = assistantRevision
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 9) {
        if let logo = LocalIcons.brand {
          Image(nsImage: logo).resizable().aspectRatio(contentMode: .fit).frame(
            width: 31, height: 31)
        } else {
          Image(systemName: "waveform.circle.fill").font(.system(size: 34)).foregroundStyle(Ink.green)
        }
        Text("Sine").font(.system(size: 23, weight: .semibold, design: .rounded))
        Spacer()
        SineGlyph("square.and.pencil", "新话题  ⌘N", size: 18) { model.newRoom() }
      }.padding(.horizontal, 18).frame(height: 60)
      HStack(spacing: 8) {
        SidebarActionButton(title: "新助手", symbol: "plus", accent: true) {
          model.startPerson()
        }
        SidebarActionButton(title: "新群聊", symbol: "person.2", accent: false) {
          model.show("newGroup")
        }
      }.padding(.horizontal, 14).padding(.top, 4)
      SidebarSearchButton {
        model.show("search")
      }.padding(.horizontal, 14).padding(.top, 10).padding(.bottom, 10)
      BotSidebar(rooms: dir, model: model, bots: model.botSlice)
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 3) {
          ForEach(groups) { section in
            Text(verbatim: section.title)
              .font(.system(size: 14, weight: .medium))
              .foregroundStyle(Ink.sub)
              .padding(.horizontal, 10)
              .padding(.top, section.id == groups.first?.id ? 4 : 14)
              .padding(.bottom, 3)
            ForEach(section.contacts) { contact in
              ContactRow(
                model: model,
                contact: contact,
                selected: contact.id == selectedContactID,
                scale: scale,
                editable: ContactRow.isEditable(contact, primary: primary)
              )
            }
          }
          if groups.isEmpty {
            Text("暂无助手或群聊")
              .font(.system(size: 14))
              .foregroundStyle(Ink.sub)
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(.horizontal, 12)
              .padding(.vertical, 14)
          }
        }.padding(.horizontal, 10).padding(.bottom, 10)
      }
      Spacer(minLength: 4)
      Rectangle().fill(Ink.hairline).frame(height: 1).padding(.horizontal, 16)
      VStack(spacing: 2) {
        SidebarFooterLink(title: "全部话题", symbol: "bubble.left.and.bubble.right") {
          model.show("recent")
        }
        SidebarFooterLink(title: "已归档", symbol: "archivebox", badge: directory.archivedCount) {
          model.show("archived")
        }
      }.padding(.horizontal, 10).padding(.vertical, 8)
      Rectangle().fill(Ink.hairline).frame(height: 1).padding(.horizontal, 16)
      HStack(spacing: 11) {
        ForEach(dir.quotas) { q in QuotaButton(model: model, account: q) }
        Spacer(minLength: 4)
        SineGlyph("gearshape", "设置  ⌘,", size: 19) { model.show("settings") }
      }.padding(.horizontal, 17).padding(.vertical, 14)
    }.background(Ink.sidebar)
    .onReceive(model.$assistant) { next in
      if dir.selectedID.isEmpty && model.state.id.isEmpty && model.assistant != next {
        assistantRevision &+= 1
      }
    }
  }
}

private struct SidebarActionButton: View {
  let title: String
  let symbol: String
  let accent: Bool
  let action: () -> Void
  @SineState private var hover = false
  var body: some View {
    Button(action: action) {
      HStack(spacing: 5) {
        Image(systemName: symbol).font(.system(size: 14, weight: .semibold))
        Text(title).font(.system(size: 15, weight: .medium)).lineLimit(1)
      }
      .foregroundStyle(accent ? Ink.inverse : Ink.text)
      .frame(maxWidth: .infinity)
      .frame(height: 34)
      .background(
        accent
          ? Ink.green.opacity(hover ? 0.9 : 1)
          : Ink.border.opacity(hover ? 0.42 : 0.24),
        in: RoundedRectangle(cornerRadius: 9, style: .continuous)
      )
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { hover = $0 }
    .accessibilityLabel(title)
  }
}

private struct SidebarSearchButton: View {
  let action: () -> Void
  @SineState private var hover = false
  var body: some View {
    Button(action: action) {
      HStack(spacing: 7) {
        Image(systemName: "magnifyingglass")
          .font(.system(size: 14, weight: .medium))
          .foregroundStyle(Ink.sub)
        Text("搜助手、群聊或话题")
          .font(.system(size: 13))
          .foregroundStyle(Ink.sub)
          .lineLimit(1)
          .truncationMode(.tail)
        Spacer(minLength: 4)
        Text("⌘K")
          .font(.system(size: 11, weight: .medium))
          .foregroundStyle(Ink.sub.opacity(0.85))
      }
      .padding(.horizontal, 10)
      .frame(height: 32)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(
        hover ? Ink.page : Ink.page.opacity(0.72),
        in: RoundedRectangle(cornerRadius: 9, style: .continuous)
      )
      .overlay(
        RoundedRectangle(cornerRadius: 9, style: .continuous)
          .stroke(hover ? Ink.border : Ink.hairline, lineWidth: 1)
      )
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { hover = $0 }
    .help("搜助手、群聊或话题  ⌘K")
    .accessibilityLabel("搜助手、群聊或话题 ⌘K")
  }
}

struct SidebarFooterLink: View {
  let title: String
  let symbol: String
  var badge: Int = 0
  let action: () -> Void
  @SineState private var hover = false
  var body: some View {
    Button(action: action) {
      HStack(spacing: 10) {
        Image(systemName: symbol).font(.system(size: 14)).frame(width: 18)
        Text(title).font(.system(size: 14)).lineLimit(1)
        Spacer(minLength: 4)
        if badge > 0 {
          Text("\(badge)").font(.system(size: 12)).monospacedDigit().foregroundStyle(Ink.sub)
        }
      }
      .foregroundStyle(Ink.sub)
      .padding(.horizontal, 10)
      .frame(height: 32)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(
        hover ? Ink.border.opacity(0.32) : .clear,
        in: RoundedRectangle(cornerRadius: 8, style: .continuous)
      )
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { hover = $0 }
  }
}

struct ConversationLink: View {
  let model: SineSession
  let room: SineItem
  let selected: Bool
  let scale: CGFloat
  @SineState private var hoverID: String?
  var body: some View {
    Button {
      model.select(room.id)
    } label: {
      HStack(spacing: 7) {
        if room.flag("pinned") { Image(systemName: "pin.fill").font(.system(size: 11)) }
        if room.flag("private") { Image(systemName: "lock").font(.system(size: 12)) }
        if room.flag("archived") { Image(systemName: "archivebox").font(.system(size: 13)) }
        Text(verbatim: room.topicLabel).lineLimit(1).font(
          .system(size: 16 * min(1.14, scale), weight: selected ? .medium : .regular))
        Spacer(minLength: 0)
        if room.count("pending") > 0 || room.count("unresolved") > 0 {
          Circle().fill(Ink.warning).frame(width: 8, height: 8).help("等待你确认")
        } else if room.count("active") > 0 {
          ProgressView().controlSize(.small)
        } else if room.count("openGoals") > 0 {
          Image(systemName: "target").foregroundStyle(Ink.green)
        } else if room.flag("draft") {
          Image(systemName: "pencil").font(.system(size: 14))
        } else if room["state"] == "failed" || room["state"] == "unverified" {
          Image(systemName: "exclamationmark.circle").font(.system(size: 13)).foregroundStyle(
            Ink.warning)
        }
      }.foregroundStyle(selected ? Ink.green : Ink.text)
        .padding(.horizontal, 12).frame(height: 41).frame(maxWidth: .infinity, alignment: .leading)
        .background(
          selected ? Ink.selected : hoverID == room.id ? Ink.border.opacity(0.34) : .clear,
          in: RoundedRectangle(cornerRadius: 10)
        )
        .contentShape(Rectangle())
    }.buttonStyle(.plain).help(
      room.flag("private") ? "私密话题" : room["title"] + "  ·  " + room["project"]
    )
    .onHover { hoverID = $0 ? room.id : nil }
    .onChange(of: room.id) { _, _ in hoverID = nil }
    .contextMenu {
      if !room.id.isEmpty { ConversationCommands(model: model, room: room) }
    }
  }
}

struct OfflineDraftBar: View {
  @ObservedObject var model: SineSession
  var body: some View {
    let ids = model.offlineDraftRoomIDs
    if !ids.isEmpty {
      let hasCurrent = model.hasOfflineDraft(for: model.state.id)
      let otherIDs = ids.filter { $0 != model.state.id }
      HStack(alignment: .center, spacing: 10) {
        Image(systemName: "exclamationmark.circle")
          .accessibilityHidden(true)
        Text(model.offlineDraftStatusText)
          .frame(maxWidth: .infinity, alignment: .leading)
          .fixedSize(horizontal: false, vertical: true)
        if hasCurrent {
          Button("核对离线草稿") {
            model.app.resolveOfflineDraftConflict(for: model.state.id)
          }
          .buttonStyle(QuietButton(hot: true))
          .accessibilityLabel("核对当前对话的离线草稿")
        }
        if !otherIDs.isEmpty {
          Menu {
            ForEach(otherIDs, id: \.self) { id in
              let title = model.offlineDraftDisplayTitle(for: id)
              let target = id.isEmpty ? nil : model.rooms.first(where: { $0.id == id })
              let missing = !id.isEmpty && target == nil
              let isArchived = target?.flag("archived") == true
              let canSwitch = model.online && !model.isSwitching && model.nonce.isEmpty
              if missing {
                Button("放弃「\(title)」离线草稿（对话已移除）") {
                  model.app.resolveOfflineDraftConflict(for: id)
                }
              } else if isArchived {
                Button("核对或放弃「\(title)」（已归档）") {
                  model.app.resolveOfflineDraftConflict(for: id)
                }
                Button("查看「\(title)」") { model.select(id) }
                  .disabled(!canSwitch)
              } else {
                Button("切换到「\(title)」") { model.select(id) }
                  .disabled(!canSwitch)
                Button("核对或放弃「\(title)」") {
                  model.app.resolveOfflineDraftConflict(for: id)
                }
              }
            }
          } label: {
            Text(hasCurrent ? "其他（\(otherIDs.count)）" : "选择原对话")
              .font(.system(size: 14, weight: .medium))
              .foregroundStyle(Ink.green)
              .padding(.vertical, 6).padding(.horizontal, 8)
          }
          .menuStyle(.borderlessButton)
          .fixedSize()
          .accessibilityLabel("选择其他有离线草稿的对话")
        }
      }
      .font(.system(size: 15))
      .foregroundStyle(Ink.warning)
      .padding(12)
      .background(Ink.warning.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
      .accessibilityElement(children: .contain)
    }
  }
}
