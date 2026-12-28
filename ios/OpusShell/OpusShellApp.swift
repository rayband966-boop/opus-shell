import SwiftUI

@main
struct OpusShellApp: App {
    @AppStorage("serverURL") private var serverURL = ""
    @AppStorage("appMode") private var appMode = ""
    @AppStorage("deviceToken") private var deviceToken = ""

    var body: some Scene {
        WindowGroup {
            RootView(serverURL: $serverURL, appMode: $appMode, deviceToken: $deviceToken)
        }
    }
}

// Opus Shell for iPhone (beta) has two modes:
//   "phone"  - the web client is bundled in the app and runs on the phone.
//              No computer or server is needed. Chats and keys stay on the phone.
//   "server" - the app opens the web client from an Opus Shell server (a computer
//              on your network or a hosted server), after QR pairing.
struct RootView: View {
    @Binding var serverURL: String
    @Binding var appMode: String
    @Binding var deviceToken: String
    @State private var showSetup = false
    @State private var reloadToken = 0

    private var normalizedURL: URL? {
        let trimmed = serverURL.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let url = URL(string: trimmed),
              let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              url.host != nil
        else { return nil }
        return url
    }

    var body: some View {
        Group {
            if appMode == "phone" {
                webShell(url: opusLocalAppURL, token: "", onDevice: true)
            } else if let url = normalizedURL {
                webShell(url: url, token: deviceToken, onDevice: false)
            } else {
                SetupView(
                    serverURL: $serverURL,
                    appMode: $appMode,
                    deviceToken: $deviceToken,
                    onConnect: { reloadToken += 1 },
                    isFirstRun: true
                )
            }
        }
    }

    @ViewBuilder
    private func webShell(url: URL, token: String, onDevice: Bool) -> some View {
        ZStack(alignment: .topTrailing) {
            WebView(url: url, token: token, onDevice: onDevice, reloadToken: reloadToken)
                .ignoresSafeArea()
            Button {
                showSetup = true
            } label: {
                Image(systemName: "gearshape.fill")
                    .font(.subheadline)
                    .foregroundStyle(.primary)
                    .padding(9)
                    .background(.ultraThinMaterial, in: Circle())
            }
            .accessibilityLabel("Mode and server settings")
            .padding(.trailing, 10)
            .padding(.top, 6)
        }
        .sheet(isPresented: $showSetup) {
            SetupView(
                serverURL: $serverURL,
                appMode: $appMode,
                deviceToken: $deviceToken,
                onConnect: { reloadToken += 1 },
                isFirstRun: false
            )
        }
    }
}
