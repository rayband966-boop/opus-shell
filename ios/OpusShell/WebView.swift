import SwiftUI
import WebKit

// Injected into the web client in the iPhone app. The web client shows the same
// "Sign in with OpenRouter" button as the desktop app. The iPhone app has no
// desktop server switch, so the desktop-only server calls return a clear
// message and the Settings server-address control is hidden.
private let signInBridgeScript = """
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
    let url: URL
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
            WKUserScript(source: signInBridgeScript, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        )
        controller.add(context.coordinator, name: "opusOpenRouterLogin")

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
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

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        weak var webView: WKWebView?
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
            let serverURL = (UserDefaults.standard.string(forKey: "serverURL") ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            guard !serverURL.isEmpty, let presenter = Self.topViewController() else {
                sendResult(["ok": false, "message": "Open the Opus Shell server first, then try again."], reload: false)
                return
            }
            let flow = OpenRouterAuth()
            auth = flow
            flow.start(serverURL: serverURL, presenter: presenter) { [weak self] outcome in
                guard let self else { return }
                self.auth = nil
                var payload: [String: Any] = ["ok": outcome.ok, "message": outcome.message]
                if outcome.cancelled { payload["cancelled"] = true }
                self.sendResult(payload, reload: outcome.ok)
            }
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
