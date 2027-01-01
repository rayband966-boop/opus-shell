import SwiftUI

@main
struct OpusShellApp: App {
    var body: some Scene {
        WindowGroup {
            RootView()
        }
    }
}

// Opus Shell for iPhone runs fully on the phone: the web client is built into
// the app and small scripts in the app (ondevice-1..4.js) answer the same /api
// routes and talk to AI providers directly. Chats, settings, projects, memories
// and AI keys stay in the phone's local storage. No computer or server is needed.
struct RootView: View {
    var body: some View {
        WebView(url: opusLocalAppURL, reloadToken: 0)
            .ignoresSafeArea()
    }
}
