import AppKit
import SwiftUI
import UniformTypeIdentifiers

extension SineSession {
  private var libraryFile: URL { DeskPaths.base.appendingPathComponent("knowledge.json") }
  func loadProfiles(boot: Bool = false) {
    do {
      profiles = try APIConnections.load()
      let publicList = try profiles.map { profile -> DeskObject in
        var info = try deskPublic(profile) as? DeskObject ?? [:]
        info["levels"] = profile.levels
        return info
      }
      send(boot ? "hello" : "profiles", ["profiles": publicList, "archive": ArchiveConsent.status])
    } catch {
      note("无法读取第三方连接，原有配置保持不变。")
      if boot { send("hello", ["profiles": [], "archive": ArchiveConsent.status]) }
    }
  }
  func hello() { loadProfiles(boot: true) }
  func loadArchive() {
    choosingArchive = true
    archiveRoot = nil
    let file = libraryFile
    Task {
      defer { self.choosingArchive = false }
      do { self.archiveRoot = try await KnowledgeStore.connect(file: file, folder: nil) } catch {
        self.note("暂时无法核对知识库，请在本地知识库面板检查选中的文件夹。")
      }
    }
  }
  func enableArchive(_ summary: Bool, exclude: Set<String>) {
    guard let library = archiveRoot, !choosingArchive else { return }
    let file = libraryFile
    choosingArchive = true
    Task {
      defer { self.choosingArchive = false }
      do {
        guard try await KnowledgeStore.connect(file: file, folder: nil) == library else {
          throw NoteError.invalid
        }
        let next = ArchiveConsent(library: library, summary: summary)
        try ArchiveConsent.replace(next)
        self.archiveConsent = next
        self.send("archive", ["archive": ArchiveConsent.status, "exclude": Array(exclude)])
        self.note("已启用七天归档。", temporary: true)
      } catch { self.note("知识库身份已变化，未开启写入。请重新选择位置。") }
    }
  }
  func disableArchive() {
    do {
      try ArchiveConsent.replace(nil)
      archiveConsent = nil
      send("archive", ["archive": ArchiveConsent.status])
      note("已停止自动归档，现有笔记会保留。", temporary: true)
    } catch { note("无法保存设置。") }
  }
  func isEditing(_ roomID: String) -> Bool {
    guard state.id == roomID else { return false }
    if skillMenu != nil || staged != nil || !nonce.isEmpty || !draft.trimmed.isEmpty { return true }
    if !goalSeed.trimmed.isEmpty || !goalCommandDraft.isEmpty || !goalCommandRevision.isEmpty {
      return true
    }
    if !preview.empty || !context.direct.empty || !context.choices.isEmpty
      || context.loading || context.saving || !context.request.isEmpty
    {
      return true
    }
    if roundSkill != nil || roundDraft?.room == roomID { return true }
    if ["goal", "context", "round", "confirm"].contains(panel?.id) { return true }
    return false
  }
  func canArchiveRoom(_ id: String) -> Bool {
    guard !hasOfflineDraft(for: id),
      !offlineConflicts.contains(id),
      let current = rooms.first(where: { $0.id == id }),
      !current.flag("draft"),
      !current.flag("private"),
      !current.flag("pinned"),
      !current.flag("excluded"),
      !current.flag("archived"),
      !["running", "waiting", "unverified"].contains(current["state"]),
      !isEditing(id)
    else { return false }
    return true
  }
  func writeArchive(_ fields: DeskObject) {
    guard let token = fields["token"] as? String else { return }
    guard let grant = ArchiveConsent.current,
      let note = try? deskDecode(ArchiveDocument.self, fields)
    else {
      send("archiveAck", ["token": token, "ok": false, "failure": ArchiveFailure.other.rawValue])
      return
    }
    guard canArchiveRoom(note.id) else {
      send("archiveAck", ["token": token, "ok": false, "deferred": true])
      return
    }
    let file = libraryFile
    let previous = fields["previous"] as? String ?? ""
    Task { [weak self] in
      do {
        try await KnowledgeStore.directoryIO {
          let active = {
            guard ArchiveConsent.current == grant else { return false }
            return try KnowledgeStore.load(from: file) == grant.library
          }
          if previous.isEmpty {
            try ArchiveWriter.write(note, grant: grant, active: active)
          } else {
            try ArchiveWriter.verify(note, previous: previous, grant: grant, active: active)
          }
        }
        guard let self else { return }
        guard ArchiveConsent.current == grant else {
          self.send("archiveAck", ["token": token, "ok": false, "deferred": true])
          return
        }
        var ack: DeskObject = [
          "token": token, "ok": true, "root": grant.root, "checksum": previous.or(note.checksum),
          "file": note.relative,
        ]
        if !self.canArchiveRoom(note.id) {
          ack["deferred"] = true
        }
        self.send("archiveAck", ack)
      } catch {
        let failure = ArchiveWriter.classify(error)
        self?.send("archiveAck", ["token": token, "ok": false, "failure": failure.rawValue])
        self?.note(failure.message)
      }
    }
  }
  func readInstallation(_ data: SineItem) {
    guard data["operation"] == InstallRead.operation, UUID(uuidString: data["token"]) != nil else {
      return
    }
    let token = data["token"]
    let target = data["target"]
    let version = data["recorded"]
    let path = DeskPaths.base
    Task {
      let value = await Task.detached {
        try? InstallRead.inspect(target, recorded: version, base: path)
      }.value
      self.send(
        "checkResult",
        ["target": target, "token": token, "ok": value != nil, "result": value ?? ""])
    }
  }
  func selectProject() {
    guard state.id.isEmpty, nonce.isEmpty else { return }
    let picker = NSOpenPanel()
    picker.canChooseFiles = false
    picker.canChooseDirectories = true
    picker.allowsMultipleSelection = false
    picker.prompt = "使用此文件夹"
    picker.message = "此对话中的助手可在你选定的项目内工作。"
    picker.beginSheetModal(for: app.window) { [weak self] answer in
      if answer == .OK, let path = picker.url?.path { self?.send("folder", ["path": path]) }
    }
  }
  func exportFile(_ data: SineItem) {
    let save = NSSavePanel()
    let team = data["kind"] == "team"
    let omitted = team ? 0 : max(0, data.count("omitted"))
    save.nameFieldStringValue = team ? "Sine 团队.divanoteam" : "Sine 对话.divanodesk"
    if team {
      save.message = "只导出分工模板。"
    } else if omitted > 0 {
      save.message =
        "已排除 \(omitted) 轮结果未知（已人工处理）的记录，未将其标为成功。导出文件包含其余消息、任务引用、项目路径和你转交的原文，不含助手回复、审批或私有记忆。请选择保存或取消。"
    } else {
      save.message = "包含消息、任务引用、项目路径和你转交的原文。不会另附助手回复、审批或私有记忆。请妥善保管。"
    }
    if save.runModal() == .OK, let url = save.url {
      do { try data["text"].write(to: url, atomically: true, encoding: .utf8) } catch {
        note("导出未完成。")
      }
    }
  }
  func importFile(team: Bool) {
    let picker = NSOpenPanel()
    picker.canChooseDirectories = false
    picker.canChooseFiles = true
    picker.allowsMultipleSelection = false
    picker.allowedContentTypes = [
      UTType(filenameExtension: team ? "divanoteam" : "divanodesk") ?? .data
    ]
    guard picker.runModal() == .OK, let url = picker.url else { return }
    do {
      let limit = team ? 131072 : 4 * 1024 * 1024
      let handle = try FileHandle(forReadingFrom: url)
      defer { try? handle.close() }
      guard let data = try handle.read(upToCount: limit + 1), data.count <= limit,
        let text = String(data: data, encoding: .utf8)
      else { throw DeskIssue.invalid }
      send("import", ["kind": team ? "team" : "room", "text": text])
    } catch { note("无法读取，文件过大或格式不正确。") }
  }
  func jump(_ id: String) {
    panel = nil
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.28) { [weak self] in
      guard let self else { return }
      switch id {
      case "notes": self.app.showKnowledge()
      case "computer": self.app.showComputer()
      case "form": self.app.showPrivateForm()
      case "health": self.app.showMaintenance()
      default: break
      }
    }
  }
}
