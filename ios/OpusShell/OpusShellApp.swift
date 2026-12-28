import SwiftUI

@main
struct OpusShellApp: App {
    @AppStorage("serverURL") private var serverURL = ""

    var body: some Scene {
        WindowGroup {
            RootView(serverURL: $serverURL)
        }
    }
}

// Opus Shell for iPhone (beta) is a thin WebView shell. The Opus Shell server
// (Node.js) cannot run on iOS, so the app opens the web client from a server
// address that the user enters once. The address is saved on the device.
struct RootView: View {
    @Binding var serverURL: String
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
            if let url = normalizedURL {
                ZStack(alignment: .topTrailing) {
                    WebView(url: url, reloadToken: reloadToken)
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
                    .accessibilityLabel("Server settings")
                    .padding(.trailing, 10)
                    .padding(.top, 6)
                }
                .sheet(isPresented: $showSetup) {
                    SetupView(
                        serverURL: $serverURL,
                        onConnect: { reloadToken += 1 },
                        isFirstRun: false
                    )
                }
            } else {
                SetupView(
                    serverURL: $serverURL,
                    onConnect: { reloadToken += 1 },
                    isFirstRun: true
                )
            }
        }
    }
}
