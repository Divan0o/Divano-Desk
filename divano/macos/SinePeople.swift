import SwiftUI

struct PersonList: View {
  @ObservedObject var model: SineSession
  var body: some View {
    VStack(alignment: .leading, spacing: 15) {
      HStack {
        Text("同一账号可保存多位助手。").foregroundStyle(Ink.sub)
        Spacer()
        Button("添加助手") {
          model.startPerson()
        }
        .buttonStyle(QuietButton(prominent: true, pad: 15))
      }
      ForEach(model.people) { person in
        HStack(spacing: 13) {
          PersonFace(person: person, size: 43)
          VStack(alignment: .leading, spacing: 6) {
            Text(person["name"]).font(.system(size: 17, weight: .semibold))
            Text(
              person.id == model.primary
                ? "在输入框切换模型" : model.models.first { $0.id == person.routeID }?["name"] ?? "模型暂不可用"
            )
            .foregroundStyle(Ink.sub).font(.system(size: 14)).lineLimit(1)
          }
          Spacer()
          if !person.flag("unbound") {
            Button("记忆") { model.saveMemory(person.id) }.buttonStyle(QuietButton(hot: true))
          }
          SineGlyph("doc.on.doc", "复制配置") { model.startPerson(copying: person) }
          if person.id != model.primary {
            SineGlyph("slider.horizontal.3", "助手设置") {
              model.personSeed = person
              model.show("assistant")
            }
          }
          Button("对话") {
            if let contact = model.directory.byId["person:" + person.id] {
              model.openContact(contact)
            }
          }.buttonStyle(QuietButton(hot: true))
        }.card()
      }
      Divider()
      HStack {
        Text("内置协作助手记忆").fontWeight(.medium)
        Spacer()
        ForEach(["codex", "antigravity"], id: \.self) { key in
          Button(Ink.letters[key] ?? key) { model.saveMemory(key) }.buttonStyle(
            QuietButton(hot: true))
        }
      }
    }
  }
}

struct PersonEditor: View {
  @ObservedObject var model: SineSession
  @SineState private var name = ""
  @SineState private var duty = ""
  @SineState private var face = "fern"
  @SineState private var wave = "triangle"
  @SineState private var selected = ""
  @SineState private var effort = ""
  @SineState private var confirmRemove = false
  var existing: Bool { !model.personSeed.id.isEmpty }
  var body: some View {
    VStack(alignment: .leading, spacing: 19) {
      HStack(spacing: 22) {
        WaveFace(face: face, wave: wave, size: 70, active: true)
        VStack(alignment: .leading, spacing: 8) {
          TextField("助手名称", text: $name).sineField()
          Text(existing ? "头像颜色与波形已固定。" : "保存后颜色与波形将固定。").font(.system(size: 14)).foregroundStyle(
            Ink.sub)
        }
      }
      if !existing {
        HStack(spacing: 18) {
          ForEach(Ink.faces, id: \.0) { key, title in
            Button {
              face = key
            } label: {
              WaveFace(face: key, wave: wave, size: 36).padding(4)
                .overlay(Circle().stroke(face == key ? Ink.green : .clear, lineWidth: 2))
            }.buttonStyle(.plain).help(title).accessibilityLabel(title)
          }
        }
        HStack(spacing: 18) {
          ForEach(Ink.waves, id: \.0) { key, title in
            Button {
              wave = key
            } label: {
              VStack(spacing: 5) {
                WaveFace(face: face, wave: key, size: 36).padding(4)
                  .overlay(Circle().stroke(wave == key ? Ink.green : .clear, lineWidth: 2))
                Text(title).font(.system(size: 13))
              }
            }.buttonStyle(.plain).help(title)
          }
        }
      }
      if model.personSeed.flag("unbound") && model.models.isEmpty {
        Button("先连接模型…") { model.show("connections") }.buttonStyle(QuietButton(hot: true))
      }
      Text("默认模型与思考强度").fontWeight(.medium)
      ModelPicker(models: model.models, selected: $selected, effort: $effort)
      TextField("职责，例如检查交互和异常状态", text: $duty, axis: .vertical).lineLimit(3...8).sineField()
      HStack(spacing: 13) {
        Button("保存助手") {
          guard model.online, !model.isCreating,
            let item = model.models.first(where: { $0.id == selected })
          else { return }
          model.send(
            "savePerson",
            [
              "person": [
                "id": model.personSeed.id, "name": name.trimmed, "face": face, "wave": wave,
                "model": item["model"], "member": item["member"], "duty": duty, "effort": effort,
              ]
            ])
        }.buttonStyle(QuietButton(prominent: true, pad: 16)).disabled(
          !model.online || model.isCreating || name.trimmed.isEmpty
            || !model.models.contains { $0.id == selected })
        Button("取消") { model.show("people") }.buttonStyle(QuietButton())
        Spacer()
        if existing {
          Button("移除助手", role: .destructive) { confirmRemove = true }
            .disabled(!model.online || model.isCreating)
            .confirmationDialog(
              "移除助手和这位助手的记忆？已有对话与团队快照仍保留。", isPresented: $confirmRemove, titleVisibility: .visible
            ) {
              Button("移除", role: .destructive) {
                guard model.online, !model.isCreating else { return }
                model.send("deletePerson", ["person": model.personSeed.raw])
              }
              Button("取消", role: .cancel) {}
            }
        }
      }
    }.onAppear {
      let p = model.personSeed
      name = p["name"]
      duty = p["duty"]
      face = p["face"].or("fern")
      wave = p["wave"].or("sine")
      selected = p.flag("unbound") ? "" : (existing ? p.routeID : model.modelID)
      effort = existing ? p["effort"] : model.effort
    }
  }
}

