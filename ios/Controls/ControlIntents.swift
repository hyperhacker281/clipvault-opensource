import AppIntents
import UIKit
import UniformTypeIdentifiers

// Intents behind the Control Center buttons. Compiled into the app AND the widget extension (controls need both);
// app-only code is behind CLIPVAULT_APP (set for the app target only).

/// Send clipboard: iPadOS only lets the app in front read the clipboard, so this opens Clipvault, which sends it.
@available(iOS 18.0, *)
struct ControlSendClipboardIntent: AppIntent {
    static var title: LocalizedStringResource = "Send Clipboard"
    static var description = IntentDescription("Opens Clipvault and sends what is on the clipboard.")
    static var openAppWhenRun = true
    static var isDiscoverable = false

    @MainActor
    func perform() async throws -> some IntentResult {
        #if CLIPVAULT_APP
        WebViewController.shared.handle(url: URL(string: "clipvault://send")!)
        #endif
        return .result()
    }
}

/// Get latest: runs without opening Clipvault - fetches the newest clip from another device (or a password relayed
/// in the last 60 s) and puts it on the clipboard.
@available(iOS 18.0, *)
struct ControlCopyLatestIntent: AppIntent {
    static var title: LocalizedStringResource = "Copy Latest Clip"
    static var description = IntentDescription("Copies the newest clip from your other devices.")
    static var isDiscoverable = false
    static var openAppWhenRun = false
    #if compiler(>=6.2)
    /// iPadOS 26+: run in the background, never bring Clipvault to the front.
    @available(iOS 26.0, *)
    static var supportedModes: IntentModes { .background }
    #endif

    func perform() async throws -> some IntentResult {
        guard let latest = try await Api.latestFromOthers() else { return .result() }
        let (data, mime, name) = latest
        await MainActor.run {
            let pb = UIPasteboard.general
            if mime.hasPrefix("text/"), let s = String(data: data, encoding: .utf8) {
                pb.string = s
            } else if mime.hasPrefix("image/"), let img = UIImage(data: data) {
                pb.image = img
            } else {
                var type = UTType(mimeType: mime)
                if type == nil || type == .data, let ext = name.map({ ($0 as NSString).pathExtension }), !ext.isEmpty { type = UTType(filenameExtension: ext) }
                pb.setData(data, forPasteboardType: (type ?? .data).identifier)
            }
        }
        return .result()
    }
}
