import AppKit
import SwiftUI

/// Keep a real, lazy scrollable list of all rows when focus can leave the viewport.
/// Keyboard, VoiceOver, and Switch Control modes can change in System Settings while the panel remains open.
#if SINE_CHECKS
  @MainActor enum TopicScrollMode { static var forceAccessible = false }
#endif

struct TopicScroller<Content: View>: View {
  @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
  @Environment(\.accessibilitySwitchControlEnabled) private var switchControl
  @SineState private var keyboard = NSApplication.shared.isFullKeyboardAccessEnabled
  @SineState private var systemVoiceOver = NSWorkspace.shared.isVoiceOverEnabled
  @SineState private var systemSwitchControl = NSWorkspace.shared.isSwitchControlEnabled
  @ViewBuilder let content: (Bool) -> Content

  private func refreshAccessibility() {
    let nextKeyboard = NSApplication.shared.isFullKeyboardAccessEnabled
    let nextVoiceOver = NSWorkspace.shared.isVoiceOverEnabled
    let nextSwitchControl = NSWorkspace.shared.isSwitchControlEnabled
    if keyboard != nextKeyboard { keyboard = nextKeyboard }
    if systemVoiceOver != nextVoiceOver { systemVoiceOver = nextVoiceOver }
    if systemSwitchControl != nextSwitchControl { systemSwitchControl = nextSwitchControl }
  }

  var body: some View {
    let useAccessible: Bool = {
      #if SINE_CHECKS
        if TopicScrollMode.forceAccessible { return true }
      #endif
      return voiceOver || switchControl || systemVoiceOver || systemSwitchControl || keyboard
    }()
    ScrollView {
      if useAccessible {
        LazyVStack(alignment: .leading, spacing: 8) { content(true) }
          .frame(maxWidth: .infinity, alignment: .leading)
      } else {
        VStack(alignment: .leading, spacing: 8) { content(false) }
          .frame(maxWidth: .infinity, alignment: .leading)
      }
    }
    .onAppear { refreshAccessibility() }
    .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
      refreshAccessibility()
    }
    .onReceive(
      NSWorkspace.shared.notificationCenter.publisher(
        for: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification)
    ) { _ in
      refreshAccessibility()
    }
  }
}

@MainActor private final class WindowAnchor: ObservableObject {
  // Intentionally not @Published: keeps the last mounted slot range parked while off-screen without extra updates.
  var first = 0
  var count = 0
  var hasRange = false
}

private enum WindowMetrics {
  static let spacing: CGFloat = 8
  static let fallbackHeight: CGFloat = 680

  static func totalHeight(itemCount: Int, rowHeight: CGFloat) -> CGFloat {
    CGFloat(itemCount) * (rowHeight + spacing) - spacing
  }

  static func sameStorage<T>(_ a: [T], _ b: [T]) -> Bool {
    guard a.count == b.count else { return false }
    if a.isEmpty { return true }
    return a.withUnsafeBufferPointer { ap in
      b.withUnsafeBufferPointer { bp in
        ap.baseAddress != nil && ap.baseAddress == bp.baseAddress
      }
    }
  }

  static func itemIndex(slot: Int, first: Int, count: Int) -> Int {
    guard count > 0 else { return first }
    let base = first % count
    return first + (slot - base + count) % count
  }

