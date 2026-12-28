import SwiftUI
import WebKit

// The bundled web client in on-phone mode is served from this scheme.
let opusLocalAppURL = URL(string: "opuslocal://app/index.html")!

// Injected into the web client in the iPhone app. The web client shows the same
// "Sign in with OpenRouter" button as the desktop app. The iPhone app has no
// desktop server switch, so the desktop-only server calls return a clear
// message and the Settings server-address control is hidden.
private let bridgeScript = """
(function () {
  var pending = null;
  var desktopOnly = 'Remote server switching is in the desktop app.';
  window.__opusOpenRouterLoginDone = function (result) {
    if (pending) { var resolve = pending; pending = null; resolve(result); }
  };
  window.opusDesktop = {
    platform: 'ios',
    getServerConfig: function () {
      return Promise.resolve({ remoteUrl: '', localUrl: window.location.origin });
    },
    setRemoteServer: function () {
      return Promise.resolve({ ok: false, error: desktopOnly });
    },
    testRemoteServer: function () {
      return Promise.resolve({ ok: false, message: desktopOnly });
    },
    openRouterLogin: function () {
      return new Promise(function (resolve) {
        if (pending) { resolve({ ok: false, message: 'An OpenRouter sign-in is already open.' }); return; }
        pending = resolve;
        try {
          window.webkit.messageHandlers.opusOpenRouterLogin.postMessage({});
        } catch (e) {
          pending = null;
          resolve({ ok: false, message: 'Could not start OpenRouter sign-in.' });
        }
      });
    }
  };
  var css = '.server-card .field:has(.segmented[aria-label="Server address"]){display:none}';
  function addStyle() {
    if (document.getElementById('opus-ios-style')) return;
    var s = document.createElement('style');
    s.id = 'opus-ios-style';
    s.textContent = css;
    (document.head || document.documentElement).appendChild(s);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', addStyle);
  } else {
    addStyle();
  }
})();
"""

struct WebView: UIViewRepresentable {
    /// Server address (paired mode) or opuslocal://app/index.html (on-phone mode).
    let url: URL
    /// Device token from QR pairing (paired mode). Empty in on-phone mode.
    let token: String
    /// True when chats, keys and settings live on this phone.
    let onDevice: Bool
    let reloadToken: Int

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        let controller = config.userContentController
        controller.addUserScript(
            WKUserScript(source: bridgeScript, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        )
        if onDevice {
            for name in ["ondevice-1", "ondevice-2", "ondevice-3", "ondevice-4"] {
                if let path = Bundle.main.path(forResource: name, ofType: "js"),
                   let source = try? String(contentsOfFile: path, encoding: .utf8) {
                    controller.addUserScript(
                        WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
                    )
                }
            }
            let scheme = LocalSchemeHandler(webRoot: Bundle.main.resourceURL?.appendingPathComponent("web"))
            config.setURLSchemeHandler(scheme, forURLScheme: "opuslocal")
            context.coordinator.schemeHandler = scheme
        } else if !token.isEmpty {
            controller.addUserScript(
                WKUserScript(source: Self.tokenScript(token), injectionTime: .atDocumentStart, forMainFrameOnly: true)
            )
        }
        controller.add(context.coordinator, name: "opusOpenRouterLogin")

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        context.coordinator.schemeHandler?.webView = webView
        context.coordinator.webView = webView
        context.coordinator.lastURL = url
        context.coordinator.lastToken = reloadToken
        webView.load(URLRequest(url: url))
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        if context.coordinator.lastURL != url || context.coordinator.lastToken != reloadToken {
            context.coordinator.lastURL = url
            context.coordinator.lastToken = reloadToken
            webView.load(URLRequest(url: url))
        }
    }

