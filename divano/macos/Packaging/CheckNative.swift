import AppKit
import Foundation
import SwiftUI

// A real AppKit hosting surface with synthetic values. No live data or service launches.
@main @MainActor struct CheckNative {

  static func checkSkills(_ host: Workbench, state: DeskObject) {
    let domain = "sine.check." + UUID().uuidString
    let preferences = UserDefaults(suiteName: domain)!
    defer { preferences.removePersistentDomain(forName: domain) }
    let model = SineSession(host, skillStore: preferences)
    var calls = [SineItem]()
    model.post = {
      calls.append(SineItem($0))
      return true
    }
    model.online = true
    model.setState(SineItem(state))
    let route = model.modelID
    let previous = "已有草稿 🌿\n第二行 "
    model.refreshDraft(previous)
    model.toggleSkills()
    precondition(model.skillResults == [.context, .handoff, .kb, .team, .review, .goal])
    precondition(model.handleSkillKey(126) && model.activeSkill == .goal)
    precondition(model.handleSkillKey(125) && model.activeSkill == .context)
    model.toggleCatalog()
    precondition(model.skillResults.count == 9 && Set(model.skillResults).count == 9)
    precondition(model.handleSkillKey(53) && model.skillMenu == nil && model.draft == previous)
    model.editComposer("/")
    model.editComposer("/sxw")
    precondition(model.activeSkill == .context && model.composerText == "/sxw")
    model.saveDraft()
    precondition(calls.last?["text"] == previous)
    model.cancelSkills()
    precondition(model.composerText == previous)
    model.editComposer("/")
    model.editComposer("")
    precondition(model.skillMenu == nil && model.composerText == previous)
    for plain in [
      "/Library/Example/src", "//files", "https://example.org/a", "解释 /kb", "> /fresh",
      String(repeating: "\u{60}", count: 3) + "\n/team", "/goal 记录结果",
    ] {
      model.editComposer(plain)
      precondition(model.skillMenu == nil && model.composerText == plain)
    }
    model.editComposer("/team", typed: false)
    precondition(model.skillMenu == nil)
    model.sendMessage()
    precondition(model.panel?.id == "round" && model.intent == "both")
    model.closePanel()
    model.refreshDraft(previous)
    for (query, skill) in [
      ("ctx", BuiltInSkill.context), ("交接", .handoff), ("zsk", .kb), ("团队", .team), ("HP", .review),
      ("mubiao", .goal), ("固定", .pin), ("精简", .compact), ("xk", .fresh),
    ] {
      model.editComposer("/" + query)
      precondition(model.activeSkill == skill)
      model.cancelSkills()
    }
    model.editComposer("/nosuchskill")
    model.sendMessage()
    precondition(model.skillResults.isEmpty && model.skillMenu != nil && model.draft == previous)
    model.cancelSkills()
    for entry in [BuiltInSkill.context, .pin, .fresh, .compact] {
      model.editComposer("/" + entry.rawValue)
      model.sendMessage()
      precondition(model.panel?.id == "context" && model.context.skill == entry)
      precondition(calls.last?["op"] == "context" && calls.last?["text"] == previous)
      model.closePanel()
    }
    model.editComposer("/handoff")
    model.sendMessage()
    precondition(
      model.panel?.id == "round" && model.roundSkill == .handoff && model.roundDraft == nil)
    model.closePanel()
    model.editComposer("/review")
    model.sendMessage()
    precondition(model.panel == nil && !model.notice.isEmpty)
    var team = state
    team["group"] = true
    team["rows"] = [["id": "result", "role": "assistant", "state": "completed", "body": "完成"]]
    model.setState(SineItem(team))
    model.editComposer("/review")
    model.sendMessage()
    precondition(model.panel?.id == "round" && model.intent == "review")
    model.closePanel()
    model.editComposer("/fresh")
    model.sendMessage()
    precondition(model.panel?.id == "round" && model.roundSkill == .fresh)
    model.closePanel()
    model.toggleSkills()
    model.openSkill(.goal)
    precondition(model.panel?.id == "goal" && model.goalSeed == previous)
    model.closePanel()
    precondition(model.modelID == route && model.draft == previous && model.nonce.isEmpty)
    let staged = SineRoundDraft(
      room: model.state.id, mode: "both", goal: "", template: "", chair: "", thinking: "",
      selected: ["codex"], tasks: [:], sources: [:], routes: [:], efforts: [:])
    model.round("both", skill: .handoff)
    model.roundDraft = staged
    precondition(!model.canStageHandoff(staged.selected))
    model.stageRound()
    precondition(model.staged == nil && model.panel?.id == "round")
    model.context.choices["codex"] = SineItem(["items": [["id": "s1"]]])
    precondition(model.canStageHandoff(staged.selected))
    precondition(!model.canStageHandoff([]) && !model.canStageHandoff(["antigravity"]))
    precondition(!model.canStageHandoff(["codex", "antigravity"]))
    model.stageRound()
    precondition(model.panel == nil && model.staged?.skill == .handoff)
    precondition(model.draft == previous && model.composerText.isEmpty)
    precondition(model.staged?.label == "交接给 Codex · 1 段")
    model.editComposer("修订交接")
    model.sendMessage()
    precondition(model.panel?.id == "round" && model.roundDraft?.goal == "修订交接")
    precondition(model.context.choices["codex"]?.items("items").count == 1)
    model.closePanel()
    model.clearStage()
    precondition(model.staged == nil && model.draft == previous && model.context.choices.isEmpty)
    model.openSkill(.goal)
    model.stageGoal("核对发布", actor: "codex", checks: "无重复", budget: "3000")
    model.sendMessage()
    precondition(model.panel?.id == "goal" && model.goalSeed == "核对发布")
    model.closePanel()
    precondition(model.staged?.skill == .goal)
    model.project = "changed"
    model.sendMessage()
    precondition(model.panel == nil && model.staged == nil && model.draft == previous)
    model.project = "scratch"
    model.openSkill(.goal)
    model.stageGoal("核对发布", actor: "codex", checks: "无重复", budget: "3000")
    model.chooseModel("codex:demo")
    model.sendMessage()
    precondition(model.panel == nil && model.staged == nil && model.draft == previous)
    model.openSkill(.goal)
    model.stageGoal("核对发布", actor: "codex", checks: "无重复", budget: "3000")
    model.editComposer("/team")
    team["id"] = "other"
    team["draft"] = "另一个对话"
    model.setState(SineItem(team))
    precondition(model.skillMenu == nil && model.staged == nil && model.composerText == "另一个对话")
    precondition(calls.allSatisfy { ["draft", "context"].contains($0["op"]) })
    print(
      "PASS built-in skills, keyboard wrap, paths, aliases, guarded routing, room isolation and no delivery"
    )
    model.skillPreferences.set(.pin, enabled: true)
    precondition(!model.skillPreferences.favorites.contains(.pin))
    model.skillPreferences.set(.goal, enabled: false)
    model.skillPreferences.set(.pin, enabled: true)
    model.skillPreferences.move(.pin, by: -1)
    model.skillPreferences.history = 3
    model.skillPreferences.reminder = 80
    model.skillPreferences.showMeter = false
    let reopen = SineSession(host, skillStore: preferences)
    precondition(
      reopen.skillPreferences.favorites == [.context, .handoff, .kb, .team, .pin, .review])
    precondition(!reopen.skillPreferences.showMeter && reopen.skillPreferences.history == 3)
    precondition(!reopen.skillPreferences.warns(SineItem(["used": 99])))
    precondition(reopen.skillPreferences.warns(SineItem(["percent": 80])))
    for item in BuiltInSkill.allCases { model.skillPreferences.set(item, enabled: false) }
    precondition(model.skillPreferences.favorites.count == 1)
    model.refreshDraft("测试历史偏好")
    model.begin(["mode": "both", "text": model.draft])
    precondition(calls.last?["op"] == "begin" && calls.last?.count("historyLimit") == 3)
    print("PASS local skill preferences, persisted ordering, limits and unknown quota")
  }

