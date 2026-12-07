import Foundation

public struct PasteboardSnapshot: Equatable {
    public var items: [[String: Data]]

    public init(items: [[String: Data]]) {
        self.items = items
    }
}

public protocol PasteboardAccess: AnyObject {
    var changeCount: Int { get }
    func snapshot() -> PasteboardSnapshot
    func restore(_ snapshot: PasteboardSnapshot)
    func string() -> String?
}

// Sends ⌘C, waits for the pasteboard to change, reads the copied text and puts the user's
// previous clipboard back exactly. Returns nil if the app copied nothing or only whitespace.
@MainActor
public func copySelectionViaClipboard(
    pasteboard: PasteboardAccess,
    sendCopy: () -> Void,
    timeout: TimeInterval = 0.5,
    pollInterval: TimeInterval = 0.02
) async -> String? {
    let saved = pasteboard.snapshot()
    let startCount = pasteboard.changeCount
    sendCopy()

    let deadline = Date().addingTimeInterval(timeout)
    while pasteboard.changeCount == startCount, Date() < deadline {
        try? await Task.sleep(nanoseconds: UInt64(pollInterval * 1_000_000_000))
    }
    guard pasteboard.changeCount != startCount else { return nil }

    let copied = pasteboard.string()
    pasteboard.restore(saved)
    guard let copied, !copied.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
    return copied
}
