import AVFoundation
import PageVoiceCore
import PDFKit
import XCTest
@testable import PageVoicePhone

final class ImportingTests: XCTestCase {
    private func site(_ page: String) -> URL { Bundle(for: Self.self).url(forResource: page, withExtension: "html", subdirectory: "Site")! }

    private func makePDF(_ pages: [String], options: [String: Any] = [:]) throws -> URL {
        let format = UIGraphicsPDFRendererFormat()
        format.documentInfo = options
        let data = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 595, height: 842), format: format).pdfData { context in
            for page in pages {
                context.beginPage()
                (page as NSString).draw(in: CGRect(x: 60, y: 60, width: 470, height: 700), withAttributes: [.font: UIFont.systemFont(ofSize: 14)])
            }
        }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).pdf")
        try data.write(to: file)
        addTeardownBlock { try? FileManager.default.removeItem(at: file) }
        return file
    }

    private func assertFails(_ expected: ImportError, _ work: () async throws -> some Any) async {
        do {
            _ = try await work()
            XCTFail("Expected \(expected)")
        } catch { XCTAssertEqual(error as? ImportError, expected) }
    }

    @MainActor
    func testALinkBecomesItsArticleWithoutTheMenus() async throws {
        let article = try await ArticleLoader().load(site("article"))
        XCTAssertEqual(article.title, "A quiet harbour")
        XCTAssertTrue(article.text.hasPrefix("The harbour wakes slowly"), article.text)
        XCTAssertTrue(article.text.hasSuffix("the old sea wall."), article.text)
        XCTAssertFalse(article.text.contains("Log in"))
    }

    @MainActor
    func testAPageWithNoArticleFails() async { await assertFails(.noArticle) { try await ArticleLoader().load(self.site("empty")) } }

    @MainActor
    func testAnUnreachablePageFailsQuickly() async {
        do {
            _ = try await ArticleLoader().load(URL(string: "http://127.0.0.1:8199/")!)
            XCTFail("Expected a failure")
        } catch { XCTAssertTrue(error.localizedDescription.hasPrefix("This page couldn't be opened."), error.localizedDescription) }
    }

    func testPDFLinesAreRejoinedIntoSentences() async throws {
        let first = "People listen to long articles while they travel, cook and walk, and most of them stop before the end of the piece."
        let text = try await readPDF(at: makePDF([first, "The second page starts here."]))
        XCTAssertEqual(splitIntoSentences(text), [first, "The second page starts here."])
    }

    func testPDFProblemsAreExplained() async throws {
        let locked = try makePDF(["Secret text that is long enough to read."], options: [kCGPDFContextUserPassword as String: "pw", kCGPDFContextOwnerPassword as String: "pw"])
        let blank = try makePDF([""])
        let notPDF = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).pdf")
        try Data("hello".utf8).write(to: notPDF)
        await assertFails(.lockedPDF) { try await readPDF(at: locked) }
        await assertFails(.scannedPDF) { try await readPDF(at: blank) }
        await assertFails(.unreadablePDF) { try await readPDF(at: notPDF) }
    }

    private func picture(_ text: String) -> UIImage {
        UIGraphicsImageRenderer(size: CGSize(width: 900, height: 300)).image { context in
            UIColor.white.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 900, height: 300))
            (text as NSString).draw(at: CGPoint(x: 40, y: 100), withAttributes: [.font: UIFont.systemFont(ofSize: 36)])
        }
    }

    func testScannedPagesAreReadInOrder() async throws {
        let scans = ["The first page.", "The second page."].compactMap { ScannedImage(picture($0)) }
        let text = try await recognizeScans(scans)
        XCTAssertEqual(text, "The first page.\n\nThe second page.")
        await assertFails(.noTextInScan) { try await recognizeScans([ScannedImage(self.picture(""))!]) }
    }

    func testTheAppMayPlayInTheBackgroundAndSharesAFolder() {
        XCTAssertEqual(Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String], ["audio"])
        XCTAssertNotNil(SharedFolder.inbox)
    }

    @MainActor
    func testTheRealIPhoneVoiceReadsAndReportsWords() async throws {
        try AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
        var words: [NSRange] = []
        let text = "Hello from PageVoice."
        let player = SystemVoicePlayer()
        let reading = Task {
            // On a new simulator Apple's voice leaves out most words the first time it speaks, so check the second.
            try await player.play(text, voice: nil, speed: 2) { _ in }
            try await player.play(text, voice: nil, speed: 2) { words.append($0) }
        }
        let timeout = Task {
            // The first speech on a new simulator can take over 30 seconds to start.
            try await Task.sleep(for: .seconds(120))
            player.stop()
        }
        try await reading.value
        timeout.cancel()
        XCTAssertEqual(words.map { (text as NSString).substring(with: $0) }, ["Hello", "from", "PageVoice."])
    }
}
