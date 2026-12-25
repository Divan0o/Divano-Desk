import SwiftUI

/// Keep a real, lazy scrollable list of all rows when focus can leave the viewport.
/// Keyboard mode can change in System Settings while the panel remains open.
#if SINE_CHECKS
  @MainActor enum TopicScrollMode { static var forceAccessible = false }
#endif

struct TopicScroller<Content: View>: View {
  @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
  @SineState private var keyboard = NSApplication.shared.isFullKeyboardAccessEnabled
  @ViewBuilder let content: (Bool) -> Content

  var body: some View {
    let useAccessible: Bool = {
      #if SINE_CHECKS
        if TopicScrollMode.forceAccessible { return true }
      #endif
      return voiceOver || keyboard
    }()
    Group {
      if useAccessible {
        ScrollView { LazyVStack(alignment: .leading, spacing: 8) { content(true) } }
      } else {
        ScrollView { VStack(alignment: .leading, spacing: 8) { content(false) } }
      }
    }.onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
      keyboard = NSApplication.shared.isFullKeyboardAccessEnabled
    }
  }
}

struct TopicRows: View {
  let model: SineSession
  let rooms: [SineItem]
  let current: String
  let scale: CGFloat
  let native: Bool
  var showContact = false
  private let pitch: CGFloat = 49

  var body: some View {
    if native || rooms.count <= 22 {
      ForEach(rooms) { room in link(room) }
    } else {
      GeometryReader { proxy in
        let viewport = proxy.bounds(of: .scrollView) ?? CGRect(x: 0, y: 0, width: 1, height: 680)
        let visibleHeight = viewport.height.isFinite && viewport.height > 0 ? viewport.height : 680
        let offsetY = viewport.minY.isFinite ? viewport.minY : 0
        let count = min(rooms.count, max(1, Int(ceil(visibleHeight / pitch))) + 6)
        let first = min(max(0, Int(offsetY / pitch) - 3), rooms.count - count)
        // Rebind only the visible slots synchronously inside the scroll viewport.
        // The link associates transient hover state with the topic, never the slot.
        VStack(alignment: .leading, spacing: 8) {
          ForEach(0..<count, id: \.self) { slot in link(rooms[first + slot]) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .offset(y: CGFloat(first) * pitch)
      }
      .frame(height: CGFloat(rooms.count) * pitch - 8, alignment: .top)
    }
  }

  private func link(_ room: SineItem) -> some View {
      HStack {
        ConversationLink(model: model, room: room, selected: room.id == current, scale: scale)
        if showContact, let contact = model.directory.byId[room["contact"]] {
          Text(verbatim: contact.name).font(.system(size: 14)).foregroundStyle(Ink.sub)
            .lineLimit(1)
        }
      }.frame(height: 41)

  }
}
