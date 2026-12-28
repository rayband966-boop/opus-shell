import SwiftUI
import AVFoundation

enum PairScanResult {
    case link(server: String, code: String)
    case code(String)
    case failed(String)
}

enum PairError: Error {
    case failed(String)
    var message: String {
        switch self {
        case .failed(let text): return text
        }
    }
}

// Reads the pairing QR code from `opus-shell pair --remote <address>`.
// The link looks like: opus-shell://pair?server=<address>&code=<6 letters>
func parsePairCode(_ raw: String) -> PairScanResult {
    let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if text.isEmpty { return .failed("The QR code is empty.") }
    guard let url = URL(string: text), let scheme = url.scheme?.lowercased(), scheme == "opus-shell" else {
        return .failed("That is not an Opus Shell pairing code.")
    }
    let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
    let server = items.first { $0.name == "server" }?.value ?? ""
    let code = (items.first { $0.name == "code" }?.value ?? "").uppercased()
    if server.isEmpty { return .failed("The QR code has no server address.") }
    guard let serverURL = URL(string: server), let s = serverURL.scheme?.lowercased(), s == "http" || s == "https" else {
        return .failed("The server address in the QR code is not valid.")
    }
    let valid = code.count == 6 && code.allSatisfy { "ABCDEFGHJKLMNPQRSTUVWXYZ23456789".contains($0) }
    guard valid else { return .failed("The pairing code in the QR code is not valid.") }
    return .link(server: server, code: code)
}

struct PairScannerView: View {
    var onResult: (PairScanResult) -> Void
    var onCancel: () -> Void
    @State private var status = AVCaptureDevice.authorizationStatus(for: .video)

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if status == .authorized {
                QRCameraView { text in
                    onResult(parsePairCode(text))
                }
                .ignoresSafeArea()
            } else {
                VStack(spacing: 14) {
                    Image(systemName: "qrcode.viewfinder")
                        .font(.system(size: 48))
                        .foregroundStyle(.white)
                    Text("Camera access is needed to scan the pairing QR code.")
                        .multilineTextAlignment(.center)
                        .foregroundStyle(.white)
                        .padding(.horizontal, 30)
                    Button {
                        if let url = URL(string: UIApplication.openSettingsURLString) {
                            UIApplication.shared.open(url)
                        }
                    } label: {
                        Text(status == .denied ? "Open Settings" : "Allow Camera")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .padding(.horizontal, 40)
                }
            }
            VStack {
                HStack {
                    Spacer()
                    Button {
                        onCancel()
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.system(size: 30))
                            .foregroundStyle(.white)
                            .padding(16)
                    }
                }
                Spacer()
                Text("Point the camera at the QR code from `opus-shell pair`")
                    .font(.footnote)
                    .foregroundStyle(.white)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 8)
                    .background(Color.black.opacity(0.55))
                    .clipShape(Capsule())
                    .padding(.bottom, 30)
            }
        }
        .onAppear {
            if status == .notDetermined {
                AVCaptureDevice.requestAccess(for: .video) { granted in
                    DispatchQueue.main.async {
                        status = granted ? .authorized : .denied
                    }
                }
            }
        }
    }
}

// Minimal AVFoundation camera view. It calls onCode once.
struct QRCameraView: UIViewRepresentable {
    var onCode: (String) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onCode: onCode)
    }

    func makeUIView(context: Context) -> PreviewView {
        let view = PreviewView()
        let session = AVCaptureSession()
        view.session = session
        view.previewLayer.session = session
        view.previewLayer.videoGravity = .resizeAspectFill

        guard let device = AVCaptureDevice.default(for: .video),
              let input = try? AVCaptureDeviceInput(device: device),
              session.canAddInput(input) else {
            return view
        }
        session.addInput(input)
        let output = AVCaptureMetadataOutput()
        guard session.canAddOutput(output) else { return view }
        session.addOutput(output)
        output.setMetadataObjectsDelegate(context.coordinator, queue: DispatchQueue.main)
        if output.availableMetadataObjectTypes.contains(.qr) {
            output.metadataObjectTypes = [.qr]
        }
        DispatchQueue.global(qos: .userInitiated).async {
            session.startRunning()
        }
        return view
    }

    func updateUIView(_ uiView: PreviewView, context: Context) {}

    final class Coordinator: NSObject, AVCaptureMetadataOutputObjectsDelegate {
        let onCode: (String) -> Void
        private var done = false

        init(onCode: @escaping (String) -> Void) {
            self.onCode = onCode
        }

        func metadataOutput(
            _ output: AVCaptureMetadataOutput,
            didOutput metadataObjects: [AVMetadataObject],
            from connection: AVCaptureConnection
        ) {
            guard !done else { return }
            guard let object = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
                  object.type == .qr, let text = object.stringValue, !text.isEmpty else { return }
            done = true
            onCode(text)
        }
    }

    final class PreviewView: UIView {
        let previewLayer = AVCaptureVideoPreviewLayer()
        var session: AVCaptureSession?

        override init(frame: CGRect) {
            super.init(frame: frame)
            previewLayer.frame = bounds
            previewLayer.videoGravity = .resizeAspectFill
            layer.addSublayer(previewLayer)
        }

        required init?(coder: NSCoder) {
            fatalError("init(coder:) is not used")
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            previewLayer.frame = bounds
        }
    }
}

