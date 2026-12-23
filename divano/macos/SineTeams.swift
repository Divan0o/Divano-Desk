import SwiftUI

struct TeamList: View {
  @ObservedObject var model: SineSession
  @SineState private var removing = ""
  var body: some View {
    VStack(alignment: .leading, spacing: 17) {
      HStack {
        if model.teamCreationDraft == nil {
          Button("新建团队") { edit(SineItem()) }.buttonStyle(QuietButton(prominent: true, pad: 16))
        }
        Button("导入模板…") { model.importFile(team: true) }.buttonStyle(QuietButton(hot: true))
      }
      if let draft = model.teamCreationDraft {
        HStack {
          let saved = model.createdTeam
          Text((saved == nil ? "待核对 · " : "已保存 · ") + draft.book["name"].or("未命名团队"))
            .lineLimit(1)
          Spacer()
          if let saved {
            Button("查看团队") {
              model.teamCreationDraft = nil
              edit(saved)
            }.buttonStyle(QuietButton(hot: true))
            Button("另建同名团队") {
              model.teamCreationDraft = nil
              edit(SineItem(["book": draft.book.raw]))
            }.buttonStyle(QuietButton())
          } else {
            Button("继续核对") { edit(SineItem(["book": draft.book.raw])) }
              .buttonStyle(QuietButton(hot: true))
          }
          Button(saved == nil ? "放弃草稿" : "知道了") { model.teamCreationDraft = nil }
            .buttonStyle(QuietButton())
        }.card()
      }
      ForEach(model.state.items("teams")) { item in
        let book = item.child("book")
        VStack(alignment: .leading, spacing: 9) {
          HStack {
            Text(book["name"]).font(.system(size: 18, weight: .medium))
            Spacer()
            Menu {
              Button("编辑") { edit(item) }
              Button("导出模板…") { model.send("export", ["kind": "team", "id": item.id]) }
              Button("移除模板…") { removing = item.id }
            } label: {
              Image(systemName: "ellipsis")
            }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            Button("用模板建群") {
              model.createLocalTopic(["name": book["name"], "team": item.id])
            }.buttonStyle(QuietButton(hot: true))
          }
          Text(book.strings("steps").joined(separator: " → ")).foregroundStyle(Ink.sub)
            .font(.system(size: 15)).fixedSize(horizontal: false, vertical: true)
          if removing == item.id {
            HStack {
              Text("保留已有对话，移除此模板？")
              Button("移除", role: .destructive) {
                model.send("deleteTeam", ["id": item.id])
                removing = ""
              }
              Button("取消") { removing = "" }
            }
          }
        }.card()
      }
      Divider()
      Text("从示例开始").font(.system(size: 17, weight: .medium))
      ForEach(model.state.items("examples"), id: \.rawName) { book in
        HStack {
          Text(book["name"])
          Spacer()
          Button("编辑并保存…") { edit(SineItem(["book": book.raw])) }.buttonStyle(
            QuietButton(hot: true)
          ).disabled(model.teamCreationDraft != nil)
        }
      }
    }
  }
  func edit(_ item: SineItem) {
    model.teamSeed = item
    model.show("team")
  }
}

