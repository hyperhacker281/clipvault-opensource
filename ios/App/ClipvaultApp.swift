import SwiftUI
import WidgetKit

@main
struct ClipvaultApp: App {
    @Environment(\.scenePhase) private var phase
    private let web = WebViewController.shared

    var body: some Scene {
        WindowGroup {
            WebContainer(controller: web)
                .ignoresSafeArea(.container, edges: .bottom)
                .onOpenURL { web.handle(url: $0) }
        }
        .onChange(of: phase) { _, now in
            switch now {
            case .active: web.becameActive()
            case .background:
                web.wentToBackground()
                WidgetCenter.shared.reloadAllTimelines()
            default: break
            }
        }
    }
}

struct WebContainer: UIViewControllerRepresentable {
    let controller: WebViewController
    func makeUIViewController(context: Context) -> WebViewController { controller }
    func updateUIViewController(_ vc: WebViewController, context: Context) {}
}
