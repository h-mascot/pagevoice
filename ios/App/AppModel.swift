import MediaPlayer
import PageVoiceCore
import SwiftUI
import Vision

@MainActor
final class AppModel: ObservableObject {
    static let engines: [EngineID] = [.system, .edge]

    @Published private(set) var library: Library
    @Published private(set) var currentID: UUID?
    @Published private(set) var sentences: [String] = []
    @Published private(set) var update = ReaderUpdate()
    @Published private(set) var loading: Set<UUID> = []
    @Published private(set) var isScanning = false
    @Published var problem: String?
    @Published var showsPlayer = false

    private let settings: AppSettings
    private let file: LibraryFile
    private let inbox: ShareInbox?
    private let reader: Reader
    private let loadArticle: (URL) async throws -> LoadedText
    private lazy var audio = AudioControls(model: self)
    private var wantsToPlay: UUID?
    private var restartsSentenceOnResume = false

    init(folder: URL = .documentsDirectory, inbox: ShareInbox? = SharedFolder.inbox, defaults: UserDefaults = .standard,
         players: [EngineID: SentencePlayer]? = nil, loadArticle: ((URL) async throws -> LoadedText)? = nil) {
        settings = AppSettings(defaults: defaults)
        file = LibraryFile(folder: folder)
        library = file.load()
        self.inbox = inbox
        self.loadArticle = loadArticle ?? { try await ArticleLoader().load($0) }
        reader = Reader(players: players ?? [.system: SystemVoicePlayer(), .edge: EdgePlayer()])
        reader.onUpdate = { [weak self] in self?.readerChanged($0) }
    }

    var current: SavedItem? { currentID.flatMap { library[$0] } }
    var isPlaying: Bool { update.phase == .playing || update.phase == .loading }

    // MARK: Adding

    func collectShared() {
        for item in inbox?.collect() ?? [] { add(item) }
        for item in library.items where item.needsLoading && item.error == nil { load(item.id) }
    }

    func add(text raw: String) {
        switch SharedText.parse(raw) {
        case .link(let url, let caption)?:
            let item = SavedItem(title: caption ?? url.host() ?? "Link", url: url, text: "")
            add(item)
            load(item.id)
        case .text(let text)?:
            add(SavedItem(title: makeTitle(fromText: text), text: text))
        case nil:
            problem = "There's no text to add."
        }
    }

    func add(pdf: URL) async {
        let allowed = pdf.startAccessingSecurityScopedResource()
        defer { if allowed { pdf.stopAccessingSecurityScopedResource() } }
        do {
            add(SavedItem(title: makeTitle(fromFileName: pdf.lastPathComponent), text: try await readPDF(at: pdf)))
        } catch { problem = error.localizedDescription }
    }

    // Scans are read out straight away: the page is in front of you.
    func add(scans: [ScannedImage]) async {
        guard !scans.isEmpty else { return }
        isScanning = true
        defer { isScanning = false }
        do {
            let text = try await recognizeScans(scans)
            let item = SavedItem(title: makeTitle(fromText: text), text: text)
            add(item)
            open(item.id)
            showsPlayer = true
        } catch { problem = error.localizedDescription }
    }

    func remove(_ id: UUID) {
        if id == currentID { stop() }
        if let pdf = library[id]?.pdfFile, let inbox { try? FileManager.default.removeItem(at: inbox.url(forPDF: pdf)) }
        change { $0.remove(id) }
    }

    private func add(_ item: SavedItem) { change { $0.add(item) } }

    private func change(_ edit: (inout Library) -> Void) {
        edit(&library)
        do { try file.save(library) } catch { problem = "Your list couldn't be saved. Check that your iPhone has free space." }
    }

    private func load(_ id: UUID) {
        guard let item = library[id], item.needsLoading, loading.insert(id).inserted else { return }
        change { $0.update(id) { $0.error = nil } }
        Task {
            defer { loading.remove(id) }
            do {
                let loaded: LoadedText
                let pdf = item.pdfFile.flatMap { inbox?.url(forPDF: $0) }
                if let pdf { loaded = LoadedText(title: nil, text: try await readPDF(at: pdf)) }
                else if let url = item.url { loaded = try await loadArticle(url) }
                else { throw ImportError.unreadablePDF }
                change { $0.update(id) {
                    $0.text = loaded.text
                    $0.title = loaded.title ?? $0.title
                    $0.pdfFile = nil
                } }
                if let pdf { try? FileManager.default.removeItem(at: pdf) }
                if wantsToPlay == id { play(id) }
            } catch {
                change { $0.update(id) { $0.error = error.localizedDescription } }
            }
        }
    }

