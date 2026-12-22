import Foundation

// Only native owner controls change this preference. Read the persisted app
// domain so command-line defaults and imported conversations cannot opt in.
@MainActor final class ComputerPermission {
  enum Mode { case paused, ask, full }
  private let defaults: UserDefaults
  private let domain: String
  private let fullKey = "SineComputerContinuousV1"
  private let flightKey = "SineComputerAwaitingReceiptV1"
  private(set) var pending: String?
  private(set) var needsCheck = false
  private let pauseKey = "SineComputerDisabled"
  private(set) var mode: Mode
  private(set) var revision = UUID()

  init(defaults: UserDefaults = .standard, domain: String = Bundle.main.bundleIdentifier ?? "") {
    self.defaults = defaults
    self.domain = domain
    let saved = defaults.persistentDomain(forName: domain) ?? [:]
    if saved[flightKey] != nil {
      needsCheck = true
      mode = .paused
      defaults.set(true, forKey: pauseKey)
      defaults.removeObject(forKey: fullKey)
    } else if saved[pauseKey] as? Bool == true {
      mode = .paused
    } else if !domain.isEmpty, saved[fullKey] as? String == "owner-approved-ordinary-apps-v1" {
      mode = .full
    } else {
      mode = .ask
    }
  }

  // Before the first possible side effect, persist only its random request ID.
  // The existing pause bit also protects a rollback to an older app.
  func beginAction(_ id: String, revision expected: UUID) -> Bool {
    guard UUID(uuidString: id) != nil, !domain.isEmpty, pending == nil, !needsCheck,
      revision == expected, mode != .paused
    else { return false }
    defaults.set(true, forKey: pauseKey)
    defaults.set(id, forKey: flightKey)
    pending = id
    guard defaults.synchronize(),
      let saved = defaults.persistentDomain(forName: domain),
      saved[flightKey] as? String == id, saved[pauseKey] as? Bool == true
    else {
      pause()
      return false
    }
    return true
  }

  func acknowledge(_ id: String) {
    guard pending == id, !needsCheck, mode != .paused else { return }
    defaults.removeObject(forKey: flightKey)
    defaults.set(false, forKey: pauseKey)
    guard defaults.synchronize() else {
      defaults.set(id, forKey: flightKey)
      pause()
      return
    }
    pending = nil
  }

  func pause() {
    if pending != nil { needsCheck = true }
    pending = nil
    revision = UUID()
    mode = .paused
    defaults.set(true, forKey: pauseKey)
    defaults.removeObject(forKey: fullKey)
  }

  func ask(checked: Bool = false) {
    guard pending == nil, !needsCheck || checked else { return }
    if needsCheck {
      defaults.removeObject(forKey: flightKey)
      needsCheck = false
    }
    revision = UUID()
    mode = .ask
    defaults.removeObject(forKey: fullKey)
    defaults.set(false, forKey: pauseKey)
  }

  @discardableResult
  func enable(confirmed: Bool, revision expected: UUID) -> Bool {
    guard mode == .ask, !needsCheck, pending == nil, !domain.isEmpty, confirmed,
      revision == expected
    else { return false }
    revision = UUID()
    defaults.set("owner-approved-ordinary-apps-v1", forKey: fullKey)
    mode = .full
    return true
  }

  func permitsExecution(revision expected: UUID, confirmedOnce: Bool) -> Bool {
    revision == expected && (mode == .full || (mode == .ask && confirmedOnce))
  }
}
