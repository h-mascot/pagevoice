import AppKit
import PageVoiceCore

@MainActor
final class AppController: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private enum HotkeyID: UInt32 {
        case readSelection = 1
        case readRegion = 2
    }

    private let settings = AppSettings()
    private lazy var overlay = OverlayController(settings: settings)
    private lazy var reader = Reader(players: [.edge: EdgePlayer(), .system: SystemVoicePlayer(), .kokoro: KokoroPlayer()])
    private lazy var shortcuts = ShortcutsWindowController(settings: settings) { [weak self] in self?.registerHotkeys() }
    private var statusItem: NSStatusItem?
    private var lastReadText: String?
    private var kokoroVoices: [String]?
    private var busy = false
    private var unavailableHotkeys: Set<UInt32> = []

    func applicationDidFinishLaunching(_ notification: Notification) {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        item.button?.image = NSImage(systemSymbolName: "waveform", accessibilityDescription: "PageVoice")
        let menu = NSMenu()
        menu.delegate = self
        item.menu = menu
        statusItem = item

        reader.onUpdate = { [weak self] update in self?.overlay.show(update) }
        overlay.model.speed = settings.speed
        overlay.model.onTogglePause = { [weak self] in self?.reader.togglePause() }
        overlay.model.onStop = { [weak self] in self?.reader.stop() }
        overlay.model.onClose = { [weak self] in
            self?.reader.stop()
            self?.overlay.hide()
        }
        overlay.model.onSpeed = { [weak self] speed in self?.setSpeed(speed) }

        registerHotkeys()
        refreshKokoroVoices()
    }

    // MARK: Actions

    @objc func readSelection() {
        guard !busy else { return }
        guard Permission.accessibility.isGranted else {
            Permission.accessibility.explainAndRequest()
            return
        }
        busy = true
        Task {
            defer { busy = false }
            let text = await SelectionCapture.selectedText()
            if reader.isActive {
                guard let text, text != lastReadText else {
                    reader.stop()
                    return
                }
                start(text)
                return
            }
            guard let text else {
                overlay.flash("No text selected")
                return
            }
            start(text)
        }
    }

    @objc func readRegion() {
        guard !busy else { return }
        guard Permission.screenRecording.isGranted else {
            Permission.screenRecording.explainAndRequest()
            return
        }
        busy = true
        Task {
            defer { busy = false }
            guard let url = await RegionOCR.captureRegion() else { return }
            defer { try? FileManager.default.removeItem(at: url) }
            overlay.showProgress("Reading text…")
            let text = (try? await RegionOCR.recognizeText(in: url)) ?? ""
            guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                overlay.flash("No text found")
                return
            }
            start(text)
        }
    }

    @objc func readClipboard() {
        guard let text = NSPasteboard.general.string(forType: .string),
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            overlay.flash("The clipboard has no text")
            return
        }
        start(text)
    }

    @objc func togglePause() { reader.togglePause() }
    @objc func stop() { reader.stop() }
    @objc func showShortcuts() { shortcuts.show() }
    @objc func resetOverlayPosition() { overlay.resetPosition() }

    private func start(_ text: String) {
        lastReadText = text
        let engine = settings.engine
        Task {
            let started = await reader.read(text, engine: engine, voice: settings.voice(for: engine), speed: settings.speed)
            if !started { overlay.flash("No text to read") }
        }
    }

    private func setSpeed(_ speed: Double) {
        settings.speed = speed
        reader.speed = settings.speed
        overlay.model.speed = settings.speed
    }

    private func registerHotkeys() {
        let center = HotkeyCenter.shared
        unavailableHotkeys = []
        if !center.register(id: HotkeyID.readSelection.rawValue, hotkey: settings.readSelectionHotkey, handler: { [weak self] in self?.readSelection() }) {
            unavailableHotkeys.insert(HotkeyID.readSelection.rawValue)
        }
        if !center.register(id: HotkeyID.readRegion.rawValue, hotkey: settings.readRegionHotkey, handler: { [weak self] in self?.readRegion() }) {
            unavailableHotkeys.insert(HotkeyID.readRegion.rawValue)
        }
    }

    private func refreshKokoroVoices() {
        Task { kokoroVoices = await KokoroAPI.probeVoices() }
    }

    // MARK: Menu

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        menu.addItem(item("Read Selection  \(shortcutLabel(settings.readSelectionHotkey, .readSelection))", #selector(readSelection)))
        menu.addItem(item("Read Screen Region  \(shortcutLabel(settings.readRegionHotkey, .readRegion))", #selector(readRegion)))
        menu.addItem(item("Read Clipboard", #selector(readClipboard)))
        if reader.isActive {
            menu.addItem(item(reader.state.phase == .paused ? "Resume" : "Pause", #selector(togglePause)))
            menu.addItem(item("Stop", #selector(stop)))
        }
        menu.addItem(.separator())
        menu.addItem(submenu("Voice Engine", engineItems()))
        menu.addItem(submenu("Voice", voiceItems()))
        menu.addItem(submenu("Speed", speedItems()))
        menu.addItem(.separator())
        menu.addItem(item("Keyboard Shortcuts…", #selector(showShortcuts)))
        if settings.overlayOrigin != nil {
            menu.addItem(item("Reset Player Position", #selector(resetOverlayPosition)))
        }
        menu.addItem(submenu("Permissions", permissionItems()))
        menu.addItem(.separator())
        let quit = NSMenuItem(title: "Quit PageVoice", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        menu.addItem(quit)
        refreshKokoroVoices()
    }

    private func shortcutLabel(_ hotkey: Hotkey, _ id: HotkeyID) -> String {
        unavailableHotkeys.contains(id.rawValue) ? "\(hotkey.displayString) (in use by another app)" : hotkey.displayString
    }

    private func item(_ title: String, _ action: Selector, checked: Bool = false, represented: Any? = nil) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
        item.target = self
        item.state = checked ? .on : .off
        item.representedObject = represented
        return item
    }

    private func submenu(_ title: String, _ items: [NSMenuItem]) -> NSMenuItem {
        let parent = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        let menu = NSMenu()
        items.forEach(menu.addItem)
        parent.submenu = menu
        return parent
    }

    private func engineItems() -> [NSMenuItem] {
        EngineID.allCases.map { engine in
            var title = engine.displayName
            if engine == .edge { title += " (free, online)" }
            if engine == .system { title += " (offline)" }
            if engine == .kokoro { title += kokoroVoices == nil ? " (not running)" : " (local server)" }
            return item(title, #selector(chooseEngine(_:)), checked: settings.engine == engine, represented: engine.rawValue)
        }
    }

    private func voiceItems() -> [NSMenuItem] {
        let engine = settings.engine
        let current = settings.voice(for: engine)
        let choices: [(id: String?, label: String)]
        switch engine {
        case .edge:
            choices = EdgeTTS.voices.map { ($0.id, $0.label) }
        case .system:
            choices = [(nil, "System default")] + SystemVoicePlayer.availableVoices().map { ($0.identifier, "\($0.name) (\($0.language))") }
        case .kokoro:
            let voices = (kokoroVoices?.isEmpty == false ? kokoroVoices! : [KokoroAPI.defaultVoice])
            choices = voices.map { ($0, $0) }
        }
        return choices.map { choice in
            item(choice.label, #selector(chooseVoice(_:)), checked: choice.id == current, represented: choice.id ?? "")
        }
    }

    private func speedItems() -> [NSMenuItem] {
        stride(from: AppSettings.speedRange.lowerBound, through: AppSettings.speedRange.upperBound, by: AppSettings.speedStep).map { speed in
            item(AppSettings.speedLabel(speed), #selector(chooseSpeed(_:)), checked: speed == settings.speed, represented: speed)
        }
    }

    private func permissionItems() -> [NSMenuItem] {
        [Permission.accessibility, Permission.screenRecording].map { permission in
            let title = permission.isGranted ? "\(permission.title): Allowed" : "\(permission.title): Not allowed — Open Settings…"
            return item(title, #selector(openPermission(_:)), checked: permission.isGranted,
                        represented: permission == .accessibility ? "accessibility" : "screenRecording")
        }
    }

    @objc private func chooseEngine(_ sender: NSMenuItem) {
        guard let raw = sender.representedObject as? String, let engine = EngineID(rawValue: raw) else { return }
        settings.engine = engine
    }

    @objc private func chooseVoice(_ sender: NSMenuItem) {
        let raw = sender.representedObject as? String ?? ""
        settings.setVoice(raw.isEmpty ? nil : raw, for: settings.engine)
    }

    @objc private func chooseSpeed(_ sender: NSMenuItem) {
        guard let speed = sender.representedObject as? Double else { return }
        setSpeed(speed)
    }

    @objc private func openPermission(_ sender: NSMenuItem) {
        let permission: Permission = sender.representedObject as? String == "accessibility" ? .accessibility : .screenRecording
        permission.request()
    }
}