    // Adds the paired device token (X-Opus-Token header) to every API request.
    // The server also accepts the token as the opus_token cookie.
    private static func tokenScript(_ token: String) -> String {
        let escaped = token
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
            .replacingOccurrences(of: "\n", with: "")
            .replacingOccurrences(of: "\r", with: "")
        return """
        (function () {
          var token = "\(escaped)";
          var realFetch = window.fetch ? window.fetch.bind(window) : null;
          if (!realFetch || !token) return;
          window.fetch = function (input, init) {
            init = init || {};
            var headers = new Headers(init.headers || (input && input.headers) || undefined);
            if (!headers.has('X-Opus-Token')) headers.set('X-Opus-Token', token);
            var next = {};
            for (var k in init) next[k] = init[k];
            next.headers = headers;
            return realFetch(input, next);
          };
        })();
        """
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        weak var webView: WKWebView?
        var schemeHandler: LocalSchemeHandler?
        var lastURL: URL?
        var lastToken = 0
        private var auth: OpenRouterAuth?

        // "Sign in with OpenRouter" tapped in the web client.
        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.name == "opusOpenRouterLogin" else { return }
            if auth != nil {
                sendResult(["ok": false, "message": "An OpenRouter sign-in is already open."], reload: false)
                return
            }
            guard let presenter = Self.topViewController() else {
                sendResult(["ok": false, "message": "Could not open the OpenRouter sign-in page."], reload: false)
                return
            }
            let defaults = UserDefaults.standard
            let onDevice = (defaults.string(forKey: "appMode") ?? "") == "phone"
            let serverURL = (defaults.string(forKey: "serverURL") ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            if !onDevice && serverURL.isEmpty {
                sendResult(["ok": false, "message": "Open the Opus Shell server first, then try again."], reload: false)
                return
            }
            let flow = OpenRouterAuth()
            auth = flow
            flow.start(presenter: presenter) { [weak self] outcome in
                guard let self else { return }
                self.auth = nil
                guard outcome.ok, let key = outcome.key else {
                    var payload: [String: Any] = ["ok": outcome.ok, "message": outcome.message]
                    if outcome.cancelled { payload["cancelled"] = true }
                    self.sendResult(payload, reload: false)
                    return
                }
                if onDevice {
                    self.saveOnDeviceKey(key)
                } else {
                    self.saveRemoteKey(key, serverURL: serverURL)
                }
            }
        }

        // On-phone mode: save the key in the phone's own settings.
        private func saveOnDeviceKey(_ key: String) {
            guard let webView else { return }
            let data = (try? JSONSerialization.data(withJSONObject: [key])) ?? Data("[]".utf8)
            let json = String(data: data, encoding: .utf8) ?? "[]"
            let script = """
            (function () {
              var a = \(json);
              return (window.__opusOnDeviceSaveOpenRouterKey && window.__opusOnDeviceSaveOpenRouterKey(a[0])) === true;
            })();
            """
            DispatchQueue.main.async {
                webView.evaluateJavaScript(script) { result, _ in
                    let saved = (result as? Bool) == true
                    self.sendResult(
                        [
                            "ok": saved,
                            "message": saved
                                ? "Signed in to OpenRouter. Free OpenRouter models are now available."
                                : "Could not save the OpenRouter key on this phone.",
                        ],
                        reload: saved
                    )
                }
            }
        }

        // Paired mode: save the key into the settings of the paired server.
        private func saveRemoteKey(_ key: String, serverURL: String) {
            let base = serverURL.hasSuffix("/") ? String(serverURL.dropLast()) : serverURL
            guard let url = URL(string: base + "/api/settings") else {
                sendResult(["ok": false, "message": "Could not save the OpenRouter key: the server address is not valid."], reload: false)
                return
            }
            let token = UserDefaults.standard.string(forKey: "deviceToken") ?? ""
            let body: [String: Any] = [
                "provider": "openrouter",
                "apiKeys": ["openrouter": key],
            ]
            var req = URLRequest(url: url)
            req.httpMethod = "PUT"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            if !token.isEmpty {
                req.setValue(token, forHTTPHeaderField: "X-Opus-Token")
            }
            req.timeoutInterval = 15
            req.httpBody = try? JSONSerialization.data(withJSONObject: body)
            URLSession.shared.dataTask(with: req) { [weak self] _, response, error in
                guard let self else { return }
                if error != nil {
                    self.sendResult(["ok": false, "message": "Could not reach the Opus Shell server to save the OpenRouter key."], reload: false)
                    return
                }
                let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                if !(200...299).contains(status) {
                    self.sendResult(["ok": false, "message": "The Opus Shell server did not accept the OpenRouter key (HTTP \(status))."], reload: false)
                    return
                }
                self.sendResult(["ok": true, "message": "Signed in to OpenRouter. Free OpenRouter models are now available."], reload: true)
            }.resume()
        }

        private func sendResult(_ payload: [String: Any], reload: Bool) {
            guard let webView else { return }
            let data = (try? JSONSerialization.data(withJSONObject: payload)) ?? Data("{}".utf8)
            let json = String(data: data, encoding: .utf8) ?? "{}"
            let script = "window.__opusOpenRouterLoginDone && window.__opusOpenRouterLoginDone(\(json));"
            DispatchQueue.main.async {
                webView.evaluateJavaScript(script) { _, _ in
                    if reload {
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
                            webView.reload()
                        }
                    }
                }
            }
        }

