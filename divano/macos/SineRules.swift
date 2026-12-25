import Foundation

struct SineRules: Decodable, Sendable {
  struct APIRule: Decodable, Sendable {
    let state: String
    let ranges: [[Int]]
    let message: String

    func allows(_ status: Int) -> Bool {
      ranges.contains { $0.count == 2 && $0[0] <= $0[1] && status >= $0[0] && status <= $0[1] }
    }

    func formatMessage(status: Int?) -> String {
      let http = status.map { "（HTTP \($0)）" } ?? ""
      return message.replacingOccurrences(of: "{http}", with: http)
    }
  }

  let uiPrompt: String
  let privateLabels: [String: [String]]
  let privateLabelWords: [String]
  let safeTokenSuffixes: [String]
  let slashExamples: [String: Bool]
  let skills: Set<String>
  let pathRoots: Set<String>
  let api: [String: APIRule]
  let archiveErrors: [String: String]
  let archiveReasons: [String: String]

  static let genericAPIMessage = "请求未完成，请核对服务商记录与计费，未自动重发。"
  static let genericArchiveError = "写入或核对失败，原对话已保留。"

  private static let fallback = SineRules(
    uiPrompt: "", privateLabels: [:], privateLabelWords: [], safeTokenSuffixes: [],
    slashExamples: [:], skills: [],
    pathRoots: [],
    api: [:],
    archiveErrors: [:],
    archiveReasons: [:]
  )

  private static let loaded: (rules: SineRules, ok: Bool) = {
    let url: URL
    #if SINE_CHECKS
      url = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()
        .appendingPathComponent("native/rules.json")
    #else
      url = DeskPaths.resources.appendingPathComponent("divano/macos/native/rules.json")
    #endif
    guard let data = try? Data(contentsOf: url),
      let decoded = try? JSONDecoder().decode(SineRules.self, from: data)
    else {
      return (fallback, false)
    }
    return (decoded, true)
  }()

  private static func isSafeTokenOccurrence(in words: String, range: Range<String.Index>) -> Bool {
    guard words[range] == "token" else { return false }
    var before = range.lowerBound
    while before > words.startIndex {
      let prev = words.index(before: before)
      let ch = words[prev]
      if ch == " " || ch == "\t" {
        before = prev
        continue
      }
      if (ch.isASCII && (ch.isLetter || ch.isNumber)) || "_-/.".contains(ch) { return false }
      break
    }
    var after = range.upperBound
    while after < words.endIndex && (words[after] == " " || words[after] == "\t") {
      after = words.index(after: after)
    }
    let tail = words[after...]
    return shared.safeTokenSuffixes.contains { suffix in
      guard tail.hasPrefix(suffix) else { return false }
      guard suffix.allSatisfy(\.isASCII) else { return true }
      let end = tail.index(tail.startIndex, offsetBy: suffix.count)
      return end == tail.endIndex || !tail[end].isLetter
    }
  }

  private static func hasOnlySafePinOccurrences(in value: String, expectedCount: Int) -> Bool {
    // Allow only exact ASCII lowercase "/pin" skill and "pin 依赖/版本" wording;
    // uppercase PIN, fullwidth and separated spellings never qualify.
    let skill =
      #"(?<![A-Za-z0-9_/.-])/pin(?![A-Za-z0-9_/.:=：\p{M}-]|[ \t]*(?:\d|[:=：]|(?i:code|number)(?![A-Za-z])|值|号))"#
    let dep = #"(?<![A-Za-z0-9_/.-])pin(?![\p{M}])[ \t]*(?:依赖|版本)"#
    let pattern = skill + "|" + dep
    var count = 0
    var start = value.startIndex
    while let range = value.range(
      of: pattern, options: .regularExpression, range: start..<value.endIndex)
    {
      count += 1
      start = range.upperBound
    }
    return count == expectedCount
  }

  static func isPrivateLabel(_ value: String) -> Bool {
    let words = value.precomposedStringWithCompatibilityMapping.lowercased()
    let folded = words.components(separatedBy: CharacterSet.alphanumerics.inverted).joined()
    let terms = shared.privateLabels.values.joined()
    if terms.contains(where: { folded.contains($0) }) { return true }
    for word in shared.privateLabelWords where !word.isEmpty {
      let body = word.map { NSRegularExpression.escapedPattern(for: String($0)) }
        .joined(separator: #"[\W_]*"#)
      let pattern = "(?<![a-z])" + body + "(?![a-z])"
      var searchStart = words.startIndex
      if word == "pin" {
        var count = 0
        while let range = words.range(
          of: pattern, options: .regularExpression, range: searchStart..<words.endIndex)
        {
          count += 1
          searchStart = range.upperBound
        }
        if count > 0 && !hasOnlySafePinOccurrences(in: value, expectedCount: count) { return true }
        continue
      }
      while let range = words.range(
        of: pattern, options: .regularExpression, range: searchStart..<words.endIndex)
      {
        if word != "token" || !isSafeTokenOccurrence(in: words, range: range) { return true }
        searchStart = range.upperBound
      }
    }
    return false
  }

  static var shared: SineRules { loaded.rules }
  static var isLoaded: Bool { loaded.ok }
}
