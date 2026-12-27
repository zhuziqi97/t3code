import XCTest

final class Smoke: XCTestCase {
    let app = XCUIApplication(bundleIdentifier: "tech.ziqi.c3code.mobile")

    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    func capture(_ name: String) {
        let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        image.name = name
        image.lifetime = .keepAlways
        add(image)
    }

    func control(_ labels: [String]) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", labels)).firstMatch
    }

    func tap(_ labels: [String]) throws {
        let button = control(labels)
        XCTAssertTrue(button.waitForExistence(timeout: 15), "Missing \(labels)")
        if !button.isHittable { app.swipeUp() }
        XCTAssertTrue(button.isHittable)
        button.tap()
    }

    func testChinese() throws { try checkCandidate(chinese: true) }
    func testEnglish() throws { try checkCandidate(chinese: false) }

    func checkCandidate(chinese: Bool) throws {
        defer { capture("final") }
        app.launchArguments = ["-AppleLanguages", chinese ? "(zh-Hans)" : "(en)",
                               "-AppleLocale", chinese ? "zh_CN" : "en_US"]
        app.launch()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30))
        let login = control(["使用 Convene 登录", "Sign in with Convene"])
        XCTAssertTrue(login.waitForExistence(timeout: 45))
        capture("home")
        try tap(["修改 Convene 地址", "Change Convene address"])
        XCTAssertTrue(app.textFields.firstMatch.waitForExistence(timeout: 10))
        capture("address")
        try tap(["通过局域网连接", "Connect on a local network"])
        XCTAssertTrue(control(["添加环境", "Add environment", "配对码", "Pairing code"]).waitForExistence(timeout: 15))
        capture("pairing")
        app.terminate()
        app.launch()
        XCTAssertTrue(login.waitForExistence(timeout: 30))
        try tap(["设置", "Settings"])
        XCTAssertTrue(control(["外观", "Appearance", "环境", "Environments", "Convene 账号", "Convene account"]).waitForExistence(timeout: 15))
        capture("settings")
        XCTAssertEqual(app.state, .runningForeground)
    }
}