  @MainActor static func range(
    itemCount: Int,
    rowHeight: CGFloat,
    overscan: Int,
    bounds: CGRect?,
    totalHeight: CGFloat,
    anchor: WindowAnchor
  ) -> (first: Int, count: Int) {
    guard itemCount > 0 else { return (0, 0) }
    guard let viewport = bounds, viewport.height.isFinite, viewport.height > 0,
      viewport.minY.isFinite
    else {
      if anchor.hasRange && anchor.count > 0 {
        let count = min(anchor.count, itemCount)
        let first = min(max(0, anchor.first), itemCount - count)
        return (first, count)
      }
      return clampedRange(
        itemCount: itemCount,
        rowHeight: rowHeight,
        overscan: overscan,
        offsetY: 0,
        visibleHeight: fallbackHeight,
        totalHeight: totalHeight
      )
    }
    let visibleHeight = viewport.height
    let offsetY = viewport.minY
    let offscreen = offsetY + visibleHeight <= 0 || offsetY >= totalHeight
    if offscreen && anchor.hasRange && anchor.count > 0 {
      // Park the mounted pool when completely off-screen instead of tearing down or rebinding to the far end.
      let count = min(anchor.count, itemCount)
      let first = min(max(0, anchor.first), itemCount - count)
      return (first, count)
    }
    let next = clampedRange(
      itemCount: itemCount,
      rowHeight: rowHeight,
      overscan: overscan,
      offsetY: offsetY,
      visibleHeight: visibleHeight,
      totalHeight: totalHeight
    )
    anchor.first = next.first
    anchor.count = next.count
    anchor.hasRange = true
    return next
  }

  private static func clampedRange(
    itemCount: Int,
    rowHeight: CGFloat,
    overscan: Int,
    offsetY: CGFloat,
    visibleHeight: CGFloat,
    totalHeight: CGFloat
  ) -> (first: Int, count: Int) {
    let pitch = rowHeight + spacing
    let visibleCount =
      visibleHeight >= totalHeight ? itemCount : max(1, Int(ceil(visibleHeight / pitch)))
    let count = min(itemCount, visibleCount + max(1, overscan * 2))
    let rawFirst: Int
    if offsetY <= 0 {
      rawFirst = 0
    } else if offsetY >= totalHeight {
      rawFirst = itemCount
    } else {
      rawFirst = Int(offsetY / pitch)
    }
    let first = min(max(0, rawFirst - overscan), itemCount - count)
    return (first, count)
  }
}

private struct ContactActionStyle: ButtonStyle {
  let hovered: Bool
  @Environment(\.isEnabled) private var enabled
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.system(size: 14, weight: .medium))
      .lineLimit(1)
      .foregroundStyle(Ink.green)
      .padding(.vertical, 6)
      .padding(.horizontal, 8)
      .background(
        hovered ? Color.primary.opacity(0.06) : Color.clear,
        in: RoundedRectangle(cornerRadius: 8)
      )
      .contentShape(Rectangle())
      .opacity(enabled ? (configuration.isPressed ? 0.58 : 1) : 0.4)
  }
}

private struct ContactActionButton: View {
  let model: SineSession
  let contact: SineContact
  @SineState private var hoverID: String?

  var body: some View {
    let title = contact.hidden ? "恢复显示" : "话题 \(contact.topics.count)"
    Button(title) {
      if contact.hidden { model.hideContact(contact) } else { model.showTopics(contact) }
    }
    .buttonStyle(ContactActionStyle(hovered: hoverID == contact.id))
    .onHover { inside in
      if inside {
        hoverID = contact.id
      } else if hoverID == contact.id {
        hoverID = nil
      }
    }
    .onChange(of: contact.id) { _, _ in
      if hoverID != nil { hoverID = nil }
    }
  }
}

private struct ContactRowSlot: View, Equatable {
  let model: SineSession
  let contacts: [SineContact]
  let itemIndex: Int
  let versionIdentity: DirectoryIdentity?
  let selectedID: String
  let scale: CGFloat
  let rowHeight: CGFloat

  static func == (lhs: Self, rhs: Self) -> Bool {
    guard lhs.model === rhs.model,
      lhs.itemIndex == rhs.itemIndex,
      lhs.selectedID == rhs.selectedID,
      lhs.scale == rhs.scale,
      lhs.rowHeight == rhs.rowHeight,
      let lhsVersion = lhs.versionIdentity,
      let rhsVersion = rhs.versionIdentity,
      lhsVersion === rhsVersion
    else { return false }
    return WindowMetrics.sameStorage(lhs.contacts, rhs.contacts)
  }

