import Foundation

private let shortestWrappedLine = 30

// PDFs break every printed line. A line close to full width continues on the next one, even across
// a page break, so only short lines and blank lines end a paragraph.
public func joinPDFPages(_ pages: [String]) -> String {
    let lines = pages.flatMap { page in
        var lines = page.components(separatedBy: .newlines).map { $0.trimmingCharacters(in: .whitespaces) }
        while let last = lines.last, last.isEmpty || isPageNumber(last) { lines.removeLast() }
        while let first = lines.first, first.isEmpty || isPageNumber(first) { lines.removeFirst() }
        return lines
    }
    let lengths = lines.filter { !$0.isEmpty }.map(\.count).sorted()
    guard !lengths.isEmpty else { return "" }
    let typical = lengths[lengths.count / 2]

    var paragraphs: [String] = []
    var continues = false
    for line in lines {
        if line.isEmpty {
            continues = false
            continue
        }
        if continues, let last = paragraphs.last {
            let hyphenated = last.hasSuffix("-") && last.dropLast().last?.isLetter == true && line.first?.isLowercase == true
            paragraphs[paragraphs.count - 1] = hyphenated ? last.dropLast() + line : last + " " + line
        } else {
            paragraphs.append(line)
        }
        continues = typical >= shortestWrappedLine && Double(line.count) >= Double(typical) * 0.6
    }
    return paragraphs.joined(separator: "\n")
}

private func isPageNumber(_ line: String) -> Bool { line.count <= 4 && line.allSatisfy(\.isNumber) }
