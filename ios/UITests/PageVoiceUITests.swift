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
        XCTAssertTrue(app.buttons["Pause"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Reading asks for your eyes."].exists || app.staticTexts["Reading asks for your eyes."].exists)
        sleep(1)
        screenshot("2-player")
        app.buttons["Pause"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Play"].waitForExistence(timeout: 5))
        app.buttons["Next sentence"].tap()
        XCTAssertTrue(app.buttons["Pause"].waitForExistence(timeout: 5))
        app.buttons["Pause"].firstMatch.tap()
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
        editor.tap()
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
        if safari.buttons["ShareButton"].exists { safari.buttons["ShareButton"].tap() }
        else if safari.buttons["Share"].exists { safari.buttons["Share"].tap() }
        else {
            safari.buttons["MoreMenuButton"].tap()
            safari.buttons["Share"].firstMatch.tap()
        }
        let share = safari.cells["PageVoice"]
        XCTAssertTrue(share.waitForExistence(timeout: 15), safari.debugDescription)
        screenshot("6-share-sheet")
        share.tap()
        sleep(1)
        screenshot("7-saved")
        sleep(3)

        app.launch()
        XCTAssertTrue(app.staticTexts["A quiet harbour"].waitForExistence(timeout: 10))
        app.staticTexts["A quiet harbour"].tap()
        XCTAssertTrue(app.buttons["Pause"].waitForExistence(timeout: 10))
        sleep(1)
        screenshot("8-shared-article-playing")
    }
}
