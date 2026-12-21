import AppKit
import Foundation
import SwiftUI

// A real AppKit hosting surface with synthetic values. No live data or service launches.
@main @MainActor struct CheckNative {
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
      "context", "materials", "context-api", "context-group",
    ] {
      let key =
        sample == "renewal"
        ? "tasks"
        : sample == "context-group"
          ? "round" : sample == "materials" || sample == "context-api" ? "context" : sample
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
        to: output.appendingPathComponent(sample + ".png"))
    }
    window.close()
  }
}
