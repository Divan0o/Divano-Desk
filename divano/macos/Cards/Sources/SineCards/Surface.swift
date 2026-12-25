import A2UICore
import CoreFoundation
import Foundation

public enum SineUnicodeText {
  public enum Issue: Sendable, Equatable {
    case bidi
    case lineSeparator
    case control
    case invalidJoiner
    case invisible
    case noVisible
  }

  public static func isCombiningMark(_ scalar: Unicode.Scalar) -> Bool {
    switch scalar.properties.generalCategory {
    case .nonspacingMark, .spacingMark, .enclosingMark:
      return true
    default:
      return false
    }
  }

  public static func isInvisibleFiller(_ scalar: Unicode.Scalar) -> Bool {
    let value = scalar.value
    return value == 0x115F || value == 0x1160 || value == 0x3164 || value == 0xFFA0
  }

  public static func isBidiControl(_ scalar: Unicode.Scalar) -> Bool {
    let value = scalar.value
    return value == 0x061C || value == 0x200E || value == 0x200F
      || (0x202A...0x202E).contains(value)
      || (0x2066...0x2069).contains(value)
  }

  public static func isFormatOrInvisible(_ scalar: Unicode.Scalar) -> Bool {
    let value = scalar.value
    return scalar.properties.generalCategory == .format
      || scalar.properties.isDefaultIgnorableCodePoint
      || isInvisibleFiller(scalar)
      || value == 0x034F || value == 0x180E || value == 0x200B || value == 0xFEFF
      || (0x2060...0x2064).contains(value)
      || (0x206A...0x206F).contains(value)
      || value == 0x00AD
  }

  public static func isForbiddenScalar(_ scalar: Unicode.Scalar) -> Bool {
    let value = scalar.value
    if value == 0x200C || value == 0x200D || scalar.properties.isVariationSelector { return false }
    if isBidiControl(scalar) || isFormatOrInvisible(scalar) { return true }
    if CharacterSet.newlines.contains(scalar) { return true }
    switch scalar.properties.generalCategory {
    case .control, .format, .lineSeparator, .paragraphSeparator:
      return true
    default:
      return false
    }
  }

  public static func isVisibleScalar(_ scalar: Unicode.Scalar) -> Bool {
    if scalar.properties.isWhitespace
      || scalar.properties.isDefaultIgnorableCodePoint
      || scalar.properties.isVariationSelector
      || isInvisibleFiller(scalar)
    {
      return false
    }
    switch scalar.properties.generalCategory {
    case .control, .format, .spaceSeparator, .lineSeparator, .paragraphSeparator,
      .nonspacingMark, .enclosingMark:
      return false
    default:
      return true
    }
  }

  public static func validateScalars(_ value: String, stopOnInvalidJoiner: Bool) -> Issue? {
    let scalars = Array(value.unicodeScalars)
    var hasVisible = false
    var hasBadJoiner = false
    for i in scalars.indices {
      let scalar = scalars[i]
      let v = scalar.value
      if isBidiControl(scalar) { return .bidi }
      if v == 0x2028 || v == 0x2029 { return .lineSeparator }
      if CharacterSet.newlines.contains(scalar)
        || scalar.properties.generalCategory == .control
        || scalar.properties.generalCategory == .lineSeparator
        || scalar.properties.generalCategory == .paragraphSeparator
      {
        return .control
      }
      if v == 0x200C || v == 0x200D {
        guard i > 0, i + 1 < scalars.count else {
          if stopOnInvalidJoiner { return .invalidJoiner }
          hasBadJoiner = true
          continue
        }
        let prev = scalars[i - 1], next = scalars[i + 1]
        if prev.value == 0x200C || prev.value == 0x200D
          || next.value == 0x200C || next.value == 0x200D
          || prev.properties.isWhitespace || next.properties.isWhitespace
        {
          if stopOnInvalidJoiner { return .invalidJoiner }
          hasBadJoiner = true
        }
        continue
      }
      if scalar.properties.isVariationSelector {
        guard i > 0 else {
          if stopOnInvalidJoiner { return .invalidJoiner }
          hasBadJoiner = true
          continue
        }
        let prev = scalars[i - 1]
        let next: Unicode.Scalar? = i + 1 < scalars.count ? scalars[i + 1] : nil
        let isAsciiKeycap =
          (v == 0xFE0E || v == 0xFE0F)
          && (prev.value == 0x23 || prev.value == 0x2A || (0x30...0x39).contains(prev.value))
          && next?.value == 0x20E3
        let validPrev =
          !prev.properties.isWhitespace
          && !prev.properties.isDefaultIgnorableCodePoint
          && !prev.properties.isVariationSelector
          && !isInvisibleFiller(prev)
          && prev.value != 0x200C && prev.value != 0x200D
          && !isCombiningMark(prev)
          && (!prev.isASCII || isAsciiKeycap)
        if !validPrev {
          if stopOnInvalidJoiner { return .invalidJoiner }
          hasBadJoiner = true
        }
        continue
      }
      if isFormatOrInvisible(scalar) { return .invisible }
      if isVisibleScalar(scalar) { hasVisible = true }
    }
    if hasBadJoiner { return .invalidJoiner }
    if !hasVisible { return .noVisible }
    return nil
  }
}

