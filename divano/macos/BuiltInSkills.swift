import Foundation

// A fixed set of local entry points. No prompt templating, plug-in execution or automatic dispatch.
enum BuiltInSkill: String, CaseIterable, Codable, Identifiable {
  case context, handoff, kb, team, review, goal, pin, compact, fresh, ui
  var id: String { rawValue }
  var command: String { "/" + id }

  private var metadata: (String, String, String) {
    switch self {
    case .context: return ("上下文管理", "square.3.layers.3d", "上下文 用量 shangxiawen sxw ctx")
    case .handoff: return ("交接给助手", "arrow.left.arrow.right", "转交 交接 jiaojie jj zhushou")
    case .ui: return ("交互卡片", "rectangle.on.rectangle", "方案 表单 清单 卡片 kapian genui a2ui")
    case .kb: return ("引用笔记", "book", "知识库 笔记 引用 搜索 biji bj zhishiku zsk")
    case .team: return ("多人分工", "person.2", "协作 分开写 团队 分工 fengong fg tuandui")
    case .review:
      return ("交叉评审", "bubble.left.and.bubble.right", "互评 评审 复核 检查 pingshen ps huping hp")
    case .goal: return ("持续目标", "target", "目标 验收 mubiao mb")
    case .pin: return ("固定边界", "pin", "固定 约束 guding gd")
    case .compact: return ("精简选段", "text.badge.minus", "精简 引文 压缩 jingjian jjx")
    case .fresh: return ("不带历史新开", "plus.square", "干净 新开 xinkai xk")
    }
  }
  var title: String { metadata.0 }
  var icon: String { metadata.1 }
  var terms: [String] { [id, title] + metadata.2.split(separator: " ").map(String.init) }
  static let groups: [(String, [Self])] = [
    ("对话与资料", [.context, .kb, .ui]), ("协作与目标", [.handoff, .team, .review, .goal]),
    ("上下文快捷操作", [.pin, .compact, .fresh]),
  ]

  static func search(_ query: String) -> [Self] {
    let word = query.lowercased()
    func rank(_ skill: Self) -> Int {
      if skill.terms.contains(word) { return 0 }
      if skill.id.hasPrefix(word) { return 1 }
      return skill.terms.contains { $0.hasPrefix(word) } ? 2 : 3
    }
    return allCases.filter { $0.terms.contains { $0.contains(word) } }.sorted {
      rank($0) < rank($1)
    }
  }

