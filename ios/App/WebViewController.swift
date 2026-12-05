import UIKit
import WebKit
import WidgetKit

// The Clipvault web app in a WKWebView plus the native parts the page can't do itself:
// clipboard without focus/gesture rules, Face ID vault unlock, downloads to Files, send-on-open.
// Bridge: page -> window.webkit.messageHandlers.cv.postMessage({type, ...}); native -> window.__cvBio / __cvToast.
@MainActor
final class WebViewController: UIViewController, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    static let shared = WebViewController()

    private var web: WKWebView!
    private let offline = UIStackView()
    private let hud = UILabel()
    private var loaded = false
    private var pendingURL: URL?
    private var downloads: [WKDownload: URL] = [:]

    static var version: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1" }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground

        let ucc = WKUserContentController()
        ucc.add(WeakHandler(self), name: "cv")
        ucc.addUserScript(WKUserScript(source: bootScript(), injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let cfg = WKWebViewConfiguration()
        cfg.userContentController = ucc
        cfg.applicationNameForUserAgent = "Mobile/15E148 Safari/604.1 ClipvaultiOS/\(Self.version)"
        cfg.allowsInlineMediaPlayback = true
        cfg.websiteDataStore = .default()

        web = WKWebView(frame: .zero, configuration: cfg)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsLinkPreview = true
        web.isInspectable = true
        web.translatesAutoresizingMaskIntoConstraints = false
        let refresh = UIRefreshControl()
        refresh.addTarget(self, action: #selector(pullToRefresh(_:)), for: .valueChanged)
        web.scrollView.refreshControl = refresh
        view.addSubview(web)

        buildOffline()
        buildHud()
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            web.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            web.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        load()
    }

    // MARK: page

    private func bootScript() -> String {
        """
        window.__cvIOS = { device: \(js(CV.device)), version: \(js(Self.version)), bio: \(js(Bio.status())),
          bioOn: \(Bio.enabled()), autoSend: \(Pasteboard.autoSend),
          post: function (m) { window.webkit.messageHandlers.cv.postMessage(m); } };
        """
    }

    private func load(_ fragment: String? = nil) {
        var c = URLComponents(url: CV.server, resolvingAgainstBaseURL: false)!
        c.fragment = fragment
        web.load(URLRequest(url: c.url!))
    }

    @objc private func pullToRefresh(_ r: UIRefreshControl) {
        web.reload()
        r.endRefreshing()
    }

    func becameActive() {
        if !loaded { load() }
        web?.evaluateJavaScript("window.__cvAppShown && window.__cvAppShown()", completionHandler: nil)
        if let u = pendingURL { pendingURL = nil; handle(url: u); return }
        guard Pasteboard.autoSend, Pasteboard.hasNew else { return }
        Task { await sendClipboard(quiet: true) }
    }

    func wentToBackground() {
        web?.evaluateJavaScript("window.__cvAppHidden && window.__cvAppHidden()", completionHandler: nil)
    }

    // clipvault://send · clipvault://latest · clipvault://copy/<id> · clipvault://vault
    func handle(url: URL) {
        guard isViewLoaded, web != nil else { pendingURL = url; return }
        switch url.host {
        case "send": Task { await sendClipboard(quiet: false, force: true) }
        case "latest": Task { await copyLatest() }
        case "copy":
            let id = url.lastPathComponent
            if !id.isEmpty, id != "/" { Task { await copyClip(id) } }
        case "vault": web.evaluateJavaScript("document.querySelector('#tab-vault') && document.querySelector('#tab-vault').click()", completionHandler: nil)
        default: break
        }
    }

    // MARK: native actions

    func sendClipboard(quiet: Bool, force: Bool = false) async {
        do {
            if let what = try await Pasteboard.send(force: force) { show(what) }
            else if !quiet { show("Nothing new on the clipboard") }
        } catch {
            show(error.localizedDescription, bad: true)
        }
    }

    func copyLatest() async {
        do {
            guard let latest = try await Api.latestFromOthers() else { return show("No clips from other devices yet") }
            let (data, mime, name) = latest
            Pasteboard.copyData(data, mime: mime, filename: name)
            show(mime.hasPrefix("text/") ? "Latest clip copied" : "Copied \(name ?? "file")")
        } catch { show(error.localizedDescription, bad: true) }
    }

    func copyClip(_ id: String) async {
        do {
            let (data, mime, name) = try await Api.raw(id)
            Pasteboard.copyData(data, mime: mime, filename: name)
            show(mime.hasPrefix("text/") ? "Copied" : "Copied \(name ?? "file")")
        } catch { show(error.localizedDescription, bad: true) }
    }

    // MARK: bridge

    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let m = message.body as? [String: Any], let type = m["type"] as? String else { return }
        onMessage(type, m)
    }

    private func onMessage(_ type: String, _ m: [String: Any]) {
        switch type {
        case "copy":
            if let t = m["text"] as? String { Pasteboard.copyText(t) }
        case "copySecret":
            if let t = m["text"] as? String { Pasteboard.copySecret(t, seconds: (m["seconds"] as? NSNumber)?.doubleValue ?? 60) }
        case "copyClip":
            if let id = m["id"] as? String { Task { await copyClip(id) } }
        case "sendClipboard":
            Task { await sendClipboard(quiet: false, force: true) }
        case "autoSend":
            Pasteboard.autoSend = (m["on"] as? Bool) ?? true
        case "openSettings":
            if let u = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(u) }
        case "clipsChanged":
            WidgetCenter.shared.reloadAllTimelines()
        case "bio":
            bio(method: m["method"] as? String ?? "", args: m["args"] as? [Any] ?? [], id: m["id"] as? String ?? "")
        default: break
        }
    }

    private func bio(method: String, args: [Any], id: String) {
        func reply(_ ok: Bool, _ data: String) {
            web.evaluateJavaScript("window.__cvBio && window.__cvBio(\(js(id)), \(ok), \(js(data)))", completionHandler: nil)
        }
        switch method {
        case "bioEnroll":
            do {
                try Bio.enroll(rawKeyB64: args.first as? String ?? "")
                web.evaluateJavaScript("window.__cvIOS.bioOn = true", completionHandler: nil)
                reply(true, "")
            } catch { reply(false, error.localizedDescription) }
        case "bioUnlock":
            Task {
                do { reply(true, try await Bio.unlock()) }
                catch {
                    if (error as? BioError)?.message == "invalidated" { Bio.disable(); web.evaluateJavaScript("window.__cvIOS.bioOn = false", completionHandler: nil) }
                    reply(false, error.localizedDescription)
                }
            }
        case "bioDisable":
            Bio.disable()
            web.evaluateJavaScript("window.__cvIOS.bioOn = false", completionHandler: nil)
        default:
            reply(false, "unknown")
        }
    }

    // MARK: navigation

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if url.scheme == "blob" || url.scheme == "data" || url.scheme == "about" { return .allow }
        if url.host != CV.server.host {
            if action.navigationType == .linkActivated || action.targetFrame == nil { _ = await UIApplication.shared.open(url); return .cancel }
            return .allow
        }
        if action.shouldPerformDownload || url.query?.contains("download") == true { return .download }
        return .allow
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        let attach = ((response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? "").lowercased().hasPrefix("attachment")
        return attach || !response.canShowMIMEType ? .download : .allow
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }

    // target=_blank on our own pages: open in place
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url {
            if url.host == CV.server.host { webView.load(action.request) } else { UIApplication.shared.open(url) }
        }
        return nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loaded = true
        offline.isHidden = true
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code == NSURLErrorCancelled { return }
        loaded = false
        offline.isHidden = false
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    // MARK: downloads -> share sheet (Save to Files, Photos, AirDrop…)

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String) async -> URL? {
        let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("Downloads", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var dest = dir.appendingPathComponent(suggestedFilename)
        var n = 1
        while FileManager.default.fileExists(atPath: dest.path) {
            let base = (suggestedFilename as NSString).deletingPathExtension, ext = (suggestedFilename as NSString).pathExtension
            dest = dir.appendingPathComponent("\(base) \(n)" + (ext.isEmpty ? "" : ".\(ext)")); n += 1
        }
        downloads[download] = dest
        return dest
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let url = downloads.removeValue(forKey: download) else { return }
        let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = view
        sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        sheet.popoverPresentationController?.permittedArrowDirections = []
        present(sheet, animated: true)
        show("Saved in Files › Clipvault › Downloads")
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        downloads.removeValue(forKey: download)
        show("Download failed: \(error.localizedDescription)", bad: true)
    }

    // MARK: small native UI

    private func buildOffline() {
        let icon = UIImageView(image: UIImage(systemName: "wifi.exclamationmark"))
        icon.tintColor = .secondaryLabel
        icon.preferredSymbolConfiguration = .init(pointSize: 44)
        let title = UILabel(); title.text = "Clipvault can't be reached"; title.font = .preferredFont(forTextStyle: .title2)
        let body = UILabel(); body.text = "Check that Tailscale is on, then try again."; body.textColor = .secondaryLabel; body.numberOfLines = 0; body.textAlignment = .center
        let retry = UIButton(configuration: .borderedProminent())
        retry.setTitle("Try again", for: .normal)
        retry.addAction(UIAction { [weak self] _ in self?.load() }, for: .touchUpInside)
        [icon, title, body, retry].forEach(offline.addArrangedSubview)
        offline.axis = .vertical; offline.alignment = .center; offline.spacing = 12
        offline.isHidden = true
        offline.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(offline)
        NSLayoutConstraint.activate([
            offline.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            offline.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            offline.widthAnchor.constraint(lessThanOrEqualToConstant: 420),
        ])
    }

    private func buildHud() {
        hud.font = .preferredFont(forTextStyle: .subheadline)
        hud.textColor = .white
        hud.textAlignment = .center
        hud.numberOfLines = 2
        hud.layer.cornerRadius = 14
        hud.layer.masksToBounds = true
        hud.alpha = 0
        hud.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(hud)
        NSLayoutConstraint.activate([
            hud.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            hud.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -24),
            hud.widthAnchor.constraint(lessThanOrEqualToConstant: 480),
            hud.heightAnchor.constraint(greaterThanOrEqualToConstant: 40),
        ])
    }

    func show(_ text: String, bad: Bool = false) {
        guard isViewLoaded else { return }
        hud.text = "   \(text)   "
        hud.backgroundColor = bad ? UIColor.systemRed.withAlphaComponent(0.92) : UIColor.black.withAlphaComponent(0.8)
        view.bringSubviewToFront(hud)
        UIView.animate(withDuration: 0.2) { self.hud.alpha = 1 }
        UIView.animate(withDuration: 0.3, delay: bad ? 4 : 2.2) { self.hud.alpha = 0 }
    }

    private func js(_ s: String) -> String {
        (try? String(data: JSONEncoder().encode(s), encoding: .utf8)) ?? "\"\""
    }
}

// WKUserContentController keeps a strong reference to its handlers.
@MainActor
private final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ t: WKScriptMessageHandler) { target = t }
    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(ucc, didReceive: message)
    }
}

