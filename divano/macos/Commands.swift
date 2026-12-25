import AppKit

// Reserve only native panel shortcuts. Text editing stays with the first responder.
@MainActor final class WorkbenchWindow: NSWindow {
  enum PanelCommand: String {
    case group = "n"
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
    case .group: desk.newGroup()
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
    info.addItem(withTitle: "设置…", action: #selector(settings), keyEquivalent: ",").target = self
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
      ("新话题", #selector(newRoom), "n"), ("搜索助手、群聊与话题…", #selector(searchTopics), "k"),
      ("进行中", #selector(board), "1"),
      ("全部话题", #selector(team), "2"), ("团队与流程…", #selector(teams), "5"),
      ("放大文字", #selector(magnify), "="), ("缩小文字", #selector(reduce), "-"),
      ("还原字号", #selector(resetScale), "0"),
    ] { work.addItem(withTitle: title, action: action, keyEquivalent: key).target = self }
    let group = work.addItem(withTitle: "新群聊…", action: #selector(newGroup), keyEquivalent: "n")
    group.keyEquivalentModifierMask = [.command, .shift]
    group.target = self
    work.addItem(withTitle: "新助手…", action: #selector(newAssistant), keyEquivalent: "").target =
      self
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
    work.addItem(withTitle: "刷新当前对话", action: #selector(refresh), keyEquivalent: "r").target = self
    work.addItem(withTitle: "重启本机连接…", action: #selector(restart), keyEquivalent: "").target = self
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

  @objc func reveal() { window.makeKeyAndOrderFront(nil) }
  @objc func about() {
    NSApp.orderFrontStandardAboutPanel(options: [
      .applicationName: "Sine",
      .credits: NSAttributedString(
        string:
          "原生 Mac 工作台 · 由 Sine 独立维护\nSine 原创部分采用 MITNC-1.0\n复用 T3 Code 会话等源码 · MIT\n点名识别来自 OpenMausBot · Apache-2.0"
      ),
    ])
  }
  @objc func manual() {
    NSWorkspace.shared.open(DeskPaths.resources.appendingPathComponent("使用说明.md"))
  }
  @objc func help() {
    tell(
      "在对话里工作",
      """
      点「新助手」取名后按回车。点侧栏继续聊天，点标题切换话题。

      选择助手、模型和项目，按回车发送。换行用 ⇧↩。工具审批、追问和最终答复留在原对话。

      输入 / 或点「＋」打开内置技能。用 ↑↓ 选择，回车打开，Esc 收起。安装检查、主持等在「更多工具」。收件人由你选择。

      输入框的圆环显示上下文用量。左下角的圆环显示剩余额度。点「设置 → 内置技能」调整常用顺序和历史轮数。

      ⇧⌘F 安全表单　⇧⌘C 电脑与权限　⌥⌘. 暂停操作
      ⌘N 新话题　⇧⌘N 新群聊　⌘K 搜索　⌘2 全部话题
      ⌘5 团队与流程　⇧⌘K 本地知识库
      ⌘= 放大文字　⌘- 缩小文字　⌘0 还原
      """)
  }

  private func scale(_ value: CGFloat) {
    session.scale = min(1.5, max(1, value))
    UserDefaults.standard.set(session.scale, forKey: "deskTextScale")
  }
  @objc func magnify() { scale(session.scale + 0.1) }
  @objc func reduce() { scale(session.scale - 0.1) }
  @objc func resetScale() { scale(1) }
  @objc func newRoom() {
    reveal()
    session.newRoom()
  }
  @objc func searchTopics() {
    guard window?.attachedSheet == nil else { return }
    reveal()
    session.show("search")
  }
  @objc func newGroup() {
    guard window?.attachedSheet == nil else { return }
    reveal()
    session.show("newGroup")
  }
  @objc func newAssistant() {
    guard window?.attachedSheet == nil else { return }
    reveal()
    session.startPerson()
  }
  @objc func settings() {
    guard window?.attachedSheet == nil, session.panel == nil else { return }
    reveal()
    session.show("settings")
  }
  @objc func board() {
    guard window?.attachedSheet == nil, session.panel == nil else { return }
    reveal()
    session.show("running")
  }
  @objc func team() {
    guard window?.attachedSheet == nil, session.panel == nil else { return }
    reveal()
    session.show("recent")
  }
  @objc func teams() {
    guard window?.attachedSheet == nil, session.panel == nil else { return }
    reveal()
    session.show("teams")
  }
  enum ConnectionAction { case wait, refresh, launch, confirmRestart }
  static func connectionAction(
    waiting: Bool, running: Bool, busy: Bool, force: Bool = false
  ) -> ConnectionAction {
    if waiting { return .wait }
    if running && !force { return .refresh }
    return (running || busy) ? .confirmRestart : .launch
  }

  @objc func refresh() { requestReconnect() }
  @objc func restart() { requestReconnect(force: true) }

  private func requestReconnect(force: Bool = false) {
    let active = busy > 0 || !apiTasks.isEmpty
    switch Self.connectionAction(
      waiting: waitingForView, running: service.isRunning, busy: active, force: force)
    {
    case .wait: return
    case .refresh:
      if !service.send(["op": "refresh"]) {
        session.note("刷新未发送，请从工作台菜单重启本机连接。")
      } else if !online {
        session.note("正在恢复原连接，不会重发任务或代为审批。", temporary: true)
      }
    case .launch: reconnect()
    case .confirmRestart:
      let title = active ? "仍有任务进行或等待审批" : "重启本机连接？"
      let detail =
        active
        ? "重启可能中断任务。不会重发任务或代为审批，请先核对当前进度。"
        : "请先核对未提交的内容。现有任务不会自动重发。"
      if confirm(title, detail, choice: "重启连接") { reconnect() }
    }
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
