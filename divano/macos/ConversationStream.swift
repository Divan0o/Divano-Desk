import AppKit
import SwiftUI
import SineCards

struct ConversationStream: View {
  let model: SineSession
  @ObservedObject private var stream: StreamSlice
  @SineState private var following = true
  init(model: SineSession) {
    self.model = model
    _stream = ObservedObject(wrappedValue: model.streamSlice)
  }
  var body: some View {
    ScrollViewReader { proxy in
      GeometryReader { bounds in
        VStack(spacing: 0) {
          ScrollView {
            LazyVStack(alignment: .leading, spacing: 27) {
              if stream.earlier > 0 {
                Button("加载较早的消息") { model.send("earlier") }.buttonStyle(QuietButton(hot: true))
              }
              ForEach(stream.rows) { row in
                ChatRow(
                  model: model,
                  stream: stream,
                  cardGeneration: stream.cardGeneration,
                  row: row,
                  roomID: stream.roomID,
                  readonly: stream.readonly,
                  archived: stream.archived,
                  isGroup: stream.isGroup,
                  scale: stream.scale,
                  computerBeat: stream.computerBeat,
                  canRemember: stream.memoryOwners.contains(row["owner"])
                ).id(row.id)
              }
              Color.clear.frame(height: 1).id("bottom")
                .background(
                  GeometryReader { g in
                    Color.clear.preference(
                      key: BottomMark.self, value: g.frame(in: .named("chat")).minY)
                  })
            }.padding(.vertical, 12).frame(maxWidth: 774).padding(.horizontal, 29).frame(
              maxWidth: .infinity)
          }.coordinateSpace(name: "chat")
            .onPreferenceChange(BottomMark.self) { y in
              if y > 0 {
                following = y <= bounds.size.height + 128
              } else if y == -1 {
                following = false
              }
            }
            .onChange(of: following) { _, tracking in model.showTail = !tracking }
        }
      }.onAppear {
        let target = stream.focusReply
        let roomID = stream.roomID
        let token = stream.focusReplyToken
        DispatchQueue.main.async {
          if target.isEmpty {
            if model.state.id == roomID { proxy.scrollTo("bottom", anchor: .bottom) }
          } else if model.consumeFocusReply(target, roomID: roomID, token: token) {
            following = false
            proxy.scrollTo(target, anchor: .top)
          }
        }
      }
      .onChange(of: stream.tailKey) { _, _ in
        let roomID = stream.roomID
        if following {
          DispatchQueue.main.async {
            if model.state.id == roomID { proxy.scrollTo("bottom", anchor: .bottom) }
          }
        }
      }.onChange(of: stream.focusReplyToken) { _, token in
        let id = stream.focusReply
        let roomID = stream.roomID
        guard !id.isEmpty else { return }
        following = false
        DispatchQueue.main.async {
          guard model.consumeFocusReply(id, roomID: roomID, token: token) else { return }
          following = false
          proxy.scrollTo(id, anchor: .top)
        }
      }.onChange(of: stream.scrollRequest) { _, _ in
        let roomID = stream.roomID
        following = true
        DispatchQueue.main.async {
          if model.state.id == roomID { proxy.scrollTo("bottom", anchor: .bottom) }
        }
      }
    }
  }
}
extension ConversationStream {
  // Bot threads belong to the daemon. Reuse the native reader without
  // manufacturing a conversation, a routable reply card or a draft.
  @MainActor static func botContext(_ model: SineSession, _ job: SineItem) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      ForEach(["user", "assistant"], id: \.self) { role in
        let body = job[role == "user" ? "prompt" : "reply"]
        if !body.isEmpty {
          let row = SineItem(["id":job.id + role, "role":role, "name":job["name"],
            "body":body, "member":"codex", "model":job["model"], "expanded":true,
            "state":"completed", "time":job.number("updatedAt"), "localOnly":true])
          ChatRow(model:model, stream:model.streamSlice, cardGeneration:0, row:row,
            roomID:job["threadId"], readonly:true, archived:false, isGroup:false,
            scale:model.scale, computerBeat:"", canRemember:false)
        }
      }
    }
  }
}
private struct BottomMark: PreferenceKey {
  static var defaultValue: CGFloat = -1
  static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}

