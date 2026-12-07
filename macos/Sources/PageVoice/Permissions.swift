import AppKit
import ApplicationServices

@MainActor
enum Permission {
    case accessibility
    case screenRecording

    var isGranted: Bool {
        switch self {
        case .accessibility: return AXIsProcessTrusted()
        case .screenRecording: return CGPreflightScreenCaptureAccess()
        }
    }

    var title: String {
        switch self {
        case .accessibility: return "Accessibility"
        case .screenRecording: return "Screen Recording"
        }
    }

    var settingsURL: URL {
        switch self {
        case .accessibility: return URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")!
        case .screenRecording: return URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")!
        }
    }

    private var explanation: String {
        switch self {
        case .accessibility:
            return "To read the text you've selected in other apps, PageVoice needs Accessibility access. It only reads the selection when you press the shortcut.\n\nTurn on PageVoice in System Settings → Privacy & Security → Accessibility, then press the shortcut again."
        case .screenRecording:
            return "To read text in a part of the screen, PageVoice needs Screen Recording access. The capture is read on this Mac and deleted straight away.\n\nTurn on PageVoice in System Settings → Privacy & Security → Screen Recording. macOS may ask you to reopen PageVoice."
        }
    }

    // Registers the app in the matching Settings list so the user only has to flip a switch.
    func request() {
        switch self {
        case .accessibility:
            _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
        case .screenRecording:
            _ = CGRequestScreenCaptureAccess()
        }
        NSWorkspace.shared.open(settingsURL)
    }

    func explainAndRequest() {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = "PageVoice needs \(title) access"
        alert.informativeText = explanation
        alert.addButton(withTitle: "Open System Settings")
        alert.addButton(withTitle: "Not Now")
        if alert.runModal() == .alertFirstButtonReturn { request() }
    }
}
