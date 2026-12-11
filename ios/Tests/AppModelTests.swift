import PageVoiceCore
import XCTest
@testable import PageVoicePhone

@MainActor
final class FakePlayer: SentencePlayer {
    var spoken: [String] = []
    var speeds: [Double] = []
    var failing = false
    var holds = false
    private var waiting: CheckedContinuation<Void, Error>?

    func play(_ text: String, voice: String?, speed: Double, onWord: @escaping (NSRange) -> Void) async throws {
        if failing { throw URLError(.notConnectedToInternet) }
        spoken.append(text)
        speeds.append(speed)
        onWord(NSRange(location: 0, length: 2))
        if holds { try await withCheckedThrowingContinuation { waiting = $0 } } else { await Task.yield() }
    }

    func finishSentence() {
        waiting?.resume()
        waiting = nil
    }

    func prefetch(_ text: String, voice: String?, speed: Double) {}
    func pause() {}
    func resume() {}
    func stop() {
        waiting?.resume(throwing: CancellationError())
        waiting = nil
    }
}

@MainActor
final class AppModelTests: XCTestCase {
    private let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    private let suite = "tests.\(UUID().uuidString)"
    private let phone = FakePlayer()
    private let edge = FakePlayer()
    private var pages: [URL: Result<LoadedText, ImportError>] = [:]
    private lazy var inbox = ShareInbox(folder: folder.appendingPathComponent("Inbox"))

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: folder)
        UserDefaults().removePersistentDomain(forName: suite)
    }

    private func makeModel() -> AppModel {
        AppModel(folder: folder, inbox: inbox, defaults: UserDefaults(suiteName: suite)!, players: [.system: phone, .edge: edge]) { [unowned self] url in
            try await Task.sleep(for: .milliseconds(50))
            return try (self.pages[url] ?? .failure(.noArticle)).get()
        }
    }

    private func wait(_ what: String, _ condition: () -> Bool) async {
        for _ in 0..<150 {
            if condition() { return }
            try? await Task.sleep(for: .milliseconds(20))
        }
        XCTFail("Timed out waiting for: \(what)")
    }

    func testItemsPlayOneAfterAnotherAndAreMarkedFinished() async {
        let model = makeModel()
        model.add(text: "One. Two.")
        model.add(text: "Three.")
        model.open(model.library.items[0].id)
        await wait("both items to finish") { model.library.items.allSatisfy(\.finished) }
        XCTAssertEqual(phone.spoken, ["One.", "Two.", "Three."])
    }

    func testListeningContinuesFromWhereItStoppedAfterARestart() async {
        phone.holds = true
        let model = makeModel()
        model.add(text: "One. Two. Three.")
        model.open(model.library.items[0].id)
        await wait("the first sentence") { phone.spoken.count == 1 }
        phone.finishSentence()
        await wait("the second sentence") { phone.spoken.count == 2 }
        model.stop()
        XCTAssertNil(model.currentID)

        let reopened = makeModel()
        XCTAssertEqual(reopened.library.items[0].position, 1)
        reopened.open(reopened.library.items[0].id)
        await wait("reading to continue") { phone.spoken.count == 3 }
        XCTAssertEqual(phone.spoken, ["One.", "Two.", "Two."])
        XCTAssertEqual(reopened.update.total, 3)
    }

    func testSkippingMovesBySentenceAndStaysInRange() async {
        phone.holds = true
        let model = makeModel()
        model.add(text: "One. Two.")
        model.open(model.library.items[0].id)
        await wait("start") { phone.spoken == ["One."] }
        model.skip(1)
        await wait("skip") { phone.spoken == ["One.", "Two."] }
        model.skip(1)
        await wait("stay on the last") { phone.spoken == ["One.", "Two.", "Two."] }
        model.skip(-9)
        await wait("back to the first") { phone.spoken.last == "One." }
    }

    func testACallPausesAndTheSentenceStartsAgainAfterwards() async {
        phone.holds = true
        let model = makeModel()
        model.add(text: "One. Two.")
        model.open(model.library.items[0].id)
        await wait("start") { model.isPlaying && phone.spoken.count == 1 }
        XCTAssertTrue(model.interruptionBegan())
        XCTAssertEqual(model.update.phase, .paused)
        XCTAssertFalse(model.interruptionBegan())
        model.resume()
        await wait("the sentence again") { phone.spoken == ["One.", "One."] }
        XCTAssertTrue(model.isPlaying)
    }

    func testEdgeFailureCarriesOnInTheIPhoneVoice() async {
        edge.failing = true
        let model = makeModel()
        model.engine = .edge
        model.add(text: "One.")
        model.open(model.library.items[0].id)
        await wait("the fallback") { model.library.items[0].finished }
        XCTAssertEqual(phone.spoken, ["One."])
        XCTAssertEqual(model.update.notice, "Edge TTS unavailable — continuing with the iPhone voice")
    }

    func testDefaultsKeepTextOnThePhoneAndChoicesAreSaved() {
        let model = makeModel()
        XCTAssertEqual(model.engine, .system)
        model.engine = .edge
        model.voice = "en-GB-RyanNeural"
        model.speed = 2.25
        let reopened = makeModel()
        XCTAssertEqual(reopened.engine, .edge)
        XCTAssertEqual(reopened.voice, "en-GB-RyanNeural")
        XCTAssertEqual(reopened.speed, 2.25)
    }

    func testASharedLinkIsFetchedAndPlaysWhenItArrives() async throws {
        let url = URL(string: "https://example.com/story")!
        pages[url] = .success(LoadedText(title: "Story", text: "Fetched text."))
        let item = SavedItem(title: "example.com", url: url, text: "")
        try inbox.add(item)
        let model = makeModel()
        model.collectShared()
        model.open(item.id)
        XCTAssertTrue(model.loading.contains(item.id))
        await wait("the article to be read") { phone.spoken == ["Fetched text."] }
        XCTAssertEqual(model.library[item.id]?.title, "Story")
    }

    func testAPageWithoutAnArticleSaysSoAndCanBeRetried() async throws {
        let url = URL(string: "https://example.com/login")!
        let model = makeModel()
        model.add(text: url.absoluteString)
        let id = model.library.items[0].id
        await wait("the error") { model.library[id]?.error != nil }
        XCTAssertEqual(model.library[id]?.error, "There's no article on this page.")
        pages[url] = .success(LoadedText(title: nil, text: "Now it works."))
        model.open(id)
        await wait("the retry") { phone.spoken == ["Now it works."] }
        XCTAssertNil(model.library[id]?.error)
    }

    func testChangingTheVoiceAppliesToTheCurrentSentence() async {
        phone.holds = true
        edge.holds = true
        let model = makeModel()
        model.add(text: "One. Two.")
        model.open(model.library.items[0].id)
        await wait("start") { model.isPlaying && phone.spoken == ["One."] }
        model.resume()
        model.engine = .edge
        await wait("the new voice") { edge.spoken == ["One."] }
        XCTAssertEqual(phone.spoken, ["One."])
    }

    func testAnItemThatCannotBeOpenedIsSkipped() async {
        let model = makeModel()
        model.add(text: "One.")
        model.add(text: "https://example.com/login")
        model.add(text: "Three.")
        await wait("the link to fail") { model.library.items[1].error != nil }
        model.open(model.library.items[0].id)
        await wait("the item after it") { phone.spoken == ["One.", "Three."] }
    }

    func testDeletingTheItemBeingReadStopsIt() async {
        phone.holds = true
        let model = makeModel()
        model.add(text: "One. Two.")
        model.open(model.library.items[0].id)
        await wait("start") { model.isPlaying }
        model.remove(model.library.items[0].id)
        XCTAssertNil(model.currentID)
        XCTAssertEqual(model.update.phase, .idle)
        XCTAssertTrue(makeModel().library.items.isEmpty)
    }
}
