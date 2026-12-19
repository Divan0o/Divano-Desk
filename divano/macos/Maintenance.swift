import AppKit
import SwiftUI

// A native window remains available while the local service is offline.
// Nothing in the embedded browser receives a command channel to the Mac.
extension Workbench {
  @objc func showMaintenance() {
    guard window.attachedSheet == nil else { return }
    let panel = NSPanel(
      contentRect: .zero, styleMask: [.titled, .closable],
      backing: .buffered, defer: true)
    panel.title = "应用体检与升级"
    panel.isReleasedWhenClosed = false
    panel.titleVisibility = .hidden
    panel.titlebarAppearsTransparent = true
    let available = window.screen?.visibleFrame.height ?? 820
    let view = MaintenanceView(
      available: available,
      close: { [weak panel, weak self] in
        guard let panel else { return }
        self?.window.endSheet(panel)
      }, model: HealthModel())
    panel.contentViewController = NSHostingController(rootView: view)
    window.beginSheet(panel)
  }
}

private struct DeskHealth: Codable, Sendable {
  struct Check: Codable, Identifiable, Sendable {
    let id, title, status, detail: String
    var symbol: String {
      switch id {
      case "bundle": return "app.badge.checkmark"
      case "service": return "desktopcomputer"
      case "tools": return "hammer"
      case "rules": return "bubble.left.and.bubble.right"
      case "recovery": return "clock.arrow.circlepath"
      default: return "waveform.path.ecg"
      }
    }
  }
  let version, build, checkedAt, previous, status: String
  let checks: [Check]
  static var tool: URL { Bundle.main.resourceURL!.appendingPathComponent("deskctl") }
  static func read() -> DeskHealth? {
    let process = Process()
    process.executableURL = tool
    process.arguments = ["inspect", "--json"]
    let pipe = Pipe()
    process.standardOutput = pipe
    process.standardError = FileHandle.nullDevice
    process.standardInput = FileHandle.nullDevice
    process.environment = [
      "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
      "HOME": FileManager.default.homeDirectoryForCurrentUser.path,
    ]
    do {
      try process.run()
      let data = pipe.fileHandleForReading.readDataToEndOfFile()
      process.waitUntilExit()
      guard (0...2).contains(process.terminationStatus), data.count < 65536 else { return nil }
      return try JSONDecoder().decode(DeskHealth.self, from: data)
    } catch { return nil }
  }
}

private final class HealthModel: ObservableObject {
  @Published var report: DeskHealth?
  @Published var checking = true
  @Published var notice = ""
}

