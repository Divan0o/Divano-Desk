import Foundation

enum DeskPaths {
  #if DESK_QA
    static let port = 42973
  #else
    static let port = 41873
  #endif
  static let base = FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Application Support/Divano Desk T3", isDirectory: true)
  static let resources = Bundle.main.resourceURL!

}

@MainActor
final class DeskService {
  private var process: Process?
  private var input: Pipe?
  private var buffer = Data()
  private(set) var ownsServer = false
  private var done = false
  private let sendQueue = DispatchQueue(label: "com.divano.desk.reply")
  var onComputer: ((DeskObject) -> Void)?
  func computerReply(id: String, phase: String, result: ComputerResult) {
    guard !done, let pipe = input?.fileHandleForWriting else { return }
    var obj: DeskObject = [
      "type": "computerReply", "id": id, "phase": phase, "ok": result.ok, "text": result.text,
    ]
    if let image = result.image { obj["image"] = image }
    guard
      var bytes = try? JSONSerialization.data(
        withJSONObject: obj, options: [.withoutEscapingSlashes]), bytes.count <= 4_900_000
    else { return }
    bytes.append(10)
    let data = bytes
    sendQueue.async { try? pipe.write(contentsOf: data) }
  }
  var onStart: (() -> Void)?
  var onDesktop: ((String, DeskObject) -> Void)?
  @discardableResult func send(_ action: DeskObject) -> Bool {
    guard !done, let pipe = input?.fileHandleForWriting,
      JSONSerialization.isValidJSONObject(action),
      var data = try? JSONSerialization.data(
        withJSONObject: ["type": "native", "action": action], options: [.withoutEscapingSlashes]),
      data.count < 15_900_000
    else { return false }
    data.append(10)
    let packet = data
    sendQueue.async { try? pipe.write(contentsOf: packet) }
    return true
  }
  var onFailure: ((String) -> Void)?
  var onConnection: ((Bool) -> Void)?

  func stop() {
    done = true
    let old = process
    process = nil
    if let pipe = input?.fileHandleForWriting {
      sendQueue.async { try? pipe.close() }
    }
    input = nil
    if let output = old?.standardOutput as? Pipe {
      output.fileHandleForReading.readabilityHandler = nil
    }
    buffer.removeAll()
  }

  func launch() {
    stop()
    done = false
    let task = Process()
    let stdout = Pipe()
    let stdin = Pipe()
    let node = Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/node")
    task.executableURL = node
    task.currentDirectoryURL = DeskPaths.resources
    task.arguments = [DeskPaths.resources.appendingPathComponent("divano/macos/host.mjs").path]
    let env = ProcessInfo.processInfo.environment
    let allowed = [
      "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "SSH_AUTH_SOCK",
      "LC_ALL", "__CF_USER_TEXT_ENCODING", "HTTP_PROXY", "HTTPS_PROXY",
      "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy",
    ]
    var clean = env.filter { allowed.contains($0.key) }
    clean["PATH"] =
      node.deletingLastPathComponent().path
      + ":/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    clean["NO_PROXY"] = "127.0.0.1,localhost"
    clean["no_proxy"] = "127.0.0.1,localhost"
    task.environment = clean
    task.standardOutput = stdout
    task.standardInput = stdin
    task.standardError = FileHandle.nullDevice
    process = task
    input = stdin
    stdout.fileHandleForReading.readabilityHandler = { [weak self, weak task] pipe in
      let data = pipe.availableData
      if data.isEmpty { pipe.readabilityHandler = nil }
      DispatchQueue.main.async {
        guard let self, let task, self.process === task, !self.done else { return }
        if data.isEmpty {
          self.done = true
          self.onFailure?("本机服务连接已结束。请重新连接，已有任务不会自动重发。")
          return
        }
        self.receive(data)
      }
    }
    do { try task.run() } catch {
      stop()
      onFailure?("无法打开内置运行程序。请检查应用是否完整。")
    }
  }

  private func receive(_ data: Data) {
    buffer.append(data)
    if buffer.count > 48_000_000 {
      stop()
      onFailure?("收到无法识别的服务响应，已断开连接。")
      return
    }
    while let newline = buffer.firstIndex(of: 10) {
      let line = buffer.prefix(upTo: newline)
      buffer.removeSubrange(...newline)
      guard let message = try? JSONSerialization.jsonObject(with: line) as? [String: Any] else {
        continue
      }
      if let owns = message["owned"] as? Bool { ownsServer = owns }
      switch message["type"] as? String {
      case "computer":
        if ownsServer { onComputer?(message) }
      case "desktop":
        if let data = message["data"] as? DeskObject, let event = message["event"] as? String {
          onDesktop?(event, data)
        }
      case "open": onStart?()
      case "lost": onConnection?(false)
      case "restored": onConnection?(true)
      case "error":
        done = true
        onFailure?(message["reason"] as? String ?? "连接失败，请重试。")
      default: break
      }
    }
  }
}
