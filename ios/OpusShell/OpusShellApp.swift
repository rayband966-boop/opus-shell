import SwiftUI

// Opus Shell for iPhone runs fully on the phone: the web client is built into
// the app and small scripts in the app (ondevice-1..4.js) answer the same /api
// routes and talk to AI providers directly. Chats, settings, projects, memories
// and AI keys stay in the phone's local storage. No computer or server is needed.
//
// Note: there is no background keeping. When the user leaves the app, iOS
// suspends the process and an in-flight reply stops. The web client shows the
// partial reply and offers a retry. This avoids App Store rejection for fake
// audio playback (Guideline 2.5.4).
@main
struct OpusShellApp: App {
    var body: some Scene {
        WindowGroup {
            RootView()
        }
    }
}

struct RootView: View {
    var body: some View {
        WebView(url: opusLocalAppURL, reloadToken: 0)
            .ignoresSafeArea()
    }
}
