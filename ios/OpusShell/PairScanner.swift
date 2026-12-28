import AVFoundation
import SwiftUI
import UIKit

// QR pairing for the iPhone app.
// The computer shows a QR code with opus-shell://pair?server=<url>&code=<code>.
// The app scans it, sends the one-time code to POST <server>/api/pair/claim, and
// receives a device token that it keeps on the phone.

struct PairCode {
    let server: String
    let code: String
}

struct PairClaim {
    let token: String
}

// A pairing error with a message that the UI can show.
struct PairError: Error {
    let message: String
}

func parsePairCode(_ text: String) -> PairCode? {
    guard let comps = URLComponents(string: text),
          comps.scheme?.lowercased() == "opus-shell",
          comps.host?.lowercased() == "pair" else { return nil }
    let items = comps.queryItems ?? []
    guard let serverRaw = items.first(where: { $0.name == "server" })?.value,
          let codeRaw = items.first(where: { $0.name == "code" })?.value else { return nil }
    var server = serverRaw.trimmingCharacters(in: .whitespacesAndNewlines)
    while server.hasSuffix("/") { server.removeLast() }
    guard let url = URL(string: server),
          let scheme = url.scheme?.lowercased(),
          scheme == "http" || scheme == "https",
          url.host != nil else { return nil }
    let code = codeRaw.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
    guard code.count >= 4 else { return nil }
    return PairCode(server: server, code: code)
}

enum PairClaimer {
    static func claim(server: String, code: String, completion: @escaping (Result<PairClaim, PairError>) -> Void) {
        guard let url = URL(string: server + "/api/pair/claim") else {
            completion(.failure(PairError(message: "The server address in the QR code is not valid.")))
            return
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.timeoutInterval = 15
        let body: [String: Any] = ["code": code, "deviceName": UIDevice.current.name]
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        URLSession.shared.dataTask(with: req) { data, response, error in
            if let error {
                let timedOut = (error as NSError).code == NSURLErrorTimedOut
                let message = timedOut
                    ? "The server did not answer in time."
                    : "Could not reach the server at \(server). Check that the iPhone is on the same network as the computer."
                completion(.failure(PairError(message: message)))
                return
            }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let json = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
            let token = (json?["token"] as? String) ?? ""
            if status == 200 && !token.isEmpty {
                completion(.success(PairClaim(token: token)))
                return
            }
            let message = ((json?["error"] as? [String: Any])?["message"] as? String)
                ?? "The server refused the pairing (HTTP \(status))."
            completion(.failure(PairError(message: message)))
        }.resume()
    }
}

struct PairScannerSheet: View {
    let onCancel: () -> Void
    let onPaired: (PairCode, String) -> Void

    @State private var status = "Point the camera at the QR code on your computer."
    @State private var busy = false
    @State private var errorText: String?

    var body: some View {
        NavigationStack {
            ZStack {
                Color.black.ignoresSafeArea()
                QRScannerView(
                    onFound: { text in handle(text) },
                    onError: { message in errorText = message }
                )
                .ignoresSafeArea()
                VStack(spacing: 12) {
                    Spacer()
                    Text(errorText ?? status)
                        .font(.footnote)
                        .multilineTextAlignment(.center)
                        .foregroundStyle(errorText == nil ? Color.white : Color.red)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 10)
                        .background(.black.opacity(0.65), in: RoundedRectangle(cornerRadius: 12))
                        .padding(.horizontal, 20)
                        .padding(.bottom, 24)
                }
            }
            .navigationTitle("Scan pairing QR code")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { onCancel() }
                }
            }
        }
    }

    private func handle(_ text: String) {
        if busy { return }
        guard let pair = parsePairCode(text) else {
            errorText = "That QR code is not an Opus Shell pairing code."
            return
        }
        busy = true
        errorText = nil
        status = "Pairing with \(pair.server)…"
        PairClaimer.claim(server: pair.server, code: pair.code) { result in
            DispatchQueue.main.async {
                busy = false
                switch result {
                case .success(let claim):
                    onPaired(pair, claim.token)
                case .failure(let error):
                    errorText = error.message
                }
            }
        }
    }
}

struct QRScannerView: UIViewControllerRepresentable {
    let onFound: (String) -> Void
    let onError: (String) -> Void

    func makeUIViewController(context: Context) -> QRScannerController {
        let controller = QRScannerController()
        controller.onFound = onFound
        controller.onError = onError
        return controller
    }

    func updateUIViewController(_ uiViewController: QRScannerController, context: Context) {}
}

final class QRScannerController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    var onFound: ((String) -> Void)?
    var onError: ((String) -> Void)?

    private let session = AVCaptureSession()
    private var previewLayer: AVCaptureVideoPreviewLayer?
    private var handled = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            setUpCamera()
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
                DispatchQueue.main.async {
                    if granted {
                        self?.setUpCamera()
                    } else {
                        self?.onError?("Camera access is off. Turn it on in Settings, or enter the server address by hand.")
                    }
                }
            }
        default:
            onError?("Camera access is off. Turn it on in Settings, or enter the server address by hand.")
        }
    }

    private func setUpCamera() {
        guard let device = AVCaptureDevice.default(for: .video),
              let input = try? AVCaptureDeviceInput(device: device),
              session.canAddInput(input) else {
            onError?("This device has no camera. Enter the server address by hand.")
            return
        }
        session.beginConfiguration()
        session.addInput(input)
        let output = AVCaptureMetadataOutput()
        if session.canAddOutput(output) {
            session.addOutput(output)
            output.setMetadataObjectsDelegate(self, queue: .main)
            if output.availableMetadataObjectTypes.contains(.qr) {
                output.metadataObjectTypes = [.qr]
            }
        }
        session.commitConfiguration()

        let layer = AVCaptureVideoPreviewLayer(session: session)
        layer.videoGravity = .resizeAspectFill
        layer.frame = view.bounds
        view.layer.addSublayer(layer)
        previewLayer = layer

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            self?.session.startRunning()
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        previewLayer?.frame = view.bounds
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        stopSession()
    }

    private func stopSession() {
        guard session.isRunning else { return }
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            self?.session.stopRunning()
        }
    }

    func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        guard !handled else { return }
        guard let object = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
              object.type == .qr,
              let text = object.stringValue else { return }
        handled = true
        stopSession()
        onFound?(text)
    }
}
