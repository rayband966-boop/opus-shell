import SwiftUI

struct SetupView: View {
    @Binding var serverURL: String
    let onConnect: () -> Void
    let isFirstRun: Bool

    @State private var input = ""
    @State private var errorText: String?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("http://192.168.1.20:3000", text: $input)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .textContentType(.URL)
                } header: {
                    Text("Opus Shell server address")
                } footer: {
                    Text("Opus Shell for iPhone (beta) opens the Opus Shell web app from a server you run on your computer or host. The server must be reachable from this iPhone. To reach a server on your local network, start it with HOST=0.0.0.0.")
                }

                if let errorText {
                    Section {
                        Text(errorText).foregroundStyle(.red)
                    }
                }

                Section {
                    Button("Connect") {
                        connect()
                    }
                    .disabled(input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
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
        onConnect()
        if !isFirstRun {
            dismiss()
        }
    }
}
