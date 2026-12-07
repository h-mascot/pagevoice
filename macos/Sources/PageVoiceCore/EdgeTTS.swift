import Foundation

public struct WordBoundary: Equatable, Sendable {
    public let offset: Double
    public let duration: Double
    public let text: String

    public init(offset: Double, duration: Double, text: String) {
        self.offset = offset
        self.duration = duration
        self.text = text
    }
}

public enum EdgeTextFrame: Equatable {
    case turnEnd
    case words([WordBoundary])
    case other
}

public struct EdgeSynthesis: Sendable {
    public let audio: Data
    public let words: [WordBoundary]
}

public enum EdgeTTSError: Error, LocalizedError {
    case timeout
    case noAudio
    case closedEarly

    public var errorDescription: String? {
        switch self {
        case .timeout: return "Edge TTS timed out"
        case .noAudio: return "Edge TTS returned no audio"
        case .closedEarly: return "Edge TTS closed the connection early"
        }
    }
}

public enum EdgeTTS {
    public static let trustedClientToken = "6A5AA1D4EAFF4E9FB37E23D68491D6F4"
    public static let secMsGecVersion = "2-143.0.3650.75"
    // Must stay in sync with rules/edge-tts-user-agent.json: Microsoft rejects non-Edge user agents.
    public static let userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0"
    static let baseURL = "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=\(trustedClientToken)"

    public static let voices: [(id: String, label: String)] = [
        ("en-GB-SoniaNeural", "Sonia — British female"),
        ("en-GB-RyanNeural", "Ryan — British male"),
        ("en-US-JennyNeural", "Jenny — US female"),
        ("en-US-GuyNeural", "Guy — US male"),
        ("en-US-AriaNeural", "Aria — US female, conversational"),
        ("en-AU-NatashaNeural", "Natasha — Australian female"),
        ("en-AU-WilliamNeural", "William — Australian male"),
    ]

    public static func secMsGec(unixSeconds: Double) -> String {
        SecMsGecV2.token(unixSeconds: unixSeconds, trustedClientToken: trustedClientToken)
    }

    public static func synthesisURL(connectionId: String, unixSeconds: Double) -> URL {
        URL(string: "\(baseURL)&ConnectionId=\(connectionId)&Sec-MS-GEC=\(secMsGec(unixSeconds: unixSeconds))&Sec-MS-GEC-Version=\(secMsGecVersion)")!
    }

    // A 36-character UUID passes the handshake but then gets a 1002 protocol error.
    public static func connectionId() -> String {
        UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
    }