struct TeamEditor: View {
  @ObservedObject var model: SineSession
  @SineState private var name = ""
  @SineState private var codex = ""
  @SineState private var agy = ""
  @SineState private var steps = ""
  @SineState private var acceptance = ""
  @SineState private var review = "both"
  @SineState private var selected = Set<String>()
  var book: SineItem { model.teamSeed.child("book") }
  var available: [SineItem] {
    let saved = model.state.items("people")
    return saved + book.items("agents").filter { p in !saved.contains { $0.id == p.id } }
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 15) {
      TextField("团队名称", text: $name).sineField()
      Text("分工").fontWeight(.medium)
      TextField("Codex 的职责，可留空", text: $codex, axis: .vertical).lineLimit(2...5).sineField()
      TextField("Antigravity 的职责，可留空", text: $agy, axis: .vertical).lineLimit(2...5).sineField()
      ForEach(available) { p in
        Toggle(
          isOn: Binding(
            get: { selected.contains(p.id) },
            set: { on in
              if on { selected.insert(p.id) } else { selected.remove(p.id) }
            })
        ) {
          HStack {
            PersonFace(person: p, size: 27)
            Text(p["name"])
            Text(p["duty"]).lineLimit(1).foregroundStyle(Ink.sub)
          }
        }
      }
      Text("工作流程").fontWeight(.medium)
      TextField("每行一步，最多十二步", text: $steps, axis: .vertical).lineLimit(3...12).sineField()
      TextField("验收标准", text: $acceptance, axis: .vertical).lineLimit(2...6).sineField()
      Picker("评审偏好", selection: $review) {
        Text("双向互评").tag("both")
        Text("Codex 评审").tag("codex")
        Text("Antigravity 评审").tag("antigravity")
        Text("直接汇总").tag("none")
      }.frame(maxWidth: 350)
      let alreadySaved = model.teamSeed.id.isEmpty && model.createdTeam != nil
      if alreadySaved {
        Text("团队已保存。可返回列表查看或另建同名团队。").foregroundStyle(Ink.green)
      }
      Button(model.isCreating ? "保存中…" : "保存团队") {
        guard model.online, !model.isCreating else { return }
        let fields: DeskObject = [
          "name": name, "codex": codex, "antigravity": agy,
          "steps": steps.split(separator: "\n").map(String.init),
          "acceptance": acceptance, "review": review,
          "agents": available.filter { selected.contains($0.id) }.map(\.raw),
        ]
        model.saveTeam(fields)
      }.buttonStyle(QuietButton(prominent: true, pad: 15)).disabled(
        !model.online || alreadySaved || name.trimmed.isEmpty || steps.trimmed.isEmpty
          || acceptance.trimmed.isEmpty)
    }.disabled(model.isCreating).onAppear {
      name = book["name"]
      codex = book["codex"]
      agy = book["antigravity"]
      steps = book.strings("steps").joined(separator: "\n").or("确认范围\n完成分工\n核对结果")
      acceptance = book["acceptance"].or("列出成果、验证结果与未完成项。")
      review = book["review"].or("both")
      selected = Set(book.items("agents").map(\.id))
    }
  }
}

struct SineRoundDraft {
  let room, mode: String
  var goal: String
  let template, chair, thinking: String
  let selected: Set<String>
  let tasks, sources, routes, efforts: [String: String]
}

extension SineSession {
  func memberRoute(_ id: String) -> SineItem? {
    let route = state.child("memberRoutes").child(id)
    return route.empty ? nil : route
  }

  func recommendedModel(for member: String) -> SineItem? {
    let choices = models.filter { $0["member"] == member }
    return choices.first { $0.flag("recommended") } ?? choices.first
  }

  func roundCaption(_ person: SineItem) -> String {
    let assigned = modelCaption(person)
    guard !state.flag("group"), person.id == assistant, !model.empty,
      modelID != person.routeID
    else { return assigned }
    // A team duty uses the saved member, while direct messages may use a different model.
    var direct = person.raw
    direct["member"] = model["member"]
    direct["model"] = model["model"]
    return "本轮 " + assigned + " · 直聊 " + modelCaption(SineItem(direct))
  }
}

