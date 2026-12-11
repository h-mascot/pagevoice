import AVFoundation
import Foundation

public enum PlayerError: Error, LocalizedError {
    case undecodableAudio
    case stopped

    public var errorDescription: String? {
        switch self {
        case .undecodableAudio: return "The voice returned audio that could not be played"
        case .stopped: return "Stopped"
        }
    }
}

@MainActor
final class AudioClipPlayer: NSObject, AVAudioPlayerDelegate {
    private var player: AVAudioPlayer?
    private var continuation: CheckedContinuation<Void, Error>?
    private var timer: Timer?
    private var paused = false

    func play(_ data: Data, onTime: @escaping (Double) -> Void) async throws {
        stopCurrent()
        guard let player = try? AVAudioPlayer(data: data) else { throw PlayerError.undecodableAudio }
        self.player = player
        player.delegate = self
        player.prepareToPlay()
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            self.continuation = continuation
            if !paused { player.play() }
            timer = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let player = self?.player, player.isPlaying else { return }
                    onTime(player.currentTime)
                }
            }
        }
    }

    func pause() {
        paused = true
        player?.pause()
    }

    func resume() {
        paused = false
        player?.play()
    }

    func stop() {
        paused = false
        stopCurrent()
    }

    private func stopCurrent() {
        player?.stop()
        player = nil
        finish(.failure(PlayerError.stopped))
    }

    private func finish(_ result: Result<Void, Error>) {
        timer?.invalidate()
        timer = nil
        let pending = continuation
        continuation = nil
        pending?.resume(with: result)
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in
            guard player === self.player else { return }
            self.player = nil
            finish(flag ? .success(()) : .failure(PlayerError.undecodableAudio))
        }
    }

    nonisolated func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        Task { @MainActor in
            guard player === self.player else { return }
            self.player = nil
            finish(.failure(error ?? PlayerError.undecodableAudio))
        }
    }
}

@MainActor
private final class Prefetcher<Value: Sendable> {
    private var key: String?
    private var task: Task<Value, Error>?

    func start(key: String, _ work: @escaping @Sendable () async throws -> Value) {
        guard key != self.key else { return }
        task?.cancel()
        self.key = key
        task = Task { try await work() }
    }

    func take(key: String, _ work: @escaping @Sendable () async throws -> Value) -> Task<Value, Error> {
        if key == self.key, let task {
            self.key = nil
            self.task = nil
            return task
        }
        return Task { try await work() }
    }

    func cancel() {
        task?.cancel()
        task = nil
        key = nil
    }
}

@MainActor
public final class EdgePlayer: SentencePlayer {
    private let clip = AudioClipPlayer()
    private let prefetcher = Prefetcher<EdgeSynthesis>()
    private var inFlight: Task<EdgeSynthesis, Error>?

    public init() {}

    private static func key(_ text: String, _ voice: String, _ speed: Double) -> String { "\(voice)|\(speed)|\(text)" }

    public func prefetch(_ text: String, voice: String?, speed: Double) {
        let voice = voice ?? AppSettings.defaultVoice(for: .edge)!
        prefetcher.start(key: Self.key(text, voice, speed)) {
            try await EdgeTTS.synthesize(text: text, voice: voice, speed: speed)
        }
    }

    public func play(_ text: String, voice: String?, speed: Double, onWord: @escaping (NSRange) -> Void) async throws {
        let voice = voice ?? AppSettings.defaultVoice(for: .edge)!
        let task = prefetcher.take(key: Self.key(text, voice, speed)) {
            try await EdgeTTS.synthesize(text: text, voice: voice, speed: speed)
        }
        inFlight = task
        let synthesis = try await task.value
        guard inFlight == task else { throw PlayerError.stopped }
        inFlight = nil
        let timeline = WordTimeline(sentence: text, words: synthesis.words)
        var last: NSRange?
        try await clip.play(synthesis.audio) { time in
            guard let range = timeline.range(at: time), range != last else { return }
            last = range
            onWord(range)
        }
    }

    public func pause() { clip.pause() }
    public func resume() { clip.resume() }

    public func stop() {
        inFlight?.cancel()
        inFlight = nil
        prefetcher.cancel()
        clip.stop()
    }
}

@MainActor
public final class KokoroPlayer: SentencePlayer {
    private let clip = AudioClipPlayer()
    private let prefetcher = Prefetcher<Data>()
    private var inFlight: Task<Data, Error>?

