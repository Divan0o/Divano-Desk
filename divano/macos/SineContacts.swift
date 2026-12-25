import AppKit
import SwiftUI

struct ContactFace: View {
  let contact: SineContact
  var size: CGFloat = 36
  var active: Bool? = nil
  var body: some View {
    let isActive = active ?? contact.busy
    if contact.isGroup && contact.members.count >= 2 {
      let mini = size * 0.64
      let shift = size * 0.15
      let back = contact.members[0]
      let front = contact.members[1]
      ZStack {
        PersonFace(person: back, size: mini, active: isActive)
          .offset(x: -shift, y: -shift)
          .frame(width: size, height: size)
          .mask {
            Rectangle().overlay {
              Circle().frame(width: mini + 2, height: mini + 2)
                .offset(x: shift, y: shift).blendMode(.destinationOut)
            }.compositingGroup()
          }
        PersonFace(person: front, size: mini, active: isActive)
          .offset(x: shift, y: shift)
      }
      .frame(width: size, height: size)
      .accessibilityHidden(true)
    } else if let person = contact.members.first {
      PersonFace(person: person, size: size, active: isActive)
    } else if contact.isGroup {
      ZStack {
        Circle().fill(Ink.chip)
        Image(systemName: "person.2.fill")
          .font(.system(size: size * 0.42, weight: .medium))
          .foregroundStyle(Ink.sub)
      }
      .frame(width: size, height: size)
      .accessibilityHidden(true)
    } else {
      WaveFace(face: "fern", wave: "sine", size: size, active: isActive)
    }
  }
}

struct ContactRow: View {
  let model: SineSession
  let contact: SineContact
  let selected: Bool
  let scale: CGFloat
  let editable: Bool
  @SineState private var hoverID: String?

  static func isEditable(_ contact: SineContact, primary: String) -> Bool {
    !contact.isGroup
      && contact.canCreate
      && (contact.members.first.map { $0.id != primary } ?? false)
  }

  init(
    model: SineSession,
    contact: SineContact,
    selected: Bool,
    scale: CGFloat,
    editable: Bool
  ) {
    self.model = model
    self.contact = contact
    self.selected = selected
    self.scale = scale
    self.editable = editable
  }

  init(model: SineSession, contact: SineContact) {
    let primary = model.primary
    self.init(
      model: model,
      contact: contact,
      selected: model.activeContact?.id == contact.id,
      scale: model.scale,
      editable: Self.isEditable(contact, primary: primary)
    )
  }