struct CollaborationPanel: View {
  @ObservedObject var model: SineSession
  @SineState private var mode = "both"
  @SineState private var goal = ""
  @SineState private var selected = Set<String>()
  @SineState private var tasks = [String: String]()
  @SineState private var sources = [String: String]()
  @SineState private var routes = [String: String]()
  @SineState private var efforts = [String: String]()
  @SineState private var chair = ""
  @SineState private var thinking = ""
  @SineState private var template = ""
  var hosting: Bool { mode == "outline" || mode == "digest" }
  var forwarding: Bool { ["review", "ask", "answer"].contains(mode) }
  var replies: [SineItem] { model.rows.filter(\.canReview) }
  var guided: BuiltInSkill? {
    guard let skill = model.roundSkill, skill != .team && skill != .review else { return nil }
    return skill
  }
  var canStage: Bool {
    switch (model.roundSkill, mode) {
    case (.team, "both"), (.team, "split"), (.handoff, "both"), (.review, "review"): return true
    default: return false
    }
  }
  var selectedTeam: SineItem {
    if !model.state.id.isEmpty { return model.state.child("book") }
    return model.state.items("teams").first { $0.id == template }?.child("book") ?? SineItem()
  }
  var roster: [SineItem] {
    var result = model.builtInMembers
    let ids = model.state.strings("groupMembers")
    if !ids.isEmpty {
      let available = result + model.state.items("roster")
      return ids.compactMap { id in available.first { $0.id == id } }
    }
    let extras =
      model.state.items("roster") + selectedTeam.items("agents") + model.state.items("people")
    for p in extras where !result.contains(where: { $0.id == p.id }) { result.append(p) }
    return result
  }
  var readyToStage: Bool {
    if guided == .handoff {
      return selected.isSubset(of: Set(roster.map(\.id))) && model.canStageHandoff(selected)
    }
    return valid
  }
  var valid: Bool {
    if hosting { return !chair.isEmpty && (mode == "digest" || !goal.trimmed.isEmpty) }
    if selected.isEmpty || !selected.isSubset(of: Set(roster.map(\.id))) { return false }
    if let guided {
      guard selected.count == 1, let id = selected.first else { return false }
      let pending = model.context.choices[id]
      if guided == .handoff && !model.canStageHandoff(selected) { return false }
      if guided == .compact && (pending?.items("items").isEmpty ?? true) {
        return false
      }
      if guided == .fresh && pending?["mode"] != "empty" { return false }
    }
    if mode == "split" { return selected.allSatisfy { !(tasks[$0] ?? "").trimmed.isEmpty } }
    if forwarding {
      return selected.allSatisfy { id in
        guard let source = sources[id], !source.isEmpty else { return false }
        return replies.contains { $0.id == source && $0["owner"] != id }
      }
    }
    return !goal.trimmed.isEmpty
  }
  func options(_ person: SineItem) -> [SineItem] {
    model.models.filter { $0["member"] == person["member"] }
  }
  func effectiveEffort(_ id: String) -> String {
    efforts[id] ?? model.memberRoute(id)?["effort"] ?? ""
  }
  func pick(_ person: SineItem) -> String {
    model.memberRoute(person.id)?.routeID ?? routes[person.id]
      ?? model.recommendedModel(for: person["member"])?.id ?? ""
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 17) {
      if let guided {
        Label(
          guided == .handoff ? "先选接收人，再选本轮材料" : "选择一位助手设置" + guided.title,
          systemImage: guided.icon
        ).font(.system(size: 17, weight: .medium))
      } else {
        Picker("本轮", selection: $mode) {
          Text("共同任务").tag("both")
          Text("分开写").tag("split")
          Text("主持拆分").tag("outline")
          if !model.state.id.isEmpty {
            Text("汇总").tag("digest")
            Text("互评").tag("review")
            Text("转问").tag("ask")
            Text("答复").tag("answer")
          }
        }.labelsHidden().pickerStyle(.segmented)
      }
      if model.state.id.isEmpty && !model.state.items("teams").isEmpty {
        Picker(
          "复用团队",
          selection: Binding(
            get: { template },
            set: { value in
              guard template != value else { return }
              model.context.discardGroup()
              template = value
              selected = []
              sources = [:]
              tasks = [:]
            })
        ) {
          Text("自行选择").tag("")
          ForEach(model.state.items("teams")) { item in
            Text(item.child("book")["name"]).tag(item.id)
          }
        }
      }
      if !selectedTeam.empty {
        Text(selectedTeam["name"] + " · " + selectedTeam.strings("steps").joined(separator: " → "))
          .font(.system(size: 14)).foregroundStyle(Ink.sub).fixedSize(
            horizontal: false, vertical: true)
      }
      if mode != "digest" {
        TextField(
          forwarding ? "补充要求，可留空" : mode == "split" ? "共同目标，可留空" : "写下本轮目标", text: $goal,
          axis: .vertical
        )
        .lineLimit(3...10).sineField()
      }
      if hosting {
        Text("本轮主持").fontWeight(.medium)
        ModelPicker(models: model.models, selected: $chair, effort: $thinking)
        Text("只生成建议，不执行任务或代发消息。").foregroundStyle(Ink.sub)
      } else {
        if guided == nil { Text("由你选择本轮收件人").fontWeight(.medium) }
        ForEach(roster) { person in member(person) }
      }
      HStack {
        if canStage {
          Button("放入草稿") {
            rememberDraft()
            model.stageRound()
          }.buttonStyle(QuietButton(hot: true, pad: 16)).disabled(
            !readyToStage || !model.nonce.isEmpty)
        }
        Button(hosting ? "预览主持请求" : "核对整单") { submit() }.buttonStyle(
          QuietButton(prominent: true, pad: 16)
        )
        .disabled(!valid || !model.nonce.isEmpty)
        Text(model.projectInfo["name"]).font(.system(size: 14)).foregroundStyle(Ink.sub)
      }
    }.onAppear {
      if let d = model.roundDraft, d.room == model.state.id {
        mode = d.mode
        goal = d.goal
        template = d.template
        chair = d.chair
        thinking = d.thinking
        selected = d.selected
        tasks = d.tasks
        sources = d.sources
        routes = d.routes
        efforts = d.efforts
        return
      }
      mode = model.intent
      goal = forwarding && model.roundSkill != .review ? "" : model.draft
      template = model.teamID
      chair = model.modelID
      thinking = model.effort
    }
  }
  func member(_ p: SineItem) -> some View {
    let id = p.id
    return VStack(alignment: .leading, spacing: 11) {
      HStack(spacing: 9) {
        Toggle(
          isOn: Binding(
            get: { selected.contains(id) },
            set: { value in
              if value {
                if guided != nil {
                  for previous in selected where previous != id { model.dropContext(previous) }
                  selected = []
                }
                selected.insert(id)
                if model.source["owner"] != id && !model.source.id.isEmpty {
                  sources[id] = model.source.id
                }
              } else {
                model.dropContext(id, explain: true)
                selected.remove(id)
              }
            })
        ) {
          HStack {
            PersonFace(person: p, size: 30)
            Text(p["name"]).lineLimit(1)
          }
        }
        Spacer()
        if id == p["member"] && selected.contains(id) {
          ModelPicker(
            models: options(p),
            selected: Binding(
              get: { pick(p) },
              set: { value in
                if value != pick(p) {
                  model.dropContext(id, explain: true)
                  routes[id] = value
                  efforts.removeValue(forKey: id)
                }
              }),
            effort: Binding(
              get: { effectiveEffort(id) },
              set: { value in
                if value != effectiveEffort(id) {
                  model.dropContext(id, explain: true)
                  efforts[id] = value
                }
              }), compact: true, modelLocked: model.memberRoute(id) != nil
          )
        } else if id != p["member"] {
          let caption = model.roundCaption(p)
          Text(verbatim: caption).font(.system(size: 14))
            .foregroundStyle(Ink.sub).lineLimit(1).truncationMode(.middle).help(caption)
        }
      }
      if selected.contains(id) {
        let duty = selectedTeam[id].or(p["duty"])
        if !duty.isEmpty {
          Text(duty).font(.system(size: 14)).foregroundStyle(Ink.sub).fixedSize(
            horizontal: false, vertical: true)
        }
        if mode == "both" || mode == "split" {
          HStack {
            Button {
              rememberDraft()
              let routes = fieldsFor(p)
              model.openContext(
                owner: id,
                fields: [
                  "mode": "both", "selected": [id], "routes": routes, "team": template,
                  "roster": [id],
                  "text": mode == "split" ? tasks[id] ?? "" : goal,
                ], skill: guided)
            } label: {
              Label(
                guided == .handoff ? "选择材料" : guided?.title ?? "上下文",
                systemImage: guided?.icon ?? "rectangle.stack")
            }.buttonStyle(QuietButton(hot: true))
            if let choice = model.context.choices[id] {
              Text(contextSummary(choice)).font(.system(size: 14)).foregroundStyle(Ink.green)
              SineGlyph("xmark", "取消本轮选择") { model.dropContext(id) }
            } else {
              let badge = model.contextBadge(
                owner: id, routeID: id == p["member"] ? pick(p) : p.routeID)
              if badge.count("count") > 0 {
                Text("固定 " + String(badge.count("count")) + " 条").font(.system(size: 14))
                  .foregroundStyle(Ink.sub)
              }
              let status = badge.child("usage")
              if status["kind"] == "api" {
                Text(historyLabel(status, limit: model.skillPreferences.history)).font(
                  .system(size: 14)
                ).foregroundStyle(Ink.sub)
              } else if status.raw["percent"] is NSNumber {
                Text("上次回报 " + String(status.count("percent")) + "%").font(.system(size: 14))
                  .foregroundStyle(Ink.sub)
              }
            }
          }
        }
        if mode == "split" {
          TextField(
            "给" + p["name"] + "的任务",
            text: Binding(get: { tasks[id] ?? "" }, set: { tasks[id] = $0 }), axis: .vertical
          )
          .lineLimit(2...10).sineField()
          if !duty.isEmpty {
            Button("填入职责") { tasks[id] = duty }.buttonStyle(QuietButton(hot: true))
          }
        } else if forwarding {
          Picker("引用", selection: Binding(get: { sources[id] ?? "" }, set: { sources[id] = $0 })) {
            Text("选择另一位助手的回复").tag("")
            ForEach(replies.filter { $0["owner"] != id }.reversed()) { r in
              Text(r["name"] + " · " + String(r["body"].prefix(32))).tag(r.id)
            }
          }
        }
      }
    }.card()
  }
  func fieldsFor(_ person: SineItem) -> [String: DeskObject] {
    let id = person.id
    guard id == person["member"], let m = options(person).first(where: { $0.id == pick(person) })
    else { return [:] }
    var entry: DeskObject = ["member": m["member"], "model": m["model"]]
    if let explicit = efforts[id] {
      // Only send effort when explicitly changed; "" explicitly resets to model default.
      entry["effort"] = explicit
    }
    return [id: entry]
  }
  func submit() {
    guard valid, model.nonce.isEmpty else { return }
    let ids = roster.map(\.id).filter { selected.contains($0) }
    var per = [String: DeskObject]()
    for p in roster where !hosting && p.id == p["member"] && selected.contains(p.id) {
      let fields = fieldsFor(p)
      guard !fields.isEmpty else {
        model.note("所选模型暂不可用，请核对后再发送。")
        return
      }
      per.merge(fields) { _, new in new }
    }
    var fields: DeskObject = [
      "mode": mode, "text": goal, "selected": ids, "assignments": tasks, "sources": sources,
      "team": template, "routes": per, "roster": ids,
    ]
    if hosting, let m = model.models.first(where: { $0.id == chair }) {
      fields["route"] = ["member": m["member"], "model": m["model"], "effort": thinking]
    }
    rememberDraft()
    model.begin(fields)
  }
  func rememberDraft() {
    model.roundDraft = SineRoundDraft(
      room: model.state.id, mode: mode, goal: goal, template: template, chair: chair,
      thinking: thinking,
      selected: selected, tasks: tasks, sources: sources, routes: routes, efforts: efforts)
  }
}

