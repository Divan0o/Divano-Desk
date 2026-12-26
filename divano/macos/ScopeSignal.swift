import Foundation

enum ScopeSignal {
  static func sample(_ waveform: String, at x: Double) -> Double {
    guard x.isFinite else {
      return 0.0
    }

    let rawPhase = x - floor(x)
    let phase = (rawPhase >= 1.0 || rawPhase < 0.0) ? 0.0 : rawPhase

    switch waveform {
    case "square":
      return phase < 0.5 ? 1.0 : -1.0
    case "sawtooth":
      return 2.0 * phase - 1.0
    case "noise":
      let bin = min(max(Int((phase * 64.0).rounded(.down)), 0), 63)
      return noiseValue(forBin: UInt64(bin))
    case "sine":
      return sin(phase * 2.0 * .pi)
    default:
      return sin(phase * 2.0 * .pi)
    }
  }

  private static func noiseValue(forBin bin: UInt64) -> Double {
    var z = bin &+ 0x9E37_79B9_7F4A_7C15
    z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
    z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
    z = z ^ (z >> 31)
    let unit = Double(z >> 11) * (1.0 / 9_007_199_254_740_992.0)
    return unit * 2.0 - 1.0
  }
}
