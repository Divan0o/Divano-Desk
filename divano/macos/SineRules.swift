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

  struct CardGuards: Decodable, Sendable {
    let previousAnswer: String
    let negatedLead: String
    let negatedCard: String
    let metaGuard: String
  }

  let uiPrompt: String
  let cardGuards: CardGuards
  let privateLabels: [String: [String]]
  let privateLabelWords: [String]
  let safeMobileSuffixes: [String]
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
    uiPrompt: "",
    cardGuards: CardGuards(previousAnswer: "", negatedLead: "", negatedCard: "", metaGuard: ""),
    privateLabels: [:], privateLabelWords: [], safeMobileSuffixes: [], safeTokenSuffixes: [],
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

  private static let compiledCardGuards: (
    previousAnswer: NSRegularExpression,
    negatedLead: NSRegularExpression,
    negatedCard: NSRegularExpression,
    metaGuard: NSRegularExpression
  )? = {
    guard isLoaded else { return nil }
    let g = shared.cardGuards
    guard
      let previous = try? NSRegularExpression(pattern: g.previousAnswer),
      let lead = try? NSRegularExpression(pattern: g.negatedLead, options: [.caseInsensitive]),
      let card = try? NSRegularExpression(pattern: g.negatedCard, options: [.caseInsensitive]),
      let meta = try? NSRegularExpression(pattern: g.metaGuard, options: [.caseInsensitive])
    else { return nil }
    return (previous, lead, card, meta)
  }()

  private static func matches(_ regex: NSRegularExpression, in text: String) -> Bool {
    regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
  }

  private static let headDelimiters = Set("，,。！？!?；;\r\n".unicodeScalars)

  static func isBlockedCardText(_ text: String) -> Bool {
    guard let guards = compiledCardGuards else { return true }
    let body = String(text.drop(while: { $0.isWhitespace || $0.isNewline }))
    guard !body.isEmpty, !body.hasPrefix("/"), !body.hasPrefix(">"), !body.hasPrefix("```")
    else { return true }
    if matches(guards.previousAnswer, in: body) { return true }
    let head = String(body.unicodeScalars.prefix(while: { !headDelimiters.contains($0) }))
    guard !head.isEmpty else { return true }
    return matches(guards.negatedLead, in: head)
      || matches(guards.negatedCard, in: body)
      || matches(guards.metaGuard, in: head)
  }

  static func requestsCardPrompt(_ text: String) -> Bool {
    guard isLoaded, !shared.uiPrompt.isEmpty else { return false }
    let body = String(text.drop(while: { $0.isWhitespace || $0.isNewline }))
    guard body.hasPrefix(shared.uiPrompt) else { return false }
    return !isBlockedCardText(body)
  }

  private static func isCombiningMark(_ scalar: Unicode.Scalar) -> Bool {
    switch scalar.properties.generalCategory {
    case .nonspacingMark, .spacingMark, .enclosingMark:
      return true
    default:
      return false
    }
  }

  private static func isFormatOrInvisible(_ scalar: Unicode.Scalar) -> Bool {
    scalar.properties.generalCategory == .format || scalar == "\u{034F}" || scalar == "\u{180E}"
  }

  private static func isHorizontalWhitespace(_ scalar: Unicode.Scalar) -> Bool {
    scalar.properties.isWhitespace && scalar != "\n" && scalar != "\r"
      && scalar != "\u{2028}" && scalar != "\u{2029}"
  }

  private static func foldingKey(_ value: String) -> String {
    let scalars = value.decomposedStringWithCompatibilityMapping.unicodeScalars.filter {
      !isCombiningMark($0)
    }
    return String(String.UnicodeScalarView(scalars)).lowercased()
  }

  private static func detectionKey(_ value: String) -> String {
    // Replace format/invisible scalars before stripping combining marks so U+034F separates words.
    let scalars = value.decomposedStringWithCompatibilityMapping.unicodeScalars.compactMap {
      scalar -> Unicode.Scalar? in
      if isFormatOrInvisible(scalar) { return Unicode.Scalar(0x20) }
      if isCombiningMark(scalar) { return nil }
      return scalar
    }
    return String(String.UnicodeScalarView(scalars)).lowercased()
  }

  private static func countMatches(of pattern: String, in text: String) -> Int {
    guard let regex = try? NSRegularExpression(pattern: pattern) else { return 0 }
    return regex.numberOfMatches(in: text, range: NSRange(text.startIndex..., in: text))
  }

  private static func isSafeMobileOccurrence(in words: String, range: Range<String.Index>) -> Bool {
    guard words[range] == "手机" else { return false }
    let tail = words[range.upperBound...]
    return shared.safeMobileSuffixes.contains { suffix in
      guard tail.hasPrefix(suffix) else { return false }
      let after = tail[tail.index(tail.startIndex, offsetBy: suffix.count)...]
      if let first = after.unicodeScalars.first,
        isFormatOrInvisible(first) || isCombiningMark(first)
      {
        return false
      }
      let trimmedScalars = after.unicodeScalars.drop(while: {
        $0.properties.isWhitespace || isFormatOrInvisible($0) || isCombiningMark($0)
      })
      let trimmed = String(String.UnicodeScalarView(trimmedScalars))
      return !["号", "码", "尾号"].contains { trimmed.hasPrefix($0) }
    }
  }

  private static func isSafeTokenOccurrence(in words: String, range: Range<String.Index>) -> Bool {
    guard words[range] == "token" else { return false }
    guard var before = range.lowerBound.samePosition(in: words.unicodeScalars) else {
      return false
    }
    while before > words.unicodeScalars.startIndex {
      let prev = words.unicodeScalars.index(before: before)
      let scalar = words.unicodeScalars[prev]
      if isHorizontalWhitespace(scalar) {
        before = prev
        continue
      }
      if isCombiningMark(scalar) || isFormatOrInvisible(scalar) { return false }
      let folded = foldingKey(String(scalar))
      if folded.unicodeScalars.allSatisfy(\.isASCII),
        folded.unicodeScalars.contains(where: {
          CharacterSet.alphanumerics.contains($0) || $0 == "_" || $0 == "-" || $0 == "/"
            || $0 == "."
        })
      {
        return false
      }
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
      #"(?<![A-Za-z0-9_/.\p{M}\p{Cf}\u034F\u180E-])/pin(?![A-Za-z0-9_/.:=：\p{M}\p{Cf}\u034F\u180E-]|[\s\p{Z}\p{Cf}\u034F\u180E\p{M}]*(?:\d|[:=：]|(?i:code|number)(?![A-Za-z])|值|号|码))"#
    let dep =
      #"(?<![A-Za-z0-9_/.\p{M}\p{Cf}\u034F\u180E-])pin(?![\p{M}\p{Cf}\u034F\u180E])[ \t]*(?:依赖|版本)"#
    return countMatches(of: skill + "|" + dep, in: value) == expectedCount
  }

  static func isPrivateLabel(_ value: String) -> Bool {
    let words = value.precomposedStringWithCompatibilityMapping.lowercased()
    let key = detectionKey(value)
    let folded = key.components(separatedBy: CharacterSet.alphanumerics.inverted).joined()
    let terms = shared.privateLabels.values.joined()
    if terms.contains(where: { folded.contains($0) }) { return true }
    for word in shared.privateLabelWords where !word.isEmpty {
      let sep = #"[\W_\p{M}\p{Cf}\u034F\u180E\u200C\u200D]*"#
      let body = word.map { NSRegularExpression.escapedPattern(for: String($0)) }
        .joined(separator: sep)
      let plural =
        ["token", "phone", "pin", "otp", "cvc", "cvv"].contains(word)
        ? "(?:" + sep + "s)?"
        : ""
      let pattern = word.allSatisfy(\.isASCII) ? "(?<![a-z])" + body + plural + "(?![a-z])" : body
      let count = countMatches(of: pattern, in: key)
      if count == 0 { continue }
      if word == "pin" {
        if !hasOnlySafePinOccurrences(in: value, expectedCount: count) { return true }
        continue
      }
      if word == "token" || word == "手机" {
        let safePattern =
          word == "token"
          ? #"(?<![a-z\p{M}\p{Cf}\u034F\u180E])token(?![a-z\p{M}\p{Cf}\u034F\u180E])"#
          : #"手机(?![\p{M}\p{Cf}\u034F\u180E])"#
        var safeCount = 0
        var searchStart = words.startIndex
        while let range = words.range(
          of: safePattern, options: .regularExpression, range: searchStart..<words.endIndex)
        {
          let safe =
            word == "token"
            ? isSafeTokenOccurrence(in: words, range: range)
            : isSafeMobileOccurrence(in: words, range: range)
          if safe { safeCount += 1 }
          searchStart = range.upperBound
        }
        if safeCount != count { return true }
        continue
      }
      return true
    }
    return false
  }

  static var shared: SineRules { loaded.rules }
  static var isLoaded: Bool { loaded.ok }
}
