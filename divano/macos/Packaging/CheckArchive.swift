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
}
