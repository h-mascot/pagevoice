import AppKit
import PageVoiceCore

// Headless modes for smoke-testing the engines and OCR from a terminal:
//   PageVoice --say "text" [--engine edge|system|kokoro] [--voice id] [--speed 1.5]
//   PageVoice --ocr /path/to/image.png
let arguments = CommandLine.arguments

func argument(_ name: String) -> String? {
    guard let index = arguments.firstIndex(of: name), index + 1 < arguments.count else { return nil }
    return arguments[index + 1]
}

if let text = argument("--say") {
    let engine = EngineID(rawValue: argument("--engine") ?? AppSettings.defaultEngine.rawValue) ?? AppSettings.defaultEngine
    Task { @MainActor in
        let reader = Reader(players: [.edge: EdgePlayer(), .system: SystemVoicePlayer(), .kokoro: KokoroPlayer()])
        var words = 0
        reader.onUpdate = { update in
            if update.wordRange != nil { words += 1; return }
            print("[\(update.engine.rawValue)] \(update.phase) \(update.index + 1)/\(update.total) \(update.sentence ?? "")\(update.notice.map { " — \($0)" } ?? "")\(update.error.map { " — error: \($0)" } ?? "")")
        }
        let started = await reader.read(text, engine: engine, voice: argument("--voice"), speed: Double(argument("--speed") ?? "1") ?? 1)
        print(started ? "word updates: \(words)" : "nothing to read")
        exit(reader.state.phase == .finished ? 0 : 1)
    }
    RunLoop.main.run()
} else if let path = argument("--ocr") {
    Task {
        do {
            print(try await RegionOCR.recognizeText(in: URL(fileURLWithPath: path)))
            exit(0)
        } catch {
            print("OCR failed: \(error)")
            exit(1)
        }
    }
    RunLoop.main.run()
} else {
    MainActor.assumeIsolated {
        let app = NSApplication.shared
        let controller = AppController()
        app.delegate = controller
        app.setActivationPolicy(.accessory)
        app.run()
    }
}
