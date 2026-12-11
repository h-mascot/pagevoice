import CoreGraphics
import Foundation

public enum EngineID: String, CaseIterable, Codable, Sendable {
    // Declaration order is the menu order: the offline default first.
    case system
    case edge
    case kokoro

    public var displayName: String {
        switch self {
        case .edge: return "Edge TTS"
        case .system:
            #if os(iOS)
            return "iPhone voice"
            #else
            return "macOS voice"
            #endif
        case .kokoro: return "Kokoro"
        }
    }
}

public final class AppSettings {
    // The contract default: the built-in macOS voice, so nothing leaves the Mac until the
    // user picks an online (Edge) or local-server (Kokoro) engine themselves.
    public static let defaultEngine: EngineID = .system
    public static let speedRange: ClosedRange<Double> = 0.5...3.0
    public static let speedStep = 0.25

    private let defaults: UserDefaults

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    public var engine: EngineID {
        get { defaults.string(forKey: "engine").flatMap(EngineID.init(rawValue:)) ?? Self.defaultEngine }
        set { defaults.set(newValue.rawValue, forKey: "engine") }
    }

    public var speed: Double {
        get { defaults.object(forKey: "speed") == nil ? 1.0 : Self.normalizedSpeed(defaults.double(forKey: "speed")) }
        set { defaults.set(Self.normalizedSpeed(newValue), forKey: "speed") }
    }

    public static func normalizedSpeed(_ value: Double) -> Double {
        let snapped = (value / speedStep).rounded() * speedStep
        return min(speedRange.upperBound, max(speedRange.lowerBound, snapped))
    }

    public static func speedLabel(_ value: Double) -> String {
        var text = String(format: "%.2f", value)
        while text.hasSuffix("0") { text.removeLast() }
        if text.hasSuffix(".") { text.removeLast() }
        return text + "×"
    }

    public func voice(for engine: EngineID) -> String? {
        defaults.string(forKey: "voice.\(engine.rawValue)") ?? Self.defaultVoice(for: engine)
    }

    public func setVoice(_ voice: String?, for engine: EngineID) {
        defaults.set(voice, forKey: "voice.\(engine.rawValue)")
    }

    public static func defaultVoice(for engine: EngineID) -> String? {
        switch engine {
        case .edge: return "en-GB-SoniaNeural"
        case .kokoro: return KokoroAPI.defaultVoice
        case .system: return nil
        }
    }

    public var readSelectionHotkey: Hotkey {
        get { hotkey(forKey: "hotkey.readSelection") ?? .defaultReadSelection }
        set { setHotkey(newValue, forKey: "hotkey.readSelection") }
    }

    public var readRegionHotkey: Hotkey {
        get { hotkey(forKey: "hotkey.readRegion") ?? .defaultReadRegion }
        set { setHotkey(newValue, forKey: "hotkey.readRegion") }
    }

    /// Where the user last dragged the reading overlay (bottom-left corner, global screen
    /// coordinates); nil means the default bottom-centre spot.
    public var overlayOrigin: CGPoint? {
        get {
            guard let pair = defaults.array(forKey: "overlay.origin") as? [Double], pair.count == 2,
                  pair.allSatisfy(\.isFinite) else { return nil }
            return CGPoint(x: pair[0], y: pair[1])
        }
        set {
            if let p = newValue { defaults.set([Double(p.x), Double(p.y)], forKey: "overlay.origin") }
            else { defaults.removeObject(forKey: "overlay.origin") }
        }
    }

    private func hotkey(forKey key: String) -> Hotkey? {
        defaults.data(forKey: key).flatMap { try? JSONDecoder().decode(Hotkey.self, from: $0) }
    }

    private func setHotkey(_ hotkey: Hotkey, forKey key: String) {
        defaults.set(try? JSONEncoder().encode(hotkey), forKey: key)
    }
}
