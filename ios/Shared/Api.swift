import Foundation
import UniformTypeIdentifiers

// Talks to the Clipvault server (Tailscale only). Used by the app, the share sheet and the widgets.
enum CV {
    static let server = URL(string: Bundle.main.object(forInfoDictionaryKey: "ClipvaultServerURL") as? String ?? "")
        .flatMap { $0.scheme == "https" && $0.host != nil ? $0 : nil }
        ?? URL(string: "https://clipvault.example.invalid")!
    static let device = "iPad"
    static let chunk = 8 * 1024 * 1024          // same piece size as the web app (Traefik has a 60 s read timeout)
    static let singleMax = 16 * 1024 * 1024     // bigger files go up in pieces
}

struct ClipItem: Decodable, Identifiable, Hashable {
    let id: String
    let kind: String
    let text: String?
    let filename: String?
    let mime: String?
    let size: Int?
    let device: String?
    let created_at: Double?

    var title: String {
        if kind == "text", let t = text { return t.trimmingCharacters(in: .whitespacesAndNewlines) }
        return filename ?? kind.capitalized
    }
    var symbol: String {
        switch kind {
        case "text": return "text.alignleft"
        case "image": return "photo"
        case "bundle": return "square.stack.3d.up"
        default: return "doc"
        }
    }
    var date: Date? { created_at.map { Date(timeIntervalSince1970: $0 / 1000) } }
}

private struct ClipList: Decodable { let clips: [ClipItem] }

enum ApiError: LocalizedError {
    case server(Int, String)
    case offline
    var errorDescription: String? {
        switch self {
        case .server(let code, let msg): return msg.isEmpty ? "Server error \(code)" : msg
        case .offline: return "Clipvault can't be reached. Is Tailscale on?"
        }
    }
}

enum Api {
    static let session: URLSession = {
        let c = URLSessionConfiguration.default
        c.timeoutIntervalForRequest = 60
        c.waitsForConnectivity = false
        return URLSession(configuration: c)
    }()

    static func request(_ path: String, method: String = "GET") -> URLRequest {
        var r = URLRequest(url: URL(string: path, relativeTo: CV.server)!)
        r.httpMethod = method
        r.setValue("1", forHTTPHeaderField: "X-Clipvault")
        r.setValue(CV.device, forHTTPHeaderField: "X-Device")
        return r
    }

    @discardableResult
    static func send(_ r: URLRequest, body: Data? = nil) async throws -> (Data, HTTPURLResponse) {
        do {
            let (data, resp) = try await (body == nil ? session.data(for: r) : session.upload(for: r, from: body!))
            let http = resp as! HTTPURLResponse
            if http.statusCode >= 400 {
                let msg = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String ?? ""
                throw ApiError.server(http.statusCode, msg)
            }
            return (data, http)
        } catch let e as URLError where [.notConnectedToInternet, .cannotFindHost, .cannotConnectToHost, .timedOut, .networkConnectionLost, .dnsLookupFailed].contains(e.code) {
            throw ApiError.offline
        }
    }

    static func clips() async throws -> [ClipItem] {
        let (data, _) = try await send(request("/api/clips"))
        return try JSONDecoder().decode(ClipList.self, from: data).clips
    }

    static func sendText(_ text: String) async throws {
        var r = request("/api/clips", method: "POST")
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        try await send(r, body: try JSONSerialization.data(withJSONObject: ["text": text]))
    }

    static func mime(for filename: String?, fallback: String = "application/octet-stream") -> String {
        guard let ext = filename.map({ ($0 as NSString).pathExtension }), !ext.isEmpty,
              let t = UTType(filenameExtension: ext), let m = t.preferredMIMEType else { return fallback }
        return m
    }

    static func sendData(_ data: Data, filename: String, mime: String) async throws {
        if data.count > CV.singleMax {
            let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            try data.write(to: tmp)
            defer { try? FileManager.default.removeItem(at: tmp) }
            return try await sendFile(tmp, filename: filename, mime: mime)
        }
        var r = request("/api/clips", method: "POST")
        r.setValue(mime, forHTTPHeaderField: "Content-Type")
        r.setValue(encode(filename), forHTTPHeaderField: "X-Filename")
        try await send(r, body: data)
    }

    // Files from disk: small ones in one request, big ones in 8 MB pieces (POST /api/uploads, PUT pieces, POST with X-Upload).
    static func sendFile(_ url: URL, filename: String, mime: String, progress: ((Double) -> Void)? = nil) async throws {
        let size = (try FileManager.default.attributesOfItem(atPath: url.path)[.size] as? NSNumber)?.intValue ?? 0
        if size <= CV.singleMax {
            var r = request("/api/clips", method: "POST")
            r.setValue(mime, forHTTPHeaderField: "Content-Type")
            r.setValue(encode(filename), forHTTPHeaderField: "X-Filename")
            r.timeoutInterval = 300
            _ = try await session.upload(for: r, fromFile: url)
            progress?(1)
            return
        }
        var start = request("/api/uploads", method: "POST")
        start.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let (sd, _) = try await send(start, body: try JSONSerialization.data(withJSONObject: ["size": size]))
        guard let uid = (try JSONSerialization.jsonObject(with: sd) as? [String: Any])?["uid"] as? String else { throw ApiError.server(500, "No upload id") }
        let fh = try FileHandle(forReadingFrom: url)
        defer { try? fh.close() }
        var offset = 0
        while offset < size {
            let piece = try fh.read(upToCount: CV.chunk) ?? Data()
            if piece.isEmpty { break }
            var put = request("/api/uploads/\(uid)", method: "PUT")
            put.setValue(String(offset), forHTTPHeaderField: "X-Offset")
            put.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
            try await send(put, body: piece)
            offset += piece.count
            progress?(Double(offset) / Double(size))
        }
        var done = request("/api/clips", method: "POST")
        done.setValue(mime, forHTTPHeaderField: "Content-Type")
        done.setValue(encode(filename), forHTTPHeaderField: "X-Filename")
        done.setValue(uid, forHTTPHeaderField: "X-Upload")
        try await send(done, body: Data())
    }

    /// The newest clip sent by another device: (data, mime, filename, kind).
    static func latestFromOthers() async throws -> (Data, String, String?)? {
        var r = request("/api/clips/latest/raw?not=\(encode(CV.device))&max=200")
        r.timeoutInterval = 120
        do {
            let (data, http) = try await send(r)
            return (data, http.mimeType ?? "text/plain", http.suggestedFilename)
        } catch ApiError.server(404, _) { return nil }
    }

    static func raw(_ id: String) async throws -> (Data, String, String?) {
        var r = request("/api/clips/\(id)/raw")
        r.timeoutInterval = 300
        let (data, http) = try await send(r)
        return (data, http.mimeType ?? "application/octet-stream", http.suggestedFilename)
    }

    static func encode(_ s: String) -> String {
        s.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~ "))) ?? s
    }
}
