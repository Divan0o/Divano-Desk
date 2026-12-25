import Foundation
import SineCards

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
  let privateLabelCompounds: [String]
  let safeMobileSuffixes: [String]
  let safeTokenSuffixes: [String]
  let privateLabelExamples: [String: Bool]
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
    privateLabels: [:], privateLabelWords: [], privateLabelCompounds: [],
    safeMobileSuffixes: [], safeTokenSuffixes: [],
    privateLabelExamples: [:], slashExamples: [:], skills: [],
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
    SineUnicodeText.isCombiningMark(scalar)
  }

  static func isInvisibleFiller(_ scalar: Unicode.Scalar) -> Bool {
    SineUnicodeText.isInvisibleFiller(scalar)
  }

  private static func isFormatOrInvisible(_ scalar: Unicode.Scalar) -> Bool {
    SineUnicodeText.isFormatOrInvisible(scalar)
  }

  /// Validate single-line user-visible labels (room title, contact section) without mutating input.
  static func validateLabel(
    _ value: String, maxUTF16: Int, allowEmpty: Bool = false, name: String
  ) -> String? {
    if value.isEmpty {
      return allowEmpty ? nil : "请输入 1 至 \(maxUTF16) 字的\(name)。"
    }
    switch SineUnicodeText.validateScalars(value, stopOnInvalidJoiner: true) {
    case .bidi:
      return "\(name)不能包含双向控制字符。"
    case .lineSeparator:
      return "\(name)不能包含行或段落分隔符。"
    case .control:
      return "\(name)不能包含换行或控制字符。"
    case .invalidJoiner:
      return "\(name)不能包含无效的隐藏连接或变体字符。"
    case .invisible:
      return "\(name)不能包含不可见或隐藏填充字符。"
    case .noVisible:
      return "\(name)不能全是空白或不可见字符。"
    case nil:
      break
    }
    if value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      return "\(name)不能全是空白或不可见字符。"
    }
    if value.utf16.count > maxUTF16 {
      return "\(name)过长（最多 \(maxUTF16) 个字符单元，当前 \(value.utf16.count)）。"
    }
    return nil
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

  private static func detectionKeyCased(_ value: String) -> String {
    // Replace format/invisible scalars before stripping combining marks so U+034F separates words.
    let scalars = value.decomposedStringWithCompatibilityMapping.unicodeScalars.compactMap {
      scalar -> Unicode.Scalar? in
      if isFormatOrInvisible(scalar) { return Unicode.Scalar(0x20) }
      if isCombiningMark(scalar) { return nil }
      return scalar
    }
    return String(String.UnicodeScalarView(scalars))
  }

  private static let privateLabelSep =
    #"[\W_\p{M}\p{Cf}\p{Default_Ignorable_Code_Point}\u034F\u115F\u1160\u180E\u200C\u200D\u3164\uFFA0]*"#

  private final class RegexCache: @unchecked Sendable {
    private let storage = NSCache<NSString, NSRegularExpression>()
    func get(_ pattern: String, options: NSRegularExpression.Options = []) -> NSRegularExpression? {
      let key = "\(options.rawValue):\(pattern)" as NSString
      if let cached = storage.object(forKey: key) { return cached }
      guard let built = try? NSRegularExpression(pattern: pattern, options: options) else {
        return nil
      }
      storage.setObject(built, forKey: key)
      return built
    }
  }

  private static let compoundLabelTerms = Set(shared.privateLabelCompounds)
  private static let simpleLabelTerms: [String] =
    shared.privateLabels.values.joined().filter { !compoundLabelTerms.contains($0) }
  private static let compoundLabelList: [String] =
    shared.privateLabels.values.joined().filter { compoundLabelTerms.contains($0) }
  private static let regexCache = RegexCache()
  private static func separatedBody(_ term: String) -> String {
    term.map { NSRegularExpression.escapedPattern(for: String($0)) }.joined(separator: privateLabelSep)
  }
  private static func isAsciiAlnum(_ s: Unicode.Scalar) -> Bool {
    isAsciiLower(s) || (s.value >= 48 && s.value <= 57)
  }
  private static func asciiCompactKey(_ key: String) -> String {
    String(String.UnicodeScalarView(key.unicodeScalars.compactMap { s -> Unicode.Scalar? in
      if isAsciiAlnum(s) { return s }
      return s.value == 0x017F ? Unicode.Scalar(0x73) : (s.value == 0x212A ? Unicode.Scalar(0x6B) : nil)
    }))
  }
  private static func mayContainTerm(_ term: String, in key: String, compact: String) -> Bool {
    if term.unicodeScalars.allSatisfy(isAsciiAlnum) { return compact.contains(term) }
    guard term.unicodeScalars.allSatisfy({ $0.properties.generalCategory == .otherLetter }) else { return true }
    var pos = key.unicodeScalars.startIndex
    for s in term.unicodeScalars {
      guard let hit = key.unicodeScalars[pos...].firstIndex(of: s) else { return false }
      pos = key.unicodeScalars.index(after: hit)
    }
    return true
  }

  private static let pluralLabelWords: Set<String> = ["token", "phone", "pin", "otp", "cvc", "cvv"]
  private static func isAsciiLower(_ s: Unicode.Scalar) -> Bool { s.value >= 97 && s.value <= 122 }
  private static func isAsciiUpper(_ s: Unicode.Scalar) -> Bool { s.value >= 65 && s.value <= 90 }
  private static func asciiLowerValue(_ s: Unicode.Scalar) -> UInt32 {
    isAsciiUpper(s) ? s.value + 32 : s.value
  }
  private static func isIPhoneBrand(
    in scalars: String.UnicodeScalarView, at start: String.Index
  ) -> Bool {
    let phone: [UInt32] = [80, 104, 111, 110, 101]
    var idx = start
    for expected in phone {
      guard idx < scalars.endIndex, scalars[idx].value == expected else { return false }
      idx = scalars.index(after: idx)
    }
    guard start > scalars.startIndex else { return false }
    let prev = scalars.index(before: start)
    guard scalars[prev].value == 105 else { return false }
    guard prev > scalars.startIndex else { return true }
    let prev2 = scalars[scalars.index(before: prev)]
    return !isAsciiLower(prev2) && !isAsciiUpper(prev2)
  }
  private static func hasCamelWordMatch(_ word: String, in text: String) -> Bool {
    let target = word.unicodeScalars.map(\.value)
    guard !target.isEmpty else { return false }
    let allowsPlural = pluralLabelWords.contains(word)
    let scalars = text.unicodeScalars
    var start = scalars.startIndex
    while start < scalars.endIndex {
      if start > scalars.startIndex {
        let prev = scalars[scalars.index(before: start)]
        if isAsciiLower(prev), isCompoundBoundary(prev, scalars[start]) {
          var idx = start
          var matched = true
          var firstLetterUpper: Bool?
          for expected in target {
            guard idx < scalars.endIndex else {
              matched = false
              break
            }
            let s = scalars[idx]
            if asciiLowerValue(s) != expected {
              matched = false
              break
            }
            if firstLetterUpper == nil, isAsciiLower(s) || isAsciiUpper(s) {
              firstLetterUpper = isAsciiUpper(s)
            }
            idx = scalars.index(after: idx)
          }
          if matched, firstLetterUpper == true,
            !(word == "phone" && isIPhoneBrand(in: scalars, at: start))
          {
            var end = idx
            if allowsPlural, end < scalars.endIndex, scalars[end].value == 115 {
              end = scalars.index(after: end)
            }
            if end == scalars.endIndex || !isAsciiLower(scalars[end]) {
              return true
            }
          }
        }
      }
      start = scalars.index(after: start)
    }
    return false
  }
  private static func isCompoundBoundary(_ left: Unicode.Scalar, _ right: Unicode.Scalar) -> Bool {
    let leftLetter = isAsciiLower(left) || isAsciiUpper(left)
    let rightLetter = isAsciiLower(right) || isAsciiUpper(right)
    return !leftLetter || !rightLetter || (isAsciiLower(left) && isAsciiUpper(right))
  }

  private static func checkCompoundEnd(in text: String, at end: String.Index) -> Bool {
    guard end < text.unicodeScalars.endIndex else { return true }
    let prev = text.unicodeScalars[text.unicodeScalars.index(before: end)]
    let next = text.unicodeScalars[end]
    return isCompoundBoundary(prev, next)
  }

  private static func hasCompoundMatch(in text: String, regex: NSRegularExpression) -> Bool {
    let total = (text as NSString).length
    var location = 0
    while location < total {
      guard let match = regex.firstMatch(
        in: text, range: NSRange(location: location, length: total - location)),
        let range = Range(match.range, in: text),
        let start = range.lowerBound.samePosition(in: text.unicodeScalars),
        let end = range.upperBound.samePosition(in: text.unicodeScalars)
      else { return false }
      let leftOk: Bool = {
        guard start > text.unicodeScalars.startIndex else { return true }
        let prev = text.unicodeScalars[text.unicodeScalars.index(before: start)]
        return isCompoundBoundary(prev, text.unicodeScalars[start])
      }()
      if leftOk {
        var rightOk = checkCompoundEnd(in: text, at: end)
        if !rightOk, match.numberOfRanges > 1,
          let pluralRange = Range(match.range(at: 1), in: text),
          let pluralStart = pluralRange.lowerBound.samePosition(in: text.unicodeScalars)
        {
          rightOk = checkCompoundEnd(in: text, at: pluralStart)
        }
        if rightOk { return true }
      }
      let nextScalar = text.unicodeScalars.index(after: start)
      location = NSRange(nextScalar..<nextScalar, in: text).location
    }
    return false
  }

  private static func countMatches(of pattern: String, in text: String) -> Int {
    guard let regex = regexCache.get(pattern) else { return 0 }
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
      #"(?<![A-Za-z0-9_/.\p{M}\p{Cf}\p{Default_Ignorable_Code_Point}\u034F\u115F\u1160\u180E\u3164\uFFA0-])/pin(?![A-Za-z0-9_/.:=：\p{M}\p{Cf}\p{Default_Ignorable_Code_Point}\u034F\u115F\u1160\u180E\u3164\uFFA0-]|[\s\p{Z}\p{Cf}\p{Default_Ignorable_Code_Point}\u034F\u115F\u1160\u180E\u3164\uFFA0\p{M}]*(?:\d|[:=：]|(?i:code|number)(?![A-Za-z])|值|号|码))"#
    let dep =
      #"(?<![A-Za-z0-9_/.\p{M}\p{Cf}\p{Default_Ignorable_Code_Point}\u034F\u115F\u1160\u180E\u3164\uFFA0-])pin(?![\p{M}\p{Cf}\p{Default_Ignorable_Code_Point}\u034F\u115F\u1160\u180E\u3164\uFFA0])[ \t]*(?:依赖|版本)"#
    return countMatches(of: skill + "|" + dep, in: value) == expectedCount
  }

  static func isPrivateLabel(_ value: String) -> Bool {
    let words = value.precomposedStringWithCompatibilityMapping.lowercased()
    let casedKey = detectionKeyCased(value)
    let key = casedKey.lowercased()
    let folded = key.components(separatedBy: CharacterSet.alphanumerics.inverted).joined()
    if simpleLabelTerms.contains(where: { folded.contains($0) }) { return true }
    let compact = asciiCompactKey(key)
    if compoundLabelList.contains(where: { term in
      guard mayContainTerm(term, in: key, compact: compact),
        let regex = regexCache.get(
          separatedBody(term) + "(" + privateLabelSep + "s)?", options: [.caseInsensitive])
      else { return false }
      return hasCompoundMatch(in: casedKey, regex: regex)
    }) {
      return true
    }
    for word in shared.privateLabelWords where !word.isEmpty {
      guard mayContainTerm(word, in: key, compact: compact) else { continue }
      if word.allSatisfy(\.isASCII), hasCamelWordMatch(word, in: casedKey) { return true }
      let body = separatedBody(word)
      let plural =
        pluralLabelWords.contains(word)
        ? "(?:" + privateLabelSep + "s)?"
        : ""
      let pattern = word.allSatisfy(\.isASCII) ? "(?<![a-z])" + body + plural + "(?![a-z])" : body
      guard let regex = regexCache.get(pattern) else { continue }
      let count = regex.numberOfMatches(in: key, range: NSRange(key.startIndex..., in: key))
      if count == 0 { continue }
      if word == "pin" {
        if !hasOnlySafePinOccurrences(in: value, expectedCount: count) { return true }
        continue
      }
      if word == "token" || word == "手机" {
        let safePattern =
          word == "token"
          ? #"(?<![a-z\p{M}\p{Cf}\p{Default_Ignorable_Code_Point}\u034F\u115F\u1160\u180E\u3164\uFFA0])token(?![a-z\p{M}\p{Cf}\p{Default_Ignorable_Code_Point}\u034F\u115F\u1160\u180E\u3164\uFFA0])"#
          : #"手机(?![\p{M}\p{Cf}\p{Default_Ignorable_Code_Point}\u034F\u115F\u1160\u180E\u3164\uFFA0])"#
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