    public static func escapeXML(_ text: String) -> String {
        text.replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\"", with: "&quot;")
            .replacingOccurrences(of: "'", with: "&apos;")
    }

    public static func prosodyRate(speed: Double) -> String {
        let pct = Int(((speed - 1) * 100).rounded())
        return (pct >= 0 ? "+" : "") + "\(pct)%"
    }

    public static func timestamp(_ date: Date = Date()) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: date)
    }

    public static func configMessage(timestamp: String) -> String {
        "X-Timestamp:\(timestamp)\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n"
            + #"{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"true"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}"#
    }

    public static func ssmlMessage(requestId: String, voice: String, text: String, speed: Double, timestamp: String) -> String {
        let ssml = "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>"
            + "<voice name='\(voice)'><prosody rate='\(prosodyRate(speed: speed))'>\(escapeXML(text))</prosody></voice></speak>"
        return "X-RequestId:\(requestId)\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:\(timestamp)\r\nPath:ssml\r\n\r\n" + ssml
    }

    public static func parseTextFrame(_ frame: String) -> EdgeTextFrame {
        let parts = frame.components(separatedBy: "\r\n\r\n")
        let headers = parts[0]
        if headers.contains("Path:turn.end") { return .turnEnd }
        guard headers.contains("Path:audio.metadata"), parts.count > 1 else { return .other }
        let body = parts.dropFirst().joined(separator: "\r\n\r\n")
        guard let json = try? JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any],
              let metadata = json["Metadata"] as? [[String: Any]] else { return .other }
        let words: [WordBoundary] = metadata.compactMap { item in
            guard item["Type"] as? String == "WordBoundary",
                  let data = item["Data"] as? [String: Any],
                  let offset = (data["Offset"] as? NSNumber)?.doubleValue else { return nil }
            let duration = (data["Duration"] as? NSNumber)?.doubleValue ?? 0
            let text = (data["text"] as? [String: Any])?["Text"] as? String ?? ""
            return WordBoundary(offset: offset / 10_000_000, duration: duration / 10_000_000, text: text)
        }
        return .words(words)
    }

    public static func parseBinaryFrame(_ frame: Data) -> Data? {
        let bytes = [UInt8](frame)
        guard bytes.count >= 2 else { return nil }
        let headerLength = Int(bytes[0]) << 8 | Int(bytes[1])
        guard bytes.count >= 2 + headerLength else { return nil }
        let header = String(decoding: bytes[2..<(2 + headerLength)], as: UTF8.self)
        guard header.contains("Path:audio") else { return nil }
        let audio = Data(bytes[(2 + headerLength)...])
        return audio.isEmpty ? nil : audio
    }

    public static func synthesize(text: String, voice: String, speed: Double, timeout: TimeInterval = 15) async throws -> EdgeSynthesis {
        var request = URLRequest(url: synthesisURL(connectionId: connectionId(), unixSeconds: Date().timeIntervalSince1970))
        request.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        request.setValue("chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold", forHTTPHeaderField: "Origin")
        request.setValue("no-cache", forHTTPHeaderField: "Pragma")
        request.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
        let task = URLSession.shared.webSocketTask(with: request)
        task.resume()
        defer { task.cancel(with: .normalClosure, reason: nil) }

        return try await withTaskCancellationHandler {
            try await withThrowingTaskGroup(of: EdgeSynthesis.self) { group in
                group.addTask {
                    let now = timestamp()
                    try await task.send(.string(configMessage(timestamp: now)))
                    try await task.send(.string(ssmlMessage(requestId: connectionId(), voice: voice, text: text, speed: speed, timestamp: now)))
                    var audio = Data()
                    var words: [WordBoundary] = []
                    while true {
                        let message: URLSessionWebSocketTask.Message
                        do { message = try await task.receive() } catch {
                            throw audio.isEmpty ? error : EdgeTTSError.closedEarly
                        }
                        switch message {
                        case .string(let frame):
                            switch parseTextFrame(frame) {
                            case .turnEnd:
                                guard !audio.isEmpty else { throw EdgeTTSError.noAudio }
                                return EdgeSynthesis(audio: audio, words: words)
                            case .words(let more): words += more
                            case .other: break
                            }
                        case .data(let frame):
                            if let chunk = parseBinaryFrame(frame) { audio.append(chunk) }
                        @unknown default: break
                        }
                    }
                }
                group.addTask {
                    try await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000))
                    throw EdgeTTSError.timeout
                }
                let result = try await group.next()!
                group.cancelAll()
                return result
            }
        } onCancel: {
            task.cancel(with: .goingAway, reason: nil)
        }
    }
}

public struct WordTimeline {
    struct Entry { let start: Double; let range: NSRange }
    let entries: [Entry]

    public init(sentence: String, words: [WordBoundary]) {
        let ns = sentence as NSString
        var cursor = 0
        var entries: [Entry] = []
        for word in words where !word.text.isEmpty {
            let found = ns.range(of: word.text, options: [], range: NSRange(location: cursor, length: ns.length - cursor))
            guard found.location != NSNotFound else { continue }
            entries.append(Entry(start: word.offset, range: found))
            cursor = found.location + found.length
        }
        self.entries = entries
    }

    public func range(at time: Double) -> NSRange? {
        entries.last(where: { $0.start <= time })?.range
    }
}
