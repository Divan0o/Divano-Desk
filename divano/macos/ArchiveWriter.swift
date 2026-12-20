import CryptoKit
import Darwin
import Foundation

// Desktop-only writer. The stdio MCP binary links KnowledgeStore, never this file.
struct ArchiveConsent: Codable, Equatable, Sendable {
  let library: KnowledgeStore
  let summary: Bool
  var root: String { library.id.uuidString.lowercased() }
  static let key = "sine.archive.consent.v1"
  static var current: Self? {
    guard let data = UserDefaults.standard.data(forKey: key) else { return nil }
    return try? JSONDecoder().decode(Self.self, from: data)
  }
  static func replace(_ grant: Self?) throws {
    if let grant {
      UserDefaults.standard.set(try JSONEncoder().encode(grant), forKey: key)
    } else {
      UserDefaults.standard.removeObject(forKey: key)
    }
  }
  static var status: DeskObject {
    guard let grant = current else { return ["enabled": false] }
    return ["enabled": true, "root": grant.root, "summary": grant.summary]
  }
}

struct ArchiveDocument: Decodable, Sendable {
  let id, contentId, checksum, month, text, token, root, revision: String
  let summary: Bool
  var filename: String { "\(id)-\(contentId).md" }
  var relative: String { "\(month)/\(filename)" }
  func validate(_ grant: ArchiveConsent) throws -> Data {
    guard let uuid = UUID(uuidString: id), id == uuid.uuidString.lowercased(),
      UUID(uuidString: token) != nil, UUID(uuidString: revision) != nil,
      root == grant.root, summary == grant.summary,
      month.utf8.count == 7,
      month.range(of: #"^[0-9]{4}-(0[1-9]|1[0-2])$"#, options: .regularExpression) != nil,
      contentId.utf8.count == 64, contentId.allSatisfy({ $0.isHexDigit && !$0.isUppercase }),
      text.hasPrefix("# Sine 对话存档\n\n## 标题\n\n    "), !text.contains("\0"),
      text.utf8.count <= 3_000_000, !summary || !text.contains("\n## 对话\n")
    else { throw NoteError.invalid }
    let data = Data(text.utf8)
    guard SHA256.hash(data: data).map({ String(format: "%02x", $0) }).joined() == checksum else {
      throw NoteError.invalid
    }
    return data
  }
}
enum ArchiveWriter {
  private static func folder(_ root: KnowledgeStore, month: String, create: Bool) throws -> Int32 {
    var dir = try root.openRoot()
    do {
      for name in ["raw", "inbox", "Sine", month] {
        if create, mkdirat(dir, name, 0o700) != 0, errno != EEXIST { throw NoteError.unavailable }
        let child = openat(dir, name, O_RDONLY | O_NOFOLLOW | O_DIRECTORY | O_CLOEXEC | O_NONBLOCK)
        guard child >= 0 else { throw NoteError.unavailable }
        close(dir)
        dir = child
        var st = stat()
        guard fstat(dir, &st) == 0, st.st_mode & S_IFMT == S_IFDIR, st.st_uid == getuid(),
          st.st_mode & 0o022 == 0, String(st.st_dev) == root.device
        else { throw NoteError.invalid }
      }
      return dir
    } catch {
      close(dir)
      throw error
    }
  }
  private static func readFile(_ dir: Int32, name: String) throws -> Data {
    let fd = openat(dir, name, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
    guard fd >= 0 else { throw NoteError.unavailable }
    defer { close(fd) }
    var info = stat()
    guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_nlink == 1,
      info.st_mode & 0o077 == 0, info.st_uid == getuid(), info.st_size > 0,
      info.st_size <= 3_000_000,
      let bytes = try FileHandle(fileDescriptor: fd, closeOnDealloc: false).read(
        upToCount: Int(info.st_size) + 1),
      bytes.count == info.st_size
    else { throw NoteError.invalid }
    return bytes
  }
  private static func validateFile(_ dir: Int32, name: String, expected: Data) throws {
    guard try readFile(dir, name: name) == expected else { throw NoteError.invalid }
  }
  static func verify(
    _ note: ArchiveDocument, previous: String, grant: ArchiveConsent, active: () throws -> Bool
  ) throws {
    _ = try note.validate(grant)
    guard previous.utf8.count == 64, try active() else { throw NoteError.unavailable }
    let dir = try folder(grant.library, month: note.month, create: false)
    defer { close(dir) }
    let bytes = try readFile(dir, name: note.filename)
    let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    guard digest == previous, try active() else { throw NoteError.invalid }
  }
  static func write(_ note: ArchiveDocument, grant: ArchiveConsent, active: () throws -> Bool)
    throws
  {
    let data = try note.validate(grant)
    guard try active() else { throw NoteError.unavailable }
    let dir = try folder(grant.library, month: note.month, create: true)
    defer { close(dir) }
    let temp = ".sine-" + UUID().uuidString
    let fd = openat(dir, temp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
    guard fd >= 0 else { throw NoteError.unavailable }
    var staged = true
    defer {
      close(fd)
      if staged { unlinkat(dir, temp, 0) }
    }
    let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
    try handle.write(contentsOf: data)
    try handle.synchronize()
    try validateFile(dir, name: temp, expected: data)
    let checked = try folder(grant.library, month: note.month, create: false)
    defer { close(checked) }
    var a = stat()
    var b = stat()
    guard fstat(dir, &a) == 0, fstat(checked, &b) == 0, a.st_ino == b.st_ino, a.st_dev == b.st_dev,
      try active()
    else {
      throw NoteError.unavailable
    }
    if renameatx_np(dir, temp, checked, note.filename, UInt32(RENAME_EXCL)) == 0 {
      staged = false
    } else if errno != EEXIST {
      throw NoteError.unavailable
    }
    let result = try folder(grant.library, month: note.month, create: false)
    defer { close(result) }
    try validateFile(result, name: note.filename, expected: data)
    guard try active() else { throw NoteError.unavailable }
  }
}
