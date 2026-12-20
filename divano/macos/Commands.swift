import AppKit
import WebKit

// WebKit handles project search before the app menu. Reserve only the local
// panel shortcuts in this window. Ordinary editing and search go to WebKit.
@MainActor final class WorkbenchWindow: NSWindow {
  enum PanelCommand: String {
    case form = "f"
    case computer = "c"
    case notes = "k"
    case maintenance = "u"
    case pause = "."
    static func match(_ text: String?, flags: NSEvent.ModifierFlags) -> Self? {
      let mods = flags.intersection([.command, .option, .control, .shift, .function])
      guard let key = text?.lowercased(), let command = Self(rawValue: key) else { return nil }
      let expected: NSEvent.ModifierFlags =
        command == .pause ? [.command, .option] : [.command, .shift]
      return mods == expected ? command : nil
    }
  }
  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    guard event.type == .keyDown, let desk = delegate as? Workbench,
      let command = PanelCommand.match(
        event.charactersIgnoringModifiers, flags: event.modifierFlags),
      attachedSheet == nil || command == .pause
    else { return super.performKeyEquivalent(with: event) }
    if event.isARepeat { return true }
    switch command {
    case .form: desk.showPrivateForm()
    case .computer: desk.showComputer()
    case .notes: desk.showKnowledge()
    case .maintenance: desk.showMaintenance()
    case .pause: desk.stopComputer()
    }
    return true
  }
}

