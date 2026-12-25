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
  let slashExamples: [String: Bool]
  let skills: Set<String>
  let pathRoots: Set<String>
  let api: [String: APIRule]
  let archiveErrors: [String: String]
  let archiveReasons: [String: String]

  static let genericAPIMessage = "请求未完成，请核对服务商记录与计费，未自动重发。"
  static let genericArchiveError = "写入或核对失败，原对话已保留。"

  private static let fallback = SineRules(
    uiPrompt: "", privateLabels: [:], slashExamples: [:], skills: [],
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

  static func isPrivateLabel(_ value: String) -> Bool {
    let words = value.precomposedStringWithCompatibilityMapping.lowercased()
    let folded = words.components(separatedBy: CharacterSet.alphanumerics.inverted).joined()
    let terms = shared.privateLabels.values.joined()
    return terms.contains { folded.contains($0) }
      || words.range(of: #"(?<![a-z])(?:p[\W_]*i[\W_]*n|o[\W_]*t[\W_]*p)(?![a-z])"#,
        options: .regularExpression) != nil
  }

  static var shared: SineRules { loaded.rules }
  static var isLoaded: Bool { loaded.ok }
}
