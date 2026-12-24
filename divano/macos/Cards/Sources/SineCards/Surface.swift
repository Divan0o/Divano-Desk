import A2UICore
import Foundation

/// A reply owns one immutable A2UI 1.0 snapshot. No remote catalogs, RPC, bindings or events.
public struct ReplyCard: Sendable, Equatable {
  public enum Kind: String, Sendable { case Choice, Form, Tasks }
  public struct Field: Sendable, Equatable, Decodable {
    public enum Kind: String, Sendable, Decodable { case text, number, select }
    public let label: String
    public let type: Kind
    public let options: [String]?
    public let required: Bool?
  }
  public let intro: String
  public let title: String
  public let kind: Kind
  public let items: [String]
  public let fields: [Field]

  private static func clean(_ s: String, limit: Int) -> Bool {
    !s.isEmpty && s.count <= limit && s.utf8.count <= limit * 5
      && s == s.trimmingCharacters(in: .whitespacesAndNewlines)
      && s.rangeOfCharacter(from: .controlCharacters.union(.newlines)) == nil
      && s.range(of: #"[\u202a-\u202e\u2066-\u2069]"#, options: .regularExpression) == nil
  }

  private static func choices(_ items: [String], range: ClosedRange<Int>) -> Bool {
    range.contains(items.count) && Set(items).count == items.count
      && items.allSatisfy { clean($0, limit: 120) }
  }

  private static func valid(_ field: Field) -> Bool {
    guard clean(field.label, limit: 48),
      field.label.range(
        of: #"密码|口令|密钥|验证码|手机号|银行卡|私钥|身份证|password|passcode|token|secret|api[ _-]?key|otp"#,
        options: [.regularExpression, .caseInsensitive]) == nil
    else { return false }
    if field.type == .select { return choices(field.options ?? [], range: 2...8) }
    return field.options == nil
  }

  public init?(_ source: String) {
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
      guard let rows = root["fields"] as? [Object], (1...8).contains(rows.count),
        rows.allSatisfy({ Set($0.keys).isSubset(of: ["label", "type", "options", "required"]) }),
        let form = try? JSONDecoder().decode(
          [Field].self, from: JSONSerialization.data(withJSONObject: rows)),
        Set(form.map(\.label)).count == rows.count, form.allSatisfy(Self.valid)
      else { return nil }
      fields = form
      items = []
    }
    guard case .createSurface(let message) = try? MessageParser().decode(jsonData: data),
      message.surfaceID == "reply", message.catalogID == "sine.cards.v1",
      message.components?.count == 1, !message.shouldSendDataModel
    else { return nil }
    self.intro = parts[0].trimmingCharacters(in: .whitespacesAndNewlines)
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
        let value = (values[index] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if value.isEmpty && field.required == false { continue }
        guard Self.clean(value, limit: 240) else { return nil }
        if field.type == .number, Double(value)?.isFinite != true { return nil }
        if field.type == .select, field.options?.contains(value) != true { return nil }
        result.append("• " + field.label + "  " + value)
      }
      return result.isEmpty ? nil : "我填写的参数如下\n" + result.joined(separator: "\n")
    }
  }
}
