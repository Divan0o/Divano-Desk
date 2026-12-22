import Darwin
import Foundation

// One file policy for the native reader and the separate stdio tools. No index or
// excerpts are persisted. The browser, T3 server and provider processes do not
// receive a handle to the vault.
enum NoteError: Error {
  case unavailable, invalid, tooLarge
}

struct NotePage: Codable, Sendable {
  let path: String
  let page, pages, startLine, endLine: Int
  let text: String
}

extension NotePage {
  func citation(_ selected: NSRange) -> String? {
    let source = text as NSString
    guard selected.location >= 0, selected.location < source.length, selected.length > 0,
      selected.length <= min(4000, source.length - selected.location),
      let interval = Range(selected, in: text)
    else { return nil }
    var value = String(text[interval])
    while value.last?.isNewline == true { value.removeLast() }
    guard !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
    let first = startLine + text[..<interval.lowerBound].utf8.lazy.filter { $0 == 10 }.count
    let last = first + value.utf8.lazy.filter { $0 == 10 }.count
    let rows = first == last ? "第 \(first) 行" : "第 \(first)–\(last) 行"
    let quoted = value.replacingOccurrences(of: "\r\n", with: "\n")
      .replacingOccurrences(of: "\r", with: "\n").replacingOccurrences(of: "\n", with: "\n> ")
    return "笔记引用　\(path) · \(rows)\n> " + quoted
  }
}

struct NoteMatch: Codable, Sendable, Identifiable {
  var id: String { path }
  let path, title, snippet: String
  let line, page: Int
}

struct NoteResults: Codable, Sendable {
  let results: [NoteMatch]
  let total: Int
  let partial: Bool
}

private struct Section {
  let range: NSRange
  let start, end: Int
}

private func sections(_ text: NSString, through hit: Int? = nil) -> [Section] {
  var result = [Section]()
  var cursor = 0
  var line = 1
  repeat {
    let first = cursor
    let start = line
    var bound = min(text.length, first + 8000)
    if bound < text.length {
      let unit = text.character(at: bound)
      if (0xdc00...0xdfff).contains(unit)
        || (unit == 10 && text.character(at: bound - 1) == 13)
      {
        bound -= 1
      }
    }
    var end = start
    while cursor < bound && line < start + 200 {
      let breakAt = text.range(
        of: "\n", options: .literal, range: NSRange(location: cursor, length: bound - cursor))
      end = line
      if breakAt.location == NSNotFound {
        cursor = bound
      } else {
        line += 1
        cursor = NSMaxRange(breakAt)
      }
    }
    result.append(
      Section(range: NSRange(location: first, length: cursor - first), start: start, end: end))
    if let hit, cursor > hit { break }
  } while cursor < text.length
  return result
}

private func readBytes(_ fd: Int32, limit: Int) throws -> Data {
  let file = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
  var data = Data()
  while let chunk = try file.read(upToCount: min(64 * 1024, limit + 1 - data.count)), !chunk.isEmpty
  {
    data.append(chunk)
    if data.count > limit { throw NoteError.tooLarge }
  }
  return data
}

struct KnowledgeStore: Codable, Equatable, Sendable {
  enum RootError: Error, Sendable {
    case changed
  }
  let root, device, inode: String
  let id: UUID
  var name: String { URL(fileURLWithPath: root, isDirectory: true).lastPathComponent }
  private static let maxBytes = 4 * 1024 * 1024
  private static let ignoredFolders: Set<String> = [
    "assets", "attachments", "attachment", "images", "image", "media", "files", "resources", "附件",
    "附件库", "图片", "媒体", "资源",
    "config", "configuration", "settings", "配置", "配置文件", "设置", "plugins", "插件", "node_modules",
    "trash", "回收站",
    "canvas", "canvases", "画布", "白板", "excalidraw", "excalidrawlib",
  ]
  private static let ignoredNotes: Set<String> = [
    "agents", "claude", "gemini", "config", "settings", "配置", "设置",
  ]

