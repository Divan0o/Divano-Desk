import AppKit
import CoreImage.CIFilterBuiltins
import SwiftUI

// A private, short-lived presentation, never part of a room, the timeline or
// the persisted bot snapshot. Polling must not occupy an approval receipt slot.
@MainActor final class RemotePairing: ObservableObject {
  enum Command {
    case status, devices, enable, renew, revoke(String), stop

    var request: (String, DeskObject) {
      switch self {
      case .status: return ("remote.getStatus", [:])
      case .devices: return ("remote.listDevices", [:])
      case .enable: return ("remote.createPairSession", ["enable":true])
      case .renew: return ("remote.createPairSession", [:])
      case .revoke(let id): return ("remote.revokeDevice", ["deviceId":id])
      case .stop: return ("remote.revokeDevice", ["all":true])
      }
    }
    var isRead: Bool {
      switch self {
      case .status, .devices: return true
      default: return false
      }
    }
  }

  @Published private(set) var state = SineItem()
  @Published private(set) var issue = ""
  @Published private(set) var changing = false
  @Published private(set) var code = ""
  @Published private(set) var image: NSImage?
  private(set) var pending = ""
  private var creating = false
  var enabled: Bool { state.flag("enabled") }
  var devices: [SineItem] { state.items("devices") }
  var expiry: Date { state.date("pairExpiresAt") }
  var formatted: String {
    [code.prefix(4), code.dropFirst(4).prefix(4), code.suffix(4)].joined(separator:"  ")
  }
  func hide() {
    code = ""
    image = nil
    creating = false
  }
  func clear() {
    hide()
    state = SineItem()
    pending = ""
    issue = ""
    changing = false
  }
  func send(_ model: SineSession, _ command: Command) {
    guard !changing, model.online, !model.isAwaitingReconnectState, !model.app.pendingTerminate,
      !model.isAuthorizingOrConfirming else { return }
    if command.isRead && !pending.isEmpty { return }
    if case let .revoke(id) = command, !devices.contains(where: { $0.id == id }) { return }
    if case .renew = command, !enabled { return }
    if case .enable = command, enabled { return }
    let (method, fields) = command.request
    var body = fields
    if !command.isRead {
      changing = true
      issue = ""
      if method == "remote.createPairSession" || fields["all"] as? Bool == true { hide() }
    }
    creating = method == "remote.createPairSession"
    pending = UUID().uuidString.lowercased()
    body["requestId"] = pending
    body["method"] = method
    if !model.send("bot",body) { clear() }
  }
  func receive(_ data: SineItem, now: Date = Date()) -> Bool {
    guard !pending.isEmpty, data["requestId"] == pending else { return false }
    pending = ""
    changing = false
    defer { creating = false }
    let value = data.child("remote")
    guard data["issue"].isEmpty, !value.empty else {
      hide()
      issue = data["issue"].or("暂时无法核对远程审批状态。")
      return true
    }
    let same = value["origin"] == state["origin"] && expiry == value.date("pairExpiresAt")
    var fields = value.raw
    fields.removeValue(forKey:"code")
    if value.flag("enabled") && fields["devices"] == nil && value["origin"] == state["origin"] {
      fields["devices"] = state.raw["devices"]
    }
    state = SineItem(fields)
    issue = value["notice"]
    if !same || !enabled || expiry <= now { code = ""; image = nil }
    if creating, enabled, expiry > now, expiry.timeIntervalSince(now) <= 120, value["code"].utf8.count == 12,
      value["code"].range(of: #"^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{12}$"#,options:.regularExpression) != nil {
      code = value["code"]
      image = Self.qr(value["origin"] + "/#pair=" + code)
    }
    return true
  }

  private static func qr(_ payload: String) -> NSImage? {
    let filter = CIFilter.qrCodeGenerator()
    filter.message = Data(payload.utf8)
    filter.correctionLevel = "M"
    guard let input = filter.outputImage else { return nil }
    let scale = CGAffineTransform(scaleX: 6, y: 6)
    let output = input.transformed(by: scale)
    let context = CIContext(options:[.cacheIntermediates:false])
    guard let cg = context.createCGImage(output, from:output.extent) else { return nil }
    return NSImage(cgImage: cg,size:output.extent.size)
  }
}

struct RemoteApprovalControl: View {
  let model: SineSession
  @ObservedObject var remote: RemotePairing
  @SineState private var confirm = false
  @SineState private var expanded = false
  @SineState private var requestEnable = false

