import SwiftUI
import AVFoundation
import UIKit

// Keeps the app process alive while a reply is streaming, so the answer is not
// cut off when the user leaves the app. Uses a silent audio loop (background
// mode "audio") plus a background task as a safety net.
final class BackgroundKeeper {
    static let shared = BackgroundKeeper()
    private var player: AVAudioPlayer?
    private var backgroundTask: UIBackgroundTaskIdentifier = .invalid

    func start() {
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
        try? session.setActive(true)

        if player == nil {
            if let data = Self.silentWavData() {
                player = try? AVAudioPlayer(data: data, fileTypeHint: AVFileType.wav.rawValue)
                player?.numberOfLoops = -1
                player?.volume = 0
                player?.prepareToPlay()
            }
        }
        player?.play()

        if backgroundTask == .invalid {
            backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "OpusShell.stream") { [weak self] in
                self?.endBackgroundTask()
            }
        }
    }

    func stop() {
        player?.stop()
        endBackgroundTask()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func endBackgroundTask() {
        if backgroundTask != .invalid {
            UIApplication.shared.endBackgroundTask(backgroundTask)
            backgroundTask = .invalid
        }
    }

    // Build a short (1 second) silent WAV in memory so the audio session stays active.
    private static func silentWavData() -> Data? {
        let sampleRate: Int = 44100
        let channels: Int = 1
        let bitsPerSample: Int = 16
        let frames = sampleRate // 1 second
        let dataSize = frames * channels * (bitsPerSample / 8)
        var data = Data()
        // RIFF header
        data.append("RIFF".data(using: .ascii)!)
        data.appendLE(UInt32(36 + dataSize))
        data.append("WAVE".data(using: .ascii)!)
        data.append("fmt ".data(using: .ascii)!)
        data.appendLE(UInt32(16))
        data.appendLE(UInt16(1)) // PCM
        data.appendLE(UInt16(channels))
        data.appendLE(UInt32(sampleRate))
        data.appendLE(UInt32(sampleRate * channels * (bitsPerSample / 8)))
        data.appendLE(UInt16(channels * (bitsPerSample / 8)))
        data.appendLE(UInt16(bitsPerSample))
        data.append("data".data(using: .ascii)!)
        data.appendLE(UInt32(dataSize))
        data.append(Data(count: dataSize)) // silence
        return data
    }
}

private extension Data {
    mutating func appendLE<T: FixedWidthInteger>(_ value: T) {
        var v = value.littleEndian
        for i in 0..<MemoryLayout<T>.size {
            append(UInt8((v >> (i * 8)) & 0xFF))
        }
    }
}

@main
struct OpusShellApp: App {
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView()
        }
        .onChange(of: scenePhase) { newPhase in
            switch newPhase {
            case .background:
                BackgroundKeeper.shared.start()
            case .active:
                BackgroundKeeper.shared.stop()
            default:
                break
            }
        }
    }
}

// Opus Shell for iPhone runs fully on the phone: the web client is built into
// the app and small scripts in the app (ondevice-1..4.js) answer the same /api
// routes and talk to AI providers directly. Chats, settings, projects, memories
// and AI keys stay in the phone's local storage. No computer or server is needed.
struct RootView: View {
    var body: some View {
        WebView(url: opusLocalAppURL, reloadToken: 0)
            .ignoresSafeArea()
    }
}
