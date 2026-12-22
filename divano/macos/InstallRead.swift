import Darwin
import Foundation
import Security

enum InstallRead {
  static let operation = "installation-metadata-security-v1"
  static func inspect(_ target: String, recorded: String, base: URL) throws -> String {
    let codex = target == "codex"
    guard codex || target == "antigravity" else { throw DeskIssue.invalid }
    let name = codex ? "Codex CLI" : "Antigravity CLI"
    let file = base.appendingPathComponent(
      codex
        ? "runtime/codex-cli/node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex"
        : "runtime/agy")
    let fd = open(file.path, O_RDONLY | O_NOFOLLOW_ANY | O_CLOEXEC | O_NONBLOCK)
    guard fd >= 0 else { return name + " 未找到可核对的内置安装。" }
    defer { close(fd) }
    var st = stat()
    var end = stat()
    guard fstat(fd, &st) == 0, st.st_mode & S_IFMT == S_IFREG, st.st_mode & 0o111 != 0 else {
      throw DeskIssue.invalid
    }
    var ref: SecStaticCode?
    guard SecStaticCodeCreateWithPath(file as CFURL, [], &ref) == errSecSuccess, let ref else {
      throw DeskIssue.invalid
    }
    let result = SecStaticCodeCheckValidity(
      ref, SecCSFlags(rawValue: kSecCSCheckAllArchitectures), nil)
    var signing: CFDictionary?
    let status = SecCodeCopySigningInformation(
      ref, SecCSFlags(rawValue: kSecCSSigningInformation), &signing)
    let info = signing as? [String: Any]
    let developer = status == errSecSuccess && info?[kSecCodeInfoTeamIdentifier as String] != nil
    let verdict =
      result == errSecSuccess
      ? (developer ? "系统签名校验通过" : "签名完整，未确认发布方身份")
      : result == errSecCSUnsigned ? "未签名" : "签名未通过系统校验"
    guard lstat(file.path, &end) == 0, st.st_dev == end.st_dev, st.st_ino == end.st_ino,
      st.st_ctimespec.tv_sec == end.st_ctimespec.tv_sec,
      st.st_ctimespec.tv_nsec == end.st_ctimespec.tv_nsec
    else { throw DeskIssue.expired }
    let version = recorded.isEmpty ? "暂无版本记录" : "上次识别的版本 " + recorded
    return "\(name) 已安装。\(version)，\(verdict)。"
  }
}
