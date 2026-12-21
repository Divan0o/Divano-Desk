import AppKit
import SwiftUI

struct SineHome: View {
  @ObservedObject var model: SineSession
  var body: some View {
    GeometryReader { box in
      HStack(spacing: 0) {
        SineSidebar(model: model).frame(width: min(268, max(214, box.size.width * 0.218)))
        Rectangle().fill(Ink.hairline).frame(width: 1)
        VStack(spacing: 0) {
          header
          if !model.online {
            HStack {
              Text("连接中断，已有消息不会重发。")
              Button("重新连接") { model.app.restart() }.buttonStyle(QuietButton(hot: true))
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
            if model.state.flag("archived") {
              HStack {
                Image(systemName: "archivebox")
                Text("这段对话已归档").font(.system(size: 16))
                Spacer()
                Button("恢复对话") { model.send("restore", ["id": model.state.id]) }.buttonStyle(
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
      }.font(.system(size: 16)).foregroundStyle(Ink.text).tint(Ink.green)
        .sheet(
          isPresented: Binding(
            get: { model.panel != nil }, set: { value in if !value { model.closePanel() } })
        ) {
          SinePanels(model: model)
        }
    }
  }
  private var header: some View {
    HStack(spacing: 12) {
      if !model.state.id.isEmpty {
        Text(model.state["title"]).font(.system(size: 18, weight: .semibold)).lineLimit(1)
          .truncationMode(.tail).help(model.state["title"])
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
      Spacer()
      if model.showTail {
        SineGlyph("arrow.down.to.line", "回到最新消息") { model.scrollRequest += 1 }
      }
      if model.computer != "电脑" {
        Button {
          model.app.showComputer()
        } label: {
          Label(model.computer, systemImage: "cursorarrow.motionlines")
        }
        .buttonStyle(QuietButton(hot: true)).help("查看电脑操作权限")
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
    }.padding(.horizontal, 28).frame(height: 57)
  }
  private var welcome: some View {
    VStack(spacing: 15) {
      Spacer()
      Text("想和\(model.person["name"])聊什么？")
        .font(.system(size: 29 * min(model.scale, 1.22), weight: .semibold)).multilineTextAlignment(
          .center
        )
        .lineLimit(3).padding(.horizontal, 24)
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
  var body: some View {
    if room.flag("archived") {
      Button("恢复对话") { model.send("restore", ["id": room.id]) }
    } else {
      Button(room.flag("pinned") ? "取消置顶" : "置顶") { change("pinned") }
      Button("重命名…") {
        model.selectedRoom = room
        model.show("rename")
      }
      Button(room.flag("private") ? "取消私密" : "设为私密，不自动归档") { change("private") }
      Button(room.flag("excluded") ? "恢复自动归档" : "排除自动归档") { change("excluded") }
      Divider()
      Button("移到已归档，仅本机") { change("archived") }.disabled(
        room.needsAttention)
    }
    Button("导出对话引用…") { model.send("export", ["id": room.id, "kind": "room"]) }
  }
  func change(_ key: String) {
    model.send("flag", ["id": room.id, "key": key, "value": !room.flag(key)])
  }
}

struct SineSidebar: View {
  @ObservedObject var model: SineSession
  private var list: [SineItem] { model.rooms.filter { $0.flag("archived") == model.archived } }
  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 9) {
        if let logo = LocalIcons.brand {
          Image(nsImage: logo).resizable().aspectRatio(contentMode: .fit).frame(
            width: 31, height: 31)
        } else {
          Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 34, height: 34)
        }
        Text("Sine").font(.system(size: 23, weight: .semibold, design: .rounded))
        Spacer()
        SineGlyph("square.and.pencil", "新对话  ⌘N", size: 18) { model.newRoom() }
      }.padding(.horizontal, 19).frame(height: 62)
      Button {
        model.choosePerson(model.primaryPerson)
      } label: {
        HStack(spacing: 12) {
          PersonFace(
            person: model.primaryPerson, size: 39,
            active: model.rooms.contains {
              $0["assistant"] == model.primary && $0["state"] == "running"
            })
          Text("小弦").font(.system(size: 18, weight: .medium))
          Spacer()
          if model.assistant != model.primary && !model.state.flag("group") {
            Image(systemName: "arrow.uturn.backward").foregroundStyle(Ink.sub)
          }
        }.contentShape(Rectangle())
      }.buttonStyle(.plain).padding(.horizontal, 21).padding(.top, 20).help("和小弦发起新对话")
      HStack {
        Text(model.archived ? "已归档" : "对话").font(.system(size: 15, weight: .medium))
          .foregroundStyle(Ink.sub)
        Spacer()
        if !model.rooms.isEmpty {
          SineGlyph("magnifyingglass", "搜索对话", size: 14) {
            model.show(model.archived ? "archived" : "recent")
          }
        }
      }.padding(.horizontal, 21).padding(.top, 30).padding(.bottom, 7)
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 4) {
          ForEach(list) { r in ConversationLink(model: model, room: r) }
          if list.isEmpty {
            Text(model.archived ? "暂无归档" : "暂无对话").font(.system(size: 15)).foregroundStyle(Ink.sub)
              .frame(maxWidth: .infinity, alignment: .leading).padding(11)
          }
        }.padding(.horizontal, 11)
      }
      Spacer(minLength: 8)
      Button {
        model.archived.toggle()
      } label: {
        HStack(spacing: 11) {
          Image(systemName: model.archived ? "arrow.left" : "archivebox").font(.system(size: 15))
          Text(model.archived ? "最近对话" : "已归档").font(.system(size: 15))
          Spacer()
          if !model.archived {
            let count = model.rooms.filter { $0.flag("archived") }.count
            if count > 0 { Text("\(count)").font(.system(size: 13)).monospacedDigit() }
          }
        }.foregroundStyle(Ink.sub).contentShape(Rectangle())
      }.buttonStyle(.plain).padding(.horizontal, 23).padding(.vertical, 15)
      Rectangle().fill(Ink.hairline).frame(height: 1).padding(.horizontal, 18)
      HStack(spacing: 11) {
        ForEach(model.state.items("quotas")) { q in QuotaButton(model: model, account: q) }
        Spacer(minLength: 4)
        SineGlyph("gearshape", "设置  ⌘,", size: 19) { model.show("settings") }
      }.padding(.horizontal, 17).padding(.vertical, 17)
    }.background(Ink.sidebar)
  }
}

struct ConversationLink: View {
  @ObservedObject var model: SineSession
  let room: SineItem
  @SineState private var hover = false
  var body: some View {
    let selected = room.id == model.state.id
    Button {
      model.select(room.id)
    } label: {
      HStack(spacing: 7) {
        if room.flag("pinned") { Image(systemName: "pin.fill").font(.system(size: 11)) }
        if room.flag("private") { Image(systemName: "lock").font(.system(size: 12)) }
        Text(room["title"]).lineLimit(1).font(
          .system(size: 16 * min(1.14, model.scale), weight: selected ? .medium : .regular))
        Spacer(minLength: 0)
        if room.count("pending") > 0 || room.count("unresolved") > 0 {
          Circle().fill(Color.orange).frame(width: 8, height: 8).help("等待你确认")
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
          selected ? Ink.selected : hover ? Ink.border.opacity(0.34) : .clear,
          in: RoundedRectangle(cornerRadius: 10)
        )
        .contentShape(Rectangle())
    }.buttonStyle(.plain).help(room["title"] + "  ·  " + room["project"])
      .onHover { hover = $0 }.contextMenu { ConversationCommands(model: model, room: room) }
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
      .background(Color.orange.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
      .accessibilityElement(children: .contain)
    }
  }
}
