import XCTest

final class PageVoiceUITests: XCTestCase {
    private let app = XCUIApplication()

    override func setUp() {
        continueAfterFailure = false
        app.launchArguments = ["--ui-test"]
    }

    private func screenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testListenPauseSkipAndGoBackToTheList() {
        app.launch()
        XCTAssertTrue(app.staticTexts["Why we listen"].waitForExistence(timeout: 10))
        screenshot("1-list")
        app.staticTexts["Why we listen"].tap()
        // The mini player behind the sheet has its own Play and Pause, so use the big ones' symbols.
        let pause = app.buttons["pause.circle.fill"], play = app.buttons["play.circle.fill"]
        XCTAssertTrue(pause.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Reading asks for your eyes."].exists)
        for shot in 1...6 {
            screenshot("2-player-\(shot)")
            usleep(400_000)
        }
        app.buttons["forward.end.fill"].tap()
        pause.tap()
        XCTAssertTrue(play.waitForExistence(timeout: 5))
        app.buttons["backward.end.fill"].tap()
        XCTAssertTrue(pause.waitForExistence(timeout: 5))
        pause.tap()
        XCTAssertTrue(play.waitForExistence(timeout: 5))
        app.buttons["Close"].tap()
        XCTAssertTrue(app.buttons["Stop"].waitForExistence(timeout: 5))
        screenshot("3-mini-player")
    }

    func testAddTextAndChooseAVoice() {
        app.launch()
        app.buttons["Add"].tap()
        app.buttons["Paste Text or a Link"].tap()
        let editor = app.textViews["text to add"]
        XCTAssertTrue(editor.waitForExistence(timeout: 5))
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 20))
        editor.typeText("Typed by hand. Read aloud.")
        app.buttons["Save"].tap()
        XCTAssertTrue(app.staticTexts["Typed by hand. Read aloud."].waitForExistence(timeout: 5))
        app.buttons["Settings"].tap()
        XCTAssertTrue(app.staticTexts["Engine"].waitForExistence(timeout: 5))
        screenshot("4-settings")
    }

    // Needs `python3 -m http.server 8123` running in ios/Tests/Site.
    func testSharingFromSafariSavesTheArticle() {
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        safari.launch()
        safari.open(URL(string: "http://localhost:8123/article.html")!)
        XCTAssertTrue(safari.staticTexts["A quiet harbour"].waitForExistence(timeout: 30))
        for name in ["Continue", "Not Now", "Close"] where safari.buttons[name].exists { safari.buttons[name].tap() }
        screenshot("5-safari")
        safari.buttons["More"].tap()
        XCTAssertTrue(safari.buttons["Share"].waitForExistence(timeout: 10))
        safari.buttons["Share"].tap()
        let share = safari.cells["PageVoice"]
        XCTAssertTrue(share.waitForExistence(timeout: 60), safari.debugDescription)
        screenshot("6-share-sheet")
        share.tap()
        for shot in 1...8 {
            screenshot("7-saved-\(shot)")
            usleep(300_000)
        }
        sleep(2)

        app.launch()
        XCTAssertTrue(app.staticTexts["A quiet harbour"].waitForExistence(timeout: 10))
        app.staticTexts["A quiet harbour"].tap()
        XCTAssertTrue(app.buttons["pause.circle.fill"].waitForExistence(timeout: 10))
        sleep(1)
        screenshot("8-shared-article-playing")
    }
}
