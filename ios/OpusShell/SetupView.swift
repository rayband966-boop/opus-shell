import SwiftUI
import WebKit

struct SetupView: View {
    @Binding var serverURL: String
    @Binding var appMode: String
    @Binding var deviceToken: String
    let onConnect: () -> Void
    let isFirstRun: Bool

    @State private var input = ""
    @State private var errorText: String?
    @State private var showScanner = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Button {
                        useOnPhone()
                    } label: {
                        Label("Open Opus Shell on this iPhone", systemImage: "iphone")
                    }
                } header: {
                    Text("Use this iPhone only (no computer)")
                } footer: {
                    Text("Chats, settings and AI keys stay on this phone. No computer or server is needed. In Settings you add your own AI key, or tap Sign in with OpenRouter.")
                }

                Section {
                    TextField("http://192.168.1.20:3000", text: $input)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .textContentType(.URL)
                    Button {
                        connect()
                    } label: {
                        Label("Connect with this address", systemImage: "link")
                    }
                    .disabled(input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    Button {
                        errorText = nil
                        showScanner = true
                    } label: {
                        Label("Scan pairing QR code", systemImage: "qrcode.viewfinder")
                    }
                } header: {
                    Text("Connect to a computer or server")
                } footer: {
                    Text("On the computer that runs Opus Shell (desktop app or server), run: opus-shell pair --remote http://<computer-ip>:3000 and scan the QR code that it shows. The iPhone must reach the server address.")
                }

                if let errorText {
                    Section {
                        Text(errorText).foregroundStyle(.red)
                    }
                }
            }
            .navigationTitle("Opus Shell Beta")
            .toolbar {
                if !isFirstRun {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") {
                            dismiss()
                        }
                    }
                }
            }
            .onAppear {
                input = serverURL
            }
            .sheet(isPresented: $showScanner) {
                PairScannerSheet(
                    onCancel: { showScanner = false },
                    onPaired: { pair, token in
                        showScanner = false
                        finishPairing(server: pair.server, token: token)
                    }
                )
            }
        }
    }

    private func useOnPhone() {
        errorText = nil
        appMode = "phone"
        onConnect()
        if !isFirstRun {
            dismiss()
        }
    }

    private func finishPairing(server: String, token: String) {
        errorText = nil
        serverURL = server
        deviceToken = token
        storeTokenCookie(token: token, server: server)
        appMode = "server"
        onConnect()
        if !isFirstRun {
            dismiss()
        }
    }

    // The WebView sends the token with every API request as the X-Opus-Token
    // header (see WebView.tokenScript). The cookie also covers image and file
    // links such as /api/attachments/<id>.
    private func storeTokenCookie(token: String, server: String) {
        guard let host = URL(string: server)?.host else { return }
        let properties: [HTTPCookiePropertyKey: Any] = [
            .domain: host,
            .path: "/",
            .name: "opus_token",
            .value: token,
            .expires: Date().addingTimeInterval(60 * 60 * 24 * 365),
        ]
        if let cookie = HTTPCookie(properties: properties) {
            HTTPCookieStorage.shared.setCookie(cookie)
            WKWebsiteDataStore.default().httpCookieStore.setCookie(cookie)
        }
    }

    private func connect() {
        var value = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if !value.contains("://") {
            value = "http://" + value
        }
        while value.hasSuffix("/") {
            value.removeLast()
        }
        guard let url = URL(string: value),
              let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              url.host != nil
        else {
            errorText = "Enter a valid address, for example http://192.168.1.20:3000."
            return
        }
        errorText = nil
        serverURL = value
        appMode = "server"
        onConnect()
        if !isFirstRun {
            dismiss()
        }
    }
}