        private static func topViewController() -> UIViewController? {
            let window = UIApplication.shared.connectedScenes
                .compactMap { $0 as? UIWindowScene }
                .flatMap { $0.windows }
                .first { $0.isKeyWindow }
            var vc = window?.rootViewController
            while let presented = vc?.presentedViewController {
                vc = presented
            }
            return vc
        }

        // Open target="_blank" links in the same WebView.
        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            if navigationAction.targetFrame == nil, let request = navigationAction.request.url {
                webView.load(URLRequest(url: request))
            }
            return nil
        }
    }
}

// Serves the web client that is bundled in the app (folder "web") and the
// attachments stored on the phone, under the custom opuslocal:// scheme.
final class LocalSchemeHandler: NSObject, WKURLSchemeHandler {
    let webRoot: URL?
    weak var webView: WKWebView?

    init(webRoot: URL?) {
        self.webRoot = webRoot
    }

    private static let mimeTypes: [String: String] = [
        "html": "text/html",
        "js": "text/javascript",
        "mjs": "text/javascript",
        "css": "text/css",
        "json": "application/json",
        "svg": "image/svg+xml",
        "png": "image/png",
        "jpg": "image/jpeg",
        "jpeg": "image/jpeg",
        "gif": "image/gif",
        "webp": "image/webp",
        "ico": "image/x-icon",
        "woff": "font/woff",
        "woff2": "font/woff2",
        "ttf": "font/ttf",
        "txt": "text/plain",
        "map": "application/json",
    ]

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            fail(urlSchemeTask, "Bad request.")
            return
        }
        let path = url.path.isEmpty ? "/" : url.path
        if path.hasPrefix("/api/attachments/") {
            serveAttachment(webView, urlSchemeTask, path: path)
        } else {
            serveFile(urlSchemeTask, path: path)
        }
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        // Nothing to cancel: every response is sent at once.
    }

    private func fail(_ task: WKURLSchemeTask, _ message: String) {
        let error = NSError(domain: "OpusShell", code: 404, userInfo: [NSLocalizedDescriptionKey: message])
        task.didFailWithError(error)
    }

    private func serveFile(_ task: WKURLSchemeTask, path: String) {
        guard let root = webRoot, let requestURL = task.request.url else {
            fail(task, "The web app is missing from this build.")
            return
        }
        let decoded = path.removingPercentEncoding ?? path
        var relative = decoded.hasPrefix("/") ? String(decoded.dropFirst()) : decoded
        if relative.isEmpty { relative = "index.html" }
        if relative.contains("..") {
            fail(task, "Forbidden.")
            return
        }
        var fileURL = root.appendingPathComponent(relative)
        if !FileManager.default.fileExists(atPath: fileURL.path) && fileURL.pathExtension.isEmpty {
            fileURL = root.appendingPathComponent("index.html")
        }
        guard let data = try? Data(contentsOf: fileURL) else {
            fail(task, "Not found.")
            return
        }
        let mime = Self.mimeTypes[fileURL.pathExtension.lowercased()] ?? "application/octet-stream"
        let response = URLResponse(url: requestURL, mimeType: mime, expectedContentLength: data.count, textEncodingName: nil)
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    // Asks the on-phone scripts for the stored attachment (a data: URL).
    private func serveAttachment(_ webView: WKWebView, _ task: WKURLSchemeTask, path: String) {
        guard let requestURL = task.request.url,
              let id = path.components(separatedBy: "/").last?.removingPercentEncoding,
              !id.isEmpty else {
            fail(task, "Not found.")
            return
        }
        let script = "return (window.__opusAttachmentData ? window.__opusAttachmentData(id) : null);"
        DispatchQueue.main.async {
            webView.callAsyncJavaScript(script, arguments: ["id": id], in: nil, in: .page) { result in
                switch result {
                case .failure:
                    self.fail(task, "Not found.")
                case .success(let value):
                    guard let dataUrl = value as? String,
                          let range = dataUrl.range(of: "base64,"),
                          let data = Data(base64Encoded: String(dataUrl[range.upperBound...])) else {
                        self.fail(task, "Not found.")
                        return
                    }
                    let header = String(dataUrl[dataUrl.startIndex..<range.lowerBound])
                    let mime = header
                        .replacingOccurrences(of: "data:", with: "")
                        .replacingOccurrences(of: ";", with: "")
                    let response = URLResponse(
                        url: requestURL,
                        mimeType: mime.isEmpty ? "application/octet-stream" : mime,
                        expectedContentLength: data.count,
                        textEncodingName: nil
                    )
                    task.didReceive(response)
                    task.didReceive(data)
                    task.didFinish()
                }
            }
        }
    }
}
