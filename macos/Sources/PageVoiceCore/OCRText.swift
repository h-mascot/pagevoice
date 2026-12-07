import Foundation

// A recognised line in normalised image coordinates with a top-left origin (y grows downward).
public struct OCRLine: Equatable, Sendable {
    public let text: String
    public let minX: Double
    public let minY: Double
    public let maxX: Double
    public let maxY: Double

    public init(text: String, minX: Double, minY: Double, maxX: Double, maxY: Double) {
        self.text = text
        self.minX = minX
        self.minY = minY
        self.maxX = maxX
        self.maxY = maxY
    }

    var height: Double { maxY - minY }
    var midY: Double { (minY + maxY) / 2 }
}

private struct OCRRow {
    var lines: [OCRLine]
    var minY: Double
    var maxY: Double
}

private let paragraphGapRatio = 0.75

public func joinOCRLines(_ lines: [OCRLine]) -> String {
    let visible = lines
        .map { OCRLine(text: $0.text.trimmingCharacters(in: .whitespacesAndNewlines), minX: $0.minX, minY: $0.minY, maxX: $0.maxX, maxY: $0.maxY) }
        .filter { !$0.text.isEmpty }
        .sorted { ($0.minY, $0.minX) < ($1.minY, $1.minX) }
    guard !visible.isEmpty else { return "" }

    var rows: [OCRRow] = []
    for line in visible {
        if let last = rows.indices.last, line.midY >= rows[last].minY, line.midY <= rows[last].maxY {
            rows[last].lines.append(line)
            rows[last].minY = min(rows[last].minY, line.minY)
            rows[last].maxY = max(rows[last].maxY, line.maxY)
        } else {
            rows.append(OCRRow(lines: [line], minY: line.minY, maxY: line.maxY))
        }
    }

    let heights = rows.map { $0.maxY - $0.minY }.sorted()
    let medianHeight = heights[heights.count / 2]

    var paragraphs: [String] = []
    var current = ""
    var previous: OCRRow?
    for row in rows {
        let text = row.lines.sorted { $0.minX < $1.minX }.map(\.text).joined(separator: " ")
        if let previous, row.minY - previous.maxY > medianHeight * paragraphGapRatio {
            paragraphs.append(current)
            current = ""
        }
        current = appendRow(current, text)
        previous = row
    }
    paragraphs.append(current)
    return paragraphs.filter { !$0.isEmpty }.joined(separator: "\n\n")
}

private func appendRow(_ paragraph: String, _ row: String) -> String {
    guard !paragraph.isEmpty else { return row }
    let endsWithBreak = paragraph.hasSuffix("-") && paragraph.dropLast().last?.isLetter == true
    if endsWithBreak, row.first?.isLowercase == true { return String(paragraph.dropLast()) + row }
    return paragraph + " " + row
}
