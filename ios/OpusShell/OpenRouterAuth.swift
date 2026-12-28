import AuthenticationServices
import UIKit

struct OpenRouterLoginOutcome {
    var ok: Bool
    var message: String
    var cancelled: Bool = false
    /// The new OpenRouter API key. The caller saves it (on the phone, or on the paired server).
    var key: String? = nil
}

// One-click OpenRouter sign-in using OAuth PKCE (the same flow as the desktop app).
// Apple only needs the redirect URL scheme (opus-shell://oauth/openrouter).
final class OpenRouterAuth: NSObject, ASWebAuthenticationPresentationContextProviding {
    static let redirectScheme = "opus-shell"
    static let redirectURI = "opus-shell://oauth/openrouter"
    static let callbackURL = "https://openrouter.ai/api/v1/auth/keys/callback"
    static let authURL = "https://openrouter.ai/auth"

    private var session: ASWebAuthenticationSession?
    private var presenter: UIViewController?
    private var completion: ((OpenRouterLoginOutcome) -> Void)?
    private var state = ""
    private var verifier = ""

    func start(presenter: UIViewController, completion: @escaping (OpenRouterLoginOutcome) -> Void) {
        self.presenter = presenter
        self.completion = completion
        self.state = Self.randomURLSafe(24)
        self.verifier = Self.randomURLSafe(48)

        guard let challenge = Self.challenge(for: verifier) else {
            finish(OpenRouterLoginOutcome(ok: false, message: "Could not start OpenRouter sign-in (crypto error)."))
            return
        }
        var parts = URLComponents(string: Self.authURL)!
        parts.queryItems = [
            URLQueryItem(name: "response_type", value: "code"),
            URLQueryItem(name: "client_id", value: "opus-shell"),
            URLQueryItem(name: "redirect_uri", value: Self.redirectURI),
            URLQueryItem(name: "code_challenge", value: challenge),
            URLQueryItem(name: "code_challenge_method", value: "S256"),
            URLQueryItem(name: "state", value: state),
        ]
        guard let url = parts.url else {
            finish(OpenRouterLoginOutcome(ok: false, message: "Could not start OpenRouter sign-in."))
            return
        }

        let authSession = ASWebAuthenticationSession(url: url, callbackURLScheme: Self.redirectScheme) { [weak self] callback, error in
            guard let self else { return }
            self.session = nil
            if let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin {
                self.finish(OpenRouterLoginOutcome(ok: false, message: "OpenRouter sign-in was cancelled.", cancelled: true))
                return
            }
            if let error {
                self.finish(OpenRouterLoginOutcome(ok: false, message: "OpenRouter sign-in failed: \(error.localizedDescription)"))
                return
            }
            guard let callback, let code = Self.authCode(from: callback) else {
                self.finish(OpenRouterLoginOutcome(ok: false, message: "OpenRouter did not return a sign-in code. Please try again."))
                return
            }
            self.exchange(code: code)
        }
        authSession.presentationContextProvider = self
        authSession.prefersEphemeralWebBrowserSession = false
        self.session = authSession
        if !authSession.start() {
            self.session = nil
            finish(OpenRouterLoginOutcome(ok: false, message: "Could not open the OpenRouter sign-in page."))
        }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        if let view = presenter?.view, let window = view.window { return window }
        if let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first,
           let window = scene.windows.first(where: { $0.isKeyWindow }) ?? scene.windows.first {
            return window
        }
        return ASPresentationAnchor()
    }

    private static func authCode(from callback: URL) -> String? {
        guard let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems else { return nil }
        return items.first { $0.name == "code" }?.value
    }

    private func exchange(code: String) {
        guard let url = URL(string: "https://openrouter.ai/api/v1/auth/keys") else {
            finish(OpenRouterLoginOutcome(ok: false, message: "Could not finish OpenRouter sign-in."))
            return
        }
        let body: [String: Any] = [
            "code": code,
            "code_verifier": verifier,
            "code_challenge_method": "S256",
        ]
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        req.timeoutInterval = 20
        URLSession.shared.dataTask(with: req) { [weak self] data, response, error in
            guard let self else { return }
            if let error {
                self.finish(OpenRouterLoginOutcome(ok: false, message: "Could not reach OpenRouter to finish sign-in: \(error.localizedDescription)"))
                return
            }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard let data, let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                self.finish(OpenRouterLoginOutcome(ok: false, message: "OpenRouter returned an unexpected answer (HTTP \(status))."))
                return
            }
            guard status == 200, let key = json["key"] as? String, !key.isEmpty else {
                let detail = (json["error"] as? [String: Any])?["message"] as? String
                    ?? json["error"] as? String
                    ?? "HTTP \(status)"
                self.finish(OpenRouterLoginOutcome(ok: false, message: "OpenRouter sign-in failed: \(detail)"))
                return
            }
            self.finish(OpenRouterLoginOutcome(ok: true, message: "Signed in to OpenRouter.", key: key))
        }.resume()
    }

    private func finish(_ outcome: OpenRouterLoginOutcome) {
        let done = completion
        completion = nil
        DispatchQueue.main.async {
            done?(outcome)
        }
    }

    // MARK: - PKCE helpers

    private static func randomURLSafe(_ bytes: Int) -> String {
        var values = [UInt8](repeating: 0, count: bytes)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes, &values)
        return base64URL(Data(values))
    }

    private static func base64URL(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    private static func challenge(for verifier: String) -> String? {
        guard let data = verifier.data(using: .ascii) else { return nil }
        var digest = [UInt8](repeating: 0, count: Int(CC_SHA256_DIGEST_LENGTH))
        data.withUnsafeBytes { raw in
            _ = CC_SHA256(raw.baseAddress, CC_LONG(data.count), &digest)
        }
        return base64URL(Data(digest))
    }
}