// Talks to the Opus Shell server for pairing.
enum PairClaimer {
    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 12
        config.timeoutIntervalForResource = 20
        return URLSession(configuration: config)
    }()

    struct ClaimBody: Encodable {
        let code: String
        let deviceName: String
        let platform: String
    }

    struct ClaimReply: Decodable {
        struct Device: Decodable { let id: String; let name: String }
        let token: String
        let device: Device
    }

    struct ApiError: Decodable {
        struct Inner: Decodable { let code: String; let message: String }
        let error: Inner
    }

    static func claim(base: String, code: String, deviceName: String) async throws -> String {
        guard let url = URL(string: base + "/api/pair/claim") else {
            throw PairError.failed("The server address is not valid.")
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.httpBody = try JSONEncoder().encode(ClaimBody(code: code, deviceName: deviceName, platform: "ios"))
        do {
            let (data, response) = try await session.data(for: req)
            guard let http = response as? HTTPURLResponse else {
                throw PairError.failed("The server did not answer correctly.")
            }
            if http.statusCode == 200 {
                let reply = try JSONDecoder().decode(ClaimReply.self, from: data)
                return reply.token
            }
            if let apiError = try? JSONDecoder().decode(ApiError.self, from: data) {
                switch apiError.error.code {
                case "INVALID_CODE":
                    throw PairError.failed("The pairing code is wrong or has expired. Run `opus-shell pair` on the computer again to get a new code.")
                case "RATE_LIMITED":
                    throw PairError.failed("Too many wrong codes. Wait 10 minutes and try again.")
                default:
                    throw PairError.failed(apiError.error.message)
                }
            }
            throw PairError.failed("The server refused the pairing (HTTP \(http.statusCode)).")
        } catch let err as PairError {
            throw err
        } catch {
            throw PairError.failed("Could not reach the server at \(base). Check the address and that the phone is on the same network.")
        }
    }

    // Checks that the server answers and is an Opus Shell server.
    static func checkHealth(base: String) async -> Result<Void, Error> {
        guard let url = URL(string: base + "/api/health") else {
            return .failure(PairError.failed("The server address is not valid."))
        }
        var req = URLRequest(url: url)
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        do {
            let (data, response) = try await session.data(for: req)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
                return .failure(PairError.failed("The server did not answer correctly."))
            }
            guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  json["ok"] as? Bool == true else {
                return .failure(PairError.failed("That address is not an Opus Shell server."))
            }
            return .success(())
        } catch {
            return .failure(PairError.failed("Could not reach the server at \(base). Check the address and that the phone is on the same network."))
        }
    }

    // After pairing, checks that the saved token works on the server.
    static func checkToken(base: String, token: String) async -> Result<Void, Error> {
        guard let url = URL(string: base + "/api/settings") else {
            return .failure(PairError.failed("The server address is not valid."))
        }
        var req = URLRequest(url: url)
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue(token, forHTTPHeaderField: "X-Opus-Token")
        do {
            let (_, response) = try await session.data(for: req)
            guard let http = response as? HTTPURLResponse else {
                return .failure(PairError.failed("The server did not answer correctly."))
            }
            if http.statusCode == 200 { return .success(()) }
            return .failure(PairError.failed("The server did not accept the device token (HTTP \(http.statusCode))."))
        } catch {
            return .failure(PairError.failed("Could not reach the server to check the pairing."))
        }
    }
}
