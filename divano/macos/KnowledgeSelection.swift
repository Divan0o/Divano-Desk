import Darwin
import Foundation

// The read-only tool is built without this UI-only configuration writer.
extension KnowledgeStore {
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
    guard try KnowledgeStore.load(from: temp) == self,
      rename(temp.path, file.path) == 0
    else { throw NoteError.unavailable }
  }
}
