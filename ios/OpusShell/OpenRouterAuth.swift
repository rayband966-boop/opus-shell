import Foundation
import CryptoKit
import Network
import SafariServices
import Security
import UIKit

struct OpenRouterLoginOutcome {
    let ok: Bool
    let cancelled: Bool
    let message: String
}

// OpenRouter sign-in for the iPhone app (OAuth PKCE).
// OpenRouter accepts callback URLs on https or on localhost/127.0.0.1. The app
// runs a short-lived listener on 127.0.0.1, opens the OpenRouter page in
// SFSafariViewController, receives the one-time code, exchanges it for an API
// key, and saves the key on the Opus Shell server. The key is not kept on the
// phone. Flow: https://openrouter.ai/docs/guides/overview/auth/oauth
final class OpenRouterAuth: NSObject, SFSafariViewControllerDelegate {
    private let queue = DispatchQueue(label: "com.opusshell.ios.openrouter-callback")
    private var listeners: [NWListener] = []
    private var port: UInt16 = 0
    private var verifier = ""
    private var expectedState = ""
    private var serverURL = ""
    private var completion: ((OpenRouterLoginOutcome) -> Void)?
    private var finished = false
    private var callbackReceived = false
    private weak var presenter: UIViewController?
    private var safari: SFSafariViewController?
    private var timeoutTimer: Timer?

    func start(serverURL: String, presenter: UIViewController, completion: @escaping (OpenRouterLoginOutcome) -> Void) {
        self.completion = completion
        self.serverURL = serverURL
        self.presenter = presenter
        verifier = Self.randomBase64URL(byteCount: 32)
        expectedState = Self.randomBase64URL(byteCount: 16)
        let challenge = Self.base64URL(Data(SHA256.hash(data: Data(verifier.utf8))))

        guard let boundPort = startListener() else {
            finish(.init(ok: false, cancelled: false, message: "Could not start the sign-in listener on this iPhone."))
            return
        }
        port = boundPort

        var comps = URLComponents(string: "https://openrouter.ai/auth")
        comps?.queryItems = [
            URLQueryItem(name: "callback_url", value: "http://127.0.0.1:\(port)/callback"),
            URLQueryItem(name: "code_challenge", value: challenge),
            URLQueryItem(name: "code_challenge_method", value: "S256"),
            URLQueryItem(name: "state", value: expectedState),
            URLQueryItem(name: "key_label", value: "Opus Shell"),
        ]
        guard let authURL = comps?.url else {
            finish(.init(ok: false, cancelled: false, message: "Could not build the OpenRouter sign-in address."))
            return
        }

        let vc = SFSafariViewController(url: authURL)
        vc.delegate = self
        safari = vc
        presenter.present(vc, animated: true)

        timeoutTimer = Timer.scheduledTimer(withTimeInterval: 600, repeats: false) { [weak self] _ in
            self?.finish(.init(ok: false, cancelled: false, message: "OpenRouter sign-in timed out. Tap the sign-in button again to try again."))
        }
    }

    // MARK: - Loopback listener

    private func startListener() -> UInt16? {
        for _ in 0..<12 {
            let candidate = UInt16.random(in: 40000...60000)
            guard let nwPort = NWEndpoint.Port(rawValue: candidate) else { continue }
            let params = NWParameters.tcp
            params.allowLocalEndpointReuse = true
            params.requiredLocalEndpoint = NWEndpoint.hostPort(host: NWEndpoint.Host("127.0.0.1"), port: nwPort)
            let listener: NWListener
            do {
                listener = try NWListener(using: params)
            } catch {
                continue
            }
            listener.newConnectionHandler = { [weak self] connection in
                self?.handle(connection)
            }
            listener.start(queue: queue)
            listeners.append(listener)
            return candidate
        }
        return nil
    }

    private func handle(_ connection: NWConnection) {
        connection.start(queue: queue)
        connection.receive(minimumIncompleteLength: 1, maximumLength: 16384) { [weak self] data, _, _, _ in
            guard let self else {
                connection.cancel()
                return
            }
            guard let data, let text = String(data: data, encoding: .utf8) else {
                connection.cancel()
                return
            }
            let firstLine = text.components(separatedBy: "\r\n").first ?? ""
            let parts = firstLine.split(separator: " ")
            guard parts.count >= 2 else {
                self.respond(connection, status: "400 Bad Request", title: "Sign-in link is not valid", body: "Please try again in Opus Shell.")
                return
            }
            let target = String(parts[1])
            guard let comps = URLComponents(string: "http://127.0.0.1" + target), comps.path == "/callback" else {
                self.respond(connection, status: "404 Not Found", title: "Not found", body: "")
                return
            }
            let items = comps.queryItems ?? []
            let errorParam = items.first(where: { $0.name == "error" })?.value
            let returnedState = items.first(where: { $0.name == "state" })?.value
            let code = items.first(where: { $0.name == "code" })?.value

            if errorParam != nil {
                self.respond(connection, status: "200 OK", title: "OpenRouter sign-in was not completed", body: "You can close this window and return to Opus Shell.")
                self.finish(.init(ok: false, cancelled: true, message: "OpenRouter sign-in was not completed."))
                return
            }
            if let returnedState, returnedState != self.expectedState {
                self.respond(connection, status: "400 Bad Request", title: "OpenRouter sign-in failed", body: "The sign-in response did not match this request. Please try again in Opus Shell.")
                self.finish(.init(ok: false, cancelled: false, message: "OpenRouter sign-in failed: the response did not match this request."))
                return
            }
            guard let code, !code.isEmpty else {
                self.respond(connection, status: "400 Bad Request", title: "OpenRouter sign-in failed", body: "OpenRouter did not send a sign-in code. Please try again in Opus Shell.")
                self.finish(.init(ok: false, cancelled: false, message: "OpenRouter did not send a sign-in code. Please try again."))
                return
            }

            self.callbackReceived = true
            self.respond(connection, status: "200 OK", title: "Opus Shell is connected to OpenRouter", body: "You can close this window and return to Opus Shell.")
            DispatchQueue.main.async { [weak self] in
                self?.safari?.dismiss(animated: true)
            }
            self.exchange(code: code)
        }
    }