  var body: some View {
    VStack(alignment:.leading, spacing:12) {
      HStack(spacing:10) {
        Image(systemName:"iphone.and.arrow.forward").font(.title3).foregroundStyle(Ink.green)
        VStack(alignment:.leading, spacing:3) {
          Text("远程审批").font(.headline)
          Text(remote.enabled ? "Tailscale 私网已连接" : remote.state.empty ? "正在核对本机状态" : "仅限 Tailscale 私网")
            .font(.callout).foregroundStyle(remote.enabled ? Ink.green : Ink.sub)
        }
        Spacer()
        if remote.changing { ProgressView().controlSize(.small) }
        if remote.enabled {
          Button(expanded ? "收起" : "管理设备") { expanded.toggle() }.buttonStyle(QuietButton(hot:true))
        }
        Toggle("远程审批",isOn:Binding(get:{remote.enabled},set:{desired in requestEnable = desired; confirm = true}))
          .labelsHidden().toggleStyle(.switch).disabled(remote.changing || remote.state.empty)
          .accessibilityLabel("远程审批")
      }
      if !remote.issue.isEmpty {
        Text(verbatim:remote.issue).foregroundStyle(Ink.warning).fixedSize(horizontal:false,vertical:true)
      }
      if expanded && remote.enabled {
        Divider()
        RemoteDevices(model:model, remote:remote)
      }
    }.card()
    .confirmationDialog(!requestEnable ? "关闭远程审批并断开全部设备？" : "允许手机通过 Tailscale 私网审批和派单？",
      isPresented:$confirm,titleVisibility:.visible) {
      if !requestEnable {
        Button("关闭并吊销全部设备",role:.destructive) { remote.send(model,.stop) }
      } else {
        Button("开启并生成配对码") { expanded = true; remote.send(model,.enable) }
      }
    } message: {
      Text(!requestEnable ? "当前配对码和手机授权会立即失效。" :
        "需要本机 Tailscale 客户端、MagicDNS 和 HTTPS。签发证书时设备完整域名会进入公开的证书透明度日志。请只给自己的设备扫码，手机授权有效期为 15 分钟。")
    }
    .task(id:[expanded, remote.enabled, remote.state.empty]) {
      remote.send(model, expanded ? .devices : .status)
      while !Task.isCancelled && (remote.enabled || remote.state.empty) {
        do { try await Task.sleep(for:.seconds(2)) } catch { return }
        guard NSApp.isActive else { continue }
        if remote.enabled || remote.state.empty { remote.send(model, expanded ? .devices : .status) }
      }
    }
    .onChange(of:expanded) { _,show in if !show { remote.hide() } }
    .onChange(of:remote.enabled) { _,on in if !on { expanded = false } }
    .onReceive(NotificationCenter.default.publisher(for:NSApplication.willResignActiveNotification)) { _ in remote.hide() }
    .onDisappear { remote.hide() }
  }
}

struct RemoteDevices: View {
  let model: SineSession
  @ObservedObject var remote: RemotePairing

  var body: some View {
    VStack(alignment:.leading,spacing:12) {
      if !remote.code.isEmpty {
        TimelineView(.periodic(from:.now,by:1)) { clock in
          if remote.expiry > clock.date {
            HStack(spacing:16) {
              if let image = remote.image {
                Image(nsImage:image).interpolation(.none).resizable().frame(width:120,height:120)
                  .padding(13).background(.white,in:RoundedRectangle(cornerRadius:10))
                  .accessibilityLabel("两分钟一次性配对二维码")
              }
              VStack(alignment:.leading,spacing:8) {
                Text("用同一私网内的手机扫码").fontWeight(.medium)
                Text(verbatim:remote.formatted).font(.system(.title3,design:.monospaced).weight(.semibold))
                Text("一次有效 · 剩余 \(Int(ceil(remote.expiry.timeIntervalSince(clock.date)))) 秒")
                  .monospacedDigit().foregroundStyle(Ink.green)
                Text("也可用手机打开下方地址，手动输入配对码。").font(.callout).foregroundStyle(Ink.sub)
              }
            }.privacySensitive()
          }
        }
      }
      Text(verbatim:remote.state["origin"]).font(.callout.monospaced()).foregroundStyle(Ink.sub)
        .textSelection(.enabled).fixedSize(horizontal:false,vertical:true)
      HStack {
        Text("已配对设备 · \(remote.devices.count)").fontWeight(.medium)
        Spacer()
        Button(remote.code.isEmpty ? "生成配对码" : "更换配对码") { remote.send(model,.renew) }
          .buttonStyle(QuietButton(hot:true))
      }
      ForEach(remote.devices) { item in
        HStack {
          Image(systemName:item["name"]=="iPad" ? "ipad" : "iphone")
          VStack(alignment:.leading,spacing:2) {
            Text(verbatim:item["name"])
            Text(verbatim:"设备 " + String(item.id.prefix(6))).font(.caption.monospaced()).foregroundStyle(Ink.sub)
          }
          Spacer()
          Text(item.date("expiresAt"),style:.time).foregroundStyle(Ink.sub)
          Text("到期").foregroundStyle(Ink.sub)
          Button("吊销",role:.destructive) { remote.send(model,.revoke(item.id)) }
        }
      }
      Text("手机授权持续 15 分钟。断开私网、关闭服务或重启后需重新配对。")
        .font(.callout).foregroundStyle(Ink.sub).fixedSize(horizontal:false,vertical:true)
    }.disabled(remote.changing)
  }
}
