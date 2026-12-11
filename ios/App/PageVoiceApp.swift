import PageVoiceCore
import SwiftUI
import UserNotifications

@main
struct PageVoiceApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            LibraryView()
                .environmentObject(delegate.model)
                .task { await delegate.askForNotifications() }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { delegate.model.collectShared() }
        }
    }
}

@MainActor
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    private static let isUITest = ProcessInfo.processInfo.arguments.contains("--ui-test")
    let model = isUITest ? AppModel.sample() : AppModel()

    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func askForNotifications() async {
        guard !Self.isUITest else { return }
        _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert])
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard let id = (response.notification.request.content.userInfo[savedItemKey] as? String).flatMap(UUID.init) else { return }
        await MainActor.run {
            model.collectShared()
            model.open(id)
            model.showsPlayer = true
        }
    }
}
