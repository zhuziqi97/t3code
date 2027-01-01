import XCTest

final class Smoke: XCTestCase {
    let app = XCUIApplication(bundleIdentifier: "tech.ziqi.c3code.mobile")

    private var resultImage = "final"

    override func tearDown() {
        capture(resultImage)
        super.tearDown()
    }

    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    func capture(_ name: String) {
        let image = XCTAttachment(data: XCUIScreen.main.screenshot().pngRepresentation,
                                  uniformTypeIdentifier: "public.png")
        image.name = name
        image.lifetime = .keepAlways
        add(image)
    }

    func control(_ label: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
    }

    func tap(_ label: String) {
        let button = control(label)
        XCTAssertTrue(button.waitForExistence(timeout: 15), "Missing \(label)")
        if !button.isHittable { app.swipeUp() }
        XCTAssertTrue(button.isHittable)
        button.tap()
    }

    func testChinese() { checkCandidate(chinese: true) }
    func testEnglish() { checkCandidate(chinese: false) }

    func checkCandidate(chinese: Bool) {
        let host = XCUIApplication()
        host.launch()
        let appearance = host.buttons["share-sample"]
        XCTAssertTrue(appearance.waitForExistence(timeout: 15))
        let expected = chinese ? "light" : "dark"
        XCTAssertTrue(appearance.wait(for: \.label, toEqual: expected, timeout: 10),
                      "Expected \(expected) appearance, got \(appearance.label)")
        app.launchArguments = ["-AppleLanguages", chinese ? "(zh-Hans)" : "(en)",
                               "-AppleLocale", chinese ? "zh_CN" : "en_US"]
        app.launch()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30))
        let login = control(chinese ? "使用 Convene 登录" : "Sign in with Convene")
        XCTAssertTrue(login.waitForExistence(timeout: 90), "Sign-in screen did not appear")
        capture("home")
        let address = chinese ? "修改 Convene 地址" : "Change Convene address"
        tap(address)
        XCTAssertTrue(app.textFields.firstMatch.waitForExistence(timeout: 10))
        capture("address")
        tap(chinese ? "通过局域网连接" : "Connect on a local network")
        let pairing = chinese ? ["添加环境", "配对码"] : ["Add environment", "Pairing code"]
        XCTAssertTrue(app.descendants(matching: .any).matching(
            NSPredicate(format: "label IN %@", pairing)).firstMatch.waitForExistence(timeout: 15))
        capture("pairing")
        app.terminate()
        app.launch()
        XCTAssertTrue(login.waitForExistence(timeout: 30))
        tap(chinese ? "设置" : "Settings")
        let account = chinese ? "Convene 账号" : "Convene account"
        XCTAssertTrue(control(account).waitForExistence(timeout: 15))
        capture("settings")
        tap(account)
        XCTAssertTrue(control(chinese ? "已退出登录" : "Signed out").waitForExistence(timeout: 15))
        XCTAssertTrue(login.waitForExistence(timeout: 15))
        XCTAssertTrue(login.isEnabled)
        capture("authorization")
        tap(address)
        XCTAssertTrue(app.textFields.firstMatch.waitForExistence(timeout: 10))
        XCTAssertEqual(app.state, .runningForeground)
    }

    func testShareChinese() { checkShare(chinese: true) }
    func testShareEnglish() { checkShare(chinese: false) }

    private func checkShare(chinese: Bool) {
        resultImage = "share-result"
        let host = XCUIApplication()
        host.launch()
        let button = host.buttons["share-sample"]
        XCTAssertTrue(button.waitForExistence(timeout: 15))
        button.tap()
        let sheet = host.descendants(matching: .any)
        let name = chinese ? "星枢工坊" : "C3 Code"
        let target = sheet.matching(NSPredicate(format: "label == %@", name)).firstMatch
        if !target.waitForExistence(timeout: 5) || !target.isHittable {
            let more = sheet.matching(NSPredicate(format: "label IN %@", ["More", "更多"])).firstMatch
            let row = host.collectionViews.firstMatch
            for _ in 0..<4 {
                if (target.exists && target.isHittable) || (more.exists && more.isHittable) { break }
                if row.exists { row.swipeLeft() }
            }
            if (!target.exists || !target.isHittable) && more.exists && more.isHittable { more.tap() }
        }
        XCTAssertTrue(target.waitForExistence(timeout: 10))
        capture("share-extension")
        target.tap()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30))
        let header = app.descendants(matching: .any).matching(NSPredicate(
            format: "label CONTAINS %@ OR label == %@",
            chinese ? "选择项目" : "Choose a project", chinese ? "开始任务" : "Start a task"
        )).firstMatch
        XCTAssertTrue(header.waitForExistence(timeout: 90), "Missing incoming share screen")
        XCTAssertTrue(header.wait(for: \.isHittable, toEqual: true, timeout: 15),
                      "Incoming share screen is not visible")
    }
}
