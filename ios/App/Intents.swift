import AppIntents
import UniformTypeIdentifiers

// Shortcuts actions (also usable from Siri, the Action button and Shortcuts automations).
struct SendTextIntent: AppIntent {
    static var title: LocalizedStringResource = "Send Text to Clipvault"
    static var openAppWhenRun = false
    #if compiler(>=6.2)
    @available(iOS 26.0, *)
    static var supportedModes: IntentModes { .background }
    #endif
    static var description = IntentDescription("Sends text to your other Clipvault devices.")
    @Parameter(title: "Text") var text: String

    func perform() async throws -> some IntentResult & ProvidesDialog {
        try await Api.sendText(text)
        return .result(dialog: "Sent to Clipvault")
    }
}

struct SendFileIntent: AppIntent {
    static var title: LocalizedStringResource = "Send File to Clipvault"
    static var openAppWhenRun = false
    #if compiler(>=6.2)
    @available(iOS 26.0, *)
    static var supportedModes: IntentModes { .background }
    #endif
    static var description = IntentDescription("Sends a file or photo to your other Clipvault devices, with its name.")
    @Parameter(title: "File") var file: IntentFile

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let name = file.filename.isEmpty ? "file" : file.filename
        let mime = file.type?.preferredMIMEType ?? Api.mime(for: name)
        if let url = file.fileURL {
            let ok = url.startAccessingSecurityScopedResource()
            defer { if ok { url.stopAccessingSecurityScopedResource() } }
            try await Api.sendFile(url, filename: name, mime: mime)
        } else {
            try await Api.sendData(file.data, filename: name, mime: mime)
        }
        return .result(dialog: "Sent \(name) to Clipvault")
    }
}

struct SendClipboardIntent: AppIntent {
    static var title: LocalizedStringResource = "Send Clipboard to Clipvault"
    static var description = IntentDescription("Opens Clipvault and sends what is on the clipboard.")
    static var openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        WebViewController.shared.handle(url: URL(string: "clipvault://send")!)
        return .result()
    }
}

struct CopyLatestClipIntent: AppIntent {
    static var title: LocalizedStringResource = "Copy Latest Clip"
    static var openAppWhenRun = false
    #if compiler(>=6.2)
    @available(iOS 26.0, *)
    static var supportedModes: IntentModes { .background }
    #endif
    static var description = IntentDescription("Puts the newest clip from your other devices on the iPad clipboard.")

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        guard let latest = try await Api.latestFromOthers() else { return .result(dialog: "No clips from other devices yet") }
        let (data, mime, name) = latest
        Pasteboard.copyData(data, mime: mime, filename: name)
        return .result(dialog: mime.hasPrefix("text/") ? "Copied the latest clip" : "Copied \(name ?? "the file")")
    }
}

struct GetLatestClipIntent: AppIntent {
    static var title: LocalizedStringResource = "Get Latest Clip"
    static var openAppWhenRun = false
    #if compiler(>=6.2)
    @available(iOS 26.0, *)
    static var supportedModes: IntentModes { .background }
    #endif
    static var description = IntentDescription("Gives the newest clip from your other devices as a file (text clips as a .txt file).")

    func perform() async throws -> some IntentResult & ReturnsValue<IntentFile?> {
        guard let latest = try await Api.latestFromOthers() else { return .result(value: nil) }
        let (data, mime, name) = latest
        let type = UTType(mimeType: mime) ?? .data
        let filename = name ?? "clip.\(type.preferredFilenameExtension ?? "txt")"
        return .result(value: IntentFile(data: data, filename: filename, type: type))
    }
}

struct ClipvaultShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: SendClipboardIntent(), phrases: ["Send clipboard with \(.applicationName)", "\(.applicationName) send clipboard"],
                    shortTitle: "Send Clipboard", systemImageName: "arrow.up.doc.on.clipboard")
        AppShortcut(intent: CopyLatestClipIntent(), phrases: ["Copy latest clip from \(.applicationName)", "\(.applicationName) get latest"],
                    shortTitle: "Copy Latest Clip", systemImageName: "doc.on.clipboard")
        AppShortcut(intent: SendTextIntent(), phrases: ["Send text with \(.applicationName)"],
                    shortTitle: "Send Text", systemImageName: "text.bubble")
        AppShortcut(intent: SendFileIntent(), phrases: ["Send a file with \(.applicationName)"],
                    shortTitle: "Send File", systemImageName: "doc.badge.arrow.up")
    }
}