  var body: some View {
    let contactID = contact.id
    let subtitle = contact.subtitle
    let memberID = contact.members.first?.id
    let expectedPinned = contact.pinned
    let expectedHidden = contact.hidden
    let hovered = hoverID == contactID
    HStack(spacing: 5) {
      Button {
        guard let current = model.directory.byId[contactID] else { return }
        model.openContact(current)
      } label: {
        HStack(spacing: 8) {
          ContactFace(contact: contact, size: 38, active: contact.busy)
          VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: contact.name)
              .font(
                .system(
                  size: 16 * min(1.12, scale),
                  weight: selected ? .semibold : .medium)
              )
              .foregroundStyle(selected ? Ink.green : Ink.text)
              .lineLimit(1).minimumScaleFactor(0.91)
              .truncationMode(.tail)
            if !subtitle.isEmpty {
              Text(subtitle)
                .font(.system(size: 14))
                .foregroundStyle(selected ? Ink.green.opacity(0.8) : Ink.sub)
                .lineLimit(1)
                .truncationMode(.tail)
            }
          }
          Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(subtitle.isEmpty ? contact.name : "\(contact.name)，\(subtitle)")
      if let attention = contact.attention {
        Button {
          guard let current = model.directory.byId[contactID], current.attention != nil else {
            return
          }
          model.openAttention(current)
        } label: {
          Text("等确认")
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(Ink.warning)
            .padding(.horizontal, 5)
            .padding(.vertical, 3)
            .background(Color.orange.opacity(0.14), in: Capsule())
        }
        .buttonStyle(.plain)
        .help(
          attention.flag("private") || attention["title"].isEmpty ? "查看等确认的话题" : attention["title"]
        )
        .accessibilityLabel("\(contact.name)，等确认，打开话题")
      } else if contact.busy {
        ProgressView().controlSize(.mini).accessibilityLabel("正在工作")
      }
    }
    .padding(.horizontal, 7)
    .padding(.vertical, 7)
    .frame(minHeight: 54)
    .background(
      selected ? Ink.selected : hovered ? Ink.border.opacity(0.32) : .clear,
      in: RoundedRectangle(cornerRadius: 10, style: .continuous)
    )
    .contentShape(Rectangle())
    .help(contact.name)
    .onHover { inside in
      if inside {
        hoverID = contactID
      } else if hoverID == contactID {
        hoverID = nil
      }
    }
    .onChange(of: contactID) { _, _ in
      if hoverID != nil { hoverID = nil }
    }
    .contextMenu {
      Button("新话题") {
        guard let current = model.directory.byId[contactID], current.canCreate else { return }
        model.newTopic(for: current)
      }.disabled(!contact.canCreate)
      Button("查看话题") {
        guard let current = model.directory.byId[contactID] else { return }
        model.showTopics(current)
      }
      if !contact.isGroup, contact.canCreate, let memberID {
        Button("复制配置") {
          guard let current = model.directory.byId[contactID],
            !current.isGroup, current.canCreate,
            let liveMember = current.members.first,
            liveMember.id == memberID
          else { return }
          let latest = model.people.first(where: { $0.id == memberID }) ?? liveMember
          model.startPerson(copying: latest)
        }
      }
      Divider()
      Button(expectedPinned ? "取消置顶" : "置顶") {
        guard let current = model.directory.byId[contactID],
          current.pinned == expectedPinned
        else { return }
        model.pinContact(current)
      }
      Button("分区…") {
        guard let current = model.directory.byId[contactID] else { return }
        model.editSection(current)
      }
      Button(expectedHidden ? "恢复显示" : "隐藏") {
        guard let current = model.directory.byId[contactID],
          current.hidden == expectedHidden
        else { return }
        model.hideContact(current)
      }
      .disabled(!contact.canHide)
      if editable, let memberID {
        Divider()
        Button("助手设置") {
          guard let current = model.directory.byId[contactID],
            !current.isGroup, current.canCreate,
            let liveMember = current.members.first,
            liveMember.id == memberID,
            liveMember.id != model.primary
          else { return }
          let latest = model.people.first(where: { $0.id == memberID }) ?? liveMember
          model.personSeed = latest
          model.show("assistant")
        }
      }
    }
  }
}

struct QuickPersonPanel: View {
  @ObservedObject var model: SineSession
  @SineState private var name: String
  @SineState private var duty: String
  @SineState private var face: String
  @SineState private var wave: String
  @SineState private var route: String
  @SineState private var effort: String
  @SineState private var showAvatarPicker = false
  @SineState private var showDuty: Bool
  @FocusState private var nameFocused: Bool