  static func load(from file: URL) throws -> Self {
    let fd = open(file.path, O_RDONLY | O_NOFOLLOW_ANY | O_NONBLOCK | O_CLOEXEC)
    guard fd >= 0 else { throw NoteError.unavailable }
    defer { close(fd) }
    var info = stat()
    guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG,
      info.st_uid == getuid(), info.st_mode & 0o077 == 0, info.st_nlink == 1
    else { throw NoteError.unavailable }
    let store = try JSONDecoder().decode(Self.self, from: readBytes(fd, limit: 16384))
    let folder = try store.openRoot()
    close(folder)
    return store
  }

  init(folder: URL) throws {
    // standardizedFileURL rewrites /private/var as /var, a symbolic link.
    // Preserve the picker’s exact path so the no-follow check is consistent.
    guard folder.isFileURL else { throw NoteError.invalid }
    root = folder.path
    id = UUID()
    let (fd, info) = try Self.directory(root)
    close(fd)
    device = String(info.st_dev)
    inode = String(info.st_ino)
  }

  private static func posixError(_ code: Int32) -> Error {
    if let error = POSIXErrorCode(rawValue: code) {
      return POSIXError(error)
    }
    return NoteError.unavailable
  }

  private static func directory(_ path: String) throws -> (Int32, stat) {
    guard path.hasPrefix("/"), path != "/", !path.contains("\0"),
      !path.split(separator: "/").contains(where: { $0.hasPrefix(".") }),
      path != FileManager.default.homeDirectoryForCurrentUser.path
    else { throw NoteError.invalid }
    let fd = open(path, O_DIRECTORY | O_RDONLY | O_CLOEXEC | O_NOFOLLOW_ANY)
    guard fd >= 0 else {
      let code = errno
      throw Self.posixError(code)
    }
    var info = stat()
    guard fstat(fd, &info) == 0 else {
      let code = errno
      close(fd)
      throw Self.posixError(code)
    }
    guard info.st_flags & UInt32(UF_HIDDEN) == 0 else {
      close(fd)
      throw RootError.changed
    }
    return (fd, info)
  }

  func openRoot() throws -> Int32 {
    let (fd, info): (Int32, stat)
    do {
      (fd, info) = try Self.directory(root)
    } catch NoteError.invalid {
      throw RootError.changed
    }
    guard String(info.st_dev) == device && String(info.st_ino) == inode else {
      close(fd)
      throw RootError.changed
    }
    return fd
  }

  private static func allowed(_ name: String, folder: Bool) -> Bool {
    guard !name.isEmpty, !name.hasPrefix("."), !name.contains("/"), !name.contains("\\"),
      !name.contains(":"), name.rangeOfCharacter(from: .controlCharacters) == nil
    else { return false }
    let key = name.lowercased().trimmingCharacters(in: .whitespaces)
    if folder { return !ignoredFolders.contains(key) }
    guard key.hasSuffix(".md") || key.hasSuffix(".markdown") else { return false }
    let stem = (key as NSString).deletingPathExtension
    return !ignoredNotes.contains(stem) && !stem.hasSuffix(".excalidraw")
      && !stem.hasSuffix(".canvas") && !stem.hasSuffix(".excalidrawlib")
  }

  // Resolve one component relative to an already-open directory. Never open a
  // device/FIFO for reading, follow a link or switch mounts during a traversal.
  private func child(_ parent: Int32, _ part: String, folder: Bool) throws -> Int32 {
    var before = stat()
    guard Self.allowed(part, folder: folder),
      fstatat(parent, part, &before, AT_SYMLINK_NOFOLLOW) == 0,
      before.st_mode & S_IFMT == (folder ? S_IFDIR : S_IFREG),
      String(before.st_dev) == device, folder || before.st_nlink == 1,
      before.st_flags & UInt32(UF_HIDDEN) == 0
    else { throw NoteError.invalid }
    let fd = openat(
      parent, part, O_RDONLY | O_NONBLOCK | O_CLOEXEC | O_NOFOLLOW | (folder ? O_DIRECTORY : 0))
    guard fd >= 0 else { throw NoteError.unavailable }
    var after = stat()
    guard fstat(fd, &after) == 0, after.st_dev == before.st_dev, after.st_ino == before.st_ino,
      after.st_mode & S_IFMT == before.st_mode & S_IFMT, folder || after.st_nlink == 1,
      after.st_flags & UInt32(UF_HIDDEN) == 0
    else {
      close(fd)
      throw NoteError.unavailable
    }
    return fd
  }

