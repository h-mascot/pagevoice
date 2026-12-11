import Foundation

public enum ReaderPhase: Equatable, Sendable {
    case idle
    case loading
    case playing
    case paused
    case finished
    case failed
}

public struct ReaderUpdate: Equatable {
    public var phase: ReaderPhase = .idle
    public var sentence: String?
    public var index = 0
    public var total = 0
    public var wordRange: NSRange?
    public var notice: String?
    public var error: String?
    public var engine: EngineID = .system

    public init(phase: ReaderPhase = .idle, sentence: String? = nil, index: Int = 0, total: Int = 0,
                wordRange: NSRange? = nil, notice: String? = nil, error: String? = nil, engine: EngineID = .system) {
        self.phase = phase
        self.sentence = sentence
        self.index = index
        self.total = total
        self.wordRange = wordRange
        self.notice = notice
        self.error = error
        self.engine = engine
    }
}

@MainActor
public protocol SentencePlayer: AnyObject {
    func play(_ text: String, voice: String?, speed: Double, onWord: @escaping (NSRange) -> Void) async throws
    func prefetch(_ text: String, voice: String?, speed: Double)
    func pause()
    func resume()
    func stop()
}

@MainActor
public final class Reader {
    public static let fallbackEngine = EngineID.system

    public var onUpdate: ((ReaderUpdate) -> Void)?
    public private(set) var state = ReaderUpdate()
    public var speed: Double = 1
    public var isActive: Bool { [.loading, .playing, .paused].contains(state.phase) }

    private let players: [EngineID: SentencePlayer]
    private var generation = 0
    private var currentPlayer: SentencePlayer?
    private var paused = false
    private var held: CheckedContinuation<Void, Never>?

    public init(players: [EngineID: SentencePlayer]) {
        self.players = players
    }

    @discardableResult
    public func read(_ text: String, engine: EngineID, voice: String?, speed: Double, from start: Int = 0) async -> Bool {
        let chunks = buildSentenceChunks(text)
        guard !chunks.isEmpty else { return false }
        halt()
        generation += 1
        let token = generation
        self.speed = speed
        var engine = players[engine] == nil ? Self.fallbackEngine : engine
        var voice = voice
        var notice: String?
        let first = chunks.indices.contains(start) ? start : 0
        var index = first

        while index < chunks.count {
            await waitWhilePaused()
            guard token == generation, let player = players[engine] else { return true }
            currentPlayer = player
            let sentence = chunks[index].text
            publish(ReaderUpdate(phase: index == first ? .loading : .playing, sentence: sentence, index: index,
                                 total: chunks.count, notice: notice, engine: engine))
            if index + 1 < chunks.count {
                player.prefetch(chunks[index + 1].text, voice: voice, speed: self.speed)
            }
            do {
                try await player.play(sentence, voice: voice, speed: self.speed) { [weak self] range in
                    guard let self, token == self.generation else { return }
                    var update = self.state
                    update.wordRange = range
                    if update.phase == .loading { update.phase = .playing }
                    self.publish(update)
                }
                index += 1
            } catch {
                guard token == generation else { return true }
                if engine != Self.fallbackEngine, players[Self.fallbackEngine] != nil {
                    notice = "\(engine.displayName) unavailable — continuing with the \(Self.fallbackEngine.displayName)"
                    engine = Self.fallbackEngine
                    voice = nil
                    continue
                }
                var update = state
                update.phase = .failed
                update.error = error.localizedDescription
                publish(update)
                currentPlayer = nil
                return true
            }
        }
        await waitWhilePaused()
        guard token == generation else { return true }
        var done = state
        done.phase = .finished
        done.wordRange = nil
        publish(done)
        currentPlayer = nil
        return true
    }

    public func pause() {
        guard state.phase == .playing || state.phase == .loading else { return }
        paused = true
        currentPlayer?.pause()
        var update = state
        update.phase = .paused
        publish(update)
    }

    public func resume() {
        guard state.phase == .paused else { return }
        paused = false
        currentPlayer?.resume()
        var update = state
        update.phase = .playing
        publish(update)
        release()
    }

    public func togglePause() {
        state.phase == .paused ? resume() : pause()
    }

    public func stop() {
        halt()
        publish(ReaderUpdate())
    }

    private func halt() {
        generation += 1
        paused = false
        currentPlayer?.stop()
        currentPlayer = nil
        for player in players.values { player.stop() }
        release()
    }

    // A pause can land as a sentence ends, when the player has nothing left to pause.
    private func waitWhilePaused() async {
        if paused { await withCheckedContinuation { held = $0 } }
    }

    private func release() {
        held?.resume()
        held = nil
    }

    private func publish(_ update: ReaderUpdate) {
        var update = update
        if paused, update.phase == .playing || update.phase == .loading {
            update.phase = .paused
        }
        state = update
        onUpdate?(update)
    }
}
