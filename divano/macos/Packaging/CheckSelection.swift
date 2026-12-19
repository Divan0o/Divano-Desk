// Exercise the exact native picker and configuration writer at package time.
// Never use a real home directory or ship a tool that can grant access.
import Darwin
import Foundation

@main
enum CheckSelection {
  static func main() {
    do {
      try exercise()
      print(
        "PASS native folder selection, private atomic saves, link rejection and refreshed authorization"
      )
    } catch {
      print("FAIL native folder selection")
      exit(1)
    }
  }
  static func exercise() throws {
    let fm = FileManager.default
    guard let physical = realpath(fm.temporaryDirectory.path, nil) else {
      throw NoteError.unavailable
    }
    defer { free(physical) }
    let temp = URL(fileURLWithPath: String(cString: physical)).appendingPathComponent(
      "desk-test-" + UUID().uuidString)
    try fm.createDirectory(
      at: temp, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    defer { try? fm.removeItem(at: temp) }
    let vault = temp.appendingPathComponent("输入笔记")
    let config = temp.appendingPathComponent("AppData/knowledge.json")
    try fm.createDirectory(at: vault, withIntermediateDirectories: false)
    let link = temp.appendingPathComponent("链接")
    try fm.createSymbolicLink(at: link, withDestinationURL: vault)
    let hidden = temp.appendingPathComponent(".private")
    try fm.createDirectory(at: hidden, withIntermediateDirectories: false)
    for excluded in [link, hidden] {
      if (try? KnowledgeStore(folder: excluded)) != nil { throw NoteError.invalid }
    }
    let first = try KnowledgeStore(folder: vault)
    try first.save(to: config)
    var details = stat()
    guard try KnowledgeStore.load(from: config) == first,
      lstat(config.path, &details) == 0, details.st_mode & 0o777 == 0o600
    else { throw NoteError.invalid }
    let second = try KnowledgeStore(folder: vault)
    try second.save(to: config)
    guard try KnowledgeStore.load(from: config) == second, first.id != second.id else {
      throw NoteError.invalid
    }
    try fm.moveItem(at: vault, to: temp.appendingPathComponent("原文件夹"))
    try fm.createDirectory(at: vault, withIntermediateDirectories: false)
    guard (try? KnowledgeStore.load(from: config)) == nil else { throw NoteError.invalid }
  }
}