  private func note(_ fd: Int32, budget: inout Int) throws -> NSString {
    var info = stat()
    guard fstat(fd, &info) == 0, info.st_size >= 0, info.st_size <= min(Self.maxBytes, budget)
    else { throw NoteError.tooLarge }
    let data = try readBytes(fd, limit: min(Self.maxBytes, budget))
    budget -= data.count
    guard !data.contains(0), let text = String(data: data, encoding: .utf8) else {
      throw NoteError.invalid
    }
    let header = text.prefix(8192).lowercased()
    guard !header.contains("excalidraw-plugin:"), !header.contains("# excalidraw data"),
      !header.contains("```compressed-json")
    else { throw NoteError.invalid }
    return text as NSString
  }

  func read(path: String, page: Int = 1) throws -> NotePage {
    let parts = path.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
    guard path.utf8.count <= 4096, (1...32).contains(parts.count), let last = parts.last,
      page > 0
    else { throw NoteError.invalid }
    var parent = try openRoot()
    defer { close(parent) }
    for part in parts.dropLast() {
      let next = try child(parent, part, folder: true)
      close(parent)
      parent = next
    }
    let file = try child(parent, last, folder: false)
    defer { close(file) }
    var budget = Self.maxBytes
    let text = try note(file, budget: &budget)
    let pages = sections(text)
    guard page <= pages.count else { throw NoteError.invalid }
    let section = pages[page - 1]
    return NotePage(
      path: path, page: page, pages: pages.count, startLine: section.start, endLine: section.end,
      text: text.substring(with: section.range))
  }

  // Preserve literal matching first. For spaced keywords also accept a compact
  // passage containing them all, even in a different order. No persistent index.
  private static func passage(path: String, text: NSString, words: [String]) -> NSRange? {
    guard (2...8).contains(words.count) else { return nil }
    let required = words.filter { !path.localizedCaseInsensitiveContains($0) }
    guard let anchor = required.max(by: { $0.utf16.count < $1.utf16.count }),
      required.allSatisfy({ text.range(of: $0, options: .caseInsensitive).location != NSNotFound })
    else { return nil }
    var start = 0
    while start < text.length {
      let term = text.range(
        of: anchor, options: .caseInsensitive,
        range: NSRange(location: start, length: text.length - start))
      guard term.location != NSNotFound, term.length > 0 else { return nil }
      let lower = max(0, term.location - 240)
      let upper = min(text.length, NSMaxRange(term) + 240)
      let scope = NSRange(location: lower, length: upper - lower)
      var match = term
      var ok = true
      for word in required where word != anchor {
        let hit = text.range(of: word, options: .caseInsensitive, range: scope)
        if hit.location == NSNotFound {
          ok = false
          break
        }
        match = NSUnionRange(match, hit)
      }
      if ok { return match }
      start = NSMaxRange(term)
    }
    return nil
  }

