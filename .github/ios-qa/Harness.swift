import UIKit

@main
class Harness: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: nil, sessionRole: session.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private let button = UIButton(type: .system)

    func sceneDidBecomeActive(_ scene: UIScene) {
        button.accessibilityLabel = button.traitCollection.userInterfaceStyle == .dark ? "dark" : "light"
    }

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession,
               options connectionOptions: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        let root = UIViewController()
        root.view.backgroundColor = .systemBackground
        button.setTitle("Share sample", for: .normal)
        button.accessibilityIdentifier = "share-sample"
        button.sizeToFit()
        button.center = root.view.center
        button.autoresizingMask = [.flexibleTopMargin, .flexibleBottomMargin,
                                   .flexibleLeftMargin, .flexibleRightMargin]
        button.addAction(UIAction { [weak root, weak button = self.button] _ in
            guard let root, let button else { return }
            let sheet = UIActivityViewController(activityItems: ["C3 QA Build 18 share"],
                                                  applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = button
            sheet.popoverPresentationController?.sourceRect = button.bounds
            root.present(sheet, animated: true)
        }, for: .touchUpInside)
        root.view.addSubview(button)
        window.rootViewController = root
        self.window = window
        window.makeKeyAndVisible()
    }
}