extension Workbench {
  func installMenu() {
    let main = NSMenu()
    func menu(_ title: String) -> NSMenu {
      let item = main.addItem(withTitle: title, action: nil, keyEquivalent: "")
      let sub = NSMenu(title: title)
      item.submenu = sub
      return sub
    }
    let info = menu("Sine")
    info.addItem(withTitle: "关于 Sine", action: #selector(about), keyEquivalent: "").target =
      self
    info.addItem(.separator())
    info.addItem(withTitle: "连接设置…", action: #selector(settings), keyEquivalent: ",").target = self
    info.addItem(.separator())
    info.addItem(
      withTitle: "隐藏 Sine", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    info.addItem(
      withTitle: "隐藏其他", action: #selector(NSApplication.hideOtherApplications(_:)),
      keyEquivalent: "h"
    ).keyEquivalentModifierMask = [.command, .option]
    info.addItem(
      withTitle: "显示全部", action: #selector(NSApplication.unhideAllApplications(_:)),
      keyEquivalent: "")
    info.addItem(.separator())
    info.addItem(
      withTitle: "退出 Sine", action: #selector(NSApplication.terminate(_:)),
      keyEquivalent: "q")
    let work = menu("工作台")
    for (title, action, key) in [
      ("新对话", #selector(newRoom), "n"), ("任务看板", #selector(board), "1"),
      ("最近对话", #selector(team), "2"), ("团队与流程…", #selector(teams), "5"),
      ("放大文字", #selector(magnify), "="), ("缩小文字", #selector(reduce), "-"),
      ("还原字号", #selector(resetScale), "0"),
    ] { work.addItem(withTitle: title, action: action, keyEquivalent: key).target = self }
    work.addItem(.separator())
    let form = work.addItem(
      withTitle: "安全表单…", action: #selector(showPrivateForm), keyEquivalent: "f")
    form.keyEquivalentModifierMask = [.command, .shift]
    form.target = self
    let cpu = work.addItem(
      withTitle: "电脑操作与权限…", action: #selector(showComputer), keyEquivalent: "c")
    cpu.keyEquivalentModifierMask = [.command, .shift]
    cpu.target = self
    let stop = work.addItem(
      withTitle: "暂停所有电脑操作", action: #selector(stopComputer), keyEquivalent: ".")
    stop.keyEquivalentModifierMask = [.command, .option]
    stop.target = self
    let library = work.addItem(
      withTitle: "本地知识库…", action: #selector(showKnowledge), keyEquivalent: "k")
    library.keyEquivalentModifierMask = [.command, .shift]
    library.target = self
    let health = work.addItem(
      withTitle: "应用体检与升级…", action: #selector(showMaintenance), keyEquivalent: "u")
    health.keyEquivalentModifierMask = [.command, .shift]
    health.target = self
    work.addItem(withTitle: "刷新当前页面", action: #selector(refresh), keyEquivalent: "r").target = self
    work.addItem(withTitle: "重新连接…", action: #selector(restart), keyEquivalent: "").target = self
    work.addItem(
      withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
    let edit = menu("编辑")
    for (name, command, key) in [
      ("撤销", "undo:", "z"), ("重做", "redo:", "Z"), ("剪切", "cut:", "x"),
      ("复制", "copy:", "c"), ("粘贴", "paste:", "v"), ("全选", "selectAll:", "a"),
    ] { edit.addItem(withTitle: name, action: NSSelectorFromString(command), keyEquivalent: key) }
    let windows = menu("窗口")
    windows.addItem(
      withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
    windows.addItem(withTitle: "缩放", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
    windows.addItem(withTitle: "显示工作台", action: #selector(reveal), keyEquivalent: "").target = self
    NSApp.windowsMenu = windows
    let helpMenu = menu("帮助")
    helpMenu.addItem(withTitle: "协作指南", action: #selector(help), keyEquivalent: "?").target = self
    helpMenu.addItem(withTitle: "打开使用说明", action: #selector(manual), keyEquivalent: "").target =
      self
    NSApp.mainMenu = main
  }

  func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
    toolbarDefaultItemIdentifiers(toolbar)
  }

  func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
    [
      .flexibleSpace, .init("connection"), .init("computer"), .init("privateForm"),
      .init("knowledge"), .init("health"),
    ]
  }

  func toolbar(
    _ toolbar: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier,
    willBeInsertedIntoToolbar flag: Bool
  ) -> NSToolbarItem? {
    let item = NSToolbarItem(itemIdentifier: id)
    switch id.rawValue {
    case "connection":
      item.label = "本机连接"
      item.view = connection
    case "privateForm":
      item.label = "安全表单"
      item.view = iconButton(
        "安全表单", symbol: "lock.shield", target: self, action: #selector(showPrivateForm))
      item.toolTip = "安全表单  ⇧⌘F"
    case "computer":
      item.label = "电脑操作与权限"
      item.view = computerButton
      item.toolTip = "电脑操作与权限  ⇧⌘C"
    case "knowledge":
      item.label = "本地知识库"
      item.view = iconButton(
        "知识库", symbol: "books.vertical", target: self, action: #selector(showKnowledge))
      item.toolTip = "在本机搜索和预览笔记  ⇧⌘K"
    case "health":
      item.label = "应用体检与升级"
      item.view = diagnostics
      item.toolTip = "查看版本、运行体检或接入维护助手  ⇧⌘U"
    default: return nil
    }
    return item
  }

  @objc func reveal() { window.makeKeyAndOrderFront(nil) }
  @objc func about() {
    NSApp.orderFrontStandardAboutPanel(options: [
      .applicationName: "Sine",
      .credits: NSAttributedString(string: "个人协作工作台\n基于 T3 Code 的独立个人版本\n点名识别来自 OpenMausBot"),
    ])
  }
  @objc func manual() {
    NSWorkspace.shared.open(DeskPaths.resources.appendingPathComponent("使用说明.md"))
  }
  @objc func help() {
    tell(
      "选择助手，按轮确认",
      """
      底部选择 Codex、Antigravity 或「两位」。「我的助手」可设置思考强度、添加同账号助手或第三方 API。勾选本轮收件人，按需「分开写」。

      右上角可随时更换主持和模型。主持只在你点击时提供拆分或汇总建议。分给谁由你决定。

      核对内容与目录，确认后才发送。点回复下方的「转问」或「请人评审」选择对象。

      ⇧⌘F 安全表单　⇧⌘C 电脑与权限　⌥⌘. 暂停操作
      ⌘N 新对话　⌘5 团队与流程　⇧⌘K 本地知识库
      ⌘= 放大文字　⌘- 缩小文字　⌘0 还原
      """)
  }

  private func scale(_ value: CGFloat) {
    guard let desk else { return }
    desk.pageZoom = min(1.5, max(1, value))
    UserDefaults.standard.set(desk.pageZoom, forKey: "deskTextScale")
  }

  @objc func magnify() { scale((desk?.pageZoom ?? 1) + 0.1) }
  @objc func reduce() { scale((desk?.pageZoom ?? 1) - 0.1) }
  @objc func resetScale() { scale(1) }

  func go(_ id: String) {
    guard paired else { return }
    reveal()
    if !group.panel.isEmpty || window.attachedSheet != nil {
      if window.attachedSheet == nil { tell("请先关闭当前面板", "保存或取消后即可切换。") }
      return
    }
    window.makeFirstResponder(desk)
    publish(["type": "go", "id": id])
  }
  @objc func newRoom() { go("team-new") }
  @objc func settings() { go("settings") }
  @objc func board() { go("board") }
  @objc func team() { go("team") }
  @objc func teams() { go("team-library") }
  @objc func refresh() {
    if paired && confirm("刷新工作台？", "未保存的输入可能丢失。已发送的任务不会重发。", choice: "刷新") {
      desk.reload()
    } else if !paired {
      reconnect()
    }
  }
  @objc func restart() {
    if service.ownsServer && busy > 0 {
      tell("任务仍在进行", "请先查看和处理原会话，避免中断正在执行的任务。")
      return
    }
    if confirm("重新连接工作台？", "会重新载入本机页面。请先保存未提交的内容。现有计划不会重发。", choice: "重新连接") { reconnect() }
  }

  func tell(_ title: String, _ text: String) {
    let alert = NSAlert()
    alert.messageText = title
    alert.informativeText = text
    alert.addButton(withTitle: "知道了")
    alert.beginSheetModal(for: window)
  }

  func confirm(_ title: String, _ text: String, choice: String) -> Bool {
    let alert = NSAlert()
    alert.messageText = title
    alert.informativeText = text
    alert.addButton(withTitle: "取消")
    alert.addButton(withTitle: choice)
    return alert.runModal() == .alertSecondButtonReturn
  }
}