    // MARK: Playing

    // Plays an item, loading it first if it is still only a link or a PDF.
    func open(_ id: UUID) {
        guard let item = library[id] else { return }
        if id == currentID, update.phase == .paused { return resume() }
        if id == currentID, isPlaying { return }
        if item.needsLoading {
            stop()
            currentID = id
            wantsToPlay = id
            audio.holdBackgroundTime()
            load(id)
        } else {
            play(id)
        }
    }

    func play(_ id: UUID, from position: Int? = nil) {
        guard let item = library[id], !item.text.isEmpty else { return }
        wantsToPlay = nil
        restartsSentenceOnResume = false
        if currentID != id || sentences.isEmpty { sentences = buildSentenceChunks(item.text).map(\.text) }
        currentID = id
        guard !sentences.isEmpty else {
            change { $0.update(id) { $0.error = "There's no text here to read." } }
            return
        }
        audio.activate()
        Task { await reader.read(item.text, engine: engine, voice: settings.voice(for: engine), speed: settings.speed, from: position ?? item.position) }
    }

    func togglePause() {
        if update.phase == .paused { resume() }
        else if isPlaying { reader.pause() }
        else if let currentID { open(currentID) }
    }

    func pause() { reader.pause() }

    func resume() {
        guard let currentID, !isPlaying else { return }
        // Speech doesn't reliably continue after a call, so start its sentence again.
        if restartsSentenceOnResume || update.phase != .paused { play(currentID, from: current?.position) } else { reader.resume() }
    }

    func skip(_ step: Int) {
        guard let currentID, !sentences.isEmpty else { return }
        play(currentID, from: min(sentences.count - 1, max(0, update.index + step)))
    }

    func stop() {
        wantsToPlay = nil
        reader.stop()
        currentID = nil
        sentences = []
        audio.deactivate()
    }

    func interruptionBegan() -> Bool {
        guard isPlaying else { return false }
        reader.pause()
        restartsSentenceOnResume = true
        return true
    }

    private func readerChanged(_ new: ReaderUpdate) {
        let moved = new.index != update.index || new.sentence != update.sentence
        update = new
        // A last word from the previous item can arrive after the next one has started.
        guard let id = currentID, new.phase != .idle, sentences.indices.contains(new.index), sentences[new.index] == new.sentence else { return }
        if moved { audio.holdBackgroundTime() }
        switch new.phase {
        case .loading, .playing:
            if library[id]?.position != new.index || library[id]?.finished == true { change { $0.setPosition(new.index, for: id) } }
        case .finished:
            change { $0.finish(id) }
            if let next = library.next(after: id) { open(next.id) }
        default: break
        }
        audio.showNowPlaying()
    }

    // MARK: Settings

    var engine: EngineID {
        get { Self.engines.contains(settings.engine) ? settings.engine : .system }
        set {
            objectWillChange.send()
            settings.engine = newValue
            voiceChanged()
        }
    }

    var voice: String? {
        get { settings.voice(for: engine) }
        set {
            objectWillChange.send()
            settings.setVoice(newValue, for: engine)
            voiceChanged()
        }
    }

    private func voiceChanged() {
        restartsSentenceOnResume = true
        if let currentID, isPlaying { play(currentID, from: update.index) }
    }

    var speed: Double {
        get { settings.speed }
        set {
            objectWillChange.send()
            settings.speed = newValue
            reader.speed = settings.speed
        }
    }

    var voices: [(id: String?, label: String)] {
        engine == .edge
            ? EdgeTTS.voices.map { ($0.id, $0.label) }
            : [(nil, "Best available")] + SystemVoicePlayer.availableVoices().map { ($0.identifier, "\($0.name) (\($0.language))") }
    }

    static func sample() -> AppModel {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let suite = "sample.\(UUID().uuidString)"
        let model = AppModel(folder: folder, inbox: SharedFolder.inbox, defaults: UserDefaults(suiteName: suite)!)
        model.add(SavedItem(title: "Why we listen", url: URL(string: "https://example.com/listen"), text: "Reading asks for your eyes. Listening gives them back. You can cook, walk or rest while the words carry on. This is the last sentence."))
        model.add(SavedItem(title: "A second piece", text: "The next item starts by itself. Then the list is done."))
        return model
    }
}