struct MemoryEditorDraft: Equatable {
  var owner: String = ""
  var note: String = ""
  var text: String = ""
  var remember: Bool = true
  var route: String = ""
}

struct MemorySaveRequest: Equatable {
  let requestId: String
  let snapshot: MemoryEditorDraft
}

struct MemoryDeleteRequest: Equatable {
  let requestId: String
  let owner: String
  let noteId: String
}

enum MemoryEditorLogic {
  /// Returns `route` only if non-empty and present in `models`; otherwise "".
  /// Never substitutes another available model.
  static func validatedRoute(_ route: String, models: [SineItem]) -> String {
    guard !route.isEmpty, models.contains(where: { $0.id == route }) else { return "" }
    return route
  }

  static func initialRoute(
    explicitRoute: String,
    fallbackModelID: String,
    owner: String,
    currentAssistant: String,
    people: [SineItem],
    models: [SineItem]
  ) -> (route: String, remember: Bool) {
    if !explicitRoute.isEmpty {
      let valid = validatedRoute(explicitRoute, models: models)
      return (valid, !valid.isEmpty)
    }
    if !owner.isEmpty && owner != currentAssistant {
      if let person = people.first(where: { $0.id == owner && !$0["model"].isEmpty }) {
        let valid = validatedRoute(person.routeID, models: models)
        return (valid, !valid.isEmpty)
      }
      let matching = models.first { $0["member"] == owner }?.id ?? ""
      let valid = validatedRoute(matching, models: models)
      return (valid, !valid.isEmpty)
    }
    let valid = validatedRoute(fallbackModelID, models: models)
    return (valid, !valid.isEmpty)
  }

  static func sanitizeRoute(_ draft: inout MemoryEditorDraft, models: [SineItem]) {
    if !draft.route.isEmpty && !models.contains(where: { $0.id == draft.route }) {
      draft.route = ""
    }
  }

  static func canSave(
    draft: MemoryEditorDraft,
    version: String,
    models: [SineItem],
    pendingSave: MemorySaveRequest? = nil,
    pendingDeletes: [String: MemoryDeleteRequest] = [:]
  ) -> Bool {
    guard pendingSave == nil, pendingDeletes.isEmpty,
      !draft.owner.isEmpty,
      !version.isEmpty,
      !draft.text.trimmed.isEmpty,
      draft.text.utf16.count <= 2000
    else { return false }
    if draft.remember {
      return !draft.route.isEmpty && models.contains(where: { $0.id == draft.route })
    }
    return true
  }

  static func applyFailure(
    _ issue: SineItem,
    owner: String,
    pendingSave: inout MemorySaveRequest?,
    pendingDeletes: inout [String: MemoryDeleteRequest]
  ) {
    let op = issue["op"]
    let requestId = issue["requestId"]
    guard issue["owner"] == owner, !requestId.isEmpty else { return }
    if op == "saveMemory", let pending = pendingSave,
      pending.snapshot.owner == owner, requestId == pending.requestId
    {
      pendingSave = nil
    }
    if op == "dropMemory", pendingDeletes[requestId]?.owner == owner {
      pendingDeletes.removeValue(forKey: requestId)
    }
  }

