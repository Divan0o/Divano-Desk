import Foundation
import Security

typealias DeskObject = [String: Any]

struct DeskIssue: LocalizedError {
  let message: String
  init(_ message: String) { self.message = message }
  var errorDescription: String? { message }
  static let invalid = DeskIssue("请求无效。请核对模型和连接设置。")
  static let expired = DeskIssue("本次确认已失效，请重新预览。")
}

func deskDecode<T: Decodable>(_ type: T.Type, _ value: Any) throws -> T {
  guard JSONSerialization.isValidJSONObject(value),
    let body = try? JSONSerialization.data(withJSONObject: value),
    let result = try? JSONDecoder().decode(type, from: body)
  else { throw DeskIssue.invalid }
  return result
}

func deskPublic<T: Encodable>(_ value: T) throws -> Any {
  try JSONSerialization.jsonObject(with: JSONEncoder().encode(value))
}

enum APIWire: String, Codable {
  case chat, responses, messages
  var path: String {
    switch self {
    case .chat: return "/chat/completions"
    case .responses: return "/responses"
    case .messages: return "/messages"
    }
  }
}

struct APIProfile: Codable, Equatable {
  let id: String
  let name: String
  let base: String
  let model: String
  let `protocol`: APIWire
  let thinking: String
  let tools: Bool
  let vision: Bool

  var endpoint: URL? { URL(string: base + self.protocol.path) }
  var local: Bool {
    ["127.0.0.1", "localhost", "[::1]"].contains(endpoint?.host?.lowercased() ?? "")
  }
  var levels: [String] {
    switch (self.protocol, thinking) {
    case (.chat, "deepseek"): return ["none", "low", "high", "max"]
    case (.chat, "qwen"): return ["disabled", "enabled"]
    case (.messages, "anthropic"): return ["low", "medium", "high", "max"]
    case (.chat, "openai"), (.responses, "openai"): return ["low", "medium", "high", "xhigh"]
    default: return []
    }
  }

  static func new(_ value: DeskObject) throws -> Self {
    var fields = value
    fields["id"] = UUID().uuidString.lowercased()
    if let base = fields["base"] as? String {
      fields["base"] = base.replacingOccurrences(of: "/+$", with: "", options: .regularExpression)
    }
    return try deskDecode(APIProfile.self, fields).checked()
  }

