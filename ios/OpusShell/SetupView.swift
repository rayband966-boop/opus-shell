import SwiftUI
import WebKit

// First run (or after "Change" in the setup screen): choose on-phone mode
// (no computer needed) or connect to an Opus Shell server on your computer.
struct SetupView: View {
    @Binding var mode: String
    @Binding var serverURL: String
    @Binding var deviceToken: String
    var onDone: () -> Void

    @State private var address = ""
    @State private var showScanner = false
    @State private var busy = false
    @State private var errorText = ""
    @State private var connectTask: Task<Void, Never>?

    var body: some View {
        ZStack {
            Color(red: 0.965, green: 0.949, blue: 0.925).ignoresSafeArea()
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Opus Shell")
                            .font(.system(size: 34, weight: .bold, design: .serif))
                        Text("A calm AI chat workspace.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }

                    // On-phone mode: no computer needed.
                    VStack(alignment: .leading, spacing: 10) {
                        Button {
                            startOnPhone()
                        } label: {
                            HStack {
                                Image(systemName: "iphone")
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("Use on this phone")
                                        .font(.headline)
                                    Text("No computer needed. Chats and API keys stay on this phone. Add an OpenRouter key (free models) or use Ollama on your network.")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                        .multilineTextAlignment(.leading)
                                }
                                Spacer()
                            }
                            .padding(14)
                            .background(Color.white)
                            .clipShape(RoundedRectangle(cornerRadius: 16))
                        }
                        .buttonStyle(.plain)
                    }

                    // Paired server: scan the QR code from `opus-shell pair --remote ...`.
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Connect to a computer")
                            .font(.headline)
                        Text("On your computer, open the Opus Shell desktop app and run `opus-shell pair --remote <address>` in a terminal. Then scan the QR code.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Button {
                            showScanner = true
                        } label: {
                            Label("Scan pairing QR code", systemImage: "qrcode.viewfinder")
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(Color(red: 0.85, green: 0.42, blue: 0.18))

                        Text("Or enter the server address")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        TextField("http://192.168.1.20:3000", text: $address)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)
                            .textContentType(.URL)
                            .padding(12)
                            .background(Color.white)
                            .clipShape(RoundedRectangle(cornerRadius: 12))
                        Button {
                            startConnect(address)
                        } label: {
                            if busy {
                                ProgressView()
                                    .frame(maxWidth: .infinity)
                            } else {
                                Text("Connect")
                                    .frame(maxWidth: .infinity)
                            }
                        }
                        .buttonStyle(.bordered)
                        .disabled(busy || address.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        if !errorText.isEmpty {
                            Text(errorText)
                                .font(.caption)
                                .foregroundStyle(.red)
                        }
                        Text("No QR code? Enter the address, then pair from the computer: `opus-shell pair --remote <the same address>` and type the 6-letter code on the computer side when asked. The simplest way is the QR code.")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                    .padding(16)
                    .background(Color.white)
                    .clipShape(RoundedRectangle(cornerRadius: 16))

                    Text("All AI replies come from the AI provider you choose. Opus Shell never makes up answers.")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                .padding(22)
            }
        }
        .sheet(isPresented: $showScanner) {
            PairScannerView { result in
                showScanner = false
                switch result {
                case .code(let code):
                    busy = true
                    errorText = "Enter the code on your computer: \(code)"
                    busy = false
                case .link(let url, let code):
                    startConnect(url, code: code)
                case .failed(let message):
                    errorText = message
                }
            } onCancel: {
                showScanner = false
            }
        }
        .onAppear {
            if address.isEmpty { address = serverURL }
        }
    }

    private func startOnPhone() {
        connectTask?.cancel()
        serverURL = ""
        deviceToken = ""
        mode = "phone"
        onDone()
    }

    private func startConnect(_ raw: String, code: String? = nil) {
        connectTask?.cancel()
        errorText = ""
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { return }
        if !text.contains("://") { text = "http://\(text)" }
        while text.hasSuffix("/") { text.removeLast() }
        guard let url = URL(string: text), let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https", url.host != nil else {
            errorText = "That address is not valid. Example: http://192.168.1.20:3000"
            return
        }

        if let code, !code.isEmpty {
            // QR pairing: claim the one-time code and save the device token.
            busy = true
            let name = UIDevice.current.name
            connectTask = Task {
                do {
                    let token = try await PairClaimer.claim(base: text, code: code, deviceName: name)
                    await MainActor.run {
                        storeToken(token, server: text, mode: "server")
                        busy = false
                        if case .failure(let err) = await PairClaimer.checkToken(base: text, token: token) {
                            errorText = err
                        } else {
                            onDone()
                        }
                    }
                } catch {
                    await MainActor.run {
                        busy = false
                        errorText = (error as? PairError)?.message ?? "Could not pair with the server. Check that the QR code is new and the phone is on the same network."
                    }
                }
            }
            return
        }

        // Address only: check that the server answers, then open it.
        // If the server needs pairing, the web page shows a clear 401 message.
        busy = true
        connectTask = Task {
            let result = await PairClaimer.checkHealth(base: text)
            await MainActor.run {
                busy = false
                switch result {
                case .success:
                    storeToken("", server: text, mode: "server")
                    onDone()
                case .failure(let message):
                    errorText = message
                }
            }
        }
    }

    private func storeToken(_ token: String, server: String, mode newMode: String) {
        UserDefaults.standard.set(token, forKey: "deviceToken")
        serverURL = server
        deviceToken = token
        mode = newMode
        // The web client also sends the token as the opus_token cookie.
        if !token.isEmpty, let url = URL(string: server) {
            let cookie = HTTPCookie(properties: [
                .domain: url.host ?? "",
                .path: "/",
                .name: "opus_token",
                .value: token,
                .expires: Date().addingTimeInterval(60 * 60 * 24 * 365),
            ])
            if let cookie {
                HTTPCookieStorage.shared.setCookie(cookie)
                WKWebsiteDataStore.default().httpCookieStore.setCookie(cookie)
            }
        }
    }
}
