import Foundation

enum ArchiveLeaveAction: Equatable {
  case close
  case newRoom
  case back(String)
  case jump(String)
}

struct ArchivePrepareRequest {
  let nonce: String
  let library: KnowledgeStore
  let summary: Bool
}

private struct ArchiveLibraryLossError: Error, Sendable {}

extension SineSession {
  var archiveIsPaused: Bool { archivePaused || archiveDirty || archivePreparing }
  var isArchiveEditingOrPreparing: Bool {
    archivePreparing || (panel?.id == "archive" && archiveDirty)
  }
  // A pending exclusion can outlive its candidate. Only submit existing, unexcluded rooms.
  var archiveEffectiveExcludedIDs: [String] {
    archivePendingExclusions.map(\.id)
  }
  private var archivePendingExclusions: [SineItem] {
    guard !archiveExcludedDraft.isEmpty else { return [] }
    return rooms.filter { room in
      archiveExcludedDraft.contains(room.id) && !room.flag("excluded")
        && UUID(uuidString: room.id) != nil
    }.sorted { $0.id < $1.id }
  }
  var archiveHiddenExcludedRooms: [SineItem] {
    let candidateIDs = Set(state.items("candidates").map(\.id))
    return archivePendingExclusions.filter { !candidateIDs.contains($0.id) }
  }
  private var libraryChangedMessage: String {
    "知识库已切换、断开或不可用，已撤销旧授权。请重新选择知识库并确认归档设置。"
  }
  private func previewArchive() {
    if online { send("archivePreview", ["active": archivePanelOpen, "paused": archiveIsPaused]) }
  }

  // Reuse the same asynchronous directory identity check at boot, preview and commit.
  // Only a matching request may promote a suspended grant to an active one.
  func verifyArchiveLibrary(prepared: ArchivePrepareRequest? = nil) {
    let token = UUID()
    archiveLoadToken = token
    choosingArchive = true
    let file = libraryFile
    Task { [weak self] in
      let selected: KnowledgeStore?
      do {
        selected = try await KnowledgeStore.connect(file: file, folder: nil)
      } catch {
        selected = nil
      }
      guard let self, self.archiveLoadToken == token else { return }
      self.choosingArchive = false
      guard self.online else { return }
      if let request = prepared {
        guard self.archivePrepareRequest?.nonce == request.nonce else { return }
        guard let selected, selected == request.library else {
          self.revokeArchive(reason: self.libraryChangedMessage)
          return
        }
        self.cancelArchivePrepare()
        self.activateArchive(ArchiveConsent(library: selected, summary: request.summary))
        return
      }
      self.handleLibraryChange(selected)
    }
  }

  func handleLibraryChange(_ next: KnowledgeStore?) {
    let expected = archivePrepareRequest?.library ?? archiveConsent?.library
    if let expected, next != expected {
      revokeArchive(reason: libraryChangedMessage)
    }
    archiveRoot = next
    guard let grant = archiveConsent, !archiveIsPaused, online, ArchiveConsent.current == grant,
      next == grant.library, archiveWriteGate.current == nil
    else { return }
    activateArchive(
      grant.generation == nil
        ? ArchiveConsent(library: grant.library, summary: grant.summary) : grant, saved: false)
  }

  private func activateArchive(_ grant: ArchiveConsent, saved: Bool = true) {
    do {
      try ArchiveConsent.replace(grant)
    } catch {
      revokeArchive(reason: "保存归档设置失败，已关闭自动归档。")
      return
    }
    archiveConsent = grant
    archiveRoot = grant.library
    archiveSummaryDraft = grant.summary
    archiveExcludedDraft.removeAll()
    archiveDirty = false
    archiveCanRestoreOnDiscard = false
    archivePaused = false
    cancelArchiveLeave()
    archiveWriteGate.enable()
    guard send("archive", ["archive": grant.status]) else { return }
    if saved { note("已确认设置并开启七天归档。", temporary: true) }
  }

  func openArchivePanel() {
    archivePanelOpen = true
    archiveCanRestoreOnDiscard = false
    cancelArchiveLeave()
    if !archiveDirty && !archivePreparing {
      archiveSummaryDraft = archiveConsent?.summary ?? false
      archiveExcludedDraft.removeAll()
    }
    previewArchive()
    if !archivePreparing { verifyArchiveLibrary() }
  }