  static func main() throws {
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    let host = Workbench()
    let client = host.session
    let now = Date(timeIntervalSince1970: 1_792_000_000.123)
    let checked = (now.timeIntervalSince1970 * 1000).rounded()
    func cycle(_ period: String, _ value: Double) -> DeskObject {
      [
        "id": period, "period": period, "remaining": value, "value": "\(Int(value))%",
        "reset": checked + 10_800_000,
      ]
    }
    let week = cycle("每周", 74)
    let hour = cycle("5 小时", 48)
    let primary: DeskObject = [
      "id": "codex", "name": "Codex", "enabled": true, "checkedAt": checked,
      "groups": [["name": "", "windows": [week, hour]]],
    ]
    let secondary: DeskObject = [
      "id": "antigravity", "name": "Antigravity", "enabled": true, "checkedAt": checked,
      "groups": [
        ["name": "Gemini", "windows": [cycle("每周", 63)]],
        ["name": "Claude / GPT", "windows": [cycle("每周", 0)]],
      ],
    ]
    let two = QuotaReading(SineItem(primary), model: "", now: now)
    precondition(two.fraction(two.weekly) == 0.74 && two.fraction(two.hours) == 0.48)
    let before = QuotaReading(SineItem(primary), model: "", now: now.addingTimeInterval(899.999))
    precondition(!before.stale)
    let stale = QuotaReading(SineItem(primary), model: "", now: now.addingTimeInterval(900))
    precondition(stale.stale && stale.fraction(stale.hours) == nil)
    let one = QuotaReading(SineItem(secondary), model: "gemini-example", now: now)
    precondition(one.hours == nil && one.fraction(one.weekly) == 0.63)
    let empty = QuotaReading(SineItem(secondary), model: "claude-example", now: now)
    precondition(empty.fraction(empty.weekly) == 0 && empty.hours == nil)
    let unknown = QuotaReading(SineItem(secondary), model: "x", now: now)
    precondition(unknown.fraction(unknown.weekly) == nil && unknown.hours == nil)
    print("PASS double, single, exhausted, unknown, expired and model-specific quota rings")
    let actual = Date().timeIntervalSince1970 * 1000
    var sampleA = primary
    var sampleB = secondary
    sampleA["checkedAt"] = actual
    sampleB["checkedAt"] = actual
    sampleA["groups"] = [
      [
        "name": "",
        "windows": [
          week.merging(["reset": actual + 10_800_000]) { _, b in b },
          hour.merging(["reset": actual + 10_800_000]) { _, b in b },
        ],
      ]
    ]
    sampleB["groups"] = [
      [
        "name": "Gemini",
        "windows": [cycle("每周", 63).merging(["reset": actual + 10_800_000]) { _, b in b }],
      ]
    ]
    let id = UUID().uuidString.lowercased()
    let assistant = client.primary
    let route: DeskObject = ["member": "antigravity", "model": "gemini-test"]
    let check: DeskObject = [
      "token": "demo", "label": "Antigravity", "project": "当前项目", "scope": "fixed",
      "member": "antigravity",
    ]
    let people: DeskObject = [
      "id": assistant, "name": "小弦", "face": "fern", "wave": "sine", "member": "antigravity",
      "model": "gemini-test",
    ]
    let models: [DeskObject] = [
      [
        "id": "codex:demo", "goals": true, "member": "codex", "model": "demo", "name": "Codex",
        "service": "Codex",
        "levels": [["id": "high", "name": "高"]],
      ],
      [
        "id": "antigravity:gemini-test", "member": "antigravity", "model": "gemini-test",
        "name": "Antigravity", "service": "Antigravity", "levels": [["id": "high", "name": "高"]],
      ],
    ]
    let rooms: [DeskObject] = [
      [
        "id": id, "title": "检查开发环境", "project": "当前项目", "state": "waiting", "pending": 1,
        "assistant": assistant,
      ],
      ["id": "other", "title": "整理发布清单", "state": "idle", "assistant": assistant],
      ["id": "another", "title": "采样库命名规则", "state": "idle", "assistant": assistant],
    ]
    let question: DeskObject = ["id": "a", "role": "user", "body": "帮我检查一下 Antigravity 的安装状态。"]
    var response: DeskObject = [
      "id": "b", "role": "assistant", "name": "小弦", "face": "fern", "wave": "sine",
      "state": "waiting",
      "localOnly": true, "localCheck": check, "body": "我会核对版本和签名，不会运行目标程序或修改文件。",
    ]
    var state: DeskObject = [
      "id": id, "primary": assistant, "ready": true, "models": models, "rooms": rooms,
      "quotas": [sampleA, sampleB],
      "rows": [question, response], "route": route, "person": people, "assistant": assistant,
      "title": "检查开发环境", "project": "scratch",
      "projects": [["id": "scratch", "name": "临时工作区", "scratch": true]], "activity": "waiting",
    ]
    checkSkills(host, state: state)
    var sent = [DeskObject]()
    client.post = {
      sent.append($0)
      return true
    }
    client.online = true
    client.setState(SineItem(state))
    precondition(client.modelID == "antigravity:gemini-test")
    for input in ["/goal", "/goal pause", "/goal resume", "/goal clear", "/goal 整理清单"] {
      client.refreshDraft(input)
      client.sendMessage()
      precondition(!sent.contains { $0["op"] as? String == "begin" } && client.draft == input)
      client.closePanel()
      client.message = ""
    }
    client.refreshDraft("保留草稿")
    let count = sent.count
    precondition(!client.appendCitation("不应加入", room: "other"))
    precondition(!client.appendCitation(String(repeating: "a", count: 24001), room: id))
    precondition(client.appendCitation("笔记引用　示例.md · 第 3 行\n> /goal pause", room: id))
    precondition(
      client.draft.hasPrefix("保留草稿") && sent.count == count + 1
        && sent.last?["op"] as? String == "draft")
    client.notice = ""
    client.refreshDraft("测试一次发送")
    client.sendMessage()
    let nonce = client.nonce
    client.sendMessage()
    precondition(!nonce.isEmpty && sent.filter { $0["op"] as? String == "begin" }.count == 1)
    client.receive("prepared", ["origin": id, "nonce": nonce, "token": "one", "turns": []])
    client.receive("sent", ["id": id, "nonce": nonce, "text": "测试一次发送"])
    precondition(
      sent.filter { $0["op"] as? String == "dispatch" }.count == 1 && client.draft.isEmpty)
    client.receive("prepared", ["origin": id, "nonce": nonce, "token": "one", "turns": []])
    precondition(sent.filter { $0["op"] as? String == "dispatch" }.count == 1)
    client.roundDraft = SineRoundDraft(
      room: id, mode: "split", goal: "核对", template: "", chair: "", thinking: "",
      selected: ["codex"], tasks: ["codex": "任务"], sources: [:], routes: [:], efforts: [:])
    client.begin(["mode": "split", "text": "核对"])
    let reviewNonce = client.nonce
    client.receive("preview", ["id": id, "nonce": reviewNonce, "token": "split"])
    precondition(client.canEditRound)
    client.editRound()
    precondition(
      client.nonce.isEmpty && client.panel?.id == "round"
        && client.roundDraft?.tasks["codex"] == "任务")
    client.receive("prepared", ["origin": id, "nonce": reviewNonce, "token": "split", "turns": []])
    precondition(sent.filter { $0["op"] as? String == "dispatch" }.count == 1)
    client.closePanel()
    let start = sent.count
    client.openContext()
    let request = client.context.request
    precondition(sent.last?["op"] as? String == "context" && client.panel?.id == "context")
    client.receive("context", ["nonce": "stale", "id": id, "token": "ignore"])
    precondition(client.context.report.empty)
    let item: DeskObject = [
      "id": "source", "kind": "reply", "anchor": "b", "version": "v",
      "label": "第 1 轮 · 小弦 · 助手判断", "text": "输出中没有发现重复发送。",
    ]
    let usage: DeskObject = [
      "kind": "service", "used": 62400, "max": 80000, "percent": 78, "time": checked,
      "last": checked,
    ]
    var report: DeskObject = [
      "nonce": request, "id": id, "token": "checked", "service": "Codex", "model": "demo",
      "name": "小弦", "project": "临时工作区", "usage": usage, "pins": [["text": "只做评审，不改文件。"]],
      "items": [item], "earlier": 0, "notes": ["回复使用中文。"],
    ]
    client.receive("context", report)
    precondition(client.context.report["token"] == "checked")
    let choice: DeskObject = ["token": "checked", "mode": "fresh", "items": [item], "count": 1]
    client.applyContext(choice)
    precondition(sent.last?["op"] as? String == "applyContext")
    precondition(
      !sent[start...].contains { ["begin", "dispatch"].contains($0["op"] as? String ?? "") })
    client.receive("contextApplied", ["nonce": client.context.request, "id": id, "choice": choice])
    precondition(client.context.direct["mode"] == "fresh" && client.panel == nil)
    client.refreshDraft("验收交接")
    client.sendMessage()
    precondition(SineItem(sent.last!).child("contexts").child(client.assistant)["mode"] == "fresh")
    client.abandon()
    let other = client.modelID == "codex:demo" ? "antigravity:gemini-test" : "codex:demo"
    client.chooseModel(other)
    precondition(client.context.direct.empty && client.draft == "验收交接")
    client.refreshDraft("")
    client.notice = ""
    print(
      "PASS pending context, stale report, explicit handoff, no dispatch on apply, discard on model switch"
    )
    client.saveMemory(client.primary, text: "样例", route: "codex:old-model")
    precondition(client.memoryRoute == "codex:old-model" && client.memoryRoute != client.modelID)
    client.closePanel()
    client.message = ""
    print("PASS preserved split edits, stale send rejection and original model memory binding")
    print(
      "PASS composer selection, one send, stale approval refused, draft cleared on durable acknowledgement"
    )
    guard CommandLine.arguments.count == 2 else { return }
    let output = URL(fileURLWithPath: CommandLine.arguments[1])
    let window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 1160, height: 770), styleMask: [.borderless],
      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    host.window = window
    let view = NSHostingView(rootView: SineHome(model: client))
    view.sizingOptions = []
    window.contentView = view
    func draw(_ file: String, _ width: Int = 1160, _ height: Int = 770, dark: Bool = false) throws {
      window.setContentSize(NSSize(width: width, height: height))
      window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
      let limit = Date().addingTimeInterval(0.3)
      while Date() < limit { RunLoop.main.run(until: Date().addingTimeInterval(0.025)) }
      window.layoutIfNeeded()
      view.layoutSubtreeIfNeeded()
      let area = view.bounds
      guard let bitmap = view.bitmapImageRepForCachingDisplay(in: area) else {
        throw DeskIssue.invalid
      }
      view.cacheDisplay(in: area, to: bitmap)
      guard let image = bitmap.representation(using: .png, properties: [:]) else {
        throw DeskIssue.invalid
      }
      try image.write(to: output.appendingPathComponent(file + ".png"))
      print("PASS native render", file, width, height)
    }
    state["contexts"] = [
      ["id": assistant + ":" + client.modelID, "usage": usage, "count": 1] as DeskObject
    ]
    client.setState(SineItem(state))
    try draw("light")

