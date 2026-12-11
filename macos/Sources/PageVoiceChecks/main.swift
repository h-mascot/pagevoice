import CoreGraphics
import Foundation
import PageVoiceCore

let h = Harness()

print("Text chunking")
h.check("splits sentences like the extension") {
    h.expectEqual(splitIntoSentences("Hello world. How are you? Fine!"), ["Hello world.", "How are you?", "Fine!"])
    h.expectEqual(splitIntoSentences("No terminal punctuation"), ["No terminal punctuation"])
    h.expectEqual(splitIntoSentences("Wait... what?! Yes."), ["Wait...", "what?!", "Yes."])
}
h.check("empty and whitespace-only text yields no sentences") {
    h.expectEqual(splitIntoSentences(""), [])
    h.expectEqual(splitIntoSentences("   \n\t "), [])
}
h.check("line breaks end a sentence so headings and list items are read separately") {
    h.expectEqual(splitIntoSentences("Introduction\nThe body starts here. It continues."),
                  ["Introduction", "The body starts here.", "It continues."])
    h.expectEqual(splitIntoSentences("• one\n• two\n\nlast"), ["• one", "• two", "last"])
}
h.check("hyphenated line breaks are rejoined") {
    h.expectEqual(splitIntoSentences("An exam-\nple sentence."), ["An example sentence."])
}
h.check("sentence chunks carry their index and hard-split long sentences") {
    let chunks = buildSentenceChunks("Short one. " + String(repeating: "a", count: 25) + ".", maxLength: 10)
    h.expectEqual(chunks.first, SentenceChunk(text: "Short one.", sentenceIndex: 0))
    h.expectEqual(chunks.count, 4)
    h.expect(chunks.dropFirst().allSatisfy { $0.sentenceIndex == 1 && $0.text.count <= 10 }, "\(chunks)")
    h.expectEqual(buildSentenceChunks("  ", maxLength: 10), [])
}

