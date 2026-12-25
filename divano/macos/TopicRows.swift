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
  // Intentionally not @Published: keeps the mounted slot pool parked while off-screen without extra updates.
  var slots: [Int] = []
  var itemCount = 0
  var revision: UInt64 = 0
  var lastFirst = -1
  var lastLast = -1
  // Keep a strong reference so buffer address equality remains immune to allocator reuse and CoW mutation.
  private var lastRooms: [SineItem] = []
  private var roomsIdentity = DirectoryIdentity()
  private var lastContacts: [SineContact] = []
  private var contactsIdentity = DirectoryIdentity()

  func resolveRoomsIdentity(_ rooms: [SineItem]) -> DirectoryIdentity {
    if WindowMetrics.sameStorage(lastRooms, rooms) { return roomsIdentity }
    lastRooms = rooms
    roomsIdentity = DirectoryIdentity()
    return roomsIdentity
  }

  func resolveContactsIdentity(_ contacts: [SineContact]) -> DirectoryIdentity {
    if WindowMetrics.sameStorage(lastContacts, contacts) { return contactsIdentity }
    lastContacts = contacts
    contactsIdentity = DirectoryIdentity()
    return contactsIdentity
  }

  func resetSlots(bumpRevision: Bool = false) {
    guard !slots.isEmpty || itemCount != 0 || lastFirst != -1 || lastLast != -1 else { return }
    slots = []
    itemCount = 0
    lastFirst = -1
    lastLast = -1
    if bumpRevision { revision &+= 1 }
  }

  func releaseCachedArrays() {
    resetSlots(bumpRevision: true)
    if !lastRooms.isEmpty {
      lastRooms = []
      roomsIdentity = DirectoryIdentity()
    }
    if !lastContacts.isEmpty {
      lastContacts = []
      contactsIdentity = DirectoryIdentity()
    }
  }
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

  static func sameContactLast(_ lhs: SineItem?, _ rhs: SineItem?) -> Bool {
    switch (lhs, rhs) {
    case (nil, nil):
      return true
    case let (a?, b?):
      return a.id == b.id
        && a.flag("private") == b.flag("private")
        && a.flag("draft") == b.flag("draft")
        && a["title"] == b["title"]
    default:
      return false
    }
  }

  @MainActor static func slots(
    itemCount: Int,
    rowHeight: CGFloat,
    bounds: CGRect?,
    totalHeight: CGFloat,
    anchor: WindowAnchor
  ) -> (slots: [Int], revision: UInt64) {
    let pitch = rowHeight + spacing
    guard itemCount > 0, totalHeight > 0, pitch > 0 else {
      anchor.resetSlots(bumpRevision: true)
      return ([], 0)
    }
    let canPark = anchor.itemCount == itemCount && !anchor.slots.isEmpty
    let visibleTop: CGFloat
    let visibleBottom: CGFloat
    let visibleHeight: CGFloat
    let offScreenTarget: Int?
    if let viewport = bounds, viewport.height.isFinite, viewport.height > 0,
      viewport.minY.isFinite
    {
      visibleHeight = viewport.height
      visibleTop = max(0, viewport.minY)
      visibleBottom = min(totalHeight, viewport.minY + viewport.height)
      if visibleBottom <= visibleTop {
        // Completely off-screen: park an already mounted pool, or prefill using actual viewport.height.
        if canPark { return (anchor.slots, anchor.revision) }
        offScreenTarget = viewport.minY >= totalHeight ? itemCount - 1 : 0
      } else {
        offScreenTarget = nil
      }
    } else if canPark {
      // Park the mounted pool while ScrollView bounds are unavailable.
      return (anchor.slots, anchor.revision)
    } else {
      visibleHeight = fallbackHeight
      visibleTop = 0
      visibleBottom = min(totalHeight, fallbackHeight)
      offScreenTarget = nil
    }
    let desiredFirst: Int
    let desiredLast: Int
    if let offScreenTarget {
      desiredFirst = offScreenTarget
      desiredLast = offScreenTarget
    } else {
      let rawFirst = Int(floor((visibleTop - rowHeight) / pitch)) + 1
      let rawLast = Int(ceil(visibleBottom / pitch)) - 1
      if rawFirst > rawLast {
        // Slice lies purely within a spacing gap between rows: keep mounted slots parked.
        if canPark { return (anchor.slots, anchor.revision) }
        desiredFirst = min(itemCount - 1, max(0, rawFirst))
        desiredLast = desiredFirst
      } else {
        desiredFirst = min(itemCount - 1, max(0, rawFirst))
        desiredLast = min(itemCount - 1, max(desiredFirst, rawLast))
      }
    }
    let visibleCount =
      visibleHeight >= totalHeight ? itemCount : max(1, Int(ceil(visibleHeight / pitch)))
    let poolCount = min(itemCount, max(desiredLast - desiredFirst + 1, visibleCount + 1))
    let samePool = canPark && anchor.slots.count == poolCount
    if samePool && anchor.lastFirst == desiredFirst && anchor.lastLast == desiredLast {
      return (anchor.slots, anchor.revision)
    }
    if samePool {
      var changed = false
      for index in desiredFirst...desiredLast {
        let slot = index % poolCount
        if anchor.slots[slot] != index {
          anchor.slots[slot] = index
          changed = true
        }
      }
      if changed { anchor.revision &+= 1 }
    } else {
      let fillStart = min(max(0, desiredFirst), itemCount - poolCount)
      var next = [Int](repeating: 0, count: poolCount)
      for index in fillStart..<(fillStart + poolCount) {
        next[index % poolCount] = index
      }
      anchor.slots = next
      anchor.itemCount = itemCount
      anchor.revision &+= 1
    }
    anchor.lastFirst = desiredFirst
    anchor.lastLast = desiredLast
    return (anchor.slots, anchor.revision)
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

private struct ContactActionButton: View, Equatable {
  let model: SineSession
  let contactID: String
  let isHidden: Bool
  let topicCount: Int
  @SineState private var hoverID: String?

  static func == (lhs: Self, rhs: Self) -> Bool {
    lhs.model === rhs.model
      && lhs.contactID == rhs.contactID
      && lhs.isHidden == rhs.isHidden
      && lhs.topicCount == rhs.topicCount
  }

  var body: some View {
    let title = isHidden ? "恢复显示" : "话题 \(topicCount)"
    Button(title) {
      guard let contact = model.directory.byId[contactID] else { return }
      if contact.hidden { model.hideContact(contact) } else { model.showTopics(contact) }
    }
    .buttonStyle(ContactActionStyle(hovered: hoverID == contactID))
    .onHover { inside in
      if inside {
        hoverID = contactID
      } else if hoverID == contactID {
        hoverID = nil
      }
    }
    .onChange(of: contactID) { _, _ in
      if hoverID != nil { hoverID = nil }
    }
  }
}

private struct ContactRowSlot: View, Equatable {
  let model: SineSession
  let contact: SineContact
  let contentIdentity: DirectoryIdentity?
  let isActive: Bool
  let scale: CGFloat
  let editable: Bool
  let rowHeight: CGFloat

  static func == (lhs: Self, rhs: Self) -> Bool {
    guard lhs.model === rhs.model,
      lhs.isActive == rhs.isActive,
      lhs.scale == rhs.scale,
      lhs.editable == rhs.editable,
      lhs.rowHeight == rhs.rowHeight,
      lhs.contact.id == rhs.contact.id,
      let lhsContent = lhs.contentIdentity,
      let rhsContent = rhs.contentIdentity,
      lhsContent === rhsContent
    else { return false }
    return WindowMetrics.sameContactLast(lhs.contact.last, rhs.contact.last)
  }

  var body: some View {
    HStack {
      ContactRow(
        model: model,
        contact: contact,
        selected: isActive,
        scale: scale,
        editable: editable
      )
      ContactActionButton(
        model: model,
        contactID: contact.id,
        isHidden: contact.hidden,
        topicCount: contact.topics.count
      ).equatable()
    }
    .frame(height: rowHeight)
  }
}

private struct ContactWindowSlice: View, Equatable {
  let model: SineSession
  let contacts: [SineContact]
  let contactsIdentity: DirectoryIdentity
  let versionIdentity: DirectoryIdentity?
  let contentIdentity: DirectoryIdentity?
  let activeID: String
  let primary: String
  let scale: CGFloat
  let slots: [Int]
  let revision: UInt64
  let rowHeight: CGFloat

  static func == (lhs: Self, rhs: Self) -> Bool {
    guard lhs.model === rhs.model,
      lhs.revision == rhs.revision,
      lhs.activeID == rhs.activeID,
      lhs.primary == rhs.primary,
      lhs.scale == rhs.scale,
      lhs.rowHeight == rhs.rowHeight,
      lhs.contactsIdentity === rhs.contactsIdentity,
      let lhsVersion = lhs.versionIdentity,
      let rhsVersion = rhs.versionIdentity,
      lhsVersion === rhsVersion,
      let lhsContent = lhs.contentIdentity,
      let rhsContent = rhs.contentIdentity,
      lhsContent === rhsContent
    else { return false }
    return true
  }

  var body: some View {
    let pitch = rowHeight + WindowMetrics.spacing
    ZStack(alignment: .topLeading) {
      ForEach(0..<slots.count, id: \.self) { slot in
        let itemIndex = slots[slot]
        let contact = contacts[itemIndex]
        ContactRowSlot(
          model: model,
          contact: contact,
          contentIdentity: contentIdentity,
          isActive: activeID == contact.id,
          scale: scale,
          editable: ContactRow.isEditable(contact, primary: primary),
          rowHeight: rowHeight
        )
        .equatable()
        // Fix each slot's layout size and position by offset so scroll jumps avoid height re-measurement.
        .frame(maxWidth: .infinity, alignment: .leading)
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
  @StateObject private var anchor = WindowAnchor()

  var body: some View {
    if contacts.isEmpty {
      let _ = anchor.releaseCachedArrays()
      EmptyView()
    } else if native || contacts.count <= threshold {
      let _ = anchor.releaseCachedArrays()
      let resolvedDirectory = directory ?? model.directory
      let primary = model.primary
      let activeID = resolvedDirectory.selectedID.isEmpty
        ? (resolvedDirectory.byId["person:" + model.assistant.or(primary)]?.id ?? "")
        : resolvedDirectory.activeID
      ForEach(contacts) { contact in
        HStack {
          ContactRow(
            model: model,
            contact: contact,
            selected: contact.id == activeID,
            scale: scale,
            editable: ContactRow.isEditable(contact, primary: primary)
          )
          ContactActionButton(
            model: model,
            contactID: contact.id,
            isHidden: contact.hidden,
            topicCount: contact.topics.count
          ).equatable()
        }
        .frame(height: rowHeight)
      }
    } else {
      let resolvedDirectory = directory ?? model.directory
      let primary = model.primary
      let activeID = resolvedDirectory.selectedID.isEmpty
        ? (resolvedDirectory.byId["person:" + model.assistant.or(primary)]?.id ?? "")
        : resolvedDirectory.activeID
      let contactsIdentity = anchor.resolveContactsIdentity(contacts)
      let totalHeight = WindowMetrics.totalHeight(itemCount: contacts.count, rowHeight: rowHeight)
      GeometryReader { proxy in
        let window = WindowMetrics.slots(
          itemCount: contacts.count,
          rowHeight: rowHeight,
          bounds: proxy.bounds(of: .scrollView),
          totalHeight: totalHeight,
          anchor: anchor
        )
        ContactWindowSlice(
          model: model,
          contacts: contacts,
          contactsIdentity: contactsIdentity,
          versionIdentity: resolvedDirectory.versionIdentity,
          contentIdentity: resolvedDirectory.contentIdentity,
          activeID: activeID,
          primary: primary,
          scale: scale,
          slots: window.slots,
          revision: window.revision,
          rowHeight: rowHeight
        ).equatable()
      }
      .frame(height: totalHeight, alignment: .top)
    }
  }
}

private struct TopicRowSlot: View, Equatable {
  let model: SineSession
  let room: SineItem
  let roomID: String
  let roomIndex: Int
  let roomsIdentity: DirectoryIdentity
  let selected: Bool
  let scale: CGFloat
  let showContact: Bool
  let contactName: String
  let rowHeight: CGFloat

  static func == (lhs: Self, rhs: Self) -> Bool {
    guard lhs.model === rhs.model,
      lhs.selected == rhs.selected,
      lhs.scale == rhs.scale,
      lhs.showContact == rhs.showContact,
      lhs.rowHeight == rhs.rowHeight,
      lhs.roomID == rhs.roomID,
      !lhs.showContact || lhs.contactName == rhs.contactName
    else { return false }
    if lhs.roomsIdentity === rhs.roomsIdentity && lhs.roomIndex == rhs.roomIndex {
      return true
    }
    return TopicDirectory.sameDeskValue(lhs.room.raw, rhs.room.raw)
  }

  var body: some View {
    if showContact && !contactName.isEmpty {
      HStack {
        ConversationLink(model: model, room: room, selected: selected, scale: scale)
        Text(verbatim: contactName).font(.system(size: 14)).foregroundStyle(Ink.sub)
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
  let roomsIdentity: DirectoryIdentity
  let current: String
  let scale: CGFloat
  let showContact: Bool
  let directory: TopicDirectory?
  let slots: [Int]
  let revision: UInt64
  let rowHeight: CGFloat

  static func == (lhs: Self, rhs: Self) -> Bool {
    guard lhs.model === rhs.model,
      lhs.revision == rhs.revision,
      lhs.current == rhs.current,
      lhs.scale == rhs.scale,
      lhs.showContact == rhs.showContact,
      lhs.rowHeight == rhs.rowHeight,
      lhs.roomsIdentity === rhs.roomsIdentity
    else { return false }
    guard lhs.showContact else { return true }
    guard let lhsDir = lhs.directory, let rhsDir = rhs.directory else { return false }
    return lhsDir.contentIdentity === rhsDir.contentIdentity
  }

  var body: some View {
    let pitch = rowHeight + WindowMetrics.spacing
    let resolvedDirectory = showContact ? directory : nil
    ZStack(alignment: .topLeading) {
      ForEach(0..<slots.count, id: \.self) { slot in
        let itemIndex = slots[slot]
        let room = rooms[itemIndex]
        let roomID = room.id
        let contactName = showContact ? (resolvedDirectory?.byId[room["contact"]]?.name ?? "") : ""
        TopicRowSlot(
          model: model,
          room: room,
          roomID: roomID,
          roomIndex: itemIndex,
          roomsIdentity: roomsIdentity,
          selected: roomID == current,
          scale: scale,
          showContact: showContact,
          contactName: contactName,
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
  @StateObject private var anchor = WindowAnchor()

  var body: some View {
    if rooms.isEmpty {
      let _ = anchor.releaseCachedArrays()
      EmptyView()
    } else if native || rooms.count <= threshold {
      let _ = anchor.releaseCachedArrays()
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
      let resolvedDirectory = directory ?? (showContact ? model.directory : nil)
      let roomsIdentity = anchor.resolveRoomsIdentity(rooms)
      GeometryReader { proxy in
        let window = WindowMetrics.slots(
          itemCount: rooms.count,
          rowHeight: rowHeight,
          bounds: proxy.bounds(of: .scrollView),
          totalHeight: totalHeight,
          anchor: anchor
        )
        TopicWindowSlice(
          model: model,
          rooms: rooms,
          roomsIdentity: roomsIdentity,
          current: current,
          scale: scale,
          showContact: showContact,
          directory: resolvedDirectory,
          slots: window.slots,
          revision: window.revision,
          rowHeight: rowHeight
        ).equatable()
      }
      .frame(height: totalHeight, alignment: .top)
    }
  }
}
