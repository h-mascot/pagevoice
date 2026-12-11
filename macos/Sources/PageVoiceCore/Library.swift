import Foundation

// One thing to listen to. Links and PDFs arrive without text until the app has loaded them.
public struct LibraryItem: Codable, Equatable, Identifiable, Sendable {
    public let id: UUID
    public var title: String
    public var url: URL?
    public var pdfFile: String?
    public var text: String
    public var position = 0
    public var finished = false
    public var error: String?
    public let addedAt: Date

    public init(id: UUID = UUID(), title: String, url: URL? = nil, text: String, addedAt: Date = Date()) {
        self.id = id
        self.title = title
        self.url = url
        self.text = text
        self.addedAt = addedAt
    }

    public var needsLoading: Bool { text.isEmpty && (url != nil || pdfFile != nil) }
}

public struct Library: Codable, Equatable, Sendable {
    public private(set) var items: [LibraryItem] = []

    public init() {}

    public subscript(id: UUID) -> LibraryItem? { items.first { $0.id == id } }

    public mutating func add(_ item: LibraryItem) {
        guard self[item.id] == nil else { return }
        items.append(item)
    }

    public mutating func update(_ id: UUID, _ change: (inout LibraryItem) -> Void) {
        guard let index = items.firstIndex(where: { $0.id == id }) else { return }
        change(&items[index])
    }

    public mutating func remove(_ id: UUID) { items.removeAll { $0.id == id } }

    public mutating func setPosition(_ position: Int, for id: UUID) {
        update(id) {
            $0.position = position
            $0.finished = false
        }
    }

    public mutating func finish(_ id: UUID) {
        update(id) {
            $0.position = 0
            $0.finished = true
        }
    }

    public func next(after id: UUID) -> LibraryItem? {
        guard let index = items.firstIndex(where: { $0.id == id }) else { return nil }
        return items[(index + 1)...].first { !$0.finished }
    }
}

public struct LibraryFile {
    private let file: URL
    private let damaged: URL

    public init(folder: URL) {
        file = folder.appendingPathComponent("library.json")
        damaged = folder.appendingPathComponent("library-damaged.json")
    }

    public func load() -> Library {
        guard let data = try? Data(contentsOf: file) else { return Library() }
        if let library = try? JSONDecoder().decode(Library.self, from: data) { return library }
        try? FileManager.default.removeItem(at: damaged)
        try? FileManager.default.moveItem(at: file, to: damaged)
        return Library()
    }

    public func save(_ library: Library) throws {
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(library).write(to: file, options: .atomic)
    }
}

// Where the share sheet leaves items for the app. One file each, so the two never write the same file.
public struct ShareInbox {
    private let folder: URL

    public init(folder: URL) { self.folder = folder }

    public func url(forPDF name: String) -> URL { folder.appendingPathComponent(name) }

    public func add(_ item: LibraryItem, pdf: URL? = nil) throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var item = item
        if let pdf {
            let name = "\(item.id.uuidString).pdf"
            try FileManager.default.copyItem(at: pdf, to: url(forPDF: name))
            item.pdfFile = name
        }
        try JSONEncoder().encode(item).write(to: folder.appendingPathComponent("\(item.id.uuidString).json"), options: .atomic)
    }

    public func collect() -> [LibraryItem] {
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        var items: [LibraryItem] = []
        for file in files where file.pathExtension == "json" {
            if let data = try? Data(contentsOf: file), let item = try? JSONDecoder().decode(LibraryItem.self, from: data) { items.append(item) }
            try? FileManager.default.removeItem(at: file)
        }
        return items.sorted { $0.addedAt < $1.addedAt }
    }
}