print("Edge TTS protocol")
h.check("Sec-MS-GEC v2 matches the reference vectors pinned in lib/pv-utils.test.js") {
    let vectors: [(Double, String)] = [
        (0, "52BC7A17B50DFEC9-28C4394775C8751CD2F6859C030C06DB1489ACAB3B3A7651831FC26895177ED6"),
        (1, "52BC7A17B50DFEC9-28C4394775C8751CD2F6859C030C06DB1489ACAB3B3A7651831FC26895177ED6"),
        (1700000000, "2CD23A2CA0B2595A-F3C846C370E05F9CC83ACC5F995C5F5D87A4D0F14CE8936A0F902E64099E38A2"),
        (1764348000, "CE6CB15D565ED5CC-E4C76B08A338E9F8E18D33148F6F63F45540A46134458B44EE310124C15E3DA0"),
        (1764355199, "D8C6CFE92D7FC7A1-7DE2C77B8F5A39184D73CB21EB88D86C196A90F790A5F11BADA32A892833A51B"),
        (1764355200, "2531DFED1254345B-83096D256CA5F4A0725FD0A3210C15A734C3B7F0241A7AAB773E350C3F6386C4"),
        (4102444800, "DD230DB44FEE2FD7-DA0D4FA797866E36C992FABB81DD2F9DB37EB74D675D63228277003DCD3F9F8C"),
    ]
    for (ts, expected) in vectors { h.expectEqual(EdgeTTS.secMsGec(unixSeconds: ts), expected, "ts=\(ts)") }
}
h.check("Sec-MS-GEC quantizes to five-minute windows and floors fractions") {
    h.expectEqual(EdgeTTS.secMsGec(unixSeconds: 1764348000), EdgeTTS.secMsGec(unixSeconds: 1764348299))
    h.expect(EdgeTTS.secMsGec(unixSeconds: 1764348000) != EdgeTTS.secMsGec(unixSeconds: 1764348300))
    h.expectEqual(EdgeTTS.secMsGec(unixSeconds: 1764348000.987), EdgeTTS.secMsGec(unixSeconds: 1764348000))
}
h.check("synthesis URL carries connection id, token and version") {
    let url = EdgeTTS.synthesisURL(connectionId: "abc", unixSeconds: 1764348000).absoluteString
    h.expect(url.hasPrefix("wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=6A5AA1D4EAFF4E9FB37E23D68491D6F4&ConnectionId=abc&"), url)
    h.expect(url.contains("&Sec-MS-GEC=\(EdgeTTS.secMsGec(unixSeconds: 1764348000))"), url)
    h.expect(url.hasSuffix("&Sec-MS-GEC-Version=2-143.0.3650.75"), url)
}
h.check("connection ids are 32 lowercase hex characters") {
    let id = EdgeTTS.connectionId()
    h.expectEqual(id.count, 32)
    h.expect(id.allSatisfy { "0123456789abcdef".contains($0) }, id)
    h.expect(id != EdgeTTS.connectionId())
}
h.check("SSML escapes XML and converts speed to a prosody rate") {
    h.expectEqual(EdgeTTS.escapeXML(#"Tom & "Jerry" <b>'x'</b>"#), "Tom &amp; &quot;Jerry&quot; &lt;b&gt;&apos;x&apos;&lt;/b&gt;")
    h.expectEqual(EdgeTTS.prosodyRate(speed: 1), "+0%")
    h.expectEqual(EdgeTTS.prosodyRate(speed: 1.5), "+50%")
    h.expectEqual(EdgeTTS.prosodyRate(speed: 0.75), "-25%")
    h.expectEqual(EdgeTTS.prosodyRate(speed: 3), "+200%")
    let msg = EdgeTTS.ssmlMessage(requestId: "rid", voice: "en-GB-SoniaNeural", text: "A < B", speed: 2, timestamp: "T")
    h.expect(msg.hasPrefix("X-RequestId:rid\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:T\r\nPath:ssml\r\n\r\n"), msg)
    h.expect(msg.contains("<voice name='en-GB-SoniaNeural'><prosody rate='+100%'>A &lt; B</prosody></voice></speak>"), msg)
}
h.check("config message asks for word boundaries and mp3") {
    let msg = EdgeTTS.configMessage(timestamp: "T")
    h.expect(msg.hasPrefix("X-Timestamp:T\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n"), msg)
    h.expect(msg.contains("\"wordBoundaryEnabled\":\"true\""), msg)
    h.expect(msg.contains("audio-24khz-48kbitrate-mono-mp3"), msg)
}
h.check("text frames: turn.end and word-boundary metadata") {
    h.expectEqual(EdgeTTS.parseTextFrame("X-RequestId:1\r\nPath:turn.end\r\n\r\n{}"), .turnEnd)
    let meta = "X-RequestId:1\r\nPath:audio.metadata\r\n\r\n" +
        #"{"Metadata":[{"Type":"WordBoundary","Data":{"Offset":1000000,"Duration":2500000,"text":{"Text":"Hello"}}},{"Type":"SentenceBoundary","Data":{"Offset":0}}]}"#
    h.expectEqual(EdgeTTS.parseTextFrame(meta), .words([WordBoundary(offset: 0.1, duration: 0.25, text: "Hello")]))
    h.expectEqual(EdgeTTS.parseTextFrame("Path:audio.metadata\r\n\r\n{not json"), .other)
    h.expectEqual(EdgeTTS.parseTextFrame("Path:turn.start\r\n\r\n{}"), .other)
}
h.check("binary frames: audio payload after the big-endian header length") {
    let header = Array("X-RequestId:1\r\nPath:audio\r\n".utf8)
    var frame = Data([UInt8(header.count >> 8), UInt8(header.count & 0xff)])
    frame.append(contentsOf: header)
    frame.append(contentsOf: [1, 2, 3])
    h.expectEqual(EdgeTTS.parseBinaryFrame(frame), Data([1, 2, 3]))
    var empty = Data([UInt8(header.count >> 8), UInt8(header.count & 0xff)])
    empty.append(contentsOf: header)
    h.expectEqual(EdgeTTS.parseBinaryFrame(empty), nil)
    h.expectEqual(EdgeTTS.parseBinaryFrame(Data([0])), nil)
    h.expectEqual(EdgeTTS.parseBinaryFrame(Data([0, 200, 1, 2])), nil)
}
h.check("word boundaries map onto ranges of the sentence and follow playback time") {
    let sentence = "Hello there, world. Hello!"
    let timeline = WordTimeline(sentence: sentence, words: [
        WordBoundary(offset: 0.0, duration: 0.2, text: "Hello"),
        WordBoundary(offset: 0.3, duration: 0.2, text: "there"),
        WordBoundary(offset: 0.6, duration: 0.2, text: "missing"),
        WordBoundary(offset: 0.9, duration: 0.2, text: "world"),
        WordBoundary(offset: 1.2, duration: 0.2, text: "Hello"),
    ])
    h.expectEqual(timeline.range(at: -1), nil)
    h.expectEqual(timeline.range(at: 0.05), NSRange(location: 0, length: 5))
    h.expectEqual(timeline.range(at: 0.5), NSRange(location: 6, length: 5))
    h.expectEqual(timeline.range(at: 1.0), NSRange(location: 13, length: 5))
    h.expectEqual(timeline.range(at: 5), NSRange(location: 20, length: 5))
}

print("Kokoro")
h.check("voice list parsing accepts the server shapes") {
    h.expectEqual(KokoroAPI.parseVoices(Data(#"{"voices":["af_heart","bm_george"]}"#.utf8)), ["af_heart", "bm_george"])
    h.expectEqual(KokoroAPI.parseVoices(Data(#"["af_bella"]"#.utf8)), ["af_bella"])
    h.expectEqual(KokoroAPI.parseVoices(Data(#"{"voices":[{"id":"af_sky"},{"name":"am_adam"}]}"#.utf8)), ["af_sky", "am_adam"])
    h.expectEqual(KokoroAPI.parseVoices(Data("nope".utf8)), nil)
}
h.check("speech request posts text and a clamped speed to the voice path") {
    let req = KokoroAPI.speechRequest(voice: "af_heart", text: "Hi", speed: 9)
    h.expectEqual(req.url?.absoluteString, "http://127.0.0.1:8881/v1/text-to-speech/af_heart")
    h.expectEqual(req.httpMethod, "POST")
    let body = try JSONSerialization.jsonObject(with: req.httpBody ?? Data()) as? [String: Any]
    h.expectEqual(body?["text"] as? String, "Hi")
    h.expectEqual(body?["speed"] as? Double, 3.0)
}

print("OCR text assembly")
h.check("lines are ordered top-to-bottom, left-to-right and grouped into paragraphs") {
    let lines = [
        OCRLine(text: "second line of para one", minX: 0.1, minY: 0.14, maxX: 0.9, maxY: 0.18),
        OCRLine(text: "Para one starts", minX: 0.1, minY: 0.10, maxX: 0.9, maxY: 0.14),
        OCRLine(text: "Para two after a gap", minX: 0.1, minY: 0.30, maxX: 0.9, maxY: 0.34),
    ]
    h.expectEqual(joinOCRLines(lines), "Para one starts second line of para one\n\nPara two after a gap")
}
h.check("same-row fragments read left to right and hyphenated breaks rejoin") {
    let lines = [
        OCRLine(text: "right", minX: 0.5, minY: 0.10, maxX: 0.6, maxY: 0.14),
        OCRLine(text: "left", minX: 0.1, minY: 0.105, maxX: 0.2, maxY: 0.145),
        OCRLine(text: "an exam-", minX: 0.1, minY: 0.15, maxX: 0.5, maxY: 0.19),
        OCRLine(text: "ple here", minX: 0.1, minY: 0.20, maxX: 0.5, maxY: 0.24),
    ]
    h.expectEqual(joinOCRLines(lines), "left right an example here")
}
h.check("no lines or blank lines produce empty text") {
    h.expectEqual(joinOCRLines([]), "")
    h.expectEqual(joinOCRLines([OCRLine(text: "  ", minX: 0, minY: 0, maxX: 1, maxY: 0.1)]), "")
}

print("Clipboard fallback")
final class FakePasteboard: PasteboardAccess {
    var changeCount = 0
    var items: [[String: Data]]
    init(_ text: String) { items = [["public.utf8-plain-text": Data(text.utf8)]] }
    func snapshot() -> PasteboardSnapshot { PasteboardSnapshot(items: items) }
    func restore(_ snapshot: PasteboardSnapshot) { items = snapshot.items; changeCount += 1 }
    func string() -> String? { items.first?["public.utf8-plain-text"].flatMap { String(data: $0, encoding: .utf8) } }
    func simulateCopy(_ text: String) { items = [["public.utf8-plain-text": Data(text.utf8)]]; changeCount += 1 }
}
await h.check("copy fallback returns the copied text and restores the previous clipboard exactly") {
    let pb = FakePasteboard("user's clipboard")
    pb.items[0]["public.rtf"] = Data([9, 9])
    let original = pb.items
    let text = await copySelectionViaClipboard(pasteboard: pb, sendCopy: { pb.simulateCopy("selected words") }, timeout: 0.5)
    h.expectEqual(text, "selected words")
    h.expectEqual(pb.items, original)
}
await h.check("copy fallback returns nil and leaves the clipboard untouched when nothing is copied") {
    let pb = FakePasteboard("keep me")
    let text = await copySelectionViaClipboard(pasteboard: pb, sendCopy: {}, timeout: 0.1)
    h.expectEqual(text, nil)
    h.expectEqual(pb.string(), "keep me")
    h.expectEqual(pb.changeCount, 0)
}
await h.check("copy fallback treats a blank copy as no selection but still restores") {
    let pb = FakePasteboard("keep me")
    let text = await copySelectionViaClipboard(pasteboard: pb, sendCopy: { pb.simulateCopy("  \n") }, timeout: 0.5)
    h.expectEqual(text, nil)
    h.expectEqual(pb.string(), "keep me")
}

print("Hotkeys")
h.check("defaults are ⌥⎋ for read selection and ⌥⇧O for OCR") {
    h.expectEqual(Hotkey.defaultReadSelection.displayString, "⌥⎋")
    h.expectEqual(Hotkey.defaultReadRegion.displayString, "⌥⇧O")
}
h.check("display order follows macOS: ⌃⌥⇧⌘") {
    h.expectEqual(Hotkey(keyCode: 15, modifiers: [.command, .shift, .control, .option]).displayString, "⌃⌥⇧⌘R")
    h.expectEqual(Hotkey(keyCode: 122, modifiers: [.command]).displayString, "⌘F1")
    h.expectEqual(Hotkey(keyCode: 49, modifiers: [.control]).displayString, "⌃Space")
}
h.check("validation rejects shortcuts without ⌘, ⌥ or ⌃ and duplicates") {
    h.expectEqual(validateHotkey(Hotkey(keyCode: 31, modifiers: []), other: nil), .needsModifier)
    h.expectEqual(validateHotkey(Hotkey(keyCode: 31, modifiers: [.shift]), other: nil), .needsModifier)
    h.expectEqual(validateHotkey(Hotkey(keyCode: 31, modifiers: [.option]), other: nil), .valid)
    h.expectEqual(validateHotkey(Hotkey.defaultReadRegion, other: Hotkey.defaultReadRegion), .duplicate)
    h.expectEqual(validateHotkey(Hotkey(keyCode: 0xFFFF, modifiers: [.option]), other: nil), .unsupportedKey)
    h.expect(HotkeyValidation.needsModifier.message.contains("⌘"), HotkeyValidation.needsModifier.message)
}

print("Settings")
h.check("settings default sensibly and persist across instances") {
    let suite = "pagevoice.checks.\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let s = AppSettings(defaults: defaults)
    h.expectEqual(AppSettings.defaultEngine, .system)
    h.expectEqual(s.engine, .system)
    h.expectEqual(s.speed, 1.0)
    h.expectEqual(s.voice(for: .edge), "en-GB-SoniaNeural")
    h.expectEqual(s.voice(for: .kokoro), "af_heart")
    h.expectEqual(s.readSelectionHotkey, .defaultReadSelection)
    s.engine = .kokoro
    s.speed = 2.25
    s.setVoice("bm_george", for: .kokoro)
    s.readRegionHotkey = Hotkey(keyCode: 15, modifiers: [.command, .option])
    let reloaded = AppSettings(defaults: UserDefaults(suiteName: suite)!)
    h.expectEqual(reloaded.engine, .kokoro)
    h.expectEqual(reloaded.speed, 2.25)
    h.expectEqual(reloaded.voice(for: .kokoro), "bm_george")
    h.expectEqual(reloaded.readRegionHotkey, Hotkey(keyCode: 15, modifiers: [.command, .option]))
}
h.check("speed is clamped to 0.5–3 and snapped to 0.25 steps") {
    let suite = "pagevoice.checks.\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let s = AppSettings(defaults: defaults)
    s.speed = 9; h.expectEqual(s.speed, 3)
    s.speed = 0.1; h.expectEqual(s.speed, 0.5)
    s.speed = 1.3; h.expectEqual(s.speed, 1.25)
    defaults.set("garbage", forKey: "engine")
    h.expectEqual(AppSettings(defaults: defaults).engine, .system)
}

h.check("speed labels drop trailing zeros") {
    h.expectEqual(AppSettings.speedLabel(1), "1×")
    h.expectEqual(AppSettings.speedLabel(1.25), "1.25×")
    h.expectEqual(AppSettings.speedLabel(1.5), "1.5×")
    h.expectEqual(AppSettings.speedLabel(0.5), "0.5×")
}

print("Reader")
@MainActor
final class FakePlayer: SentencePlayer {
    var spoken: [String] = []
    var speeds: [Double] = []
    var failAt: Int?
    var paused = false
    func play(_ text: String, voice: String?, speed: Double, onWord: @escaping (NSRange) -> Void) async throws {
        if let failAt, spoken.count == failAt { throw ReaderTestError.boom }
        spoken.append(text)
        speeds.append(speed)
        onWord(NSRange(location: 0, length: min(3, (text as NSString).length)))
        await Task.yield()
    }
    func prefetch(_ text: String, voice: String?, speed: Double) {}
    func pause() { paused = true }
    func resume() { paused = false }
    func stop() {}
}
enum ReaderTestError: Error { case boom }

await h.check("pausing as a sentence ends holds the next one, and the finish, until resumed") {
    let system = FakePlayer()
    let reader = Reader(players: [.system: system])
    reader.onUpdate = { if $0.phase == .playing, $0.wordRange != nil { reader.pause() } }
    let reading = Task { await reader.read("One. Two.", engine: .system, voice: nil, speed: 1) }
    func settle() async { for _ in 0..<20 { await Task.yield() } }
    await settle()
    h.expectEqual(system.spoken, ["One."])
    h.expectEqual(reader.state.phase, .paused)
    h.expectEqual(reader.state.index, 0)
    reader.onUpdate = { if $0.phase == .playing, $0.wordRange != nil, $0.index == 1 { reader.pause() } }
    reader.resume()
    await settle()
    h.expectEqual(system.spoken, ["One.", "Two."])
    h.expectEqual(reader.state.phase, .paused)
    reader.onUpdate = nil
    reader.resume()
    _ = await reading.value
    h.expectEqual(reader.state.phase, .finished)
}
await h.check("stopping while held ends the reading") {
    let system = FakePlayer()
    let reader = Reader(players: [.system: system])
    reader.onUpdate = { if $0.phase == .playing { reader.pause() } }
    let reading = Task { await reader.read("One. Two.", engine: .system, voice: nil, speed: 1) }
    for _ in 0..<20 { await Task.yield() }
    reader.stop()
    _ = await reading.value
    h.expectEqual(system.spoken, ["One."])
    h.expectEqual(reader.state.phase, .idle)
}
await h.check("reads every sentence in order and finishes") {
    let edge = FakePlayer(), system = FakePlayer()
    let reader = Reader(players: [.edge: edge, .system: system])
    var phases: [ReaderPhase] = []
    reader.onUpdate = { phases.append($0.phase) }
    await reader.read("One. Two. Three.", engine: .edge, voice: nil, speed: 1.5)
    h.expectEqual(edge.spoken, ["One.", "Two.", "Three."])
    h.expectEqual(edge.speeds, [1.5, 1.5, 1.5])
    h.expectEqual(system.spoken, [])
    h.expectEqual(phases.last, .finished)
    h.expect(phases.contains(.playing))
}
await h.check("an engine failure continues from the same sentence on the macOS voice with a notice") {
    let edge = FakePlayer(), system = FakePlayer()
    edge.failAt = 1
    let reader = Reader(players: [.edge: edge, .system: system])
    var notices: [String] = []
    reader.onUpdate = { if let n = $0.notice { notices.append(n) } }
    await reader.read("One. Two. Three.", engine: .edge, voice: "en-GB-SoniaNeural", speed: 1)
    h.expectEqual(edge.spoken, ["One."])
    h.expectEqual(system.spoken, ["Two.", "Three."])
    h.expectEqual(Set(notices), ["Edge TTS unavailable — continuing with the macOS voice"])
    h.expectEqual(reader.state.phase, .finished)
}
await h.check("a failure of the macOS voice itself ends with an error") {
    let system = FakePlayer()
    system.failAt = 0
    let reader = Reader(players: [.system: system])
    await reader.read("One.", engine: .system, voice: nil, speed: 1)
    h.expectEqual(reader.state.phase, .failed)
}
await h.check("a speed change applies from the next sentence") {
    let edge = FakePlayer()
    let reader = Reader(players: [.edge: edge, .system: FakePlayer()])
    reader.onUpdate = { update in if update.index == 0, update.phase == .playing { reader.speed = 2 } }
    await reader.read("One. Two.", engine: .edge, voice: nil, speed: 1)
    h.expectEqual(edge.speeds, [1, 2])
}
await h.check("stop ends reading without finishing the rest") {
    let edge = FakePlayer()
    let reader = Reader(players: [.edge: edge, .system: FakePlayer()])
    reader.onUpdate = { update in if update.index == 1, update.phase == .playing { reader.stop() } }
    await reader.read("One. Two. Three.", engine: .edge, voice: nil, speed: 1)
    h.expect(edge.spoken.count <= 2, "\(edge.spoken)")
    h.expectEqual(reader.state.phase, .idle)
}
await h.check("updates carry the sentence, its index and the word range") {
    let edge = FakePlayer()
    let reader = Reader(players: [.edge: edge, .system: FakePlayer()])
    var updates: [ReaderUpdate] = []
    reader.onUpdate = { updates.append($0) }
    await reader.read("Alpha beta. Gamma.", engine: .edge, voice: nil, speed: 1)
    let words = updates.filter { $0.wordRange != nil }
    h.expectEqual(words.first?.sentence, "Alpha beta.")
    h.expectEqual(words.first?.wordRange, NSRange(location: 0, length: 3))
    h.expectEqual(words.last?.index, 1)
    h.expectEqual(updates.first?.total, 2)
}
await h.check("empty text reports nothing to read") {
    let reader = Reader(players: [.system: FakePlayer()])
    let started = await reader.read("  ", engine: .system, voice: nil, speed: 1)
    h.expect(!started)
}

print("Overlay placement")
let mainScreen = CGRect(x: 0, y: 0, width: 1440, height: 875)
let rightScreen = CGRect(x: 1440, y: 0, width: 1920, height: 1055)
let pill = CGSize(width: 480, height: 90)
h.check("with no saved spot the overlay sits bottom-centre of the fallback screen") {
    h.expectEqual(OverlayPlacement.origin(saved: nil, size: pill, screens: [mainScreen], fallback: mainScreen),
                  CGPoint(x: 480, y: 72))
}
h.check("a saved spot fully on a screen is used as-is") {
    let spot = CGPoint(x: 100, y: 700)
    h.expectEqual(OverlayPlacement.origin(saved: spot, size: pill, screens: [mainScreen, rightScreen], fallback: mainScreen), spot)
    let onRight = CGPoint(x: 2000, y: 500)
    h.expectEqual(OverlayPlacement.origin(saved: onRight, size: pill, screens: [mainScreen, rightScreen], fallback: mainScreen), onRight)
}
h.check("a saved spot hanging off an edge is pulled back fully onto that screen") {
    h.expectEqual(OverlayPlacement.origin(saved: CGPoint(x: 1200, y: 850), size: pill, screens: [mainScreen], fallback: mainScreen),
                  CGPoint(x: 960, y: 785))
    h.expectEqual(OverlayPlacement.origin(saved: CGPoint(x: -100, y: -40), size: pill, screens: [mainScreen], fallback: mainScreen),
                  CGPoint(x: 0, y: 0))
}
h.check("straddling two screens, the overlay goes to the one holding most of it") {
    // 380 of 480 points on the right screen.
    h.expectEqual(OverlayPlacement.origin(saved: CGPoint(x: 1340, y: 300), size: pill, screens: [mainScreen, rightScreen], fallback: mainScreen),
                  CGPoint(x: 1440, y: 300))
}
h.check("a spot on an unplugged display falls back to the default spot") {
    h.expectEqual(OverlayPlacement.origin(saved: CGPoint(x: 2000, y: 500), size: pill, screens: [mainScreen], fallback: mainScreen),
                  CGPoint(x: 480, y: 72))
    h.expectEqual(OverlayPlacement.origin(saved: CGPoint(x: 0, y: 0), size: pill, screens: [], fallback: mainScreen),
                  CGPoint(x: 480, y: 72))
}
h.check("an overlay bigger than the screen is pinned to its bottom-left") {
    let tiny = CGRect(x: 0, y: 0, width: 300, height: 60)
    h.expectEqual(OverlayPlacement.origin(saved: CGPoint(x: 10, y: 10), size: pill, screens: [tiny], fallback: tiny),
                  CGPoint(x: 0, y: 0))
}
h.check("the dragged-to spot persists, can be cleared, and junk is ignored") {
    let suite = "pagevoice.checks.\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let s = AppSettings(defaults: defaults)
    h.expectEqual(s.overlayOrigin, nil)
    s.overlayOrigin = CGPoint(x: 1600.5, y: -20)
    h.expectEqual(AppSettings(defaults: UserDefaults(suiteName: suite)!).overlayOrigin, CGPoint(x: 1600.5, y: -20))
    s.overlayOrigin = nil
    h.expectEqual(s.overlayOrigin, nil)
    defaults.set([1.0], forKey: "overlay.origin")
    h.expectEqual(s.overlayOrigin, nil)
    defaults.set("garbage", forKey: "overlay.origin")
    h.expectEqual(s.overlayOrigin, nil)
}

await h.check("reading can start part-way and reports positions in the whole text") {
    let system = FakePlayer()
    let reader = Reader(players: [.system: system])
    var indexes: [Int] = []
    reader.onUpdate = { indexes.append($0.index) }
    await reader.read("One. Two. Three.", engine: .system, voice: nil, speed: 1, from: 1)
    h.expectEqual(system.spoken, ["Two.", "Three."])
    h.expectEqual(indexes.first, 1)
    h.expectEqual(reader.state.total, 3)
    system.spoken = []
    await reader.read("One. Two.", engine: .system, voice: nil, speed: 1, from: 9)
    h.expectEqual(system.spoken, ["One.", "Two."])
}

print("Listening list")
let day = Date(timeIntervalSince1970: 1_760_000_000)
h.check("items play in the order they were added, skipping finished and failed ones") {
    let a = SavedItem(title: "A", text: "a", addedAt: day), b = SavedItem(title: "B", text: "b", addedAt: day), c = SavedItem(title: "C", text: "c", addedAt: day)
    var library = Library()
    for item in [a, b, c] { library.add(item) }
    h.expectEqual(library.next(after: a.id)?.title, "B")
    library.finish(b.id)
    h.expectEqual(library.next(after: a.id)?.title, "C")
    h.expectEqual(library.next(after: c.id), nil)
    h.expectEqual(library.next(after: UUID()), nil)
    library.update(c.id) { $0.error = "There's no article on this page." }
    h.expectEqual(library.next(after: a.id), nil)
    library.remove(c.id)
    h.expectEqual(library.items.map(\.title), ["A", "B"])
}
h.check("a position is remembered and finishing starts over next time") {
    let item = SavedItem(title: "A", text: "One. Two.", addedAt: day)
    var library = Library()
    library.add(item)
    library.setPosition(1, for: item.id)
    h.expectEqual(library[item.id]?.position, 1)
    library.finish(item.id)
    h.expectEqual(library[item.id]?.position, 0)
    h.expectEqual(library[item.id]?.finished, true)
    library.setPosition(1, for: item.id)
    h.expectEqual(library[item.id]?.finished, false)
}
h.check("the same item is never added twice") {
    let item = SavedItem(title: "A", text: "a", addedAt: day)
    var library = Library()
    library.add(item)
    library.add(item)
    h.expectEqual(library.items.count, 1)
}
h.check("the list survives a restart and a damaged file is set aside, not lost") {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let file = LibraryFile(folder: folder)
    h.expectEqual(file.load(), Library())
    var library = Library()
    library.add(SavedItem(title: "A", url: URL(string: "https://example.com/a"), text: "One.", addedAt: day))
    try file.save(library)
    h.expectEqual(LibraryFile(folder: folder).load(), library)
    try Data("{broken".utf8).write(to: folder.appendingPathComponent("library.json"))
    h.expectEqual(file.load(), Library())
    h.expect(FileManager.default.fileExists(atPath: folder.appendingPathComponent("library-damaged.json").path))
}
h.check("shared items wait in the inbox in order, with their PDF, and are collected once") {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let inbox = ShareInbox(folder: folder)
    h.expectEqual(inbox.collect(), [])
    let source = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).pdf")
    try Data([1, 2]).write(to: source)
    defer { try? FileManager.default.removeItem(at: source) }
    try inbox.add(SavedItem(title: "Second", text: "b", addedAt: day.addingTimeInterval(5)))
    try inbox.add(SavedItem(title: "First", text: "", addedAt: day), pdf: source)
    try Data("junk".utf8).write(to: folder.appendingPathComponent("junk.json"))
    let collected = inbox.collect()
    h.expectEqual(collected.map(\.title), ["First", "Second"])
    h.expectEqual(collected.first?.needsLoading, true)
    h.expectEqual(collected.last?.needsLoading, false)
    h.expectEqual(try collected.first?.pdfFile.map { try Data(contentsOf: inbox.url(forPDF: $0)) }, Data([1, 2]))
    h.expectEqual(inbox.collect(), [])
}

print("Shared text")
h.check("a lone web address, or one with a short caption, is a link to fetch") {
    h.expectEqual(SharedText.parse(" https://example.com/a?b=1 \n"), .link(URL(string: "https://example.com/a?b=1")!, title: nil))
    h.expectEqual(SharedText.parse("Worth a read: https://example.com/a"), .link(URL(string: "https://example.com/a")!, title: "Worth a read"))
}
h.check("a passage that mentions a web address is text to read") {
    let passage = String(repeating: "A long passage of words. ", count: 12) + "https://example.com"
    h.expectEqual(SharedText.parse(passage), .text(passage))
    h.expectEqual(SharedText.parse("Compare https://a.com with https://b.com"), .text("Compare https://a.com with https://b.com"))
    h.expectEqual(SharedText.parse("mailto:a@b.com"), .text("mailto:a@b.com"))
    h.expectEqual(SharedText.parse("  \n"), nil)
}
h.check("titles come from the first line or the file name") {
    h.expectEqual(makeTitle(fromText: "\n  A heading \nBody text"), "A heading")
    h.expectEqual(makeTitle(fromText: String(repeating: "word ", count: 40)).count, 80)
    h.expectEqual(makeTitle(fromText: ""), "Untitled")
    h.expectEqual(makeTitle(fromFileName: "my_great-book.PDF"), "my great book")
    h.expectEqual(makeTitle(fromFileName: ".pdf"), "Untitled")
}

print("PDF text")
h.check("wrapped lines are rejoined into sentences, across pages") {
    let pages = [
        "Introduction\nThis paper looks at how people listen to long arti-\ncles while they travel, and what makes them stop before\n12",
        "the end of the piece. Most stop early.\n\nA second paragraph begins here and it runs on for a while.",
    ]
    h.expectEqual(joinPDFPages(pages), "Introduction\nThis paper looks at how people listen to long articles while they travel, and what makes them stop before the end of the piece. Most stop early.\nA second paragraph begins here and it runs on for a while.")
}
h.check("a list of short lines stays a list") {
    h.expectEqual(joinPDFPages(["Milk\nEggs\nBread"]), "Milk\nEggs\nBread")
    h.expectEqual(joinPDFPages([" ", ""]), "")
}

h.finish()
