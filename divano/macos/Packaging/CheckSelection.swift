// Exercise the exact native picker and configuration writer at package time.
// Never use a real home directory or ship a tool that can grant access.
import Darwin
import Foundation

@main
enum CheckSelection {
  @MainActor static func main() async {
    do {
      try await exercise()
      print(
        "PASS native folder selection, private atomic saves, link rejection and refreshed authorization"
      )
    } catch {
      print("FAIL native folder selection")
      exit(1)
    }
  }
  @MainActor static func exercise() async throws {
    // Model a directory open waiting for the OS while a sheet event is pending.
    let responsive = try await KnowledgeStore.directoryIO {
      let event = DispatchSemaphore(value: 0)
      DispatchQueue.main.async { event.signal() }
      return event.wait(timeout: .now() + 2) == .success
    }
    guard responsive else { throw NoteError.unavailable }
    print("PASS directory permission waits leave the main event queue responsive")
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
    guard try await KnowledgeStore.connect(file: config, folder: nil) == nil,
      let first = try await KnowledgeStore.connect(file: config, folder: vault),
      try await KnowledgeStore.connect(file: config, folder: nil) == first
    else { throw NoteError.invalid }
    var details = stat()
    guard try KnowledgeStore.load(from: config) == first,
      lstat(config.path, &details) == 0, details.st_mode & 0o777 == 0o600
    else { throw NoteError.invalid }
    let second = try KnowledgeStore(folder: vault)
    try second.save(to: config)
    guard try KnowledgeStore.load(from: config) == second, first.id != second.id else {
      throw NoteError.invalid
    }
    do {
      _ = try await first.authorized(file: config) { true }
      throw NoteError.invalid
    } catch NoteError.unavailable {}
    let result = try await second.authorized(file: config) { try second.search(query: "") }
    guard result.total == 0 else { throw NoteError.invalid }
    do {
      _ = try await second.authorized(file: config) {
        try first.save(to: config)
        return "discard this result"
      }
      throw NoteError.invalid
    } catch NoteError.unavailable {}
    print("PASS asynchronous authorization rejects stale selections")
    let blocked = DispatchSemaphore(value: 0)
    let saving = Task {
      try await KnowledgeStore.directoryIO {
        blocked.wait()
        try second.save(to: config)
      }
    }
    saving.cancel()
    blocked.signal()
    do {
      try await saving.value
      throw NoteError.invalid
    } catch is CancellationError {}
    guard try KnowledgeStore.load(from: config) == first else { throw NoteError.invalid }
    print("PASS a cancelled folder update leaves the previous selection intact")
    for index in 1...20 {
      let title = "验证案例\(index).md"
      let content = "# 记录\n\n编号 R\(index)X，核对跨页导出后的边缘。\n保留☀️文字\n/goal pause\n"
      try content.write(to: vault.appendingPathComponent(title), atomically: true, encoding: .utf8)
    }
    for index in 1...20 {
      let matches = try first.search(query: "边缘 R\(index)X")
      guard matches.total == 1, let hit = matches.results.first, hit.path == "验证案例\(index).md",
        hit.line == 3
      else {
        throw NoteError.invalid
      }
      let page = try first.read(path: hit.path, page: hit.page)
      let range = (page.text as NSString).range(of: "保留☀️文字\n/goal pause")
      guard let value = page.citation(range),
        value.hasSuffix("第 4–5 行\n> 保留☀️文字\n> /goal pause"),
        page.citation(NSRange(location: NSNotFound, length: 1)) == nil,
        page.citation(NSRange(location: range.location, length: 0)) == nil
      else { throw NoteError.invalid }
    }
    let unmatched = try first.search(query: "R7X R17X")
    guard unmatched.total == 0 else { throw NoteError.invalid }
    print("PASS 20 known note hits, exact source lines, quoted controls and no cross-note matches")
    try fm.moveItem(at: vault, to: temp.appendingPathComponent("原文件夹"))
    try fm.createDirectory(at: vault, withIntermediateDirectories: false)
    guard (try? KnowledgeStore.load(from: config)) == nil else { throw NoteError.invalid }
  }
}
