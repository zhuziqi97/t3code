import Foundation
import XCTest

final class Business: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "tech.ziqi.c3code.mobile")
    private var chinese = false

    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    @MainActor func testChinese() async throws { try await journey(inChinese: true) }
    @MainActor func testEnglish() async throws { try await journey(inChinese: false) }

    private func label(_ en: String, _ zh: String) -> String { chinese ? zh : en }

    @MainActor private func element(_ title: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", title)).firstMatch
    }

    @MainActor private func tap(_ item: XCUIElement) {
        XCTAssertTrue(item.waitForExistence(timeout: 20))
        XCTAssertTrue(item.wait(for: \.isHittable, toEqual: true, timeout: 5))
        item.tap()
    }

    // The host controls only the disposable simulator. No pairing material crosses this API.
    private func host(_ step: String) async throws {
        let url = URL(string: "http://127.0.0.1:19793/" + step)!
        var request = URLRequest(url: url, timeoutInterval: 45)
        request.httpMethod = "POST"
        let (_, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 204 else {
            XCTFail("Business fixture rejected " + step)
            throw URLError(.badServerResponse)
        }
    }

    @MainActor private func openRoute(_ step: String) async throws {
        try await host(step)
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let confirm = springboard.alerts.buttons.matching(
            NSPredicate(format: "label IN %@", ["Open", "打开"])).firstMatch
        if confirm.waitForExistence(timeout: 2) { tap(confirm) }
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 15))
    }

    @MainActor private func pair(_ name: String) async throws {
        try await openRoute(name + "/form")
        let field = app.textFields.matching(
            NSPredicate(format: "placeholderValue == %@", "192.168.1.100:3773")).firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 15))
        if !field.isHittable { app.swipeUp() }
        XCTAssertTrue(field.isHittable)
        try await host(name + "/paste")
        field.tap()
        field.press(forDuration: 1.0)
        let paste = app.descendants(matching: .any).matching(
            NSPredicate(format: "label IN %@", ["Paste", "粘贴"])).firstMatch
        tap(paste)
        let add = app.buttons[label("Add environment", "添加环境")].firstMatch
        XCTAssertTrue(add.wait(for: \.isEnabled, toEqual: true, timeout: 10))
        try await host(name + "/clear")
        tap(add)
        XCTAssertTrue(field.waitForNonExistence(timeout: 30))
        try await openRoute(name + "/thread")
        let title = app.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS %@", "New thread")).firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 30))
    }

    @MainActor private func copyFile(_ name: String, _ filename: String) async throws {
        try await openRoute(name + "/files")
        XCTAssertTrue(element(name + "-only.txt").waitForExistence(timeout: 30))
        tap(element(filename))
        tap(element(label("File actions", "文件操作")))
        let copy = element(label("Copy contents", "复制内容"))
        tap(copy)
        XCTAssertTrue(copy.waitForNonExistence(timeout: 5))
    }

    @MainActor private func read(_ name: String, _ proof: String) async throws {
        let written = proof == "written-b"
        try await copyFile(name, written ? "once.txt" : "target.txt")
        try await host(name + (written ? "/result" : "/read"))
        let image = XCTAttachment(data: XCUIScreen.main.screenshot().pngRepresentation,
                                  uniformTypeIdentifier: "public.png")
        image.name = "business-safe-" + proof
        image.lifetime = .keepAlways
        add(image)
    }

    @MainActor private func journey(inChinese: Bool) async throws {
        chinese = inChinese
        app.launchArguments = ["-AppleLanguages", label("(en)", "(zh-Hans)"),
                               "-AppleLocale", label("en_US", "zh_CN")]
        app.launch()
        defer { app.terminate() }
        XCTAssertTrue(element(label("Sign in with Convene", "使用 Convene 登录"))
            .waitForExistence(timeout: 45))
        try await pair("A")
        try await read("A", "file-a")
        try await pair("B")
        try await read("B", "file-b")
        try await copyFile("B", "input.txt")
        try await openRoute("B/terminal")
        let show = element(label("Show keyboard", "显示键盘"))
        let dismiss = element(label("Dismiss keyboard", "收起键盘"))
        if !dismiss.exists && show.waitForExistence(timeout: 15) { tap(show) }
        XCTAssertTrue(dismiss.waitForExistence(timeout: 15))
        try await host("B/ready")
        // Paste one complete line through the terminal toolbar, never retry a mutation.
        tap(element(label("Paste", "粘贴")))
        let permission = NSPredicate(format: "label IN %@", ["Allow Paste", "允许粘贴"])
        for owner in [app, XCUIApplication(bundleIdentifier: "com.apple.springboard")] {
            let allow = owner.alerts.buttons.matching(permission).firstMatch
            if allow.waitForExistence(timeout: 2) {
                tap(allow)
                break
            }
        }
        try await host("B/check")
        tap(dismiss)
        try await read("B", "written-b")
        try await read("A", "return-a")
    }
}