  static func applyReceipt(
    _ receipt: SineItem,
    draft: inout MemoryEditorDraft,
    pendingSave: inout MemorySaveRequest?,
    pendingDeletes: inout [String: MemoryDeleteRequest],
    models: [SineItem]
  ) {
    let op = receipt["op"]
    let receiptOwner = receipt["owner"]
    let requestId = receipt["requestId"]

    if op == "saveMemory",
      let pending = pendingSave,
      !requestId.isEmpty,
      requestId == pending.requestId,
      receiptOwner == pending.snapshot.owner
    {
      pendingSave = nil
      // Only a catalog refresh can clear the chosen route. The entry might have
      // returned by now. Keep edits to the note, text, settings or selected route.
      var submitted = pending.snapshot
      if draft.route.isEmpty { submitted.route = "" }
      if draft == submitted {
        draft.note = ""
        draft.text = ""
      }
      sanitizeRoute(&draft, models: models)
      return
    }

    if op == "dropMemory",
      !requestId.isEmpty,
      let deleting = pendingDeletes[requestId],
      receiptOwner == deleting.owner
    {
      pendingDeletes.removeValue(forKey: requestId)
      if draft.owner == deleting.owner && draft.note == deleting.noteId {
        let stillExists = receipt.items("notes").contains { $0.id == deleting.noteId }
        if !stillExists {
          draft.note = ""
          draft.remember = false
          draft.route = ""
        }
      }
      if pendingSave?.snapshot.owner == deleting.owner
        && pendingSave?.snapshot.note == deleting.noteId
      {
        pendingSave = nil
      }
      sanitizeRoute(&draft, models: models)
      return
    }

    sanitizeRoute(&draft, models: models)
  }
}

