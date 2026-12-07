import Foundation

public struct HotkeyModifiers: OptionSet, Codable, Hashable, Sendable {
    public let rawValue: UInt32
    public init(rawValue: UInt32) { self.rawValue = rawValue }

    public static let command = HotkeyModifiers(rawValue: 1 << 0)
    public static let option = HotkeyModifiers(rawValue: 1 << 1)
    public static let control = HotkeyModifiers(rawValue: 1 << 2)
    public static let shift = HotkeyModifiers(rawValue: 1 << 3)
}

public struct Hotkey: Codable, Hashable, Sendable {
    public let keyCode: UInt32
    public let modifiers: HotkeyModifiers

    public init(keyCode: UInt32, modifiers: HotkeyModifiers) {
        self.keyCode = keyCode
        self.modifiers = modifiers
    }

    public static let defaultReadSelection = Hotkey(keyCode: 53, modifiers: [.option])
    public static let defaultReadRegion = Hotkey(keyCode: 31, modifiers: [.option, .shift])

    public var keyName: String? { hotkeyKeyNames[keyCode] }

    public var displayString: String {
        var symbols = ""
        if modifiers.contains(.control) { symbols += "⌃" }
        if modifiers.contains(.option) { symbols += "⌥" }
        if modifiers.contains(.shift) { symbols += "⇧" }
        if modifiers.contains(.command) { symbols += "⌘" }
        return symbols + (keyName ?? "?")
    }
}

public enum HotkeyValidation: Equatable {
    case valid
    case needsModifier
    case duplicate
    case unsupportedKey

    public var message: String {
        switch self {
        case .valid: return ""
        case .needsModifier: return "Use at least one of ⌘, ⌥ or ⌃ so the shortcut doesn't block typing."
        case .duplicate: return "That shortcut is already used by the other PageVoice action."
        case .unsupportedKey: return "That key can't be used for a shortcut."
        }
    }
}

public func validateHotkey(_ hotkey: Hotkey, other: Hotkey?) -> HotkeyValidation {
    guard hotkey.keyName != nil else { return .unsupportedKey }
    guard !hotkey.modifiers.isDisjoint(with: [.command, .option, .control]) else { return .needsModifier }
    if let other, other == hotkey { return .duplicate }
    return .valid
}

let hotkeyKeyNames: [UInt32: String] = [
    0: "A", 1: "S", 2: "D", 3: "F", 4: "H", 5: "G", 6: "Z", 7: "X", 8: "C", 9: "V", 11: "B",
    12: "Q", 13: "W", 14: "E", 15: "R", 16: "Y", 17: "T", 18: "1", 19: "2", 20: "3", 21: "4",
    22: "6", 23: "5", 24: "=", 25: "9", 26: "7", 27: "-", 28: "8", 29: "0", 30: "]", 31: "O",
    32: "U", 33: "[", 34: "I", 35: "P", 36: "↩", 37: "L", 38: "J", 39: "'", 40: "K", 41: ";",
    42: "\\", 43: ",", 44: "/", 45: "N", 46: "M", 47: ".", 48: "⇥", 49: "Space", 50: "`",
    51: "⌫", 53: "⎋",
    122: "F1", 120: "F2", 99: "F3", 118: "F4", 96: "F5", 97: "F6", 98: "F7", 100: "F8",
    101: "F9", 109: "F10", 103: "F11", 111: "F12",
    123: "←", 124: "→", 125: "↓", 126: "↑",
]
