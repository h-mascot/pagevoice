import Foundation

public struct SentenceChunk: Equatable, Sendable {
    public let text: String
    public let sentenceIndex: Int

    public init(text: String, sentenceIndex: Int) {
        self.text = text
        self.sentenceIndex = sentenceIndex
    }
}

private let hyphenBreak = try! NSRegularExpression(pattern: #"(\p{L})-[ \t]*\n[ \t]*(\p{L})"#)
private let sentencePattern = try! NSRegularExpression(pattern: #"[^.!?]+(?:[.!?]+|$)"#)
private let whitespaceRun = try! NSRegularExpression(pattern: #"\s+"#)

private func replacing(_ regex: NSRegularExpression, in text: String, with template: String) -> String {
    regex.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: template)
}

// Same sentence rule as splitIntoSentences in lib/pv-utils.js, but line breaks also end a
// sentence: selected or OCR'd text has headings and list items without terminal punctuation.
public func splitIntoSentences(_ text: String) -> [String] {
    let joined = replacing(hyphenBreak, in: text, with: "$1$2")
    var sentences: [String] = []
    for rawLine in joined.components(separatedBy: .newlines) {
        let line = replacing(whitespaceRun, in: rawLine, with: " ").trimmingCharacters(in: .whitespaces)
        guard !line.isEmpty else { continue }
        let ns = line as NSString
        for match in sentencePattern.matches(in: line, range: NSRange(location: 0, length: ns.length)) {
            let sentence = ns.substring(with: match.range).trimmingCharacters(in: .whitespaces)
            if !sentence.isEmpty { sentences.append(sentence) }
        }
    }
    return sentences
}

public func buildSentenceChunks(_ text: String, maxLength: Int = 1000) -> [SentenceChunk] {
    let limit = max(1, maxLength)
    var chunks: [SentenceChunk] = []
    for (index, sentence) in splitIntoSentences(text).enumerated() {
        guard sentence.count > limit else {
            chunks.append(SentenceChunk(text: sentence, sentenceIndex: index))
            continue
        }
        var rest = Substring(sentence)
        while !rest.isEmpty {
            let part = rest.prefix(limit)
            rest = rest.dropFirst(limit)
            let trimmed = part.trimmingCharacters(in: .whitespaces)
            if !trimmed.isEmpty { chunks.append(SentenceChunk(text: trimmed, sentenceIndex: index)) }
        }
    }
    return chunks
}