struct RoundReview: View {
  @ObservedObject var model: SineSession
  @SineState private var picks = [String: [String]]()
  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      Text(model.preview["project"]).fontWeight(.medium)
      Text(model.preview["workspace"]).font(.system(size: 15)).foregroundStyle(Ink.sub)
        .textSelection(.enabled)
      if model.preview.flag("changing") {
        Text("连接或模型已变化，请核对要带入的记忆。").foregroundStyle(Ink.warning)
      }
      ForEach(model.preview.items("cards")) { card in
        VStack(alignment: .leading, spacing: 8) {
          let effortText = card["effortLabel"].or(card["effort"].or("默认"))
          Text(
            [card["name"], card["service"], card["model"], "思考 " + effortText]
              .joined(separator: " · ")
          ).fontWeight(.medium)
          let usage = card.child("usage")
          if card["mode"] == "empty" || card["mode"] == "fresh" {
            Label(contextMode(card["mode"]) + " · 不带旧历史和可选记忆", systemImage: "arrow.triangle.branch")
              .font(.system(size: 14)).foregroundStyle(Ink.green)
          } else if usage["kind"] == "api" {
            if usage.count("omitted") > 0 && usage.count("included") == 0 {
              Text("最近一轮超过历史上限。本次无法带入旧问答，可返回选择交接材料。").foregroundStyle(Ink.warning)
            }
            Text(historyLabel(usage)).font(.system(size: 14)).foregroundStyle(
              usage.count("omitted") > 0 ? Ink.warning : Ink.sub)
          } else if usage.raw["percent"] is NSNumber {
            Text("上次回报 " + String(usage.count("percent")) + "%").font(.system(size: 14))
              .foregroundStyle(Ink.sub)
          }
          if !card["endpoint"].isEmpty {
            Text(card["endpoint"]).textSelection(.enabled).foregroundStyle(Ink.warning)
          }
          Text(verbatim: card["body"]).textSelection(.enabled).lineSpacing(4).fixedSize(
            horizontal: false, vertical: true)
          if !card.items("notes").isEmpty {
            Divider()
            Text("带给这位助手的记忆").font(.system(size: 15, weight: .medium))
            ForEach(card.items("notes")) { n in
              Toggle(
                n["text"],
                isOn: Binding(
                  get: { picks[card.id]?.contains(n.id) == true },
                  set: { on in
                    if on {
                      picks[card.id, default: []].append(n.id)
                    } else {
                      picks[card.id]?.removeAll { $0 == n.id }
                    }
                  })
              ).fixedSize(horizontal: false, vertical: true)
            }
          }
        }.frame(maxWidth: .infinity, alignment: .leading).card()
      }
      if !model.preview["control"].isEmpty || model.preview.flag("recovery") {
        Text(model.preview["explain"]).font(.system(size: 15)).foregroundStyle(Ink.sub)
          .fixedSize(horizontal: false, vertical: true)
      } else {
        DisclosureGroup("统一沟通规则") {
          Text(model.preview["explain"]).font(.system(size: 14)).foregroundStyle(Ink.sub)
        }
      }
      HStack {
        Button(
          model.preview["control"].isEmpty
            ? (model.preview.items("cards").count > 1 ? "整单发送" : "确认发送")
            : "确认" + goalActionTitle(model.preview["control"])
        ) {
          model.acceptPreview(picks)
        }
        .buttonStyle(QuietButton(prominent: true, pad: 17))
        if model.canEditRound {
          Button("返回修改") { model.editRound() }.buttonStyle(QuietButton(hot: true))
        }
        Button("取消") { model.closePanel() }.buttonStyle(QuietButton())
      }
    }.onAppear { for c in model.preview.items("cards") { picks[c.id] = c.strings("selected") } }
  }
}
