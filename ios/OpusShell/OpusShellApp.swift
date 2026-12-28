import SwiftUI

@main
struct OpusShellApp: App {
    var body: some Scene {
        WindowGroup {
            RootView()
        }
    }
}

// "phone" = chats and keys live on this phone (no computer needed).
// "server" = use a paired Opus Shell server (empty serverURL with this mode
// goes to SetupView).
struct RootView: View {
    @AppStorage("serverURL") private var serverURL = ""
    @AppStorage("appMode") private var appMode = ""
    @AppStorage("deviceToken") private var deviceToken = ""
    @State private var reloadToken = 0

    var body: some View {
        Group {
            if appMode == "phone" {
                WebView(url: opusLocalAppURL, token: "", onDevice: true, reloadToken: reloadToken)
            } else if let url = serverAddress() {
                WebView(url: url, token: deviceToken, onDevice: false, reloadToken: reloadToken)
            } else {
                SetupView(mode: $appMode, serverURL: $serverURL, deviceToken: $deviceToken) {
                    reloadToken += 1
                }
            }
        }
    }

    private func serverAddress() -> URL? {
        let text = serverURL.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        let withScheme = text.contains("://") ? text : "https://\(text)"
        return URL(string: withScheme)
    }
}
