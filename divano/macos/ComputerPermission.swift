import Foundation

// Only native owner controls change this preference. Read the persisted app
// domain so command-line defaults and imported conversations cannot opt in.
@MainActor final class ComputerPermission {
  enum Mode { case paused, ask, full }
  private let defaults: UserDefaults
  private let domain: String
  private let fullKey = "SineComputerContinuousV1"
  private let pauseKey = "SineComputerDisabled"
  private(set) var mode: Mode
  private(set) var revision = UUID()

  init(defaults: UserDefaults = .standard, domain: String = Bundle.main.bundleIdentifier ?? "") {
    self.defaults = defaults
    self.domain = domain
    let saved = defaults.persistentDomain(forName: domain) ?? [:]
    if saved[pauseKey] as? Bool == true {
      mode = .paused
    } else if !domain.isEmpty, saved[fullKey] as? String == "owner-approved-ordinary-apps-v1" {
      mode = .full
    } else {
      mode = .ask
    }
  }

  func pause() {
    revision = UUID()
    mode = .paused
    defaults.set(true, forKey: pauseKey)
    defaults.removeObject(forKey: fullKey)
  }

  func ask() {
    revision = UUID()
    mode = .ask
    defaults.removeObject(forKey: fullKey)
    defaults.set(false, forKey: pauseKey)
  }

  @discardableResult
  func enable(confirmed: Bool, revision expected: UUID) -> Bool {
    guard mode == .ask, !domain.isEmpty, confirmed, revision == expected else { return false }
    revision = UUID()
    defaults.set("owner-approved-ordinary-apps-v1", forKey: fullKey)
    mode = .full
    return true
  }

  func permitsExecution(revision expected: UUID, confirmedOnce: Bool) -> Bool {
    revision == expected && (mode == .full || (mode == .ask && confirmedOnce))
  }
}
