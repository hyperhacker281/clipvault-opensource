import UIKit
import SwiftUI
import UniformTypeIdentifiers

// Share sheet: Photos / Files / Safari / any app → Share → Clipvault. Keeps real file names (HEIC stays HEIC).
@objc(ShareViewController)
final class ShareViewController: UIViewController {
    private let model = ShareModel()

    override func viewDidLoad() {
        super.viewDidLoad()
        let host = UIHostingController(rootView: ShareView(model: model, close: { [weak self] in self?.finish() }))
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        host.view.backgroundColor = .clear
        view.addSubview(host.view)
        host.didMove(toParent: self)
        let items = (extensionContext?.inputItems as? [NSExtensionItem]) ?? []
        Task { await model.send(items.flatMap { $0.attachments ?? [] }) { [weak self] in self?.finish() } }
    }

    private func finish() {
        extensionContext?.completeRequest(returningItems: nil)
    }
}

@MainActor
final class ShareModel: ObservableObject {
    @Published var title = "Sending to Clipvault…"
    @Published var detail = ""
    @Published var progress = 0.0
    @Published var state = State.sending
    enum State { case sending, done, failed }

    func send(_ providers: [NSItemProvider], done: @escaping () -> Void) async {
        var sent = 0
        do {
            for (i, p) in providers.enumerated() {
                detail = providers.count > 1 ? "\(i + 1) of \(providers.count)" : ""
                if try await sendOne(p, index: i, of: providers.count) { sent += 1 }
            }
            guard sent > 0 else { throw ApiError.server(0, "Nothing that Clipvault can send") }
            state = .done
            title = sent == 1 ? "Sent" : "Sent \(sent) items"
            progress = 1
            try? await Task.sleep(nanoseconds: 700_000_000)
            done()
        } catch {
            state = .failed
            title = "Couldn't send"
            detail = error.localizedDescription
        }
    }

    private func sendOne(_ p: NSItemProvider, index: Int, of total: Int) async throws -> Bool {
        let types = p.registeredTypeIdentifiers.compactMap(UTType.init)
        let step = { (f: Double) in self.progress = (Double(index) + f) / Double(total) }
        // Files and photos: the file itself (name kept)
        if let t = types.first(where: { ($0.conforms(to: .data) || $0.conforms(to: .package)) && !$0.conforms(to: .text) && !$0.conforms(to: .url) })
            ?? types.first(where: { $0.conforms(to: .fileURL) }) {
            let (url, name) = try await file(p, type: t)
            defer { try? FileManager.default.removeItem(at: url) }
            let mime = t.preferredMIMEType ?? Api.mime(for: name)
            try await Api.sendFile(url, filename: name, mime: mime) { f in Task { @MainActor in step(f) } }
            return true
        }
        // Links and text
        if p.hasItemConformingToTypeIdentifier(UTType.url.identifier), let u = try await p.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL {
            try await Api.sendText(u.absoluteString); step(1); return true
        }
        if p.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
            let item = try await p.loadItem(forTypeIdentifier: UTType.plainText.identifier)
            let text = (item as? String) ?? (item as? Data).flatMap { String(data: $0, encoding: .utf8) } ?? (item as? URL).flatMap { try? String(contentsOf: $0) }
            if let text, !text.isEmpty { try await Api.sendText(text); step(1); return true }
        }
        return false
    }

    // Copies the shared file to our temp folder (the provider's copy is deleted when the callback returns).
    private func file(_ p: NSItemProvider, type: UTType) async throws -> (URL, String) {
        try await withCheckedThrowingContinuation { cont in
            _ = p.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, err in
                guard let url else { return cont.resume(throwing: err ?? ApiError.server(0, "Could not read the file")) }
                var name = p.suggestedName ?? url.lastPathComponent
                if (name as NSString).pathExtension.isEmpty, !url.pathExtension.isEmpty { name += "." + url.pathExtension }
                let dest = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathExtension(url.pathExtension)
                do {
                    try FileManager.default.copyItem(at: url, to: dest)
                    cont.resume(returning: (dest, name))
                } catch { cont.resume(throwing: error) }
            }
        }
    }
}

struct ShareView: View {
    @ObservedObject var model: ShareModel
    let close: () -> Void
    private let accent = Color(red: 99 / 255, green: 102 / 255, blue: 241 / 255)

    var body: some View {
        ZStack {
            Color.black.opacity(0.25).ignoresSafeArea()
            VStack(spacing: 14) {
                ZStack {
                    Circle().fill(accent.opacity(0.12)).frame(width: 64, height: 64)
                    Image(systemName: model.state == .failed ? "exclamationmark.triangle.fill" : model.state == .done ? "checkmark" : "arrow.up.doc.on.clipboard")
                        .font(.system(size: 26, weight: .semibold))
                        .foregroundStyle(model.state == .failed ? .orange : accent)
                }
                Text(model.title).font(.headline)
                if !model.detail.isEmpty {
                    Text(model.detail).font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
                }
                if model.state == .sending {
                    ProgressView(value: model.progress).tint(accent).frame(width: 220)
                }
                Button(model.state == .sending ? "Cancel" : "Close", action: close)
                    .buttonStyle(.bordered)
            }
            .padding(28)
            .frame(maxWidth: 340)
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 22))
        }
    }
}