struct MemoryEditor: View {
  @ObservedObject var model: SineSession
  @SineState private var note = ""
  @SineState private var text = ""
  @SineState private var remember = true
  @SineState private var route = ""
  @SineState private var deleting = ""
  @SineState private var pendingSave: MemorySaveRequest?
  @SineState private var pendingDeletes = [String: MemoryDeleteRequest]()
  var owner: String { model.memory["owner"] }
  var writing: Bool { pendingSave != nil || !pendingDeletes.isEmpty }
  var name: String { model.people.first { $0.id == owner }?["name"] ?? Ink.letters[owner] ?? "" }
  var currentDraft: MemoryEditorDraft {
    MemoryEditorDraft(owner: owner, note: note, text: text, remember: remember, route: route)
  }
  func applyDraft(_ draft: MemoryEditorDraft) {
    note = draft.note
    text = draft.text
    remember = draft.remember
    route = draft.route
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 15) {
      HStack {
        Text(name + " · 仅这位助手").font(.system(size: 18, weight: .medium))
        Spacer()
        Button(model.readingMemory ? "读取中…" : "重新读取记忆") { model.reloadMemory() }
          .buttonStyle(QuietButton(hot: true)).disabled(writing || model.readingMemory)
      }
      Text("只保存你选择的内容。换模型时需再次核对，发送前可从「＋ → 更多工具」预览。")
        .foregroundStyle(Ink.sub).fixedSize(horizontal: false, vertical: true)
      TextField("写下要保存的记忆", text: $text, axis: .vertical).lineLimit(3...8).sineField()
      HStack {
        Toggle("默认带给同一模型", isOn: $remember).toggleStyle(.checkbox)
        if remember {
          Picker("模型", selection: $route) {
            if route.isEmpty {
              Text("请选择模型").tag("")
            }
            ForEach(model.models) { item in
              Text(item["service"] + " · " + item["name"]).tag(item.id)
            }
          }.labelsHidden().frame(maxWidth: 265)
        }
        Spacer()
        Text("\(text.utf16.count) / 2000").font(.system(size: 14)).foregroundStyle(Ink.sub)
      }
      HStack {
        Button(pendingSave != nil ? "正在保存…" : (note.isEmpty ? "保存记忆" : "保存修改")) {
          let snapshot = currentDraft
          guard
            MemoryEditorLogic.canSave(
              draft: snapshot, version: model.memory["version"], models: model.models,
              pendingSave: pendingSave, pendingDeletes: pendingDeletes)
          else { return }
          let r =
            snapshot.remember
            ? (model.models.first { $0.id == snapshot.route } ?? SineItem()) : SineItem()
          let reqId = UUID().uuidString.lowercased()
          pendingSave = MemorySaveRequest(requestId: reqId, snapshot: snapshot)
          let ok = model.send(
            "saveMemory",
            [
              "owner": snapshot.owner, "version": model.memory["version"], "note": snapshot.note,
              "text": snapshot.text, "remember": snapshot.remember, "route": r.raw,
              "requestId": reqId,
            ])
          if !ok { pendingSave = nil }
        }.buttonStyle(QuietButton(prominent: true, pad: 13))
          .disabled(
            model.readingMemory
              || !MemoryEditorLogic.canSave(
                draft: currentDraft, version: model.memory["version"], models: model.models,
                pendingSave: pendingSave, pendingDeletes: pendingDeletes)
          )
        if !note.isEmpty {
          Button("取消修改") {
            note = ""
            text = ""
          }.buttonStyle(QuietButton()).disabled(writing)
        }
      }
      Divider()
      ForEach(model.memory.items("notes").reversed()) { item in
        VStack(alignment: .leading, spacing: 7) {
          Text(verbatim: item["text"]).textSelection(.enabled).fixedSize(
            horizontal: false, vertical: true)
          HStack {
            Text(item["model"].or("仅保存，未绑定模型")).font(.system(size: 14)).lineLimit(1)
              .foregroundStyle(Ink.sub)
            Spacer()
            Button("编辑") {
              note = item.id
              text = item["text"]
              let id = item["routeID"]
              let available = !id.isEmpty && model.models.contains { $0.id == id }
              remember = item.flag("bound") && available
              route = available ? id : ""
            }.buttonStyle(QuietButton(hot: true)).disabled(writing)
            let isDeleting = pendingDeletes.values.contains {
              $0.owner == owner && $0.noteId == item.id
            }
            Button(isDeleting ? "删除中…" : (deleting == item.id ? "确认删除" : "删除")) {
              guard !writing else { return }
              if deleting == item.id {
                let reqId = UUID().uuidString.lowercased()
                let deleteOwner = owner
                let targetId = item.id
                pendingDeletes[reqId] = MemoryDeleteRequest(
                  requestId: reqId, owner: deleteOwner, noteId: targetId)
                let ok = model.send(
                  "dropMemory",
                  [
                    "owner": deleteOwner, "note": targetId, "version": model.memory["version"],
                    "requestId": reqId,
                  ])
                if !ok { pendingDeletes.removeValue(forKey: reqId) }
                deleting = ""
              } else {
                deleting = item.id
              }
            }.buttonStyle(QuietButton()).disabled(writing || model.readingMemory)
          }
        }.card()
      }
    }.onAppear {
      text = model.memorySeed
      model.memorySeed = ""
      let resolved = MemoryEditorLogic.initialRoute(
        explicitRoute: model.memoryRoute,
        fallbackModelID: model.modelID,
        owner: owner,
        currentAssistant: model.assistant,
        people: model.people,
        models: model.models)
      route = resolved.route
      remember = resolved.remember
    }
    .onChange(of: owner) { oldOwner, newOwner in
      guard oldOwner != newOwner else { return }
      note = ""
      text = ""
      pendingSave = nil
      pendingDeletes = [:]
      deleting = ""
      let resolved = MemoryEditorLogic.initialRoute(
        explicitRoute: model.memoryRoute,
        fallbackModelID: model.modelID,
        owner: newOwner,
        currentAssistant: model.assistant,
        people: model.people,
        models: model.models)
      route = resolved.route
      remember = resolved.remember
    }
    .onChange(of: remember) { _, isOn in
      if isOn {
        var draft = currentDraft
        MemoryEditorLogic.sanitizeRoute(&draft, models: model.models)
        route = draft.route
      }
    }
    .onChange(of: model.models.map(\.id)) { _, _ in
      var draft = currentDraft
      MemoryEditorLogic.sanitizeRoute(&draft, models: model.models)
      route = draft.route
    }
    .onChange(of: model.savedMemoryCounter) { _, _ in
      var draft = currentDraft
      MemoryEditorLogic.applyReceipt(
        model.memory,
        draft: &draft,
        pendingSave: &pendingSave,
        pendingDeletes: &pendingDeletes,
        models: model.models)
      applyDraft(draft)
    }
    .onChange(of: model.memoryIssueCounter) { _, _ in
      MemoryEditorLogic.applyFailure(
        model.lastMemoryIssue,
        owner: owner,
        pendingSave: &pendingSave,
        pendingDeletes: &pendingDeletes)
    }
  }
}

