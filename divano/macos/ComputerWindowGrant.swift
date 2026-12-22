import AppKit

// The owner can reuse a read permission inside a single live run. No element
// contents, typed values, window names, or grants go to disk.
struct ComputerWindowGrant {
  let run: String
  let thread: String
  let app: String
  let pid: pid_t
  let window: AXUIElement
  let title: String
  let kind: ComputerAction
  let revision: UUID
  let until: TimeInterval

  init?(
    _ action: ComputerAction, _ view: ObservedWindow?, run: String, thread: String,
    revision: UUID, now: TimeInterval = ProcessInfo.processInfo.systemUptime
  ) {
    guard let view, view.run == run, UUID(uuidString: run) != nil, UUID(uuidString: thread) != nil,
      action == .inspect || action == .screenshot, !view.bundleId.isEmpty, view.pid > 0
    else { return nil }
    self.run = run
    self.thread = thread
    app = view.bundleId
    pid = view.pid
    window = view.panel
    title = view.title
    kind = action
    self.revision = revision
    until = now + 600
  }

  func covers(
    _ other: ComputerWindowGrant, now: TimeInterval = ProcessInfo.processInfo.systemUptime
  ) -> Bool {
    now < until && run == other.run && thread == other.thread && app == other.app
      && pid == other.pid && CFEqual(window, other.window) && title == other.title
      && kind == other.kind && revision == other.revision
  }
}