    public init() {}

    private static func key(_ text: String, _ voice: String, _ speed: Double) -> String { "\(voice)|\(speed)|\(text)" }

    public func prefetch(_ text: String, voice: String?, speed: Double) {
        let voice = voice ?? KokoroAPI.defaultVoice
        prefetcher.start(key: Self.key(text, voice, speed)) {
            try await KokoroAPI.synthesize(voice: voice, text: text, speed: speed)
        }
    }

    public func play(_ text: String, voice: String?, speed: Double, onWord: @escaping (NSRange) -> Void) async throws {
        let voice = voice ?? KokoroAPI.defaultVoice
        let task = prefetcher.take(key: Self.key(text, voice, speed)) {
            try await KokoroAPI.synthesize(voice: voice, text: text, speed: speed)
        }
        inFlight = task
        let audio = try await task.value
        guard inFlight == task else { throw PlayerError.stopped }
        inFlight = nil
        try await clip.play(audio) { _ in }
    }

    public func pause() { clip.pause() }
    public func resume() { clip.resume() }

    public func stop() {
        inFlight?.cancel()
        inFlight = nil
        prefetcher.cancel()
        clip.stop()
    }
}

@MainActor
public final class SystemVoicePlayer: NSObject, SentencePlayer, AVSpeechSynthesizerDelegate {
    private let synthesizer = AVSpeechSynthesizer()
    private var continuation: CheckedContinuation<Void, Error>?
    private var onWord: ((NSRange) -> Void)?
    private var utterance: AVSpeechUtterance?
    private var paused = false

    public override init() {
        super.init()
        synthesizer.delegate = self
    }

    public static func availableVoices() -> [AVSpeechSynthesisVoice] {
        let language = Locale.current.language.languageCode?.identifier ?? "en"
        return AVSpeechSynthesisVoice.speechVoices()
            .filter { $0.language.hasPrefix(language) && !$0.voiceTraits.contains(.isNoveltyVoice) }
            .sorted { ($0.quality.rawValue, $1.name) > ($1.quality.rawValue, $0.name) }
    }

    // AVSpeechUtteranceDefaultSpeechRate sounds like 1x; the maximum rate sounds like roughly 3x.
    public static func utteranceRate(speed: Double) -> Float {
        let rate = Double(AVSpeechUtteranceDefaultSpeechRate) + (speed - 1) * 0.25
        return Float(min(Double(AVSpeechUtteranceMaximumSpeechRate), max(Double(AVSpeechUtteranceMinimumSpeechRate), rate)))
    }

    public func prefetch(_ text: String, voice: String?, speed: Double) {}

    public func play(_ text: String, voice: String?, speed: Double, onWord: @escaping (NSRange) -> Void) async throws {
        stop()
        let utterance = AVSpeechUtterance(string: text)
        utterance.rate = Self.utteranceRate(speed: speed)
        if let voice, let chosen = AVSpeechSynthesisVoice(identifier: voice) {
            utterance.voice = chosen
        } else {
            utterance.voice = Self.availableVoices().first ?? AVSpeechSynthesisVoice(language: Locale.current.identifier)
        }
        self.utterance = utterance
        self.onWord = onWord
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            self.continuation = continuation
            synthesizer.speak(utterance)
        }
    }

    public func pause() {
        paused = true
        synthesizer.pauseSpeaking(at: .word)
    }

    public func resume() {
        paused = false
        synthesizer.continueSpeaking()
    }

    public func stop() {
        paused = false
        utterance = nil
        onWord = nil
        synthesizer.stopSpeaking(at: .immediate)
        finish(.failure(PlayerError.stopped))
    }

    private func finish(_ result: Result<Void, Error>) {
        let pending = continuation
        continuation = nil
        pending?.resume(with: result)
    }

    // Pausing does nothing until speech has begun.
    public nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didStart utterance: AVSpeechUtterance) {
        Task { @MainActor in
            if paused, utterance === self.utterance { self.synthesizer.pauseSpeaking(at: .immediate) }
        }
    }

    public nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, willSpeakRangeOfSpeechString characterRange: NSRange, utterance: AVSpeechUtterance) {
        Task { @MainActor in
            guard utterance === self.utterance else { return }
            onWord?(characterRange)
        }
    }

    public nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in
            guard utterance === self.utterance else { return }
            self.utterance = nil
            finish(.success(()))
        }
    }
}