  var body: some View {
    let contact = contacts[itemIndex]
    HStack {
      ContactRow(model: model, contact: contact)
      ContactActionButton(model: model, contact: contact)
    }
    .frame(height: rowHeight)
  }
}

private struct ContactWindowSlice: View, Equatable {
  let model: SineSession
  let contacts: [SineContact]
  let versionIdentity: DirectoryIdentity?
  let selectedID: String
  let scale: CGFloat
  let first: Int
  let count: Int
  let rowHeight: CGFloat

  static func == (lhs: Self, rhs: Self) -> Bool {
    guard lhs.model === rhs.model,
      lhs.first == rhs.first,
      lhs.count == rhs.count,
      lhs.selectedID == rhs.selectedID,
      lhs.scale == rhs.scale,
      lhs.rowHeight == rhs.rowHeight,
      let lhsVersion = lhs.versionIdentity,
      let rhsVersion = rhs.versionIdentity,
      lhsVersion === rhsVersion
    else { return false }
    return WindowMetrics.sameStorage(lhs.contacts, rhs.contacts)
  }

  var body: some View {
    let pitch = rowHeight + WindowMetrics.spacing
    ZStack(alignment: .topLeading) {
      ForEach(0..<count, id: \.self) { slot in
        let itemIndex = WindowMetrics.itemIndex(slot: slot, first: first, count: count)
        ContactRowSlot(
          model: model,
          contacts: contacts,
          itemIndex: itemIndex,
          versionIdentity: versionIdentity,
          selectedID: selectedID,
          scale: scale,
          rowHeight: rowHeight
        )
        .equatable()
        .offset(y: CGFloat(itemIndex) * pitch)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }
}

struct ContactRows: View {
  let model: SineSession
  let contacts: [SineContact]
  let native: Bool
  var directory: TopicDirectory? = nil
  var selectedID = ""
  var scale: CGFloat = 1
  private let rowHeight: CGFloat = 58
  private let threshold = 12
  private let overscan = 1
  @StateObject private var anchor = WindowAnchor()

  var body: some View {
    if contacts.isEmpty {
      EmptyView()
    } else if native || contacts.count <= threshold {
      ForEach(contacts) { contact in
        HStack {
          ContactRow(model: model, contact: contact)
          ContactActionButton(model: model, contact: contact)
        }
        .frame(height: rowHeight)
      }
    } else {
      let totalHeight = WindowMetrics.totalHeight(itemCount: contacts.count, rowHeight: rowHeight)
      GeometryReader { proxy in
        let range = WindowMetrics.range(
          itemCount: contacts.count,
          rowHeight: rowHeight,
          overscan: overscan,
          bounds: proxy.bounds(of: .scrollView),
          totalHeight: totalHeight,
          anchor: anchor
        )
        ContactWindowSlice(
          model: model,
          contacts: contacts,
          versionIdentity: directory?.versionIdentity,
          selectedID: selectedID,
          scale: scale,
          first: range.first,
          count: range.count,
          rowHeight: rowHeight
        ).equatable()
      }
      .frame(height: totalHeight, alignment: .top)
    }
  }
}

private struct TopicRowSlot: View, Equatable {
  let model: SineSession
  let rooms: [SineItem]
  let itemIndex: Int
  let selected: Bool
  let scale: CGFloat
  let showContact: Bool
  let directory: TopicDirectory?
  let rowHeight: CGFloat

  static func == (lhs: Self, rhs: Self) -> Bool {
    guard lhs.model === rhs.model,
      lhs.itemIndex == rhs.itemIndex,
      lhs.selected == rhs.selected,
      lhs.scale == rhs.scale,
      lhs.showContact == rhs.showContact,
      lhs.rowHeight == rhs.rowHeight,
      WindowMetrics.sameStorage(lhs.rooms, rhs.rooms)
    else { return false }
    guard lhs.showContact else { return true }
    guard let lhsDir = lhs.directory, let rhsDir = rhs.directory else { return false }
    return lhsDir.contentIdentity === rhsDir.contentIdentity
  }

  var body: some View {
    let room = rooms[itemIndex]
    if showContact, let contact = (directory ?? model.directory).byId[room["contact"]] {
      HStack {
        ConversationLink(model: model, room: room, selected: selected, scale: scale)
        Text(verbatim: contact.name).font(.system(size: 14)).foregroundStyle(Ink.sub)
          .lineLimit(1)
      }.frame(height: rowHeight)
    } else {
      ConversationLink(model: model, room: room, selected: selected, scale: scale)
        .frame(height: rowHeight)
    }
  }
}

private struct TopicWindowSlice: View, Equatable {
  let model: SineSession
  let rooms: [SineItem]
  let current: String
  let scale: CGFloat
  let showContact: Bool
  let directory: TopicDirectory?
  let first: Int
  let count: Int
  let rowHeight: CGFloat

  static func == (lhs: Self, rhs: Self) -> Bool {
    guard lhs.model === rhs.model,
      lhs.first == rhs.first,
      lhs.count == rhs.count,
      lhs.current == rhs.current,
      lhs.scale == rhs.scale,
      lhs.showContact == rhs.showContact,
      lhs.rowHeight == rhs.rowHeight,
      WindowMetrics.sameStorage(lhs.rooms, rhs.rooms)
    else { return false }
    guard lhs.showContact else { return true }
    guard let lhsDir = lhs.directory, let rhsDir = rhs.directory else { return false }
    return lhsDir.contentIdentity === rhsDir.contentIdentity
  }

  var body: some View {
    let pitch = rowHeight + WindowMetrics.spacing
    let resolvedDirectory = showContact ? directory : nil
    ZStack(alignment: .topLeading) {
      ForEach(0..<count, id: \.self) { slot in
        let itemIndex = WindowMetrics.itemIndex(slot: slot, first: first, count: count)
        TopicRowSlot(
          model: model,
          rooms: rooms,
          itemIndex: itemIndex,
          selected: rooms[itemIndex].id == current,
          scale: scale,
          showContact: showContact,
          directory: resolvedDirectory,
          rowHeight: rowHeight
        )
        .equatable()
        .offset(y: CGFloat(itemIndex) * pitch)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }
}

struct TopicRows: View {
  let model: SineSession
  let rooms: [SineItem]
  let current: String
  let scale: CGFloat
  let native: Bool
  var showContact = false
  var directory: TopicDirectory? = nil
  private let rowHeight: CGFloat = 41
  private let threshold = 22
  private let overscan = 1
  @StateObject private var anchor = WindowAnchor()

  var body: some View {
    if rooms.isEmpty {
      EmptyView()
    } else if native || rooms.count <= threshold {
      let resolvedDirectory = showContact ? (directory ?? model.directory) : nil
      ForEach(rooms) { room in
        if showContact, let contact = resolvedDirectory?.byId[room["contact"]] {
          HStack {
            ConversationLink(model: model, room: room, selected: room.id == current, scale: scale)
            Text(verbatim: contact.name).font(.system(size: 14)).foregroundStyle(Ink.sub)
              .lineLimit(1)
          }.frame(height: rowHeight)
        } else {
          ConversationLink(model: model, room: room, selected: room.id == current, scale: scale)
            .frame(height: rowHeight)
        }
      }
    } else {
      let totalHeight = WindowMetrics.totalHeight(itemCount: rooms.count, rowHeight: rowHeight)
      GeometryReader { proxy in
        let range = WindowMetrics.range(
          itemCount: rooms.count,
          rowHeight: rowHeight,
          overscan: overscan,
          bounds: proxy.bounds(of: .scrollView),
          totalHeight: totalHeight,
          anchor: anchor
        )
        TopicWindowSlice(
          model: model,
          rooms: rooms,
          current: current,
          scale: scale,
          showContact: showContact,
          directory: showContact ? directory : nil,
          first: range.first,
          count: range.count,
          rowHeight: rowHeight
        ).equatable()
      }
      .frame(height: totalHeight, alignment: .top)
    }
  }
}
