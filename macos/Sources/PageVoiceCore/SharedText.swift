import Foundation

public enum SharedText: Equatable {
    case link(URL, title: String?)
    case text(String)

    private static let longestCaption = 200

    // Many apps share a link as plain text, often with a short caption around it.
    public static func parse(_ raw: String) -> SharedText? {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        let words = text.components(separatedBy: .whitespacesAndNewlines)
        let links = words.compactMap(webURL)
        guard links.count == 1, let link = links.first else { return .text(text) }
        let caption = words.filter { webURL($0) == nil }.joined(separator: " ")
            .trimmingCharacters(in: CharacterSet(charactersIn: " :-–—"))
        guard caption.count <= longestCaption else { return .text(text) }
        return .link(link, title: caption.isEmpty ? nil : caption)
    }

    private static func webURL(_ word: String) -> URL? {
        guard let url = URL(string: word), let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
              url.host?.isEmpty == false else { return nil }
        return url
    }
}

private let longestTitle = 80

public func makeTitle(fromText text: String) -> String {
    let line = text.components(separatedBy: .newlines).map { $0.trimmingCharacters(in: .whitespaces) }.first { !$0.isEmpty }
    return shortened(line ?? "")
}

// Same rule as titleFromFilename in lib/pv-pdf.js.
public func makeTitle(fromFileName name: String) -> String {
    var base = name
    if base.lowercased().hasSuffix(".pdf") { base.removeLast(4) }
    return shortened(base.components(separatedBy: CharacterSet(charactersIn: "._- ")).filter { !$0.isEmpty }.joined(separator: " "))
}

private func shortened(_ title: String) -> String {
    guard !title.isEmpty else { return "Untitled" }
    return title.count <= longestTitle ? title : String(title.prefix(longestTitle - 1)) + "…"
}
