import Foundation

// Native, temporary, single-use only. Never stored in Keychain, a pasteboard, an
// agent message or the model transport. Field contents are not Codable.
enum PrivateKind: String, CaseIterable {
  case phone = "手机号"
  case code = "验证码"
  case mail = "电子邮箱"
  case name = "姓名"
  case address = "收件地址"

  var hint: String {
    switch self {
    case .phone: return "输入手机号，可含国际区号"
    case .code: return "输入一次性验证码"
    case .mail: return "输入邮箱地址"
    case .name: return "输入姓名"
    case .address: return "输入单行地址"
    }
  }
  func validate(_ text: String) throws {
    guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
      text.utf8.count <= 600,
      text.unicodeScalars.allSatisfy({
        !CharacterSet.controlCharacters.contains($0) && !CharacterSet.newlines.contains($0)
          && $0.properties.generalCategory != .format
      })
    else { throw DeskIssue("请填写有效的单行内容。") }
    switch self {
    case .phone:
      let digits = text.filter(\.isNumber).count
      guard (7...15).contains(digits),
        text.range(of: #"^\+?[0-9() -]{7,28}$"#, options: .regularExpression) != nil
      else { throw DeskIssue("请检查手机号和国际区号。") }
    case .code:
      guard text.range(of: #"^[a-zA-Z0-9-]{4,16}$"#, options: .regularExpression) != nil else {
        throw DeskIssue("请输入 4 至 16 位验证码。")
      }
    case .mail:
      guard text.range(of: #"^[^\s@]+@[^\s@]+\.[^\s@]+$"#, options: .regularExpression) != nil
      else { throw DeskIssue("请检查邮箱格式。") }
    case .name, .address: break
    }
  }
}

final class SingleFill {
  private var raw: String?
  let created: Date
  private let clockStart: TimeInterval
  static let seconds: TimeInterval = 300
  init(
    _ text: String, kind: PrivateKind, at: Date = Date(),
    uptime: TimeInterval = ProcessInfo.processInfo.systemUptime
  ) throws {
    try kind.validate(text)
    raw = text
    created = at
    clockStart = uptime
  }
  func discard() { raw = nil }
  func take(at: Date = Date(), uptime: TimeInterval = ProcessInfo.processInfo.systemUptime) throws
    -> String
  {
    defer { discard() }
    let elapsed = at.timeIntervalSince(created)
    guard let raw, elapsed >= 0, elapsed < Self.seconds, uptime >= clockStart,
      uptime - clockStart < Self.seconds
    else { throw DeskIssue("资料已清除或过期，请重新填写。") }
    return raw
  }
}
