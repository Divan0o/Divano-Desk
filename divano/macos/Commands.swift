import AppKit
import WebKit

extension Workbench {
  func installMenu() {
    let main = NSMenu()
    func menu(_ title: String) -> NSMenu {
      let item = main.addItem(withTitle: title, action: nil, keyEquivalent: "")
      let sub = NSMenu(title: title)
      item.submenu = sub
      return sub
    }
    let info = menu("Divano Desk")
    info.addItem(withTitle: "关于 Divano Desk", action: #selector(about), keyEquivalent: "").target =
      self
    info.addItem(.separator())
    info.addItem(withTitle: "连接设置…", action: #selector(settings), keyEquivalent: ",").target = self
    info.addItem(.separator())
    info.addItem(
      withTitle: "隐藏 Divano Desk", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    info.addItem(
      withTitle: "隐藏其他", action: #selector(NSApplication.hideOtherApplications(_:)),
      keyEquivalent: "h"
    ).keyEquivalentModifierMask = [.command, .option]
    info.addItem(
      withTitle: "显示全部", action: #selector(NSApplication.unhideAllApplications(_:)),
      keyEquivalent: "")
    info.addItem(.separator())
    info.addItem(
      withTitle: "退出 Divano Desk", action: #selector(NSApplication.terminate(_:)),
      keyEquivalent: "q")
    let work = menu("工作台")
    for (title, action, key) in [
      ("新建群聊", #selector(newRoom), "n"), ("任务看板", #selector(board), "1"),
      ("协作群聊", #selector(team), "2"), ("Gemini 主聊", #selector(gemini), "3"),
      ("并排查看 Gemini", #selector(toggleSplit), "4"), ("团队与流程…", #selector(teams), "5"),
      ("带回选中文字", #selector(selection), "j"),
    ] { work.addItem(withTitle: title, action: action, keyEquivalent: key).target = self }
    work.addItem(.separator())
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
    windows.addItem(withTitle: "显示工作台", action: #selector(reveal), keyEquivalent: "0").target = self
    NSApp.windowsMenu = windows
    let helpMenu = menu("帮助")
    helpMenu.addItem(withTitle: "协作指南", action: #selector(help), keyEquivalent: "?").target = self
    helpMenu.addItem(withTitle: "打开使用说明", action: #selector(manual), keyEquivalent: "").target =
      self
    NSApp.mainMenu = main
  }

  func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
    [
      .flexibleSpace, .init("tabs"), .init("new"), .init("knowledge"), .init("health"),
      .init("guide"),
    ]
  }

  func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
    [
      .flexibleSpace, .init("tabs"), .flexibleSpace, .init("new"), .init("knowledge"),
      .init("health"), .init("guide"),
    ]
  }

  func toolbar(
    _ toolbar: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier,
    willBeInsertedIntoToolbar flag: Bool
  ) -> NSToolbarItem? {
    let item = NSToolbarItem(itemIdentifier: id)
    switch id.rawValue {
    case "tabs":
      tabs.segmentStyle = .rounded
      tabs.selectedSegment = 1
      for index in 0..<3 { tabs.setWidth([78, 98, 116][index], forSegment: index) }
      item.view = tabs
      item.label = "工作台导航"
    case "new":
      item.label = "新建群聊"
      item.view = iconButton("新群聊", symbol: "plus", target: self, action: #selector(newRoom))
      item.toolTip = "新建协作群聊  ⌘N"
    case "knowledge":
      item.label = "本地知识库"
      item.view = iconButton(
        "知识库", symbol: "books.vertical", target: self, action: #selector(showKnowledge))
      item.toolTip = "在本机搜索和预览笔记  ⇧⌘K"
    case "health":
      item.label = "应用体检与升级"
      item.view = diagnostics
      item.toolTip = "查看版本、运行体检或接入维护助手  ⇧⌘U"
    case "guide":
      item.label = "协作指南"
      item.view = guide
    default: return nil
    }
    return item
  }

  @objc func reveal() { window.makeKeyAndOrderFront(nil) }
  @objc func about() {
    NSApp.orderFrontStandardAboutPanel(options: [
      .applicationName: "Divano Desk",
      .credits: NSAttributedString(string: "个人协作工作台\n基于 T3 Code 的独立个人版本\n点名识别来自 OpenMausBot"),
    ])
  }
  @objc func manual() {
    NSWorkspace.shared.open(DeskPaths.resources.appendingPathComponent("使用说明.md"))
  }
  @objc func help() {
    tell(
      "协作指南",
      """
      1　新建群聊
      按 ⌘5 选择团队或保存常用流程，再填写本次目标。试用可选临时工作区。

      2　请 Gemini 分工
      按 ⇧⌘K 可查阅本地笔记。准备提示后，复制并打开官网，亲自粘贴和发送。

      3　确认整份计划
      选中分工带回，或直接粘贴到群聊。确认导入后分别核对两个任务框，再决定是否发送。

      4　核对结果
      可按团队设置选择互评、单人评审或直接汇总。新的轮次要再次确认。

      5　汇总结果
      点「汇报给 Gemini」查看摘要，选择要带回官网的内容。

      关闭窗口可保留任务。遇到登录限制，可用 Chrome 打开 Gemini，再复制回复回到应用。
      """)
  }

  @objc func switchTab() {
    switch tabs.selectedSegment {
    case 0: board()
    case 1: team()
    case 2: gemini()
    default: break
    }
  }

  func go(_ id: String) {
    guard paired else { return }
    reveal()
    if !group.panel.isEmpty && id != "gemini" && !(id == "team" && group.isGroup) {
      tell("请先处理当前预览", "返回原窗口核对内容，或取消预览后再切换。")
      updateGuide()
      return
    }
    let current = group.isGroup
    displayDesk()
    if id != "team" || !current || group.stage == "new" {
      publish(["type": "go", "id": id])
    }
  }
  @objc func newRoom() { go("team-new") }
  @objc func settings() { go("settings") }
  @objc func board() { go("board") }
  @objc func team() { go("team") }
  @objc func teams() { go("team-library") }
  @objc func gemini() {
    reveal()
    guard paired else { return }
    if site != nil && (!group.isRoom || group.host == siteID) {
      displaySite()
    } else {
      publish(["type": "go", "id": "gemini"])
    }
  }
  @objc func refresh() {
    if showingSite {
      site?.reload()
    } else if paired && confirm("刷新工作台？", "未保存的输入可能丢失。已发出的任务不会重发。", choice: "刷新") {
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