private struct ChatRow: View {
  let model: SineSession
  let stream: StreamSlice
  let cardGeneration: UInt64
  let row: SineItem
  let roomID: String
  let readonly: Bool
  let archived: Bool
  let isGroup: Bool
  let scale: CGFloat
  let computerBeat: String
  let canRemember: Bool
  @SineState private var trace = false
  @SineState private var showTask = false
  @SineState private var copied = false
  private var size: CGFloat { 17 * scale }
  private var busy: Bool {
    !readonly
      && (row.flag("canStop")
        || ["running", "starting", "preparing", "sending", "queued"].contains(row["state"]))
  }
  private var owner: String { row["owner"] }
  var body: some View {
    if row["role"] == "user" {
      HStack {
        Spacer(minLength: 58)
        MessageText(value: row["body"], font: size, expand: true)
          .padding(.vertical, 12).padding(.horizontal, 17)
          .background(Ink.chip, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
          .contextMenu {
            Button("复制") { copy(row["body"]) }
            if !readonly && !archived && !isGroup {
              Button("固定到本任务…") { model.openContext(seed: row["body"]) }
            }
          }
      }.frame(maxWidth: .infinity, alignment: .trailing)
    } else {
      HStack(alignment: .top, spacing: 13) {
        PersonFace(
          person: row, size: 35,
          active: (busy && row["state"] != "waiting")
            || (!readonly && computerBeat == row["thread"] && !computerBeat.isEmpty))
        VStack(alignment: .leading, spacing: 10) {
          HStack(spacing: 10) {
            Text(row["name"]).font(.system(size: 16 * min(scale, 1.2), weight: .semibold))
              .lineLimit(2)
            if !Ink.status(row["state"]).isEmpty {
              Text(Ink.status(row["state"])).font(.system(size: 14)).foregroundStyle(
                row["state"] == "waiting" ? Ink.warning : Ink.sub)
            }
            Spacer(minLength: 0)
            if !readonly && row.flag("canStop") {
              Button {
                model.send(
                  "stop",
                  [
                    "id": roomID, "message": row.id, "runId": row["runId"],
                    "stopToken": row["stopToken"],
                  ])
              } label: {
                Label(row["stopToken"].isEmpty ? "停止" : "再次停止", systemImage: "stop.fill")
              }.buttonStyle(QuietButton())
            }
          }.frame(minHeight: 29)
          if !row["task"].isEmpty && (isGroup || row["kind"] != "follow") {
            DisclosureGroup("本轮任务", isExpanded: $showTask) {
              Text(verbatim: row["task"]).textSelection(.enabled).frame(
                maxWidth: .infinity, alignment: .leading
              ).padding(.top, 6)
            }.font(.system(size: 15)).foregroundStyle(Ink.sub)
          }
          if row.flag("partial") {
            Label("仅收到部分内容", systemImage: "text.badge.minus").foregroundStyle(Ink.warning)
          }
          if row.flag("replyCard") || row.flag("cardSummary") {
            let parsedInfo = stream.cardInfo(for: row, session: model)
            let parsed = parsedInfo.entry
            if parsed.blocked {
              Label("卡片可能索取隐私资料，已停用。请使用安全表单。", systemImage: "lock.shield")
                .foregroundStyle(Ink.warning)
            } else if let card = parsed.card {
              if !card.intro.isEmpty {
                MessageText(value: card.intro, font: size, expand: row.flag("expanded"))
              }
              if let source = parsedInfo.source, let identity = parsedInfo.identity {
                ReplyCardView(model: model, source: source, card: card, identity: identity)
                  .id(identity)
              } else {
                Label("只读卡片", systemImage: "lock").foregroundStyle(Ink.sub)
                Text(verbatim: card.labels.joined(separator: " · ")).textSelection(.enabled)
              }
            } else {
              MessageText(value: row["body"], font: size, expand: row.flag("expanded"))
            }
          } else if !row["body"].isEmpty {
            MessageText(
              value: row["body"], font: size,
              expand: row.flag("expanded") || busy || !row["error"].isEmpty || row.flag("localOnly")
            )
          }
          if !row["error"].isEmpty {
            Text(verbatim: row["error"]).font(.system(size: 16)).foregroundStyle(Ink.warning)
              .textSelection(.enabled)
              .fixedSize(horizontal: false, vertical: true)
          }
          if !row.child("evidence").empty { DeliveryEvidence(model: model, row: row) }
          if !readonly && !archived {
            RowRecovery(model: model, row: row)
          }
          if !readonly && !row.child("localCheck").empty {
            InstallCard(model: model, row: row)
          } else if readonly && !row.child("localCheck").empty {
            Label("仅供查看的历史检查记录", systemImage: "lock")
              .font(.system(size: 14)).foregroundStyle(Ink.sub)
          }
          if !readonly {
            ForEach(row.items("requests")) { req in
              ApprovalCard(model: model, row: row, request: req).id(req["token"])
            }
          }
          if !readonly && row["state"] == "waiting" && row.items("requests").isEmpty
            && row.child("localCheck").empty
          {
            HStack {
              Text("正在核对审批状态")
              Button("刷新") { model.send("refresh") }
            }.foregroundStyle(Ink.warning)
          }
          if !row["branch"].isEmpty || !row.items("references").isEmpty {
            HStack(spacing: 6) {
              if !row["branch"].isEmpty { Text(contextMode(row["branch"])) }
              let refs = row.items("references")
              if !refs.isEmpty {
                Menu("查看交接来源") {
                  ForEach(Array(refs.enumerated()), id: \.offset) { i, ref in
                    Button(
                      "第 " + String(i + 1) + " 段 · "
                        + (["user": "我的原话", "reply": "助手判断", "next": "待办", "evidence": "回执摘录"][
                          ref["kind"]] ?? "原消息")
                    ) { model.goToSource(ref["anchor"]) }
                  }
                }.menuStyle(.borderlessButton).fixedSize()
              }
            }.font(.system(size: 14)).foregroundStyle(Ink.sub)
          }
          if !row["detail"].isEmpty {
            DisclosureGroup("执行详情", isExpanded: $trace) {
              Text(verbatim: row["detail"]).font(.system(size: 14, design: .monospaced))
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading).padding(.top, 9)
            }.font(.system(size: 14)).foregroundStyle(Ink.sub)
          }
          if !busy && !row["body"].isEmpty && row["state"] != "waiting" {
            HStack(spacing: 9) {
              SineGlyph(copied ? "checkmark" : "doc.on.doc", "复制完整回复", size: 14) {
                copy(row["body"])
              }
              Menu {
                if row["state"] == "completed" && !row.flag("localOnly")
                  && !archived && !readonly
                {
                  if !isGroup && !["outline", "digest"].contains(row["kind"]) {
                    Button("带入本轮交接…") { model.openContext(anchor: row.id) }
                  }
                  Button("请人评审…") { model.round("review", source: row) }
                  Button("转问其他助手…") { model.round("ask", source: row) }
                  Button("转达答复…") { model.round("answer", source: row) }
                  if canRemember && !["outline", "digest"].contains(row["kind"]) {
                    Divider()
                    Button("保存到助手记忆…") {
                      model.saveMemory(owner, text: row["body"], route: row.routeID)
                    }
                  }
                }
                Button("复制原文") { copy(row["body"]) }
                Divider()
                Text(
                  (Ink.letters[row["member"]] ?? "Sine") + " · "
                    + row.date("time").formatted(.dateTime.month().day().hour().minute()))
                if !row["model"].isEmpty { Text(row["model"]) }
              } label: {
                Image(systemName: "ellipsis").frame(width: 22, height: 26)
              }
              .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().foregroundStyle(
                Ink.sub
              ).accessibilityLabel("回复选项")
            }
          }
        }.frame(maxWidth: .infinity, alignment: .leading)
      }
    }
  }
  private func copy(_ value: String) {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(value, forType: .string)
    copied = true
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.4) { copied = false }
  }
}