private struct MaintenanceView: View {
  let available: CGFloat
  let close: () -> Void
  @ObservedObject var model: HealthModel
  private var report: DeskHealth? { model.report }
  private var checking: Bool { model.checking }
  private var notice: String { model.notice }
  @Environment(\.colorScheme) private var theme
  private var mint: Color {
    theme == .dark
      ? Color(red: 0.46, green: 0.88, blue: 0.73) : Color(red: 0, green: 0.38, blue: 0.28)
  }
  private var version: String {
    Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "—"
  }
  private var checked: String {
    if checking { return "正在核对安装包和本机服务…" }
    let dateFormat = ISO8601DateFormatter()
    dateFormat.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    guard let report, let date = dateFormat.date(from: report.checkedAt) else { return "检查未完成" }
    return "上次检查 "
      + date.formatted(.dateTime.month(.twoDigits).day(.twoDigits).hour().minute().second())
  }
  private func tone(_ status: String) -> Color {
    status == "ok" ? mint : status == "warn" ? .orange : .red
  }
  private func check() async {
    model.notice = ""
    model.checking = true
    let next = await Task.detached(priority: .userInitiated) { DeskHealth.read() }.value
    model.report = next
    model.checking = false
  }
  private func copy(_ text: String, _ message: String) {
    let board = NSPasteboard.general
    board.clearContents()
    model.notice = board.setString(text, forType: .string) ? message : "复制失败，请重试"
  }
  private func instructions() {
    let command = "'" + DeskHealth.tool.path.replacingOccurrences(of: "'", with: "'\\''") + "'"
    copy(
      """
      请按 Divano Desk 已确认的维护方向，先运行 \(command) inspect --json 和 \(command) verify --json。
      源码位于 ~/Documents/ChatGPT/Divano-Desk。仅根据本轮授权在隔离副本中复现、修复、测试并构建候选版。对照改前和改后结果，核对运行中的版本。安装时保留可回退的旧版，任务进行中不要切换。
      不读取聊天正文和凭证，不代发消息，不自动派单。未获安装授权时只报告候选版和检查结果。
      """, "已复制维护指令，粘贴给本机助手即可")
  }
  private func config() {
    let value: [String: Any] = [
      "mcpServers": ["divano-desk": ["command": DeskHealth.tool.path, "args": ["mcp"]]]
    ]
    if let data = try? JSONSerialization.data(
      withJSONObject: value, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
    {
      copy(String(decoding: data, as: UTF8.self), "已复制本机 MCP 配置")
    }
  }
  private func copyResults(_ report: DeskHealth) {
    let lines = report.checks.map { "[\($0.status)] \($0.title) · \($0.detail)" }
    copy(
      (["Divano Desk \(report.version) · \(report.build)", report.checkedAt] + lines).joined(
        separator: "\n"), "已复制体检结果，仅含状态和版本")
  }
  private func reveal(_ version: String) {
    guard version.range(of: #"^\d+\.\d+\.\d+$"#, options: .regularExpression) != nil else { return }
    let target = DeskPaths.base.appendingPathComponent("版本备份/\(version)/恢复旧版.command")
    NSWorkspace.shared.activateFileViewerSelecting([target])
    model.notice = "保存工作并退出应用后，双击「恢复旧版」"
  }
  @ViewBuilder private var header: some View {
    HStack(spacing: 13) {
      Image(systemName: "waveform.path.ecg")
        .font(.system(size: 21, weight: .semibold)).foregroundStyle(mint)
        .frame(width: 42, height: 42).background(
          mint.opacity(0.11), in: RoundedRectangle(cornerRadius: 12))
      VStack(alignment: .leading, spacing: 5) {
        Text("应用体检与升级").font(.system(size: 20, weight: .semibold))
        Text("Divano Desk \(version)   ·   \(checked)").font(.system(size: 12)).foregroundStyle(
          .secondary
        ).monospacedDigit()
      }
      Spacer()
      if checking {
        ProgressView().controlSize(.small)
      } else if let report {
        let count = report.checks.filter { $0.status != "ok" }.count
        Text(count == 0 ? "\(report.checks.count) 项正常" : "\(count) 项需处理")
          .font(.system(size: 12, weight: .semibold)).foregroundStyle(tone(report.status))
          .padding(.horizontal, 10).padding(.vertical, 5)
          .background(tone(report.status).opacity(0.10), in: Capsule())
      }
    }
  }
  @ViewBuilder private func row(_ item: DeskHealth.Check, previous: String) -> some View {
    HStack(alignment: .center, spacing: 12) {
      Image(systemName: item.symbol).font(.system(size: 16)).foregroundStyle(.secondary).frame(
        width: 24)
      VStack(alignment: .leading, spacing: 3) {
        Text(item.title).font(.system(size: 13, weight: .semibold))
        Text(item.detail).font(.system(size: 12)).foregroundStyle(.secondary).fixedSize(
          horizontal: false, vertical: true)
      }
      Spacer(minLength: 6)
      if item.id == "recovery" && !previous.isEmpty {
        Button("查看回退工具") { reveal(previous) }.controlSize(.small)
      }
      Image(
        systemName: item.status == "ok" ? "checkmark.circle.fill" : "exclamationmark.triangle.fill"
      )
      .foregroundStyle(tone(item.status)).font(.system(size: 15))
      .accessibilityLabel(item.status == "ok" ? "正常" : "需要处理")
    }.padding(.horizontal, 15).padding(.vertical, 11)
  }
  @ViewBuilder private var content: some View {
    VStack(spacing: 14) {
      if let report {
        VStack(spacing: 0) {
          ForEach(report.checks) { item in
            if item.id != report.checks.first?.id { Divider().padding(.leading, 51) }
            row(item, previous: report.previous)
          }
        }.background(
          Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 12)
        )
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.primary.opacity(0.07)))
      } else if checking {
        ProgressView("正在进行本机体检").frame(maxWidth: .infinity, minHeight: 250)
      } else {
        VStack(spacing: 8) {
          Image(systemName: "exclamationmark.triangle").font(.title).foregroundStyle(.orange)
          Text("维护入口未能返回结果").font(.headline)
          Text("请检查安装包是否完整。已有会话和任务不会被修改。").foregroundStyle(.secondary)
        }.frame(maxWidth: .infinity, minHeight: 210)
      }
      VStack(alignment: .leading, spacing: 7) {
        HStack {
          Label("让 Agent 协助维护", systemImage: "terminal").font(.system(size: 13, weight: .semibold))
          Spacer()
          Menu("接入 Agent") {
            Button("复制维护指令", action: instructions)
            Button("复制只读 MCP 配置", action: config)
          }.fixedSize()
        }
        Text("复制维护指令交给本机助手，由它定位问题、修复并验证新版。只读接口仅支持体检和离线回放，不读取聊天或凭证，也不会自动派单。")
          .font(.system(size: 12)).foregroundStyle(.secondary).lineSpacing(3)
          .fixedSize(horizontal: false, vertical: true)
      }.padding(15).background(mint.opacity(0.065), in: RoundedRectangle(cornerRadius: 12))
    }
  }
  var body: some View {
    VStack(spacing: 0) {
      header.padding(.horizontal, 24).padding(.top, 20).padding(.bottom, 18)
      ScrollView {
        content.padding(.horizontal, 24).padding(.bottom, 10)
      }.scrollBounceBehavior(.basedOnSize).frame(height: min(418, max(272, available - 246)))
      Divider()
      HStack(spacing: 10) {
        if notice.isEmpty {
          Button("复制体检结果") { if let report { copyResults(report) } }.disabled(
            checking || report == nil)
        } else {
          Text(notice).font(.system(size: 12)).foregroundStyle(mint).lineLimit(2)
        }
        Spacer()
        Button("重新检查") { Task { await check() } }.disabled(checking)
        Button("完成", action: close).keyboardShortcut(.defaultAction)
          .buttonStyle(.borderedProminent).tint(mint)
      }.padding(.horizontal, 24).padding(.vertical, 15)
    }.frame(width: 604).task { await check() }.onExitCommand(perform: close)
      .task(id: notice) {
        guard !notice.isEmpty else { return }
        try? await Task.sleep(for: .seconds(4))
        if !Task.isCancelled { model.notice = "" }
      }
  }
}
