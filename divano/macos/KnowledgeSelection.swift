import Darwin
import Foundation

// The read-only tool is built without this UI-only configuration writer.
extension KnowledgeStore {
  // The first open of a protected folder can wait indefinitely for a macOS
  // permission decision. This includes the checks before and after a query.
  static func directoryIO<T: Sendable>(
    _ operation: @escaping @Sendable () throws -> T
  ) async throws -> T {
    try Task.checkCancellation()
    let worker = Task.detached(priority: .userInitiated) {
      try Task.checkCancellation()
      return try operation()
    }
    return try await withTaskCancellationHandler(
      operation: { try await worker.value }, onCancel: { worker.cancel() })
  }

  static func connect(file: URL, folder: URL?) async throws -> Self? {
    try await directoryIO {
      if let folder {
        let selected = try Self(folder: folder)
        try Task.checkCancellation()
        try selected.save(to: file)
        return selected
      }
      var info = stat()
      if lstat(file.path, &info) != 0 && errno == ENOENT { return nil }
      return try load(from: file)
    }
  }

  func authorized<T: Sendable>(
    file: URL, _ operation: @escaping @Sendable () throws -> T
  ) async throws -> T {
    try await Self.directoryIO {
      guard try Self.load(from: file) == self else { throw NoteError.unavailable }
      try Task.checkCancellation()
      let value = try operation()
      try Task.checkCancellation()
      guard try Self.load(from: file) == self else { throw NoteError.unavailable }
      return value
    }
  }

  func save(to file: URL) throws {
    let dir = file.deletingLastPathComponent()
    try FileManager.default.createDirectory(
      at: dir, withIntermediateDirectories: true,
      attributes: [.posixPermissions: 0o700])
    let temp = dir.appendingPathComponent(".knowledge-" + UUID().uuidString)
    let fd = open(temp.path, O_CREAT | O_EXCL | O_WRONLY | O_CLOEXEC | O_NOFOLLOW_ANY, 0o600)
    guard fd >= 0 else { throw NoteError.unavailable }
    defer {
      close(fd)
      unlink(temp.path)
    }
    let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
    try handle.write(contentsOf: JSONEncoder().encode(self))
    try handle.synchronize()
    guard try KnowledgeStore.load(from: temp) == self else { throw NoteError.unavailable }
    try Task.checkCancellation()
    guard rename(temp.path, file.path) == 0 else { throw NoteError.unavailable }
  }
}
