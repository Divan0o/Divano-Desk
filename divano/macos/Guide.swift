import AppKit

struct Walkthrough {
  var stage = "other"
  var panel = ""
  var count = 0
  var expected = 2
  var host = ""
  var isRoom: Bool { !host.isEmpty && stage != "archive" }
  var isGroup: Bool { !["board", "other"].contains(stage) }
  var tip: (String, String) {
    switch panel {
    case "library": return ("团队与流程", "选择团队或另存一份，再填写这次的目标。旧群聊和授权不会带入。")
    case "playbook": return ("保存分工", "填写每位成员的职责、流程和验收标准。先删去一次性信息。")
    case "checklist": return ("本轮流程", "勾选只记录进度。复用会保留分工，并从空白目标开始。")
    case "import": return ("核对分工", "确认导入只保存内容。两段任务会先分开预览。")
    case "plan": return ("核对计划", "检查两位收件人、项目目录和各自的内容。整单确认只对这一轮有效。")
    case "single-review": return ("核对单人评审", "仅发送给所选助手。核对引用的内容，确认后发出一条。")
    case "review": return ("核对互评", "每人应收到另一位的结果。确认后各发一条，工具操作另行审批。")
    case "export": return ("准备主聊", "复制并打开 Gemini 后，在官网输入框按 ⌘V，检查并发送。")
    case "ask", "answer", "retry", "follow": return ("预览消息", "检查本轮内容和接收人。取消不会发送。")
    default: break
    }
    switch stage {
    case "board": return ("工作台", "从协作群聊开始分工，也可单独打开助手。")
    case "new": return ("1 / 5　确定目标", "第一次试用可点「填入演练目标」，或用「导入群聊」接着做。")
    case "brief": return ("2 / 5　请 Gemini 拆分", "点「准备分工提示」，复制后在 Gemini 主聊粘贴并发送。")
    case "import": return ("2 / 5　带回分工", "在 Gemini 官网选中两份任务，点「带回选中文字」，或粘贴到群聊。")
    case "plan": return ("3 / 5　核对两份任务", "在 Gemini 回复下查看分工，分别检查两位助手的任务后再确认整单。")
    case "working": return ("3 / 5　已回复 \(count) / \(expected)", "正在等待任务结果。可查看原会话，留意审批请求。")
    case "one-review": return ("4 / 5　单人评审", "两位助手已回复。点团队指定的评审按钮，核对引用后再发送。")
    case "report": return ("准备汇总", "两位助手已回复。本轮可直接点「汇报给 Gemini」，核对后手动带回主聊。")
    case "review": return ("4 / 5　开始互评", "两位助手已回复。点「交叉评审」，分别检查引用的内容。")
    case "reviewing":
      return (
        "4 / 5　评审 \(count) / \(expected)",
        expected == 1 ? "已请一位助手评审，等待回复即可。" : "互评进行中。等待两人回复，无需再次派单。"
      )
    case "reviewed": return ("单人评审完成　1 / 1", "已收到所选助手的意见。可转交答复或汇报给 Gemini。")
    case "outdated": return ("界面版本不匹配", "请打开「工作台 → 应用体检与升级」检查本机服务。")
    case "summary": return ("5 / 5　互评已完成", "两份意见都已收到。可点「汇报给 Gemini」预览，按需带回主聊。")
    case "approval": return ("待你审批", "点「前往审批」查看请求。处理后按 ⌘2 返回群聊。")
    case "check": return ("需要核对", "请先查看原会话。仅在明确派单失败时重发对应的一条。")
    case "archive": return ("已归档", "原会话和群聊记录仍在，恢复后可继续。")
    default: return ("独立会话", "按 ⌘2 返回协作群聊，按 ⌘1 查看整体进度。")
    }
  }
}

@MainActor
func label(
  _ text: String, size: CGFloat = 13, weight: NSFont.Weight = .regular,
  color: NSColor = .labelColor
) -> NSTextField {
  let v = NSTextField(labelWithString: text)
  v.font = .systemFont(ofSize: size, weight: weight)
  v.textColor = color
  v.lineBreakMode = .byTruncatingTail
  v.maximumNumberOfLines = 1
  return v
}

@MainActor
func bar(_ items: [NSView], pad: CGFloat = 16) -> NSStackView {
  let row = NSStackView(views: items)
  row.orientation = .horizontal
  row.alignment = .centerY
  row.spacing = 12
  row.edgeInsets = NSEdgeInsets(top: 0, left: pad, bottom: 0, right: pad)
  row.translatesAutoresizingMaskIntoConstraints = false
  row.detachesHiddenViews = true
  return row
}

@MainActor
func pin(_ view: NSView, in parent: NSView) {
  view.translatesAutoresizingMaskIntoConstraints = false
  parent.addSubview(view)
  NSLayoutConstraint.activate([
    view.topAnchor.constraint(equalTo: parent.topAnchor),
    view.bottomAnchor.constraint(equalTo: parent.bottomAnchor),
    view.leadingAnchor.constraint(equalTo: parent.leadingAnchor),
    view.trailingAnchor.constraint(equalTo: parent.trailingAnchor),
  ])
}

@MainActor
func iconButton(_ title: String, symbol: String, target: AnyObject, action: Selector) -> NSButton {
  let button = NSButton(title: title, target: target, action: action)
  button.bezelStyle = .rounded
  button.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
  button.imagePosition = .imageLeading
  button.imageScaling = .scaleProportionallyDown
  button.setContentCompressionResistancePriority(.required, for: .horizontal)
  return button
}