struct ConnectionList: View {
  @ObservedObject var model: SineSession
  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      ForEach(model.state.items("quotas")) { row in
        HStack(spacing: 12) {
          QuotaDial(read: QuotaReading(row, model: ""))
          VStack(alignment: .leading, spacing: 5) {
            Text(row["name"]).fontWeight(.medium)
            Text((row.flag("connected") ? "已连接" : "待连接") + "  " + row["version"]).font(
              .system(size: 14)
            ).foregroundStyle(Ink.sub)
          }
          Spacer()
          Button(row.flag("connected") ? "重新登录" : "登录") { model.send("login", ["member": row.id]) }
            .buttonStyle(QuietButton(hot: true))
        }.card()
      }
      HStack {
        Button("刷新模型") {
          model.send("models")
          model.note("正在更新模型列表…", temporary: true)
        }
        Spacer()
        Button("添加第三方 API") { model.show("api") }.buttonStyle(QuietButton(prominent: true, pad: 12))
      }
      ForEach(model.profiles, id: \.id) { api in
        HStack {
          VStack(alignment: .leading, spacing: 5) {
            Text(api.name + " · " + api.model).fontWeight(.medium)
            Text(api.base).font(.system(size: 14)).foregroundStyle(Ink.sub).textSelection(.enabled)
          }
          Spacer()
          Button("更换密钥") { model.app.changeAPI("rotate", ["id": api.id]) }.buttonStyle(
            QuietButton(hot: true))
          Button("移除") { model.app.changeAPI("remove", ["id": api.id]) }.buttonStyle(QuietButton())
        }.card()
      }
    }
  }
}
struct ConnectionEditor: View {
  @ObservedObject var model: SineSession
  @SineState private var name = ""
  @SineState private var base = ""
  @SineState private var slug = ""
  @SineState private var wire = "chat"
  @SineState private var preset = ""
  @SineState private var thinking = "default"
  @SineState private var tools = false
  @SineState private var vision = false
  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      Picker(
        "服务商",
        selection: Binding(
          get: { preset },
          set: { newValue in
            preset = newValue
            let selected = model.state.items("presets").first { $0.id == newValue } ?? SineItem()
            name = selected["name"]
            base = selected["base"]
            wire = selected["protocol"].or("chat")
            thinking = selected["thinking"].or("default")
            tools = false
            vision = false
            slug = ""
          })
      ) {
        Text("自定义").tag("")
        ForEach(model.state.items("presets")) { Text($0["name"]).tag($0.id) }
      }.frame(maxWidth: 360)
      Picker(
        "协议",
        selection: Binding(
          get: { wire },
          set: {
            wire = $0
            thinking = "default"
          })
      ) {
        Text("Chat Completions").tag("chat")
        Text("Responses").tag("responses")
        Text("Messages").tag("messages")
      }.pickerStyle(.segmented)
      TextField("连接名称", text: $name).sineField()
      TextField("接口根地址，例如 https://api.example.com/v1", text: $base).sineField()
      TextField("模型 ID", text: $slug).sineField()
      Picker("思考参数", selection: $thinking) {
        Text("模型默认").tag("default")
        if wire == "messages" {
          Text("Anthropic").tag("anthropic")
        } else {
          Text("OpenAI").tag("openai")
        }
        if wire == "chat" {
          Text("DeepSeek").tag("deepseek")
          Text("Qwen").tag("qwen")
        }
      }.frame(maxWidth: 310)
      Toggle("允许这个连接申请电脑操作", isOn: $tools)
      if tools { Toggle("支持接收已授权的窗口截图", isOn: $vision) }
      Text("下一步核对地址并在系统安全输入框填写密钥。密钥存入本机钥匙串。")
        .foregroundStyle(Ink.sub).font(.system(size: 15)).fixedSize(
          horizontal: false, vertical: true)
      Button("核对并设置密钥…") {
        model.app.changeAPI(
          "add",
          [
            "name": name.trimmed, "base": base.trimmed, "model": slug.trimmed, "protocol": wire,
            "thinking": thinking, "tools": tools, "vision": tools && vision,
          ])
      }.buttonStyle(QuietButton(prominent: true, pad: 14))
        .disabled(name.trimmed.isEmpty || base.trimmed.isEmpty || slug.trimmed.isEmpty)
    }
  }
}