/// A reply owns one immutable A2UI 1.0 snapshot. No remote catalogs, RPC, bindings or events.
public struct ReplyCard: Sendable, Equatable {
  public enum Kind: String, Sendable { case Choice, Form, Tasks }
  public struct Field: Sendable, Equatable {
    public enum Kind: String, Sendable { case text, number, select }
    public let label: String
    public let type: Kind
    public let options: [String]?
    public let required: Bool?

    fileprivate init?(_ row: [String: Any]) {
      guard Set(row.keys).isSubset(of: ["label", "type", "options", "required"]),
        let name = row["label"] as? String, ReplyCard.clean(name, limit: 48),
        let raw = row["type"] as? String, let kind = Kind(rawValue: raw)
      else { return nil }
      label = name
      type = kind
      if let flag = row["required"] {
        guard let bool = flag as? NSNumber, CFGetTypeID(bool) == CFBooleanGetTypeID() else { return nil }
        required = bool.boolValue
      } else { required = nil }
      if kind == .select {
        guard let values = row["options"] as? [String], ReplyCard.choices(values, range: 2...8)
        else { return nil }
        options = values
      } else {
        guard row["options"] == nil else { return nil }
        options = nil
      }
    }

    public func error(for input: String) -> String? {
      if input.unicodeScalars.contains(where: SineUnicodeText.isForbiddenScalar) {
        return "请移除换行、制表符或隐藏控制字符"
      }
      let value = input.trimmingCharacters(in: .whitespacesAndNewlines)
      if value.isEmpty { return required == false ? nil : "请填写这一项" }
      switch ReplyCard.validateText(value, limit: 240) {
      case nil: break
      case .chars: return "请缩短到 240 字以内"
      case .bytes: return "内容超过 1200 字节，请缩短"
      case .control: return "请移除换行、制表符或隐藏控制字符"
      case .invisible, .empty: return "请移除隐藏字符"
      }
      if type == .number {
        guard value.range(of: #"^[+-]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)$"#,
          options: .regularExpression) != nil, Double(value)?.isFinite == true
        else { return "请填写有限的十进制数字" }
      }
      if type == .select && options?.contains(value) != true { return "请从列表中选择" }
      return nil
    }
  }
  public let intro: String
  public let title: String
  public let kind: Kind
  public let items: [String]
  public let fields: [Field]

  private enum TextIssue { case empty, control, invisible, chars, bytes }

  private static func validateText(_ s: String, limit: Int) -> TextIssue? {
    let issue = SineUnicodeText.validateScalars(s, stopOnInvalidJoiner: false)
    switch issue {
    case .bidi, .lineSeparator, .control, .invisible:
      return .control
    case .invalidJoiner, .noVisible, nil:
      break
    }
    if s.isEmpty { return .empty }
    if s.count > limit { return .chars }
    if s.utf8.count > limit * 5 { return .bytes }
    if issue != nil { return .invisible }
    return nil
  }

  private static func cleanIntro(_ s: String) -> Bool {
    if s.isEmpty { return true }
    let lines = s.split(omittingEmptySubsequences: false, whereSeparator: { $0 == "\n" })
    var hasVisibleLine = false
    for raw in lines {
      let line = String(raw)
      if line.isEmpty { continue }
      switch validateText(line, limit: 16384) {
      case nil: hasVisibleLine = true
      case .empty: continue
      default: return false
      }
    }
    return hasVisibleLine
  }

