import SwiftUI
import WidgetKit
import AppIntents

@main
struct ClipvaultWidgets: WidgetBundle {
    var body: some Widget {
        RecentClipsWidget()
        if #available(iOS 18.0, *) {
            SendClipboardControl()
            LatestClipControl()
        }
    }
}

// MARK: recent clips (home screen + lock screen). Tapping a clip opens Clipvault and copies it.

struct ClipsEntry: TimelineEntry {
    let date: Date
    let clips: [ClipItem]
    let error: String?
}

struct ClipsProvider: TimelineProvider {
    func placeholder(in context: Context) -> ClipsEntry {
        ClipsEntry(date: Date(), clips: [ClipItem(id: "x", kind: "text", text: "Your latest clip", filename: nil, mime: nil, size: nil, device: "Laptop", created_at: nil)], error: nil)
    }
    func getSnapshot(in context: Context, completion: @escaping (ClipsEntry) -> Void) {
        if context.isPreview { return completion(placeholder(in: context)) }
        Task { completion(await load()) }
    }
    func getTimeline(in context: Context, completion: @escaping (Timeline<ClipsEntry>) -> Void) {
        Task {
            let e = await load()
            completion(Timeline(entries: [e], policy: .after(Date().addingTimeInterval(15 * 60))))
        }
    }
    private func load() async -> ClipsEntry {
        do { return ClipsEntry(date: Date(), clips: Array(try await Api.clips().prefix(6)), error: nil) }
        catch { return ClipsEntry(date: Date(), clips: [], error: "Offline – is Tailscale on?") }
    }
}

struct RecentClipsWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "org.selfhosted.clipvault.recent", provider: ClipsProvider()) { entry in
            RecentClipsView(entry: entry)
                .containerBackground(for: .widget) { Color(.systemBackground) }
        }
        .configurationDisplayName("Recent clips")
        .description("Your newest clips. Tap one to copy it.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular, .accessoryInline])
    }
}

private let accent = Color(red: 99 / 255, green: 102 / 255, blue: 241 / 255)

struct RecentClipsView: View {
    @Environment(\.widgetFamily) var family
    let entry: ClipsEntry

    var body: some View {
        switch family {
        case .accessoryInline:
            Text(entry.clips.first?.title ?? "Clipvault").widgetURL(url(entry.clips.first))
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 2) {
                Label("Clipvault", systemImage: "doc.on.clipboard").font(.caption2.bold())
                Text(entry.clips.first?.title ?? entry.error ?? "No clips").font(.caption).lineLimit(2)
            }
            .widgetURL(url(entry.clips.first))
        case .systemSmall:
            small
        default:
            list(count: family == .systemLarge ? 6 : 3)
        }
    }

    private var small: some View {
        VStack(alignment: .leading, spacing: 6) {
            header
            if let c = entry.clips.first {
                Text(c.title).font(.subheadline).lineLimit(4)
                Spacer(minLength: 0)
                meta(c)
            } else {
                Spacer(minLength: 0)
                Text(entry.error ?? "No clips yet").font(.caption).foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .widgetURL(url(entry.clips.first))
    }

    private func list(count: Int) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            header
            if entry.clips.isEmpty {
                Spacer()
                Text(entry.error ?? "No clips yet").font(.caption).foregroundStyle(.secondary)
                Spacer()
            }
            ForEach(entry.clips.prefix(count)) { c in
                Link(destination: url(c)!) {
                    HStack(spacing: 10) {
                        Image(systemName: c.symbol)
                            .font(.footnote)
                            .foregroundStyle(accent)
                            .frame(width: 26, height: 26)
                            .background(accent.opacity(0.12), in: RoundedRectangle(cornerRadius: 7))
                        VStack(alignment: .leading, spacing: 1) {
                            Text(c.title).font(.footnote).lineLimit(1)
                            meta(c)
                        }
                        Spacer(minLength: 0)
                        Image(systemName: "doc.on.doc").font(.caption2).foregroundStyle(.tertiary)
                    }
                }
            }
            Spacer(minLength: 0)
        }
    }

    private var header: some View {
        HStack(spacing: 6) {
            Image(systemName: "doc.on.clipboard.fill").foregroundStyle(accent)
            Text("Clipvault").font(.caption.bold())
            Spacer()
        }
    }

    private func meta(_ c: ClipItem) -> some View {
        HStack(spacing: 4) {
            Text(c.device ?? "")
            if let d = c.date { Text("·"); Text(d, style: .relative) }
        }
        .font(.caption2)
        .foregroundStyle(.secondary)
        .lineLimit(1)
    }

    private func url(_ c: ClipItem?) -> URL? {
        URL(string: c.map { "clipvault://copy/\($0.id)" } ?? "clipvault://open")
    }
}

// MARK: Control Center buttons (iPadOS 18+)

@available(iOS 18.0, *)
struct SendClipboardControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "org.selfhosted.clipvault.control.send") {
            ControlWidgetButton(action: ControlSendClipboardIntent()) {
                Label("Send clipboard", systemImage: "arrow.up.doc.on.clipboard")
            }
        }
        .displayName("Send clipboard")
        .description("Sends the iPad clipboard to your other devices.")
    }
}

@available(iOS 18.0, *)
struct LatestClipControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "org.selfhosted.clipvault.control.latest") {
            ControlWidgetButton(action: ControlCopyLatestIntent()) {
                Label("Get latest clip", systemImage: "doc.on.clipboard")
            }
        }
        .displayName("Get latest clip")
        .description("Copies the newest clip from your other devices.")
    }
}
