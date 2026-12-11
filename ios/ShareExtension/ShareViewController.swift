import PageVoiceCore
import SwiftUI
import UniformTypeIdentifiers
import UserNotifications

struct ShareError: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

@MainActor
final class ShareStatus: ObservableObject {
    @Published var title = "Saving…"
    @Published var detail = ""
    @Published var symbol = "waveform"
}

struct ShareCard: View {
    @ObservedObject var status: ShareStatus

    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: status.symbol).font(.system(size: 34)).foregroundStyle(.tint)
            Text(status.title).font(.headline)
            if !status.detail.isEmpty { Text(status.detail).font(.subheadline).foregroundStyle(.secondary) }
        }
        .multilineTextAlignment(.center)
        .padding(24)
        .frame(maxWidth: 300)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

final class ShareViewController: UIViewController {
    private let status = ShareStatus()

    override func viewDidLoad() {
        super.viewDidLoad()
        let card = UIHostingController(rootView: ShareCard(status: status))
        card.view.backgroundColor = .clear
        addChild(card)
        card.view.frame = view.bounds
        card.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(card.view)
        card.didMove(toParent: self)
        Task { await save() }
    }

    private func save() async {
        var seconds = 1.6
        do {
            guard let inbox = SharedFolder.inbox else {
                throw ShareError("Sharing isn't available in this copy of PageVoice. Copy the text and add it in the app.")
            }
            let (item, pdf) = try await sharedItem()
            try inbox.add(item, pdf: pdf)
            if let pdf { try? FileManager.default.removeItem(at: pdf) }
            status.title = "Saved to PageVoice"
            status.symbol = "checkmark.circle.fill"
            status.detail = await notify(item) ? "Tap the notification to listen." : "Open PageVoice to listen."
        } catch {
            status.title = "Couldn't save this"
            status.symbol = "exclamationmark.triangle.fill"
            status.detail = error.localizedDescription
            seconds = 4
        }
        try? await Task.sleep(for: .seconds(seconds))
        extensionContext?.completeRequest(returningItems: nil)
    }

    private func sharedItem() async throws -> (LibraryItem, pdf: URL?) {
        let providers = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
        func provider(_ type: UTType) -> NSItemProvider? { providers.first { $0.hasItemConformingToTypeIdentifier(type.identifier) } }

        if let page = provider(.propertyList), let item = try await safariPage(page) { return (item, nil) }
        if let pdf = provider(.pdf) {
            let file = try await copyFile(pdf)
            return (LibraryItem(title: title(fromFileName: pdf.suggestedName ?? file.lastPathComponent), text: ""), file)
        }
        let url = try await provider(.url)?.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL
        if let url, url.isFileURL { throw ShareError("PageVoice can read PDFs, web pages and text, but not this kind of file.") }
        let shared = try await provider(.plainText)?.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String

        switch shared.flatMap(SharedText.parse) {
        case .text(let text)? where url == nil || text.count > 200:
            return (LibraryItem(title: title(fromText: text), url: url, text: text), nil)
        case .link(let link, let caption)? where url == nil:
            return (LibraryItem(title: caption ?? link.host() ?? "Link", url: link, text: ""), nil)
        default:
            guard let url else { throw ShareError("There's no text here to read.") }
            return (LibraryItem(title: url.host() ?? "Link", url: url, text: ""), nil)
        }
    }

    private func safariPage(_ provider: NSItemProvider) async throws -> LibraryItem? {
        let result = try await provider.loadItem(forTypeIdentifier: UTType.propertyList.identifier) as? [String: Any]
        guard let page = result?[NSExtensionJavaScriptPreprocessingResultsKey] as? [String: Any], let text = page["text"] as? String else { return nil }
        guard !text.isEmpty else { throw ShareError("There's no article on this page.") }
        let heading = page["title"] as? String ?? ""
        return LibraryItem(title: heading.isEmpty ? title(fromText: text) : heading, url: (page["url"] as? String).flatMap(URL.init(string:)), text: text)
    }

    // The provided file is deleted as soon as the callback returns.
    private func copyFile(_ provider: NSItemProvider) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            _ = provider.loadFileRepresentation(forTypeIdentifier: UTType.pdf.identifier) { file, error in
                continuation.resume(with: Result {
                    guard let file else { throw error ?? ShareError("This PDF couldn't be opened.") }
                    let copy = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString)-\(file.lastPathComponent)")
                    try FileManager.default.copyItem(at: file, to: copy)
                    return copy
                })
            }
        }
    }

    private func notify(_ item: LibraryItem) async -> Bool {
        let center = UNUserNotificationCenter.current()
        guard await center.notificationSettings().authorizationStatus == .authorized else { return false }
        let content = UNMutableNotificationContent()
        content.title = "Tap to listen"
        content.body = item.title
        content.userInfo = [savedItemKey: item.id.uuidString]
        return (try? await center.add(UNNotificationRequest(identifier: item.id.uuidString, content: content, trigger: nil))) != nil
    }
}
