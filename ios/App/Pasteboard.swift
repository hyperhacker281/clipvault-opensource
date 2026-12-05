import UIKit
import UniformTypeIdentifiers

// The iPad clipboard. iPadOS only lets an app read it while the app is in front, so Clipvault sends it
// when it opens (no "Allow Paste" prompt once Settings > Clipvault > Paste from Other Apps = Allow).
enum Pasteboard {
    private static let d = UserDefaults.standard
    private static var pb: UIPasteboard { .general }

    // changeCount after our own writes and after the last send, so nothing is sent twice or echoed back
    private static var ownCount: Int { get { d.integer(forKey: "cv.pbOwn") } set { d.set(newValue, forKey: "cv.pbOwn") } }
    private static var sentCount: Int { get { d.integer(forKey: "cv.pbSent") } set { d.set(newValue, forKey: "cv.pbSent") } }

    static var autoSend: Bool {
        get { d.object(forKey: "cv.autoSend") as? Bool ?? true }
        set { d.set(newValue, forKey: "cv.autoSend") }
    }

    static func copyText(_ text: String) {
        pb.string = text
        ownCount = pb.changeCount
    }

    /// Passwords relayed from another device: this iPad only (not Universal Clipboard), gone after `seconds`.
    static func copySecret(_ text: String, seconds: Double) {
        pb.setItems([[UTType.utf8PlainText.identifier: text]],
                    options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(max(10, seconds))])
        ownCount = pb.changeCount
    }

    static func copyData(_ data: Data, mime: String, filename: String?) {
        if mime.hasPrefix("text/"), let s = String(data: data, encoding: .utf8) { return copyText(s) }
        var type = UTType(mimeType: mime)
        if type == nil || type == .data, let ext = filename.map({ ($0 as NSString).pathExtension }), !ext.isEmpty { type = UTType(filenameExtension: ext) }
        if mime.hasPrefix("image/"), type == nil || type == .heic || type == .heif, let img = UIImage(data: data) {
            pb.image = img
        } else {
            pb.setData(data, forPasteboardType: (type ?? .data).identifier)
        }
        ownCount = pb.changeCount
    }

    /// Something new on the clipboard that we did not put there and have not sent yet?
    static var hasNew: Bool {
        let c = pb.changeCount
        return c != ownCount && c != sentCount && (pb.hasStrings || pb.hasImages || pb.hasURLs || !pb.types.isEmpty)
    }

    /// Sends the clipboard to Clipvault. Returns a short description, or nil if there was nothing to send.
    @discardableResult
    static func send(force: Bool = false) async throws -> String? {
        guard force || hasNew else { return nil }
        let count = pb.changeCount
        defer { sentCount = count }
        if pb.hasImages, let p = pb.itemProviders.first(where: { $0.hasItemConformingToTypeIdentifier(UTType.image.identifier) }) {
            let type = [UTType.heic, .jpeg, .png, .gif, .webP, .image].first { p.hasItemConformingToTypeIdentifier($0.identifier) } ?? .png
            let data = try await load(p, type: type)
            let ext = type.preferredFilenameExtension ?? "png"
            let name = p.suggestedName.map { ($0 as NSString).pathExtension.isEmpty ? "\($0).\(ext)" : $0 } ?? "photo-\(stamp()).\(ext)"
            try await Api.sendData(data, filename: name, mime: type.preferredMIMEType ?? "image/png")
            return "Photo sent"
        }
        // A copied file (Files app, Mail attachment…): any data that is not plain text or a link
        if let p = pb.itemProviders.first, !pb.hasStrings,
           let id = p.registeredTypeIdentifiers.first(where: { t in
               guard let u = UTType(t) else { return false }
               return u.conforms(to: .data) && !u.conforms(to: .text) && !u.conforms(to: .url)
           }), let type = UTType(id) {
            let data = try await load(p, type: type)
            let ext = type.preferredFilenameExtension ?? "bin"
            let name = p.suggestedName.map { ($0 as NSString).pathExtension.isEmpty ? "\($0).\(ext)" : $0 } ?? "file-\(stamp()).\(ext)"
            try await Api.sendData(data, filename: name, mime: type.preferredMIMEType ?? "application/octet-stream")
            return "File sent"
        }
        if let s = pb.string ?? pb.url?.absoluteString, !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            try await Api.sendText(s)
            return "Clipboard sent"
        }
        return nil
    }

    private static func load(_ p: NSItemProvider, type: UTType) async throws -> Data {
        try await withCheckedThrowingContinuation { cont in
            _ = p.loadDataRepresentation(forTypeIdentifier: type.identifier) { data, err in
                if let data { cont.resume(returning: data) } else { cont.resume(throwing: err ?? ApiError.server(0, "Could not read the clipboard")) }
            }
        }
    }

    private static func stamp() -> String {
        let f = DateFormatter(); f.dateFormat = "yyyyMMdd-HHmmss"; return f.string(from: Date())
    }
}
