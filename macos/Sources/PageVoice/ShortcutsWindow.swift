import AppKit
import PageVoiceCore
import SwiftUI

enum ShortcutAction: CaseIterable, Identifiable {
    case readSelection
    case readRegion

    var id: Self { self }

    var title: String {
        switch self {
        case .readSelection: return "Read selected text"
        case .readRegion: return "Read text in a screen region"
        }
    }
}

@MainActor
final class ShortcutsModel: ObservableObject {
    @Published var recording: ShortcutAction?
    @Published var error: String?
    @Published private(set) var revision = 0

    let settings: AppSettings
    var onChange: () -> Void = {}
    private var monitor: Any?

    init(settings: AppSettings) {
        self.settings = settings
    }

    func hotkey(for action: ShortcutAction) -> Hotkey {
        action == .readSelection ? settings.readSelectionHotkey : settings.readRegionHotkey
    }

    func startRecording(_ action: ShortcutAction) {
        stopRecording()
        recording = action
        error = nil
        HotkeyCenter.shared.suspendAll()
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            MainActor.assumeIsolated { self?.handle(event) }
            return nil
        }
    }

    func stopRecording() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
        recording = nil
        HotkeyCenter.shared.resumeAll()
    }

    func restoreDefaults() {
        stopRecording()
        settings.readSelectionHotkey = .defaultReadSelection
        settings.readRegionHotkey = .defaultReadRegion
        error = nil
        revision += 1
        onChange()
    }

    private func handle(_ event: NSEvent) {
        guard let action = recording else { return }
        let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        if event.keyCode == 53, flags.isDisjoint(with: [.command, .option, .control, .shift]) {
            error = nil
            stopRecording()
            return
        }
        var modifiers: HotkeyModifiers = []
        if flags.contains(.command) { modifiers.insert(.command) }
        if flags.contains(.option) { modifiers.insert(.option) }
        if flags.contains(.control) { modifiers.insert(.control) }
        if flags.contains(.shift) { modifiers.insert(.shift) }
        let candidate = Hotkey(keyCode: UInt32(event.keyCode), modifiers: modifiers)
        let other = hotkey(for: action == .readSelection ? .readRegion : .readSelection)
        let validation = validateHotkey(candidate, other: other)
        guard validation == .valid else {
            error = "\(candidate.displayString): \(validation.message)"
            return
        }
        if action == .readSelection { settings.readSelectionHotkey = candidate } else { settings.readRegionHotkey = candidate }
        error = nil
        revision += 1
        stopRecording()
        onChange()
    }
}

struct ShortcutsView: View {
    @ObservedObject var model: ShortcutsModel

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            ForEach(ShortcutAction.allCases) { action in
                HStack {
                    Text(action.title)
                    Spacer()
                    Button {
                        model.recording == action ? model.stopRecording() : model.startRecording(action)
                    } label: {
                        Text(model.recording == action ? "Type a shortcut…" : model.hotkey(for: action).displayString)
                            .frame(minWidth: 110)
                    }
                }
            }
            if let error = model.error {
                Text(error).font(.system(size: 11)).foregroundStyle(.red)
            } else {
                Text("Click a shortcut, then press the new keys. Esc cancels.")
                    .font(.system(size: 11)).foregroundStyle(.secondary)
            }
            HStack {
                Spacer()
                Button("Restore Defaults") { model.restoreDefaults() }
            }
        }
        .padding(20)
        .frame(width: 420)
        .id(model.revision)
    }
}

@MainActor
final class ShortcutsWindowController: NSObject, NSWindowDelegate {
    private let model: ShortcutsModel
    private var window: NSWindow?

    init(settings: AppSettings, onChange: @escaping () -> Void) {
        model = ShortcutsModel(settings: settings)
        super.init()
        model.onChange = onChange
    }

    func show() {
        if window == nil {
            let window = NSWindow(contentRect: .zero, styleMask: [.titled, .closable], backing: .buffered, defer: false)
            window.title = "PageVoice Shortcuts"
            window.contentView = NSHostingView(rootView: ShortcutsView(model: model))
            window.isReleasedWhenClosed = false
            window.delegate = self
            window.center()
            self.window = window
        }
        NSApp.activate(ignoringOtherApps: true)
        window?.makeKeyAndOrderFront(nil)
    }

    func windowWillClose(_ notification: Notification) {
        model.stopRecording()
    }
}
