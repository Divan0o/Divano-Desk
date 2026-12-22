import CryptoKit
import Darwin
import Foundation

// Desktop-only writer. The stdio MCP binary links KnowledgeStore, never this file.
struct ArchiveConsent: Codable, Equatable, Sendable {
  let library: KnowledgeStore
  let summary: Bool
  // Older records lack a generation. A fresh one is minted after verifying the same root.
  var generation: UUID? = UUID()
  var root: String { library.id.uuidString.lowercased() }
  var generationID: String { generation?.uuidString.lowercased() ?? "" }
  static let key = "sine.archive.consent.v1"
  private static let pausedKey = "sine.archive.suspended.v1"

  static var suspended: Bool { UserDefaults.standard.data(forKey: pausedKey) != nil }
  static var stored: Self? {
    guard let data = UserDefaults.standard.data(forKey: suspended ? pausedKey : key) else {
      return nil
    }
    return try? JSONDecoder().decode(Self.self, from: data)
  }
  static var current: Self? { suspended ? nil : stored }

  // Remove the old active key when suspended so that even a rollback cannot resume it.
  static func replace(_ grant: Self?, paused: Bool = false) throws {
    let defaults = UserDefaults.standard
    if let grant {
      let data = try JSONEncoder().encode(grant)
      defaults.set(data, forKey: paused ? pausedKey : key)
    }
    if paused || grant == nil { defaults.removeObject(forKey: key) }
    if !paused || grant == nil { defaults.removeObject(forKey: pausedKey) }
  }
  var status: DeskObject {
    ["enabled": true, "root": root, "summary": summary, "generation": generationID]
  }
}

// Invalidate in-flight writes even if a service disconnects and reconnects to the same library.
final class ArchiveWriteGate: @unchecked Sendable {
  private let lock = NSLock()
  private var ticket: UUID?
  func enable() { lock.withLock { if ticket == nil { ticket = UUID() } } }
  func invalidate() { lock.withLock { ticket = nil } }
  var current: UUID? { lock.withLock { ticket } }

  // Directory checks may block. Never hold the lock across I/O, and recheck after it returns.
  func check(_ expected: UUID, validating: () throws -> Bool) rethrows -> Bool {
    guard current == expected, try validating() else { return false }
    return current == expected
  }
}

struct ArchiveDocument: Decodable, Sendable {
  let id, contentId, checksum, month, text, token, root, revision: String
  let summary: Bool
  var generation: String?
  var filename: String { "\(id)-\(contentId).md" }
  var relative: String { "\(month)/\(filename)" }
  func validate(_ grant: ArchiveConsent) throws -> Data {
    if let generation, generation != grant.generationID { throw NoteError.invalid }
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

enum ArchiveFailure: String, Error, CaseIterable, Sendable {
  case permissions
  case missing
  case changed
  case other
  var message: String {
    SineRules.shared.archiveErrors[rawValue]
      ?? SineRules.shared.archiveErrors["other"]
      ?? SineRules.genericArchiveError
  }
}

enum ArchiveWriter {
  private static func failure(for code: Int32) -> ArchiveFailure {
    switch code {
    case EACCES, EPERM, EROFS: return .permissions
    case ENOENT: return .missing
    case ELOOP, ENOTDIR: return .changed
    default: return .other
    }
  }
  static func classify(_ error: Error) -> ArchiveFailure {
    if let failure = error as? ArchiveFailure { return failure }
    if error is KnowledgeStore.RootError { return .changed }
    if let posix = error as? POSIXError {
      switch posix.code {
      case .EACCES, .EPERM, .EROFS: return .permissions
      case .ENOENT: return .missing
      case .ELOOP, .ENOTDIR: return .changed
      default: return .other
      }
    }
    return .other
  }
  private static func folder(_ root: KnowledgeStore, month: String, create: Bool) throws -> Int32 {
    var dir = try root.openRoot()
    do {
      for name in ["raw", "inbox", "Sine", month] {
        if create, mkdirat(dir, name, 0o700) != 0 {
          let code = errno
          if code != EEXIST { throw failure(for: code) }
        }
        let child = openat(dir, name, O_RDONLY | O_NOFOLLOW | O_DIRECTORY | O_CLOEXEC | O_NONBLOCK)
        guard child >= 0 else {
          let code = errno
          throw failure(for: code)
        }
        close(dir)
        dir = child
        var st = stat()
        guard fstat(dir, &st) == 0, st.st_mode & S_IFMT == S_IFDIR, String(st.st_dev) == root.device
        else { throw ArchiveFailure.other }
        guard st.st_uid == getuid(), st.st_mode & 0o022 == 0 else {
          throw ArchiveFailure.permissions
        }
      }
      return dir
    } catch {
      close(dir)
      throw error
    }
  }
  private static func readFile(_ dir: Int32, name: String) throws -> Data {
    let fd = openat(dir, name, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
    guard fd >= 0 else {
      let code = errno
      throw failure(for: code)
    }
    defer { close(fd) }
    var info = stat()
    guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_nlink == 1 else {
      throw ArchiveFailure.other
    }
    let mode = info.st_mode & 0o7777
    guard info.st_uid == getuid(), mode == 0o400 || mode == 0o600 else {
      throw ArchiveFailure.permissions
    }
    guard info.st_size > 0, info.st_size <= 3_000_000,
      let bytes = try FileHandle(fileDescriptor: fd, closeOnDealloc: false).read(
        upToCount: Int(info.st_size) + 1),
      bytes.count == info.st_size
    else { throw ArchiveFailure.changed }
    return bytes
  }
  private static func validateFile(_ dir: Int32, name: String, expected: Data) throws {
    guard try readFile(dir, name: name) == expected else { throw ArchiveFailure.changed }
  }
  static func verify(
    _ note: ArchiveDocument, previous: String, grant: ArchiveConsent, active: () throws -> Bool
  ) throws {
    _ = try note.validate(grant)
    guard previous.utf8.count == 64, try active() else { throw ArchiveFailure.other }
    let dir = try folder(grant.library, month: note.month, create: false)
    defer { close(dir) }
    let bytes = try readFile(dir, name: note.filename)
    let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    guard digest == previous else { throw ArchiveFailure.changed }
    guard try active() else { throw ArchiveFailure.other }
  }
  static func write(_ note: ArchiveDocument, grant: ArchiveConsent, active: () throws -> Bool)
    throws
  {
    let data = try note.validate(grant)
    guard try active() else { throw ArchiveFailure.other }
    let dir = try folder(grant.library, month: note.month, create: true)
    defer { close(dir) }
    let temp = ".sine-" + UUID().uuidString
    let fd = openat(dir, temp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
    guard fd >= 0 else {
      let code = errno
      throw failure(for: code)
    }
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
      throw ArchiveFailure.other
    }
    if renameatx_np(dir, temp, checked, note.filename, UInt32(RENAME_EXCL)) == 0 {
      staged = false
    } else {
      let code = errno
      if code != EEXIST { throw failure(for: code) }
    }
    let result = try folder(grant.library, month: note.month, create: false)
    defer { close(result) }
    try validateFile(result, name: note.filename, expected: data)
    guard try active() else { throw ArchiveFailure.other }
  }
}