    private func respond(_ connection: NWConnection, status: String, title: String, body: String) {
        let html = Self.page(title: title, body: body)
        let data = Data(html.utf8)
        let header = "HTTP/1.1 \(status)\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: \(data.count)\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
        connection.send(content: Data(header.utf8) + data, completion: .contentProcessed { _ in
            connection.cancel()
        })
    }

    // MARK: - Code exchange and key storage

    private func exchange(code: String) {
        guard let url = URL(string: "https://openrouter.ai/api/v1/auth/keys") else {
            finish(.init(ok: false, cancelled: false, message: "Could not reach OpenRouter to finish the sign-in."))
            return
        }
        let body: [String: String] = [
            "code": code,
            "code_verifier": verifier,
            "code_challenge_method": "S256",
        ]
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.timeoutInterval = 20
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)

        URLSession.shared.dataTask(with: req) { [weak self] data, response, error in
            guard let self else { return }
            if let error {
                let timedOut = (error as NSError).code == NSURLErrorTimedOut
                let message = timedOut
                    ? "OpenRouter did not answer the sign-in exchange in time. Please try again."
                    : "Could not reach OpenRouter to finish the sign-in. Check your internet connection and try again."
                self.finish(.init(ok: false, cancelled: false, message: message))
                return
            }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let json = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
            let key = (json?["key"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if !(200...299).contains(status) || key.isEmpty {
                var detail = ""
                if let err = json?["error"] as? [String: Any], let msg = err["message"] as? String {
                    detail = msg
                } else if let msg = json?["message"] as? String {
                    detail = msg
                }
                let reason = status == 403 ? "The sign-in code was refused or has expired." : "OpenRouter returned HTTP \(status)."
                let suffix = detail.isEmpty ? "" : " (\(String(detail.prefix(200))))"
                self.finish(.init(ok: false, cancelled: false, message: "\(reason) Please try again.\(suffix)"))
                return
            }
            self.saveKey(key)
        }.resume()
    }

    private func saveKey(_ key: String) {
        let base = serverURL.hasSuffix("/") ? String(serverURL.dropLast()) : serverURL
        guard let url = URL(string: base + "/api/settings") else {
            finish(.init(ok: false, cancelled: false, message: "Could not save the OpenRouter key: the server address is not valid."))
            return
        }
        let body: [String: Any] = [
            "provider": "openrouter",
            "apiKeys": ["openrouter": key],
        ]
        var req = URLRequest(url: url)
        req.httpMethod = "PUT"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.timeoutInterval = 15
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)

        URLSession.shared.dataTask(with: req) { [weak self] _, response, error in
            guard let self else { return }
            if error != nil {
                self.finish(.init(ok: false, cancelled: false, message: "Could not reach the Opus Shell server to save the OpenRouter key."))
                return
            }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if !(200...299).contains(status) {
                self.finish(.init(ok: false, cancelled: false, message: "The Opus Shell server did not accept the OpenRouter key (HTTP \(status))."))
                return
            }
            self.finish(.init(ok: true, cancelled: false, message: "Signed in to OpenRouter. Free OpenRouter models are now available."))
        }.resume()
    }

    // MARK: - Finish

    private func finish(_ outcome: OpenRouterLoginOutcome) {
        DispatchQueue.main.async {
            if self.finished { return }
            self.finished = true
            self.timeoutTimer?.invalidate()
            self.timeoutTimer = nil
            for listener in self.listeners {
                listener.cancel()
            }
            self.listeners = []
            if let presenter = self.presenter, presenter.presentedViewController != nil {
                presenter.dismiss(animated: true)
            }
            self.safari = nil
            let done = self.completion
            self.completion = nil
            done?(outcome)
        }
    }

    func safariViewControllerDidFinish(_ controller: SFSafariViewController) {
        // A callback that is already being exchanged must not be cancelled here.
        if callbackReceived { return }
        finish(.init(ok: false, cancelled: true, message: "OpenRouter sign-in was not completed."))
    }

    // MARK: - Helpers

    private static func randomBase64URL(byteCount: Int) -> String {
        var bytes = [UInt8](repeating: 0, count: byteCount)
        if SecRandomCopyBytes(kSecRandomDefault, byteCount, &bytes) != errSecSuccess {
            for i in 0..<byteCount {
                bytes[i] = UInt8.random(in: 0...255)
            }
        }
        return base64URL(Data(bytes))
    }

    private static func base64URL(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    private static func page(title: String, body: String) -> String {
        "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>\(title)</title><style>body{font-family:-apple-system,system-ui,sans-serif;background:#F6F2EC;color:#2A2420;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}main{max-width:460px;margin:16px;padding:28px;background:#fff;border-radius:16px;box-shadow:0 8px 30px rgba(0,0,0,.08);text-align:center}h1{font-size:20px;margin:0 0 12px}p{line-height:1.55;color:#6B625B;margin:0}</style></head><body><main><h1>\(title)</h1><p>\(body)</p></main></body></html>"
    }
}
