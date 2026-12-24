import SwiftUI

/// The two search sheets share the same 41pt single-line button. Keep the native
/// scroll extent exact while reusing a viewport of buttons across large jumps.
struct TopicRows: View {
  @ObservedObject var model: SineSession
  @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
  let rooms: [SineItem]
  var spacing: CGFloat = 10
  var showContact = false

  var body: some View {
    let pitch = 41 + spacing
    let current = model.state.id
    let scale = model.scale
    if voiceOver || NSApplication.shared.isFullKeyboardAccessEnabled || rooms.count <= 22 {
      LazyVStack(spacing: spacing) {
        ForEach(rooms) { room in link(room, current, scale) }
      }
    } else {
      GeometryReader { proxy in
        let viewport =
          proxy.bounds(of: .scrollView) ?? CGRect(x: 0, y: 0, width: proxy.size.width, height: 680)
        let count = min(rooms.count, max(1, Int(ceil(viewport.height / pitch))) + 4)
        let first = min(max(Int(viewport.minY / pitch) - 2, 0), rooms.count - count)
        VStack(spacing: spacing) {
          ForEach(0..<count, id: \.self) { slot in
            let room = rooms[first + slot]
            link(room, current, scale)
          }
        }.offset(y: CGFloat(first) * pitch)
      }.frame(height: max(0, CGFloat(rooms.count) * pitch - spacing))
    }
  }
  private func link(_ room: SineItem, _ current: String, _ scale: CGFloat) -> some View {
    HStack {
      ConversationLink(model: model, room: room, selected: room.id == current, scale: scale)
      if showContact, let contact = model.directory.byId[room["contact"]] {
        Text(verbatim: contact.name).font(.system(size: 14)).foregroundStyle(Ink.sub)
          .lineLimit(1)
      }
    }
  }
}