struct MessageText: View {
  let value: String
  let font: CGFloat
  let expand: Bool
  @SineState private var full = false
  private var long: Bool { !expand && (value.count > 235 || value.filter { $0 == "\n" }.count > 6) }
  private var excerpt: String {
    let short = value.prefix(160).split(separator: "\n", omittingEmptySubsequences: false).prefix(4)
      .joined(separator: "\n")
    if let end = short.lastIndex(where: { "。！？".contains($0) }) { return String(short[...end]) }
    return short + "…"
  }
  private var alerts: [String] {
    value.split(separator: "\n").map(String.init).filter { line in
      ["风险", "待确认", "需要你", "请确认", "警告", "失败", "不可撤销", "删除", "注意", "必须", "授权", "warning", "error:"]
        .contains(where: { line.localizedCaseInsensitiveContains($0) })
    }.filter { !excerpt.contains($0) }
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 9) {
      if long && !full {
        Text(verbatim: excerpt).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
        if !alerts.isEmpty {
          Text(verbatim: alerts.joined(separator: "\n")).foregroundStyle(Ink.warning).textSelection(
            .enabled
          )
          .fixedSize(horizontal: false, vertical: true)
        }
      } else {
        let parts = value.components(separatedBy: "\u{0060}\u{0060}\u{0060}")
        ForEach(parts.indices, id: \.self) { i in
          if i % 2 == 1 {
            Text(verbatim: parts[i].trimmingCharacters(in: .newlines))
              .font(.system(size: max(14, font - 2), design: .monospaced))
              .textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
              .fixedSize(horizontal: false, vertical: true).card()
          } else if !parts[i].isEmpty {
            Text(verbatim: parts[i].trimmingCharacters(in: .newlines))
              .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
          }
        }
      }
      if long {
        Button(full ? "收起" : "展开完整回复") { full.toggle() }
          .buttonStyle(.plain).font(.system(size: 15, weight: .medium)).foregroundStyle(Ink.green)
      }
    }.font(.system(size: font)).lineSpacing(5)
  }
}