  private static func match(path: String, text: NSString, query: String, words: [String]) -> (
    NoteMatch, Int
  )? {
    let title = ((path as NSString).lastPathComponent as NSString).deletingPathExtension
    let simple = NoteMatch(path: path, title: title, snippet: "", line: 1, page: 1)
    if query.isEmpty { return (simple, 0) }
    let titleHit = title.localizedCaseInsensitiveContains(query)
    var found = text.range(of: query, options: .caseInsensitive)
    var rank = titleHit ? 0 : 1
    if found.location == NSNotFound {
      if path.localizedCaseInsensitiveContains(query) { return (simple, titleHit ? 0 : 2) }
      if words.count > 1 && words.allSatisfy({ path.localizedCaseInsensitiveContains($0) }) {
        return (simple, 2)
      }
      guard let region = passage(path: path, text: text, words: words) else { return nil }
      found = region
      rank = 3
    }
    let pages = sections(text, through: found.location)
    let section = pages.last!
    let before = text.substring(
      with: NSRange(
        location: section.range.location, length: found.location - section.range.location))
    let line = section.start + before.utf8.lazy.filter { $0 == 10 }.count
    let start = max(0, found.location - 34)
    let end = min(text.length, NSMaxRange(found) + 68)
    let preview = text.substring(
      with: text.rangeOfComposedCharacterSequences(
        for: NSRange(location: start, length: end - start))
    )
    .replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespacesAndNewlines)
    return (
      NoteMatch(path: path, title: title, snippet: preview, line: line, page: pages.count),
      rank
    )
  }

  func search(query: String, offset: Int = 0, limit: Int = 12) throws -> NoteResults {
    guard query.utf16.count <= 128, !query.contains("\0"), (0...25000).contains(offset),
      (1...25).contains(limit)
    else { throw NoteError.invalid }
    let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
    let words = query.split(whereSeparator: { $0.isWhitespace }).map(String.init)
    let rootDirectory = try openRoot()
    defer { close(rootDirectory) }
    var hits = [(note: NoteMatch, rank: Int, time: time_t)]()
    var remaining = 25000
    var budget = 128 * 1024 * 1024
    var partial = false
    func scan(_ folder: Int32, prefix: String, depth: Int) throws {
      let copy = dup(folder)
      guard copy >= 0 else { throw NoteError.unavailable }
      guard let dir = fdopendir(copy) else {
        close(copy)
        throw NoteError.unavailable
      }
      defer { closedir(dir) }
      while let item = readdir(dir) {
        try Task.checkCancellation()
        if remaining <= 0 || budget <= 0 {
          partial = true
          return
        }
        let raw = withUnsafeBytes(of: &item.pointee.d_name) {
          String(bytes: $0.prefix(Int(item.pointee.d_namlen)), encoding: .utf8)
        }
        guard let raw, !raw.hasPrefix(".") else { continue }
        remaining -= 1
        var info = stat()
        guard fstatat(folder, raw, &info, AT_SYMLINK_NOFOLLOW) == 0 else {
          partial = true
          continue
        }
        let isDirectory = info.st_mode & S_IFMT == S_IFDIR
        guard Self.allowed(raw, folder: isDirectory) else { continue }
        let path = prefix + raw.precomposedStringWithCanonicalMapping
        guard path.utf8.count <= 4096, depth < 32 || !isDirectory else {
          partial = true
          continue
        }
        do {
          let fd = try child(folder, raw, folder: isDirectory)
          defer { close(fd) }
          if isDirectory {
            try scan(fd, prefix: path + "/", depth: depth + 1)
          } else {
            let text = try note(fd, budget: &budget)
            if let (hit, rank) = Self.match(path: path, text: text, query: query, words: words) {
              hits.append((hit, rank, info.st_mtimespec.tv_sec))
            }
          }
        } catch NoteError.invalid { continue } catch is CancellationError {
          throw CancellationError()
        } catch { partial = true }
      }
    }
    try scan(rootDirectory, prefix: "", depth: 1)
    hits.sort {
      if $0.rank != $1.rank { return $0.rank < $1.rank }
      if $0.time != $1.time { return $0.time > $1.time }
      return $0.note.path < $1.note.path
    }
    return NoteResults(
      results: hits.dropFirst(offset).prefix(limit).map(\.note), total: hits.count, partial: partial
    )
  }
}