    func editor(in target: NSView) -> SineTextView? {
      if let found = target as? SineTextView { return found }
      for child in target.subviews {
        if let result = editor(in: child) { return result }
      }
      return nil
    }
    guard let text = editor(in: view) else { throw DeskIssue.invalid }
    let firstCall = sent.count
    let notFoundRange = NSRange(location: NSNotFound, length: 0)
    func key(_ code: UInt16, _ chars: String, repeatKey: Bool = false) {
      let event = NSEvent.keyEvent(
        with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
        windowNumber: window.windowNumber, context: nil, characters: chars,
        charactersIgnoringModifiers: chars,
        isARepeat: repeatKey, keyCode: code)!
      text.keyDown(with: event)
    }
    text.insertText("/", replacementRange: notFoundRange)
    precondition(client.activeSkill == .context && client.draft.isEmpty)
    key(125, "\u{F701}")
    precondition(client.activeSkill == .handoff)
    key(126, "\u{F700}")
    precondition(client.activeSkill == .context)
    text.setMarkedText(
      "ping", selectedRange: NSRange(location: 4, length: 0), replacementRange: notFoundRange)
    precondition(text.hasMarkedText() && client.activeSkill == .context)
    text.insertText("评审", replacementRange: notFoundRange)
    precondition(!text.hasMarkedText() && client.activeSkill == .review)
    key(36, "\r", repeatKey: true)
    precondition(client.activeSkill == .review)
    key(36, "\r")
    precondition(client.skillMenu == nil && client.panel == nil && !client.notice.isEmpty)
    client.notice = ""
    text.insertText("/", replacementRange: NSRange(location: 0, length: text.string.utf16.count))
    key(53, "\u{1b}")
    precondition(client.skillMenu == nil && client.draft.isEmpty)
    precondition(
      !sent[firstCall...].contains {
        ["begin", "dispatch", "confirm"].contains($0["op"] as? String ?? "")
      })
    print("PASS AppKit slash, IME marked text, arrows, Return repeat, no fallback and Escape")
    client.editComposer("/")
    try draw("skills")
    client.toggleCatalog()
    try draw("catalog", 1030, 720, dark: true)
    client.toggleCatalog()
    client.scale = 1.4
    try draw("skills-narrow", 854, 575)
    client.editComposer("/评审")
    try draw("skills-search", 854, 575, dark: true)
    client.cancelSkills()
    client.round("both", skill: .handoff)
    client.roundDraft = SineRoundDraft(
      room: client.state.id, mode: "both", goal: "", template: "", chair: "", thinking: "",
      selected: ["antigravity"], tasks: [:], sources: [:], routes: [:], efforts: [:])
    client.context.choices["antigravity"] = SineItem(["items": [["id": "s1"], ["id": "s2"]]])
    client.stageRound()
    precondition(client.staged?.label == "交接给 Antigravity · 2 段")
    try draw("skill-draft", 854, 575)
    client.clearStage()
    client.scale = 1
    try draw("dark", 1030, 680, dark: true)
    client.scale = 1.4
    try draw("narrow", 854, 575)
    client.scale = 1
    response["localOnly"] = false
    response.removeValue(forKey: "localCheck")
    response["requests"] =
      [
        [
          "id": "request", "token": "r", "title": "命令审批", "available": true,
          "text": "cat server/package.json",
          "options": [
            ["id": "accept", "label": "允许一次"],
            [
              "id": "acceptForSession", "label": "记住此选择", "scope": "Allow for this project",
              "warning": "请核对当前目录。",
            ], ["id": "decline", "label": "拒绝"],
          ],
        ]
      ] as [DeskObject]
    state["rows"] = [question, response]
    client.setState(SineItem(state))
    try draw("approval", 920, 640)
    var retry = state
    var pending = response
    pending["body"] = "读取项目配置需要你的确认。"
    pending["canStop"] = true
    pending["runId"] = "mock-run"
    pending["stopToken"] = "retry-stop"
    pending["error"] = "上次停止未生效，请核对任务后再次停止。"
    pending["requests"] = [
      [
        "id": "request", "token": "retry", "title": "命令审批", "available": true, "retry": true,
        "text": "cat server/package.json",
        "options": [["id": "accept", "label": "允许一次"], ["id": "decline", "label": "拒绝"]],
      ] as DeskObject
    ]
    retry["rows"] = [["id": "a", "role": "user", "body": "帮我检查一下开发环境。"], pending]
    client.setState(SineItem(retry))
    try draw("retry", 982, 810)
    try draw("retry-narrow", 860, 630, dark: true)
    var progress = state
    let result: DeskObject = [
      "id": "first", "role": "assistant", "batch": "batch", "name": "若水", "face": "tide",
      "wave": "triangle", "owner": "codex", "member": "codex", "model": "demo",
      "state": "completed",
      "body": "已修复空白页。两项导出测试均通过。", "checkedAt": actual,
      "evidence": [
        "changed": 2, "files": ["Export.swift", "ExportTests.swift"], "total": 1,
        "checks": [
          ["id": "test", "name": "swift test --filter ExportTests", "ok": true, "code": 0]
            as DeskObject
        ],
      ] as DeskObject,
    ]
    let missing: DeskObject = [
      "id": "second", "role": "assistant", "batch": "batch", "name": "小满", "face": "ember",
      "wave": "pulse", "owner": "antigravity", "member": "antigravity", "model": "gemini-test",
      "state": "interrupted", "partial": true, "body": "已复核单页导出，多页导出还需验证。",
      "checkedAt": actual, "issueToken": "mock", "problem": "中断", "canRepair": true,
    ]
    progress["rows"] = [
      ["id": "batch", "role": "user", "body": "修复导出空白页，再复核单页和多页导出。"] as DeskObject, result, missing,
    ]
    progress["rooms"] =
      [["id": id, "title": "修复导出空白页", "unresolved": 1, "state": "failed"] as DeskObject]
      + rooms.dropFirst()
    progress["title"] = "修复导出空白页"
    progress["summary"] = "1 中断 · 1 完成"
    progress["activity"] = "failed"
    progress["group"] = true
    client.setState(SineItem(progress))
    precondition(client.room.needsAttention && client.rows.last?.problemOpen == true)
    try draw("recovery", 1140, 820)
    try draw("recovery-narrow", 868, 610, dark: true)
    progress["goals"] = [
      [
        "id": "thread", "key": "key", "member": "codex", "owner": "codex", "name": "若水",
        "model": "demo", "verified": true, "canControl": true, "status": "paused", "used": 740,
        "budget": 3000,
        "text": "修复导出空白页\n\n验收标准\n单页和多页分别通过回归测试。",
      ] as DeskObject
    ]
    client.setState(SineItem(progress))
    try draw("goal", 1100, 785)
    print("PASS goal drafts, no chat fallback, interrupted member attention")
    state["id"] = ""
    state["rows"] = []
    state["title"] = ""
    state["activity"] = "idle"
    client.setState(SineItem(state))
    try draw("empty")
    let panels = NSHostingView(rootView: SinePanels(model: client))
    panels.sizingOptions = []
    window.contentView = panels
    window.setContentSize(NSSize(width: 670, height: 650))
    for sample in [
      "assistant", "settings", "round", "connections", "goal", "repair", "tasks", "renewal",
      "context", "materials", "context-api", "context-group", "skills", "skill-handoff",
      "skill-fresh", "skill-compact", "skill-pin",
    ] {
      let key =
        sample == "renewal"
        ? "tasks"
        : sample == "context-group" || sample == "skill-handoff"
          ? "round"
          : sample == "materials" || sample == "context-api" || sample.hasPrefix("skill-")
            ? "context" : sample
      if key == "context" {
        client.setState(SineItem(progress))
        report["token"] = sample
        report["items"] = [
          item,
          [
            "id": "exit", "anchor": "b", "kind": "evidence", "label": "第 1 轮 · 小弦 · 回执摘录",
            "text": "检查 1 · 退出码 1 · 首错第 2 行\nFAIL expected one got two\n…\n9 passed, 1 failed",
            "time": checked,
          ] as DeskObject,
        ]
        client.context.anchor = sample == "materials" ? "b" : ""
        if sample.hasPrefix("skill-") {
          client.context = ContextSession()
          client.context.skill = BuiltInSkill(rawValue: String(sample.dropFirst(6)))
          report["items"] = [item.merging(["short": "输出中…无重复。"]) { _, value in value }]
          report["usage"] = usage
          report["service"] = "Codex"
        }
        if sample == "context-api" {
          report["usage"] =
            ["kind": "api", "included": 12, "omitted": 8, "last": checked] as DeskObject
          report["service"] = "第三方 API"
          window.appearance = NSAppearance(named: .darkAqua)
        }
        client.context.report = SineItem(report)
      }
      if sample == "context-group" {
        window.appearance = NSAppearance(named: .aqua)
        client.roundDraft = SineRoundDraft(
          room: client.state.id, mode: "split", goal: "验收并交接", template: "", chair: "",
          thinking: "",
          selected: ["codex", "antigravity"], tasks: ["codex": "核对记录", "antigravity": "仅做复审"],
          sources: [:], routes: [:], efforts: [:])
        client.context.choices["codex"] = SineItem(choice)
      }
      if sample == "skill-handoff" {
        client.roundSkill = .handoff
        client.roundDraft = SineRoundDraft(
          room: client.state.id, mode: "both", goal: "请根据选段复核，保持原文不变。", template: "", chair: "",
          thinking: "", selected: ["codex"], tasks: [:], sources: [:], routes: [:], efforts: [:])
      }
      if key == "goal" { client.chooseModel("codex:demo") }
      if key == "repair" || key == "tasks" {
        var preview = progress
        if sample == "renewal" {
          var goal = (progress["goals"] as! [DeskObject])[0]
          goal["verified"] = false
          goal["canControl"] = false
          goal["rebindToken"] = "mock-renewal"
          preview["goals"] = [goal]
        }
        client.setState(SineItem(preview))
        client.recoverySource = SineItem(missing)
      }
      client.panel = SinePanel(id: key)
      let end = Date().addingTimeInterval(0.12)
      while Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.02)) }
      window.layoutIfNeeded()
      let area = panels.bounds
      guard let bitmap = panels.bitmapImageRepForCachingDisplay(in: area) else {
        throw DeskIssue.invalid
      }
      panels.cacheDisplay(in: area, to: bitmap)
      try bitmap.representation(using: .png, properties: [:])?.write(
        to: output.appendingPathComponent((sample == "skills" ? "skill-settings" : sample) + ".png")
      )
    }
    window.close()
  }
}