  private static func clean(_ s: String, limit: Int) -> Bool {
    s == s.trimmingCharacters(in: .whitespacesAndNewlines) && validateText(s, limit: limit) == nil
  }

  private static func choices(_ items: [String], range: ClosedRange<Int>) -> Bool {
    range.contains(items.count) && Set(items).count == items.count
      && items.allSatisfy { clean($0, limit: 120) }
  }

  public var labels: [String] {
    [title] + items + fields.flatMap { [$0.label] + ($0.options ?? []) }
  }

  public init?(_ source: String) {
    self.init(source, surfaceID: "reply")
  }

  public static func approvalPreview(_ json: String) -> ReplyCard? {
    guard json.utf8.count <= 8192,
      let parsed = ReplyCard("```a2ui\n" + json + "\n```", surfaceID: "approval"),
      parsed.kind == .Choice, parsed.items == ["批准一次", "拒绝"]
    else { return nil }
    return parsed
  }

  private init?(_ source: String, surfaceID: String) {
    guard source.utf8.count <= 16384, source.contains("```a2ui") else { return nil }
    let text = source.replacingOccurrences(of: "\r\n", with: "\n")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let parts = text.components(separatedBy: "```")
    guard parts.count == 3, parts[2].isEmpty, parts[0].isEmpty || parts[0].hasSuffix("\n"),
      parts[1].hasPrefix("a2ui\n"), parts[1].hasSuffix("\n")
    else { return nil }
    let data = Data(parts[1].dropFirst("a2ui\n".count).utf8)
    // Check the envelope before decoding recursive JSON values. Only one flat root is allowed.
    typealias Object = [String: Any]
    guard data.count <= 8192,
      let raw = try? JSONSerialization.jsonObject(with: data) as? Object,
      raw.count == 2, raw["version"] as? String == "1.0",
      let surface = raw["createSurface"] as? Object, surface.count == 3,
      let components = surface["components"] as? [Object], components.count == 1,
      let root = components.first, root.count == 4, root["id"] as? String == "root",
      let title = root["title"] as? String, Self.clean(title, limit: 80),
      let name = root["component"] as? String, let kind = Kind(rawValue: name)
    else { return nil }
    switch kind {
    case .Choice, .Tasks:
      guard let values = root["items"] as? [String],
        Self.choices(values, range: kind == .Choice ? 2...6 : 1...12)
      else { return nil }
      items = values
      fields = []
    case .Form:
      guard let rows = root["fields"] as? [Object], (1...8).contains(rows.count) else { return nil }
      let form = rows.compactMap(Field.init)
      guard form.count == rows.count, Set(form.map(\.label)).count == rows.count else { return nil }
      fields = form
      items = []
    }
    guard case .createSurface(let message) = try? MessageParser().decode(jsonData: data),
      message.surfaceID == surfaceID, message.catalogID == "sine.cards.v1",
      message.components?.count == 1, !message.shouldSendDataModel
    else { return nil }
    let introText = parts[0].trimmingCharacters(in: .whitespacesAndNewlines)
    guard Self.cleanIntro(introText) else { return nil }
    self.intro = introText
    self.title = title
    self.kind = kind
  }

  public func answer(selected: Set<Int>, values: [Int: String]) -> String? {
    switch kind {
    case .Choice, .Tasks:
      guard !selected.isEmpty, selected.allSatisfy(items.indices.contains),
        kind == .Tasks || selected.count == 1
      else { return nil }
      let chosen = selected.sorted().map { items[$0] }
      if kind == .Choice { return "我选择的方案是「\(chosen[0])」。" }
      return "我选中的任务如下\n" + chosen.map { "• " + $0 }.joined(separator: "\n")
    case .Form:
      var result = [String]()
      for (index, field) in fields.enumerated() {
        let input = values[index] ?? ""
        guard field.error(for: input) == nil else { return nil }
        let value = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if value.isEmpty { continue }
        result.append("• " + field.label + "  " + value)
      }
      return result.isEmpty ? nil : "我填写的参数如下\n" + result.joined(separator: "\n")
    }
  }
}