  init(model: SineSession) {
    self.model = model
    let seed = model.personSeed
    let initialDuty = seed["duty"]
    let initialFace = seed["face"].isEmpty ? "fern" : seed["face"]
    let initialWave = seed["wave"].isEmpty ? "sine" : seed["wave"]
    _name = SineState(initialValue: seed["name"])
    _duty = SineState(initialValue: initialDuty)
    _face = SineState(initialValue: initialFace)
    _wave = SineState(initialValue: initialWave)
    _route = SineState(initialValue: SineSession.isValidRouteID(seed.routeID) ? seed.routeID : "")
    _effort = SineState(initialValue: seed["effort"])
    _showDuty = SineState(
      initialValue: !initialDuty.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
  }

  private var isRouteConnected: Bool {
    !route.isEmpty && model.models.contains(where: { $0.id == route })
  }

  private var trimmedName: String {
    name.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private var canSubmit: Bool {
    !trimmedName.isEmpty && model.online && !model.isCreating
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 18) {
      HStack(spacing: 16) {
        Button {
          withAnimation(.easeInOut(duration: 0.16)) { showAvatarPicker.toggle() }
        } label: {
          ZStack(alignment: .bottomTrailing) {
            WaveFace(face: face, wave: wave, size: 68)
            Circle()
              .fill(Ink.page)
              .frame(width: 24, height: 24)
              .overlay(
                Circle().stroke(Ink.border, lineWidth: 1)
              )
              .overlay(
                Image(systemName: showAvatarPicker ? "chevron.up" : "paintpalette")
                  .font(.system(size: 11, weight: .medium))
                  .foregroundStyle(Ink.text)
              )
          }
          .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .help("点击选择颜色和波形")
        .accessibilityLabel("选择头像颜色和波形")
        VStack(alignment: .leading, spacing: 7) {
          TextField("给助手起个名字", text: $name)
            .sineField()
            .focused($nameFocused)
            .onSubmit { submit() }
          Text("点头像选颜色和波形，创建后固定。").font(.system(size: 14)).foregroundStyle(Ink.sub)
        }
      }
      .frame(maxWidth: .infinity)

      if showAvatarPicker {
        VStack(alignment: .leading, spacing: 14) {
          VStack(alignment: .leading, spacing: 8) {
            Text("颜色").font(.system(size: 14, weight: .medium)).foregroundStyle(Ink.sub)
            HStack(spacing: 10) {
              ForEach(Ink.faces, id: \.0) { item in
                let tone = Ink.pair(item.0)
                let chosen = face == item.0
                Button {
                  face = item.0
                } label: {
                  Circle()
                    .fill(tone.0)
                    .frame(width: 30, height: 30)
                    .overlay(
                      Circle()
                        .stroke(chosen ? Ink.green : .clear, lineWidth: 2)
                        .padding(-3)
                    )
                    .overlay {
                      if chosen {
                        Image(systemName: "checkmark")
                          .font(.system(size: 12, weight: .bold))
                          .foregroundStyle(tone.1)
                      }
                    }
                }
                .buttonStyle(.plain)
                .help(item.1)
                .accessibilityLabel(item.1)
              }
            }
          }
          VStack(alignment: .leading, spacing: 8) {
            Text("波形").font(.system(size: 14, weight: .medium)).foregroundStyle(Ink.sub)
            LazyVGrid(
              columns: [GridItem(.adaptive(minimum: 98), spacing: 8)],
              alignment: .leading,
              spacing: 8
            ) {
              ForEach(Ink.waves, id: \.0) { item in
                let chosen = wave == item.0
                Button {
                  wave = item.0
                } label: {
                  HStack(spacing: 7) {
                    WaveFace(face: face, wave: item.0, size: 24)
                    Text(item.1)
                      .font(.system(size: 14, weight: chosen ? .semibold : .regular))
                      .foregroundStyle(chosen ? Ink.green : Ink.text)
                      .lineLimit(1)
                    Spacer(minLength: 0)
                  }
                  .padding(.horizontal, 8)
                  .padding(.vertical, 6)
                  .background(
                    chosen ? Ink.selected : Ink.page,
                    in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                  )
                  .overlay(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                      .stroke(chosen ? Ink.green.opacity(0.6) : Ink.hairline, lineWidth: 1)
                  )
                  .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(item.1)
              }
            }
          }
        }
        .card()
      }

      VStack(alignment: .leading, spacing: 8) {
        Text("模型与思考强度").font(.system(size: 15, weight: .medium)).foregroundStyle(Ink.sub)
        HStack(spacing: 10) {
          ModelPicker(models: model.models, selected: $route, effort: $effort, compact: true)
          Spacer(minLength: 0)
          if !isRouteConnected {
            HStack(spacing: 4) {
              Image(systemName: "wifi.slash")
              Text("未连接")
            }
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(Ink.warning)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(Color.orange.opacity(0.12), in: Capsule())
          }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(Ink.chip, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        if !isRouteConnected {
          Text("可先保存助手，选好模型后再聊天。")
            .font(.system(size: 12))
            .foregroundStyle(Ink.sub)
        }
      }

      DisclosureGroup("职责（可选）", isExpanded: $showDuty) {
        TextField("简短说明它主要帮你做什么", text: $duty, axis: .vertical)
          .lineLimit(3...6)
          .sineField()
          .padding(.top, 8)
      }
      .font(.system(size: 15, weight: .medium))
      .foregroundStyle(Ink.sub)

      HStack(spacing: 10) {
        Spacer()
        Button("取消") { model.closePanel() }
          .buttonStyle(QuietButton(pad: 14))
        Button(model.isCreating ? "创建中…" : isRouteConnected ? "创建并聊天" : "保存未连接助手") { submit() }
          .buttonStyle(QuietButton(prominent: true, pad: 16))
          .disabled(!canSubmit)
      }
      .padding(.top, 4)
    }
    .onAppear {
      DispatchQueue.main.async {
        nameFocused = true
      }
    }
  }

  private func submit() {
    guard canSubmit else { return }
    let savedRoute = isRouteConnected ? route : ""
    let savedEffort = isRouteConnected ? effort : ""
    model.createPerson(
      name: trimmedName,
      face: face,
      wave: wave,
      route: savedRoute,
      effort: savedEffort,
      duty: duty.trimmingCharacters(in: .whitespacesAndNewlines)
    )
  }
}

private struct PrimaryRoutePicker: View {
  @ObservedObject var model: SineSession
  @Binding var selected: String
  @Binding var effort: String
  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      ModelPicker(models: model.models, selected: $selected, effort: $effort)
      if let m = model.models.first(where: { $0.id == selected }), !m["endpoint"].isEmpty {
        Text(verbatim: m["endpoint"]).lineLimit(2).font(.system(size: 14)).foregroundStyle(Ink.sub)
      }
    }
  }
}

struct PrimaryTopicPanel: View {
  @ObservedObject var model: SineSession
  @SineState private var selected = ""
  @SineState private var effort = ""
  var body: some View {
    VStack(alignment: .leading, spacing: 18) {
      PrimaryRoutePicker(model: model, selected: $selected, effort: $effort)
      let choice = model.availableRoute(selected, effort: effort)
      Button("新话题") {
        guard let choice else { return }
        model.createLocalTopic(["assistant": model.primary, "route": choice.raw])
      }.buttonStyle(QuietButton(prominent: true, pad: 15)).disabled(
        choice == nil || model.isCreating)
    }
  }
}

struct NewGroupPanel: View {
  @ObservedObject var model: SineSession
  @SineState private var name = ""
  @SineState private var selectedIDs: Set<String> = []
  @SineState private var primaryModel = ""
  @SineState private var primaryEffort = ""
  @FocusState private var nameFocused: Bool

  private static let validGroupJoiner = try? NSRegularExpression(
    pattern:
      "\\p{Extended_Pictographic}[\u{FE0F}\u{1F3FB}-\u{1F3FF}]?\u{200D}(?=\\p{Extended_Pictographic})|(?!\\P{L})\\p{Script=Arabic}\\p{M}*\u{200C}(?=(?!\\P{L})\\p{Script=Arabic})"
  )

  static func validationError(_ value: String) -> String? {
    if let error = SineRules.validateLabel(value, maxUTF16: 60, allowEmpty: false, name: "群聊名称") {
      return error
    }
    let total = value.unicodeScalars.reduce(0) {
      $0 + ($1 == "\u{200C}" || $1 == "\u{200D}" ? 1 : 0)
    }
    guard total > 0 else { return nil }
    guard let validGroupJoiner,
      validGroupJoiner.numberOfMatches(in: value, range: NSRange(value.startIndex..., in: value))
        == total
    else {
      return "群聊名称不能包含无效的隐藏连接或变体字符。"
    }
    return nil
  }

  static func acceptsName(_ value: String) -> Bool {
    validationError(value) == nil
  }

  private var trimmedName: String {
    name.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private var nameError: String? {
    Self.validationError(name)
  }

  private var orderedSelectedIDs: [String] {
    model.groupChoices
      .filter { !$0.flag("unbound") && selectedIDs.contains($0.id) }
      .map { $0.id }
  }

  private var canCreate: Bool {
    nameError == nil && orderedSelectedIDs.count >= 2
      && orderedSelectedIDs.count == selectedIDs.count
      && (!selectedIDs.contains(model.primary)
        || model.availableRoute(primaryModel, effort: primaryEffort) != nil)
      && model.online && !model.isCreating
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 18) {
      VStack(alignment: .leading, spacing: 6) {
        Text("群聊名称").font(.system(size: 15, weight: .medium)).foregroundStyle(Ink.sub)
        TextField("给群聊起个名字", text: $name)
          .sineField()
          .focused($nameFocused)
          .disabled(model.isCreating)
        if !name.isEmpty, let nameError {
          Text(verbatim: nameError)
            .font(.system(size: 14)).foregroundStyle(Ink.warning)
            .fixedSize(horizontal: false, vertical: true)
        }
      }

      VStack(alignment: .leading, spacing: 8) {
        HStack {
          Text("选择成员").font(.system(size: 15, weight: .medium)).foregroundStyle(Ink.sub)
          Spacer()
          let count = orderedSelectedIDs.count
          Text(count >= 2 ? "已选 \(count) 位" : "已选 \(count) 位（至少 2 位）")
            .font(.system(size: 12))
            .foregroundStyle(count >= 2 ? Ink.green : Ink.sub)
            .monospacedDigit()
        }
        ScrollView {
          LazyVStack(spacing: 4) {
            ForEach(model.groupChoices) { choice in
              let unbound = choice.flag("unbound")
              let checked = !unbound && selectedIDs.contains(choice.id)
              let caption = choice.id == model.primary ? "为本群单独选模型" : model.modelCaption(choice)
              GroupChoiceRow(choice: choice, caption: caption, checked: checked, unbound: unbound) {
                guard !unbound else { return }
                if selectedIDs.contains(choice.id) {
                  selectedIDs.remove(choice.id)
                } else {
                  selectedIDs.insert(choice.id)
                }
              }
            }
            if model.groupChoices.isEmpty {
              Text("暂无可加入群聊的助手")
                .font(.system(size: 14))
                .foregroundStyle(Ink.sub)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(12)
            }
          }
          .padding(6)
        }
        .disabled(model.isCreating)
        .frame(minHeight: 160, maxHeight: 280)
        .background(Ink.chip, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
      }

      if selectedIDs.contains(model.primary) {
        Text("小弦在本群使用的模型").font(.system(size: 15, weight: .medium))
        PrimaryRoutePicker(model: model, selected: $primaryModel, effort: $primaryEffort)
          .disabled(model.isCreating)
      }
      HStack(spacing: 10) {
        Spacer()
        Button("取消") { model.closePanel() }
          .buttonStyle(QuietButton(pad: 14))
        Button(model.isCreating ? "创建中…" : "创建群聊") {
          guard canCreate else { return }
          model.createGroup(
            name: trimmedName, members: orderedSelectedIDs,
            primaryModel: primaryModel, primaryEffort: primaryEffort)
        }
        .buttonStyle(QuietButton(prominent: true, pad: 16))
        .disabled(!canCreate)
      }
      .padding(.top, 4)
    }
    .onChange(of: model.groupChoices.filter { !$0.flag("unbound") }.map(\.id)) { _, available in
      if !selectedIDs.isSubset(of: Set(available)) {
        selectedIDs.removeAll()
        model.note("可用成员已变化，请重新选择。")
      }
    }
    .onAppear {
      DispatchQueue.main.async {
        nameFocused = true
      }
    }
  }
}

private struct GroupChoiceRow: View {
  let choice: SineItem
  let caption: String
  let checked: Bool
  let unbound: Bool
  let action: () -> Void
  @SineState private var hover = false

  var body: some View {
    Button(action: action) {
      HStack(spacing: 10) {
        Image(systemName: checked ? "checkmark.circle.fill" : "circle")
          .font(.system(size: 17))
          .foregroundStyle(checked ? Ink.green : Ink.border)
        PersonFace(person: choice, size: 32, active: false)
        VStack(alignment: .leading, spacing: 2) {
          Text(choice["name"])
            .font(.system(size: 14, weight: checked ? .semibold : .medium))
            .foregroundStyle(Ink.text)
            .lineLimit(1)
            .truncationMode(.tail)
          if !caption.isEmpty && !unbound {
            Text(verbatim: caption).help(caption)
              .font(.system(size: 13))
              .foregroundStyle(Ink.sub)
              .lineLimit(1)
              .truncationMode(.tail)
          }
        }
        Spacer(minLength: 4)
        if unbound {
          Text("未连接")
            .font(.system(size: 15, weight: .medium))
            .foregroundStyle(Ink.warning)
            .padding(.horizontal, 7)
            .padding(.vertical, 3)
            .background(Color.orange.opacity(0.12), in: Capsule())
        }
      }
      .padding(.horizontal, 10)
      .padding(.vertical, 8)
      .background(
        checked
          ? Ink.selected
          : (hover && !unbound) ? Ink.border.opacity(0.28) : .clear,
        in: RoundedRectangle(cornerRadius: 9, style: .continuous)
      )
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(unbound)
    .opacity(unbound ? 0.5 : 1)
    .onHover { hover = $0 }
    .accessibilityLabel(unbound ? "\(choice["name"])，未连接，不可选" : choice["name"])
  }
}
