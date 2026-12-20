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