  func setArchiveSummaryDraft(_ value: Bool) {
    guard archiveSummaryDraft != value else { return }
    archiveSummaryDraft = value
    markArchiveDirty()
  }
  func setArchiveExcludedDraft(_ id: String, excluded: Bool) {
    let changed: Bool
    if excluded {
      changed = archiveExcludedDraft.insert(id).inserted
    } else {
      changed = archiveExcludedDraft.remove(id) != nil
    }
    guard changed else { return }
    markArchiveDirty()
  }
  func pauseArchive() {
    archiveWriteGate.invalidate()
    if let grant = archiveConsent, !archivePaused {
      do { try ArchiveConsent.replace(grant, paused: true) } catch {
        try? ArchiveConsent.replace(nil)
      }
    }
    archivePaused = archiveConsent != nil
  }
  private func markArchiveDirty() {
    let wasDirty = archiveDirty
    let wasActive =
      !wasDirty && online && archivePanelOpen && !archivePaused && !archivePreparing
      && (archiveConsent.map {
        $0 == ArchiveConsent.current && archiveRoot == $0.library
          && archiveWriteGate.current != nil
      } ?? false)
    cancelArchivePrepare()
    archiveDirty = true
    if !wasDirty {
      archiveCanRestoreOnDiscard = wasActive
    }
    pauseArchive()
    previewArchive()
  }
  private func cancelArchivePrepare() {
    if archivePrepareRequest != nil {
      archiveLoadToken = UUID()
      choosingArchive = false
    }
    archivePrepareTimeout?.cancel()
    archivePrepareTimeout = nil
    archivePrepareRequest = nil
  }
  func failArchivePrepare(nonce: String, message: String) {
    guard archivePrepareRequest?.nonce == nonce else { return }
    archiveCanRestoreOnDiscard = false
    cancelArchivePrepare()
    note(message)
  }
  func discardArchiveChanges() {
    guard !archivePreparing else { return }
    let shouldRestore =
      archiveCanRestoreOnDiscard && online && archivePanelOpen && archiveConsent != nil
      && archiveRoot == archiveConsent?.library
    cancelArchiveLeave()
    archiveCanRestoreOnDiscard = false
    archiveDirty = false
    archiveSummaryDraft = archiveConsent?.summary ?? false
    archiveExcludedDraft.removeAll()
    if shouldRestore {
      guard !choosingArchive else {
        previewArchive()
        note("正在核对知识库，自动归档保持暂停。核对完成后请点击“保存设置并复查”。", temporary: true)
        return
      }
      // Revalidate the previous settings, minting a new generation even for the same root.
      beginArchiveSave()
    } else if archiveConsent != nil {
      previewArchive()
      note("已放弃更改，自动归档仍保持暂停。如需恢复，请点击“保存设置并复查”。", temporary: true)
    } else {
      previewArchive()
      note("已放弃更改。", temporary: true)
    }
  }
  func beginArchiveSave() {
    archiveCanRestoreOnDiscard = false
    guard online else {
      note("未连接本机服务，无法保存归档设置。")
      return
    }
    guard let library = archiveRoot else {
      note("请先选择本地知识库文件夹，再核对归档权限。")
      return
    }
    guard !choosingArchive, !archivePreparing else { return }
    let nonce = UUID().uuidString.lowercased()
    let exclude = archiveEffectiveExcludedIDs
    pauseArchive()
    archivePrepareRequest = ArchivePrepareRequest(
      nonce: nonce, library: library, summary: archiveSummaryDraft)
    guard send("archivePrepare", ["nonce": nonce, "exclude": exclude]) else {
      failArchivePrepare(nonce: nonce, message: "无法提交归档设置，自动归档已暂停。请检查连接后重试。")
      return
    }
    archivePrepareTimeout = Task { [weak self] in
      do { try await Task.sleep(for: .seconds(15)) } catch { return }
      guard let self, self.archivePrepareRequest?.nonce == nonce else { return }
      self.failArchivePrepare(nonce: nonce, message: "等待服务确认超时，自动归档已暂停。请重试保存或关闭自动归档。")
    }
  }
  func handleArchivePrepared(_ s: SineItem) {
    guard online, !choosingArchive, let request = archivePrepareRequest,
      s["nonce"] == request.nonce, archiveRoot == request.library
    else { return }
    verifyArchiveLibrary(prepared: request)
  }
  func retryArchive() {
    guard online, !archiveIsPaused, !choosingArchive, let grant = archiveConsent,
      grant == ArchiveConsent.current, archiveRoot == grant.library, archiveWriteGate.current != nil
    else {
      note("归档设置尚未确认，请先保存设置并复查。")
      return
    }
    send("scan")
  }
  func disableArchive() {
    revokeArchive(reason: "已停止自动归档，现有笔记会保留。", keepRoot: true)
  }
  private func revokeArchive(reason: String, keepRoot: Bool = false) {
    archiveWriteGate.invalidate()
    cancelArchivePrepare()
    archiveLoadToken = UUID()
    choosingArchive = false
    archiveConsent = nil
    if !keepRoot { archiveRoot = nil }
    archiveDirty = false
    archiveCanRestoreOnDiscard = false
    archivePaused = false
    archiveSummaryDraft = false
    archiveExcludedDraft.removeAll()
    cancelArchiveLeave()
    try? ArchiveConsent.replace(nil)
    if online { send("archive", ["archive": ["enabled": false]]) }
    note(reason, temporary: keepRoot)
  }
  func requestArchiveLeave(_ action: ArchiveLeaveAction) {
    archivePendingLeave = action
    archiveClosePrompt = true
  }
  func cancelArchiveLeave() {
    archivePendingLeave = nil
    archiveClosePrompt = false
  }
  func confirmArchiveLeavePaused() {
    guard !context.saving, !isAuthorizingOrConfirming else {
      cancelArchiveLeave()
      note(
        context.saving ? "正在保存上下文设置，请稍候。" : "本轮正在核对或授权，请先完成或取消。",
        temporary: true)
      return
    }
    let action = archivePendingLeave
    archivePendingLeave = nil
    archiveClosePrompt = false
    pauseArchive()
    exitArchivePanel()
    switch action {
    case .back(let target):
      panel = nil
      show(target)
    case .jump(let target):
      panel = nil
      performJump(target)
    case .newRoom:
      panel = nil
      newRoom()
    case .close, .none:
      panel = nil
    }
  }
  func exitArchivePanel() {
    cancelArchivePrepare()
    archiveCanRestoreOnDiscard = false
    archivePanelOpen = false
    cancelArchiveLeave()
    previewArchive()
  }
  func disconnectArchiveState() {
    archiveWriteGate.invalidate()
    archiveLoadToken = UUID()
    choosingArchive = false
    archiveCanRestoreOnDiscard = false
    exitArchivePanel()
  }
  func isEditing(_ roomID: String) -> Bool {
    guard state.id == roomID else { return false }
    if isSwitching || hasUnconfirmedCurrentDraft { return true }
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
    guard let token = fields["token"] as? String,
      let generation = fields["generation"] as? String, !generation.isEmpty,
      let grant = archiveConsent, generation == grant.generationID
    else { return }
    let receipt: DeskObject = ["token": token, "generation": generation, "root": grant.root]
    let deferred: DeskObject = [
      "token": token, "generation": generation, "root": grant.root, "ok": false, "deferred": true,
    ]
    guard online, !archiveIsPaused, let ticket = archiveWriteGate.current,
      archiveRoot == grant.library, ArchiveConsent.current == grant,
      let note = try? deskDecode(ArchiveDocument.self, fields), canArchiveRoom(note.id)
    else {
      send("archiveAck", deferred)
      return
    }
    let file = libraryFile
    let gate = archiveWriteGate
    let previous = fields["previous"] as? String ?? ""
    Task { [weak self] in
      do {
        try await KnowledgeStore.directoryIO {
          let verifyLibrary: () throws -> Bool = {
            try gate.check(ticket) {
              guard (try? KnowledgeStore.load(from: file)) == grant.library else {
                throw ArchiveLibraryLossError()
              }
              return ArchiveConsent.current == grant
            }
          }
          if previous.isEmpty {
            try ArchiveWriter.write(note, grant: grant, active: verifyLibrary)
          } else {
            try ArchiveWriter.verify(note, previous: previous, grant: grant, active: verifyLibrary)
          }
        }
        guard let self else { return }
        guard self.online, !self.archiveIsPaused, self.archiveConsent == grant,
          gate.current == ticket, ArchiveConsent.current == grant
        else {
          self.send("archiveAck", deferred)
          return
        }
        var ack = receipt
        ack["ok"] = true
        ack["checksum"] = previous.or(note.checksum)
        ack["file"] = note.relative
        if !self.canArchiveRoom(note.id) {
          ack["deferred"] = true
        }
        self.send("archiveAck", ack)
      } catch {
        guard let self else { return }
        let stillCurrent = self.archiveConsent == grant && gate.current == ticket
        guard stillCurrent else {
          self.send("archiveAck", deferred)
          return
        }
        if error is ArchiveLibraryLossError {
          self.revokeArchive(reason: self.libraryChangedMessage)
          return
        }
        let failure = ArchiveWriter.classify(error)
        self.note(failure.message)
        var ack = receipt
        ack["ok"] = false
        ack["failure"] = failure.rawValue
        self.send("archiveAck", ack)
      }
    }
  }
}