  func checked() throws -> Self {
    guard UUID(uuidString: id) != nil, !name.isEmpty, name.count <= 40,
      name.unicodeScalars.allSatisfy({
        !CharacterSet.controlCharacters.union(.newlines).contains($0)
          && $0.properties.generalCategory != .format
      }),
      !model.isEmpty, model.utf8.count <= 240,
      model.range(of: #"^[A-Za-z0-9][A-Za-z0-9._:/+@-]*$"#, options: .regularExpression) != nil,
      !model.lowercased().hasPrefix("sk-"), !model.contains("://"),
      !vision || tools, thinking == "default" || !levels.isEmpty
    else { throw DeskIssue.invalid }
    guard base.utf8.count <= 500,
      let c = URLComponents(string: base), let host = c.host, !host.isEmpty,
      c.user == nil, c.password == nil, c.fragment == nil, c.query == nil,
      c.scheme == "https" || (c.scheme == "http" && local),
      c.port.map({ (1...65535).contains($0) }) ?? true,
      c.url?.absoluteString == base,
      !base.contains("%"), !base.contains("\\"), !base.contains("@"),
      host.range(of: #"^[a-zA-Z0-9.-]+$"#, options: .regularExpression) != nil || host == "[::1]",
      c.path.range(of: #"^[a-zA-Z0-9._~/-]*$"#, options: .regularExpression) != nil,
      !c.path.split(separator: "/").contains(where: { $0 == "." || $0 == ".." }),
      !["/responses", "/chat/completions", "/messages"].contains(where: {
        base.lowercased().hasSuffix($0)
      }), endpoint != nil
    else { throw DeskIssue("请填写 HTTPS 接口根地址，不含密钥、查询参数或消息路径。仅本机可用 HTTP。") }
    return self
  }
}

struct APITurn: Decodable {
  struct Previous: Decodable {
    let user: String
    let assistant: String
  }
  let id: String
  let threadId: String
  let profile: String
  let effort: String?
  let body: String
  let history: [Previous]
  let chair: Bool

  func validate(_ target: APIProfile) throws {
    guard target.id == profile, UUID(uuidString: id) != nil, UUID(uuidString: threadId) != nil,
      !body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, body.utf16.count <= 24000,
      history.count <= 12,
      history.reduce(0, { $0 + $1.user.utf16.count + $1.assistant.utf16.count }) <= 56000,
      !chair || history.isEmpty, effort.map({ target.levels.contains($0) }) ?? true
    else { throw DeskIssue.invalid }
  }
}

struct ConfirmedAPI {
  let profile: APIProfile
  let turn: APITurn
}

@MainActor final class APITickets {
  private struct Batch {
    var items: [ConfirmedAPI]
    var expires: TimeInterval
    var approved: Bool
  }
  private var pending: [String: Batch] = [:]
  var now: () -> TimeInterval = { Date.timeIntervalSinceReferenceDate }
  func revoke() { pending.removeAll() }
  func stage(_ turns: [APITurn], profiles: [APIProfile]) throws -> String {
    pending = pending.filter { $0.value.approved && $0.value.expires > now() }
    guard !turns.isEmpty, turns.count <= 24, Set(turns.map(\.id)).count == turns.count,
      Set(turns.map(\.threadId)).count == turns.count
    else { throw DeskIssue.invalid }
    let list = try turns.map { turn -> ConfirmedAPI in
      guard let profile = profiles.first(where: { $0.id == turn.profile }) else {
        throw DeskIssue("API 连接已移除。")
      }
      try turn.validate(profile)
      return ConfirmedAPI(profile: profile, turn: turn)
    }
    let ticket = UUID().uuidString.lowercased()
    pending[ticket] = Batch(items: list, expires: now() + 180, approved: false)
    return ticket
  }
  func summary(_ id: String) throws -> String {
    guard let batch = pending[id], !batch.approved, batch.expires > now() else {
      throw DeskIssue.expired
    }
    return batch.items.map { item in
      let p = item.profile
      return "\(p.name) · \(p.model)\n\(p.base)\n本条及此前 \(item.turn.history.count) 轮对话"
        + (p.tools && !item.turn.chair ? " · 电脑操作另行询问" : "") + "\n"
        + String(item.turn.body.prefix(160)) + (item.turn.body.count > 160 ? "…" : "")
    }.joined(separator: "\n\n")
  }
  func decide(_ id: String, allow: Bool) -> Bool {
    guard var batch = pending.removeValue(forKey: id), allow, !batch.approved, batch.expires > now()
    else { return false }
    batch.approved = true
    batch.expires = now() + 35
    pending[id] = batch
    return true
  }
  func consume(_ ticket: String, id: String, profiles: [APIProfile]) throws -> ConfirmedAPI {
    guard var batch = pending[ticket], batch.approved, batch.expires > now(),
      let i = batch.items.firstIndex(where: { $0.turn.id == id })
    else { throw DeskIssue.expired }
    let item = batch.items.remove(at: i)
    pending[ticket] = batch.items.isEmpty ? nil : batch
    guard profiles.contains(item.profile) else { throw DeskIssue.expired }
    return item
  }
}

// The keychain item is bound to the whole destination, not just its editable label.
struct APIKeychain {
  private struct Secret: Codable {
    let target: APIProfile
    let value: String
  }
  private static func query(_ id: String) -> DeskObject {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "com.divano.desk.mac.api",
      kSecAttrAccount as String: id, kSecAttrSynchronizable as String: false,
    ]
  }
  static func store(_ value: String, profile: APIProfile, replace: Bool) throws {
    guard profile.local || !value.isEmpty, value.utf8.count <= 8192,
      value.utf8.allSatisfy({ $0 >= 33 && $0 <= 126 })
    else { throw DeskIssue("请输入不含空格和换行的 API 密钥。") }
    let data = try JSONEncoder().encode(Secret(target: profile, value: value))
    var item = query(profile.id)
    let attributes =
      [
        kSecValueData as String: data as Any,
        kSecAttrLabel as String: "Sine · " + profile.name,
      ] as DeskObject
    let status: OSStatus
    if replace {
      status = SecItemUpdate(item as CFDictionary, attributes as CFDictionary)
      if status == errSecItemNotFound { return try store(value, profile: profile, replace: false) }
    } else {
      item.merge(attributes) { _, n in n }
      item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
      status = SecItemAdd(item as CFDictionary, nil)
    }
    guard status == errSecSuccess else { throw DeskIssue("无法保存到本机钥匙串。请确认钥匙串已解锁。") }
  }
  static func read(_ profile: APIProfile) throws -> String {
    var item = query(profile.id)
    item[kSecReturnData as String] = true
    item[kSecMatchLimit as String] = kSecMatchLimitOne
    var output: CFTypeRef?
    guard SecItemCopyMatching(item as CFDictionary, &output) == errSecSuccess,
      let data = output as? Data, let secret = try? JSONDecoder().decode(Secret.self, from: data),
      secret.target == profile
    else { throw DeskIssue("无法读取此连接的密钥。请重新设置密钥。") }
    return secret.value
  }
  static func remove(_ id: String) throws {
    let status = SecItemDelete(query(id) as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      throw DeskIssue("无法从钥匙串移除这项连接。")
    }
  }
}

enum APIConnections {
  static let file = DeskPaths.base.appendingPathComponent("api-connections.json")
  static func load() throws -> [APIProfile] {
    if !FileManager.default.fileExists(atPath: file.path) { return [] }
    guard let data = try? Data(contentsOf: file), data.count <= 1_000_000,
      let entries = try? JSONDecoder().decode([APIProfile].self, from: data),
      Set(entries.map(\.id)).count == entries.count
    else { throw DeskIssue("连接清单不可读，未覆盖原设置。") }
    return try entries.map { try $0.checked() }
  }
  static func save(_ entries: [APIProfile]) throws {
    let data = try JSONEncoder().encode(entries)
    guard data.count <= 1_000_000 else { throw DeskIssue("连接清单过大。") }
    try data.write(to: file, options: .atomic)
    try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
  }
}