  // Match the same Unicode letters, numbers and combining marks as the service.
  // Normalize for classification only. Never rewrite the editor or a real file path.
  static func isCommand(_ text: String) -> Bool {
    guard text.first == "/" else { return false }
    return splitCommandPrefix(text)?.suffix.isEmpty == true
  }
  static let commandNames: Set<String> = SineRules.shared.skills
  static let systemRoots: Set<String> = SineRules.shared.pathRoots
  static let ambiguousCommandNotice = "指令未发送。输入 / 查找技能，引用指令时可用反引号包裹。"
  static func asciiLower(_ text: some StringProtocol) -> String {
    var out = ""
    out.reserveCapacity(text.utf8.count)
    for ch in text {
      if let ascii = ch.asciiValue, ascii >= 65 && ascii <= 90 {
        out.append(Character(UnicodeScalar(ascii + 32)))
      } else {
        out.append(ch)
      }
    }
    return out
  }
  static func splitCommandPrefix(_ head: String) -> (core: String, suffix: Substring)? {
    guard head.hasPrefix("/") else { return nil }
    let value = head.precomposedStringWithCanonicalMapping
    guard
      let core = value.range(
        of: #"^/(?:[\p{L}\p{N}]\p{M}*|[_-])*"#, options: .regularExpression)
    else { return nil }
    return (String(value[core]), value[core.upperBound...])
  }
  static func isAllowedPath(_ head: String) -> Bool {
    guard SineRules.isLoaded, head.hasPrefix("/") else { return false }
    if head.hasPrefix("//") { return true }
    let normalized = head.precomposedStringWithCanonicalMapping
    guard let split = splitCommandPrefix(normalized) else { return false }
    let core = asciiLower(split.core.dropFirst())
    let afterSlash = normalized.dropFirst()
    if let slash = afterSlash.firstIndex(of: "/") {
      let segment = afterSlash[..<slash]
      if !segment.allSatisfy({ $0 == "." }),
        !(commandNames.contains(core) && split.suffix.hasPrefix(".")),
        segment.range(of: #"^(?:[\p{L}\p{N}]\p{M}*|[._-])+\z"#, options: .regularExpression) != nil
      {
        return true
      }
    }
    return !core.isEmpty && systemRoots.contains(core)
  }
}

struct SkillPreferences: Codable, Equatable {
  static let defaults = Array(BuiltInSkill.allCases.prefix(6))
  private static let key = "sine.builtInSkills.v1"
  static var standard: UserDefaults? {
    #if SINE_CHECKS || DESK_QA
      return nil
    #else
      return .standard
    #endif
  }

  private(set) var favorites = defaults
  var history = 12
  var reminder = 90
  var showMeter = true

  static func read(_ store: UserDefaults?) -> Self {
    guard let data = store?.data(forKey: key),
      let value = try? JSONDecoder().decode(Self.self, from: data),
      (1...6).contains(value.favorites.count), Set(value.favorites).count == value.favorites.count,
      [3, 6, 12].contains(value.history), [0, 80, 90].contains(value.reminder)
    else { return Self() }
    return value
  }
  func save(_ store: UserDefaults?) {
    guard let store, let data = try? JSONEncoder().encode(self) else { return }
    store.set(data, forKey: Self.key)
  }
  func warns(_ usage: SineItem) -> Bool {
    reminder != 0 && usage.raw["percent"] is NSNumber && usage.number("percent") >= Double(reminder)
  }
  mutating func set(_ item: BuiltInSkill, enabled: Bool) {
    if enabled {
      if favorites.count < 6 && !favorites.contains(item) { favorites.append(item) }
    } else if favorites.count > 1 {
      favorites.removeAll { $0 == item }
    }
  }
  mutating func move(_ item: BuiltInSkill, by offset: Int) {
    guard let i = favorites.firstIndex(of: item), favorites.indices.contains(i + offset) else {
      return
    }
    favorites.swapAt(i, i + offset)
  }
  mutating func resetFavorites() { favorites = Self.defaults }
}

// Transient search text never overwrites a saved message, including when opened over a selection.
struct SkillMenu {
  var command: String?
  var catalog = false
  var index = 0
  var isCommandQuery: Bool {
    guard let command else { return true }
    return BuiltInSkill.isCommand(command)
  }
  var query: String {
    guard let command, command.hasPrefix("/") else { return "" }
    return String(command.dropFirst())
  }
  var isSystemRootCommand: Bool {
    guard let command, BuiltInSkill.isCommand(command) else { return false }
    return BuiltInSkill.systemRoots.contains(BuiltInSkill.asciiLower(command.dropFirst()))
  }
  func results(_ preferences: SkillPreferences) -> [BuiltInSkill] {
    if catalog { return BuiltInSkill.groups.flatMap { $0.1 } }
    guard isCommandQuery else { return [] }
    if query.isEmpty { return preferences.favorites }
    return BuiltInSkill.search(query)
  }
}

extension SineSession {
  var canBrowseSkills: Bool {
    canEditDraft && panel == nil
  }
  var composerText: String { skillMenu?.command ?? staged?.text ?? draft }
  var skillResults: [BuiltInSkill] { skillMenu?.results(skillPreferences) ?? [] }
  var activeSkill: BuiltInSkill? {
    guard let menu = skillMenu else { return nil }
    let list = menu.results(skillPreferences)
    return list.indices.contains(menu.index) ? list[menu.index] : nil
  }
  func editComposer(_ value: String, typed: Bool = true) {
    guard canEditDraft else { return }
    if value.isEmpty && skillMenu?.command != nil {
      cancelSkills()
    } else if skillMenu?.command != nil, !draft.isEmpty || staged != nil {
      skillMenu?.command = value
      skillMenu?.catalog = false
      skillMenu?.index = 0
    } else if typed && canBrowseSkills && BuiltInSkill.isCommand(value) {
      skillMenu = SkillMenu(command: value)
    } else if staged != nil {
      skillMenu = nil
      staged?.text = value
    } else {
      refreshDraft(value)
    }
  }
  func toggleSkills() {
    guard canBrowseSkills else { return }
    skillMenu = skillMenu == nil ? SkillMenu() : nil
    focus += 1
  }
  func cancelSkills() {
    guard skillMenu != nil else { return }
    skillMenu = nil
    focus += 1
  }
  func toggleCatalog() {
    guard var menu = skillMenu else { return }
    menu.catalog.toggle()
    menu.index = 0
    skillMenu = menu
    focus += 1
  }
  func handleSkillKey(_ code: UInt16) -> Bool {
    guard let menu = skillMenu else { return false }
    if code == 53 {
      cancelSkills()
      return true
    }
    guard code == 125 || code == 126 else { return false }
    let count = menu.results(skillPreferences).count
    if count > 0 { skillMenu?.index = (menu.index + (code == 125 ? 1 : -1) + count) % count }
    return true
  }

  func blocksDirectContext(for skill: BuiltInSkill) -> Bool {
    guard !context.direct.empty && [.team, .review, .handoff, .goal].contains(skill) else {
      return false
    }
    note("请先核对或移除这轮的上下文，避免把材料带给其他助手。", temporary: true)
    return true
  }

  // Paste and restored drafts don't open a picker by themselves. Enter still cannot send
  // a command as a prompt. Only an exact command can open a panel without the picker.
  func interceptSkill() -> Bool {
    if skillMenu != nil {
      if draft.isEmpty && staged == nil, let cmd = skillMenu?.command,
        skillMenu?.isSystemRootCommand == true
      {
        skillMenu = nil
        refreshDraft(cmd)
        return false
      }
      if let activeSkill {
        openSkill(activeSkill)
      } else {
        note("未找到匹配技能。按 Esc 收起并恢复原草稿。", temporary: true)
      }
      return true
    }
    let trimmed = draft.trimmed
    let parts = trimmed.split(maxSplits: 1, whereSeparator: { $0.isWhitespace })
    guard let rawHead = parts.first else { return false }
    let head = String(rawHead)
    guard let split = BuiltInSkill.splitCommandPrefix(head) else { return false }
    if BuiltInSkill.isAllowedPath(head) { return false }
    let name = BuiltInSkill.asciiLower(split.core.dropFirst())
    if split.suffix.isEmpty {
      if name == "goal" { return false }  // Existing /goal controls and objectives with whitespace.
      let match = BuiltInSkill.allCases.first { $0.terms.contains(name) }
      if trimmed == head, let match {
        _ = openSkill(match, clearDraft: true)
        return true
      }
    }
    note(BuiltInSkill.ambiguousCommandNotice, temporary: true)
    return true
  }

  @discardableResult
  func openSkill(_ skill: BuiltInSkill, clearDraft: Bool = false) -> Bool {
    guard canBrowseSkills else { return false }
    cancelSkills()
    if let staged, skill != .kb {
      if staged.skill == skill { editStage() } else { note("请先核对或移除当前技能草稿。", temporary: true) }
      return false
    }
    if !replyToCard.isEmpty, skill != .kb || clearDraft {
      note(Self.cardDraftBusyMessage, temporary: true)
      return false
    }
    if blocksDirectContext(for: skill) { return false }
    switch skill {
    case .ui:
      let request = SineRules.shared.uiPrompt
      let text = clearDraft ? "" : draft
      guard !text.trimmed.hasPrefix("/"), !text.hasPrefix(request),
        (request + " " + text).utf16.count <= Self.maxDraftUTF16Length
      else {
        note("请先核对输入框内容，原草稿已保留。", temporary: true)
        return false
      }
      refreshDraft(request + " " + text)
      focus += 1
      note("写下要比较的方案、要填写的参数或可勾选的任务，再发送。", temporary: true)
      return true
    case .kb:
      if clearDraft { refreshDraft("") }
      app.showKnowledge()
      return true
    case .goal:
      goalCommandDraft = ""
      goalCommandRevision = ""
      goalSeed = clearDraft ? "" : draft
      if clearDraft { refreshDraft("") }
      show("goal")
      return true
    case .team:
      if clearDraft { refreshDraft("") }
      round("both", skill: .team)
      return true
    case .review:
      guard rows.contains(where: { $0.canReview }) else {
        note("有助手完成回复后，就可以选择评审对象。", temporary: true)
        return false
      }
      if clearDraft { refreshDraft("") }
      round("review", skill: .review)
      return true
    case .handoff:
      guard !state.id.isEmpty else {
        note("请在已有回复的对话中选择交接材料。", temporary: true)
        return false
      }
      if clearDraft { refreshDraft("") }
      round("both", skill: skill)
      return true
    case .context, .pin, .compact, .fresh:
      if skill == .compact && state.id.isEmpty {
        note("当前没有可精简的长文，请在已有回复的对话中使用。", temporary: true)
        return false
      }
      if state.flag("group") {
        if clearDraft { refreshDraft("") }
        round("both", skill: skill)
        return true
      } else if model.empty {
        note("请先选择可用模型。", temporary: true)
        return false
      } else {
        if clearDraft { refreshDraft("") }
        openContext(skill: skill)
        return true
      }
    }
  }
}

extension SineItem {
  var canReview: Bool {
    self["role"] == "assistant" && self["state"] == "completed" && !flag("localOnly")
      && !self["body"].isEmpty
  }
}
