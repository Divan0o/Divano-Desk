import CryptoKit
import Foundation

enum CheckArchive {
  static func run() throws {
    let fs = FileManager.default
    guard let real = realpath(fs.temporaryDirectory.path, nil) else { throw NoteError.unavailable }
    defer { free(real) }
    let base = URL(fileURLWithPath: String(cString: real), isDirectory: true)
      .appendingPathComponent("sine-notes-" + UUID().uuidString)
    try fs.createDirectory(
      at: base, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    defer { try? fs.removeItem(at: base) }
    let grant = ArchiveConsent(library: try KnowledgeStore(folder: base), summary: false)
    let id = UUID().uuidString.lowercased()
    func doc(_ text: String, _ month: String = "2026-12") -> ArchiveDocument {
      let value = "# Sine 对话存档\n\n## 标题\n\n    " + text
      let check = SHA256.hash(data: Data(value.utf8)).map({ String(format: "%02x", $0) }).joined()
      return ArchiveDocument(
        id: id, contentId: String(repeating: "a", count: 64), checksum: check, month: month,
        text: value,
        token: UUID().uuidString, root: grant.root, revision: UUID().uuidString, summary: false)
    }
    func rejected(_ note: ArchiveDocument, _ active: () -> Bool = { true }) {
      do {
        try ArchiveWriter.write(note, grant: grant, active: active)
        fatalError("unsafe archive write")
      } catch {}
    }
    let note = doc("本机模拟")
    rejected(note, { false })
    rejected(doc("错月", "../2026"))
    assert(!fs.fileExists(atPath: base.appendingPathComponent("raw").path))
    let dir = base.appendingPathComponent("raw/inbox/Sine")
    var checks = 0
    rejected(
      note,
      {
        checks += 1
        return checks == 1
      })
    let file = dir.appendingPathComponent(note.relative)
    assert(!fs.fileExists(atPath: file.path))
    let gate = ArchiveWriteGate()
    gate.enable()
    let ticket = gate.current!
    var lookups = 0
    rejected(note) {
      gate.check(ticket) {
        lookups += 1
        // Pause, then re-enable the very same root during the final directory lookup.
        if lookups == 2 {
          gate.invalidate()
          gate.enable()
        }
        return true
      }
    }
    precondition(lookups == 2 && !fs.fileExists(atPath: file.path))
    precondition(gate.current != nil && gate.current != ticket)
    print("PASS pause and resume during the final directory lookup discard the staged note")
    try ArchiveWriter.write(note, grant: grant, active: { true })
    try ArchiveWriter.write(note, grant: grant, active: { true })
    try ArchiveWriter.verify(note, previous: note.checksum, grant: grant, active: { true })
    do {
      try ArchiveWriter.verify(
        note, previous: doc("另一份笔记").checksum, grant: grant, active: { true })
      fatalError("unsafe archive reuse")
    } catch {}
    rejected(doc("不同的内容"))
    func verifyFailure(_ failure: ArchiveFailure) {
      do {
        try ArchiveWriter.verify(note, previous: note.checksum, grant: grant, active: { true })
        fatalError("archive validation accepted an unsafe file")
      } catch {
        precondition(ArchiveWriter.classify(error) == failure)
      }
    }
    for mode in [0o400, 0o600, 0o640, 0o644, 0o700] {
      try fs.setAttributes([.posixPermissions: mode], ofItemAtPath: file.path)
      if mode == 0o400 || mode == 0o600 {
        try ArchiveWriter.verify(note, previous: note.checksum, grant: grant, active: { true })
      } else {
        verifyFailure(.permissions)
      }
      let attrs = try fs.attributesOfItem(atPath: file.path)
      precondition((attrs[.posixPermissions] as? Int) == mode)
    }
    try fs.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    let hidden = base.appendingPathComponent("archived-original")
    try fs.moveItem(at: file, to: hidden)
    verifyFailure(.missing)
    try fs.createSymbolicLink(at: file, withDestinationURL: hidden)
    rejected(note)
    try fs.removeItem(at: file)
    try fs.linkItem(at: hidden, to: file)
    rejected(note)
    try fs.removeItem(at: file)
    try "模拟更改".write(to: file, atomically: false, encoding: .utf8)
    try fs.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    verifyFailure(.changed)
    try fs.removeItem(at: file)
    try fs.moveItem(at: hidden, to: file)
    print("PASS distinct archive permission, missing and content errors, no chmod, no link targets")
    precondition(ArchiveWriter.classify(POSIXError(.EACCES)) == .permissions)
    precondition(ArchiveWriter.classify(POSIXError(.EPERM)) == .permissions)
    precondition(ArchiveWriter.classify(POSIXError(.EROFS)) == .permissions)
    precondition(ArchiveWriter.classify(POSIXError(.ENOENT)) == .missing)
    precondition(ArchiveWriter.classify(POSIXError(.ELOOP)) == .changed)
    precondition(ArchiveWriter.classify(POSIXError(.ENOTDIR)) == .changed)
    precondition(ArchiveWriter.classify(POSIXError(.EIO)) == .other)
    precondition(ArchiveWriter.classify(KnowledgeStore.RootError.changed) == .changed)
    precondition(ArchiveWriter.classify(NoteError.invalid) == .other)
    precondition(ArchiveWriter.classify(NoteError.unavailable) == .other)
    for failure in ArchiveFailure.allCases {
      precondition(!failure.message.isEmpty)
      precondition(!failure.message.contains("0600") && !failure.message.contains("0400"))
      precondition(!failure.message.contains(base.path))
    }
    let untrustedJSON =
      "{\"root\":\"/tmp/.hidden-sine\",\"device\":\"0\",\"inode\":\"0\",\"id\":\"\(UUID().uuidString)\"}"
    let untrusted = try JSONDecoder().decode(KnowledgeStore.self, from: Data(untrustedJSON.utf8))
    do {
      let fd = try untrusted.openRoot()
      close(fd)
      fatalError("untrusted root opened")
    } catch {
      precondition(ArchiveWriter.classify(error) == .changed)
    }
    func verifyRootFailure(_ expected: ArchiveFailure) {
      do {
        let fd = try grant.library.openRoot()
        close(fd)
        fatalError("openRoot succeeded for invalid root")
      } catch {
        precondition(ArchiveWriter.classify(error) == expected)
      }
      do {
        try ArchiveWriter.verify(note, previous: note.checksum, grant: grant, active: { true })
        fatalError("verify succeeded for invalid root")
      } catch {
        precondition(ArchiveWriter.classify(error) == expected)
      }
      do {
        try ArchiveWriter.write(note, grant: grant, active: { true })
        fatalError("write succeeded for invalid root")
      } catch {
        precondition(ArchiveWriter.classify(error) == expected)
      }
    }
    let movedRoot = base.deletingLastPathComponent().appendingPathComponent(
      "sine-notes-moved-" + UUID().uuidString)
    defer { try? fs.removeItem(at: movedRoot) }
    // Renamed root -> missing, then restore.
    do {
      try fs.moveItem(at: base, to: movedRoot)
      defer {
        if fs.fileExists(atPath: movedRoot.path) {
          try? fs.removeItem(at: base)
          try? fs.moveItem(at: movedRoot, to: base)
        }
      }
      verifyRootFailure(.missing)
    }
    try ArchiveWriter.verify(note, previous: note.checksum, grant: grant, active: { true })
    // Replaced root directory (new inode) -> changed, then restore.
    do {
      try fs.moveItem(at: base, to: movedRoot)
      defer {
        if fs.fileExists(atPath: movedRoot.path) {
          try? fs.removeItem(at: base)
          try? fs.moveItem(at: movedRoot, to: base)
        }
      }
      try fs.createDirectory(
        at: base, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
      verifyRootFailure(.changed)
    }
    try ArchiveWriter.verify(note, previous: note.checksum, grant: grant, active: { true })
    // Replaced root symlink -> changed, then restore.
    do {
      try fs.moveItem(at: base, to: movedRoot)
      defer {
        if fs.fileExists(atPath: movedRoot.path) {
          try? fs.removeItem(at: base)
          try? fs.moveItem(at: movedRoot, to: base)
        }
      }
      try fs.createSymbolicLink(at: base, withDestinationURL: movedRoot)
      verifyRootFailure(.changed)
    }
    try ArchiveWriter.verify(note, previous: note.checksum, grant: grant, active: { true })
    // Replaced root regular file -> changed, then restore.
    do {
      try fs.moveItem(at: base, to: movedRoot)
      defer {
        if fs.fileExists(atPath: movedRoot.path) {
          try? fs.removeItem(at: base)
          try? fs.moveItem(at: movedRoot, to: base)
        }
      }
      try "not a dir".write(to: base, atomically: false, encoding: .utf8)
      verifyRootFailure(.changed)
    }
    try ArchiveWriter.verify(note, previous: note.checksum, grant: grant, active: { true })
    // Root permission loss -> permissions without chmod (skip only under uid 0), then restore.
    if getuid() == 0 {
      print("SKIP root permission denial check under uid 0")
    } else {
      do {
        try fs.setAttributes([.posixPermissions: 0o000], ofItemAtPath: base.path)
        defer { try? fs.setAttributes([.posixPermissions: 0o700], ofItemAtPath: base.path) }
        verifyRootFailure(.permissions)
        let attrs = try fs.attributesOfItem(atPath: base.path)
        precondition((attrs[.posixPermissions] as? Int) == 0o000)
      }
      try ArchiveWriter.verify(note, previous: note.checksum, grant: grant, active: { true })
    }
    print("PASS root directory rename, replacement, symlink, file, permission loss and recovery")
    let saved = try String(contentsOf: file, encoding: .utf8)
    precondition(saved == note.text)
    let now = try fs.contentsOfDirectory(atPath: file.deletingLastPathComponent().path)
    precondition(now == [note.filename])
    let target = base.appendingPathComponent("outside")
    try fs.createDirectory(at: target, withIntermediateDirectories: false)
    try fs.createSymbolicLink(at: dir.appendingPathComponent("2027-01"), withDestinationURL: target)
    rejected(doc("错误路径", "2027-01"))
    let contents = try fs.contentsOfDirectory(atPath: target.path)
    precondition(contents.isEmpty)
    let old = dir.appendingPathComponent("2026-12")
    try fs.moveItem(at: old, to: dir.appendingPathComponent("renamed"))
    try fs.createSymbolicLink(at: old, withDestinationURL: target)
    rejected(note)
    print(
      "PASS isolated native archive, exclusive write, read-back, deduplication, denial, symlink and consent revocation"
    )
  }

  // The CheckIntegrations process has its own preferences domain. Only synthetic roots may be used.
  @MainActor static func session() async throws {
    let fs = FileManager.default
    guard let temp = realpath(fs.temporaryDirectory.path, nil) else { throw NoteError.unavailable }
    defer { free(temp) }
    let dir = URL(fileURLWithPath: String(cString: temp))
      .appendingPathComponent("sine-grant-" + UUID().uuidString)
    try fs.createDirectory(at: dir, withIntermediateDirectories: false)
    defer {
      try? ArchiveConsent.replace(nil)
      try? fs.removeItem(at: dir)
    }
    let file = dir.appendingPathComponent("knowledge.json")
    let original = dir.appendingPathComponent("original")
    let other = dir.appendingPathComponent("other")
    for root in [original, other] {
      try fs.createDirectory(at: root, withIntermediateDirectories: false)
    }
    let library = try KnowledgeStore(folder: original)
    try library.save(to: file)
    let owner = Workbench()
    let id = UUID().uuidString.lowercased()
    var calls = [SineItem]()
    func start() -> SineSession {
      let session = SineSession(owner, skillStore: nil, libraryFile: file)
      session.post = {
        calls.append(SineItem($0))
        return true
      }
      session.online = true
      session.setState(SineItem(["ready": true, "rooms": [["id": id]]]))
      session.show("archive")
      return session
    }
    func waitFor(_ condition: () -> Bool) async throws {
      for _ in 0..<500 where !condition() { try await Task.sleep(for: .milliseconds(10)) }
      precondition(condition(), "archive confirmation did not settle")
    }
    func ready(_ model: SineSession) async throws {
      try await waitFor { !model.choosingArchive && !model.archivePreparing }
    }
    func prepared(_ session: SineSession) async throws {
      let nonce = calls.last!["nonce"]
      precondition(!nonce.isEmpty && calls.last!["op"] == "archivePrepare")
      session.receive("archivePrepared", ["nonce": "stale"])
      precondition(session.archivePreparing && ArchiveConsent.current == nil)
      session.receive("archivePrepared", ["nonce": nonce])
      try await ready(session)
    }
    func writeRequest(_ grant: ArchiveConsent) -> DeskObject {
      let title = "# Sine 对话存档\n\n## 标题\n\n    样例 👨‍💻"
      let checksum = SHA256.hash(data: Data(title.utf8)).map { String(format: "%02x", $0) }.joined()
      return [
        "id": id, "contentId": String(repeating: "a", count: 64), "checksum": checksum,
        "month": "2026-12", "text": title, "token": UUID().uuidString,
        "root": grant.root, "revision": UUID().uuidString, "summary": grant.summary,
        "generation": grant.generationID,
      ]
    }

    // A 0.13.0 grant has no generation. Migrate only after checking the exact location.
    struct Previous: Encodable {
      let library: KnowledgeStore
      let summary = false
    }
    try ArchiveConsent.replace(nil)
    UserDefaults.standard.set(
      try JSONEncoder().encode(Previous(library: library)), forKey: ArchiveConsent.key)
    let initial = start()
    try await ready(initial)
    guard let full = ArchiveConsent.current else { fatalError("legacy consent migration") }
    precondition(!full.generationID.isEmpty && !full.summary && initial.archiveRoot == library)
    initial.setArchiveExcludedDraft(id, excluded: true)
    initial.setArchiveSummaryDraft(true)
    calls.removeAll()
    initial.retryArchive()
    initial.writeArchive(writeRequest(full))
    precondition(ArchiveConsent.current == nil && ArchiveConsent.suspended)
    precondition(!calls.contains { $0["op"] == "scan" })
    initial.newRoom()
    precondition(initial.archiveClosePrompt && initial.panel?.id == "archive")
    precondition(!calls.contains { $0["op"] == "select" })
    initial.cancelArchiveLeave()
    initial.closePanel()
    precondition(initial.archiveClosePrompt)
    initial.confirmArchiveLeavePaused()
    precondition(initial.panel == nil && !initial.archivePanelOpen)
    precondition(UserDefaults.standard.data(forKey: ArchiveConsent.key) == nil)
    let restored = start()
    try await ready(restored)
    precondition(restored.archiveIsPaused && ArchiveConsent.current == nil)
    // A discard after leaving or restarting must not undo a deliberate pause.
    for model in [initial, restored] {
      if !model.archivePanelOpen {
        model.show("archive")
        try await ready(model)
        precondition(model.archiveHiddenExcludedRooms.map(\.id) == [id])
      }
      calls.removeAll()
      model.setArchiveSummaryDraft(true)
      model.discardArchiveChanges()
      precondition(
        model.archiveIsPaused && !model.archivePreparing && ArchiveConsent.current == nil)
      precondition(!calls.contains { $0["op"] == "archivePrepare" || $0["op"] == "archive" })
    }
    restored.setArchiveSummaryDraft(true)
    restored.setArchiveExcludedDraft(id, excluded: true)
    restored.setArchiveExcludedDraft(UUID().uuidString.lowercased(), excluded: true)
    precondition(restored.archiveHiddenExcludedRooms.map(\.id) == [id])
    let excluded = UUID().uuidString.lowercased()
    restored.setArchiveExcludedDraft(excluded, excluded: true)
    let rows: [DeskObject] = [["id": id], ["id": excluded, "excluded": true]]
    restored.setState(SineItem(["ready": true, "rooms": rows, "candidates": [["id": id]]]))
    precondition(restored.archiveHiddenExcludedRooms.isEmpty)
    precondition(restored.archiveEffectiveExcludedIDs == [id])
    restored.beginArchiveSave()
    precondition((calls.last?.raw["exclude"] as? [String]) == [id])
    let stale = calls.last!["nonce"]
    restored.select("")
    precondition(!restored.isSwitching && restored.panel?.id == "archive")
    restored.receive("issue", ["nonce": stale, "op": "archivePrepare", "text": "denied"])
    restored.receive("archivePrepared", ["nonce": stale])
    precondition(!restored.archivePreparing && ArchiveConsent.current == nil)
    restored.beginArchiveSave()
    try await prepared(restored)
    guard let summary = ArchiveConsent.current else { fatalError("missing summary grant") }
    precondition(summary.summary && summary.generation != full.generation)
    // After a failed save even a previously active grant must be resumed explicitly.
    restored.setArchiveSummaryDraft(false)
    restored.beginArchiveSave()
    let failedNonce = calls.last!["nonce"]
    restored.receive("issue", ["nonce": failedNonce, "op": "archivePrepare", "text": "denied"])
    calls.removeAll()
    restored.discardArchiveChanges()
    precondition(ArchiveConsent.current == nil && restored.archiveIsPaused)
    precondition(!calls.contains { $0["op"] == "archivePrepare" || $0["op"] == "archive" })
    restored.beginArchiveSave()
    try await prepared(restored)
    restored.writeArchive(writeRequest(full))
    precondition(!fs.fileExists(atPath: original.appendingPathComponent("raw").path))
    restored.setArchiveSummaryDraft(false)
    restored.discardArchiveChanges()
    try await prepared(restored)
    guard let fresh = ArchiveConsent.current else { fatalError("previous settings not restored") }
    precondition(fresh.summary && fresh.generation != summary.generation)
    calls.removeAll()
    restored.writeArchive(writeRequest(fresh))
    try await waitFor { calls.contains { $0["op"] == "archiveAck" && $0.flag("ok") } }
    precondition(calls.last?["generation"] == fresh.generationID)
    let files = original.appendingPathComponent("raw/inbox/Sine/2026-12")
    let saved = try fs.contentsOfDirectory(atPath: files.path)
    precondition(saved.count == 1)
    let replacement = try KnowledgeStore(folder: other)
    try replacement.save(to: file)
    calls.removeAll()
    restored.writeArchive(writeRequest(fresh))
    try await waitFor { restored.archiveConsent == nil }
    // Revocation clears the queue. No subsequent ack can apply to the old root.
    precondition(
      calls.contains {
        $0["op"] == "archive" && ($0.raw["archive"] as? DeskObject)?["enabled"] as? Bool == false
      })
    precondition(!calls.contains { $0["op"] == "archiveAck" })
    precondition(
      ArchiveConsent.stored == nil
        && !fs.fileExists(atPath: other.appendingPathComponent("raw").path))
    let reconnect = start()
    try await ready(reconnect)
    reconnect.beginArchiveSave()
    let old = calls.last!["nonce"]
    reconnect.disconnect()
    reconnect.receive("archivePrepared", ["nonce": old])
    precondition(!reconnect.archivePreparing && ArchiveConsent.current == nil)
    reconnect.online = true
    reconnect.beginArchiveSave()
    try fs.removeItem(at: file)
    try await prepared(reconnect)
    precondition(ArchiveConsent.stored == nil && reconnect.archiveRoot == nil)
    print(
      "PASS archive consent migration, edit pause, restart, failure/late ACK, discard, generation and changed or missing library"
    )
  }
}
