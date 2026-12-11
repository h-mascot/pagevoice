package app.pagevoice.core

import org.json.JSONException
import org.json.JSONObject
import java.time.Instant
import java.util.UUID
import kotlin.math.roundToInt

data class WordBoundary(val offset: Double, val duration: Double, val text: String)

sealed interface EdgeTextFrame {
    data object TurnEnd : EdgeTextFrame
    data class Words(val words: List<WordBoundary>) : EdgeTextFrame
    data object Other : EdgeTextFrame
}

object EdgeTts {
    const val TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4"
    private const val SEC_MS_GEC_VERSION = "2-143.0.3650.75"

    // Must stay in sync with rules/edge-tts-user-agent.json: Microsoft rejects non-Edge user agents.
    const val USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0"
    const val ORIGIN = "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold"
    const val DEFAULT_VOICE = "en-GB-SoniaNeural"
    private const val BASE_URL = "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=$TRUSTED_CLIENT_TOKEN"
    private const val TICKS_PER_SECOND = 10_000_000.0

    val voices = listOf(
        "en-GB-SoniaNeural" to "Sonia — British female",
        "en-GB-RyanNeural" to "Ryan — British male",
        "en-US-JennyNeural" to "Jenny — US female",
        "en-US-GuyNeural" to "Guy — US male",
        "en-US-AriaNeural" to "Aria — US female, conversational",
        "en-AU-NatashaNeural" to "Natasha — Australian female",
        "en-AU-WilliamNeural" to "William — Australian male",
    )

    fun secMsGec(unixSeconds: Double) = EdgeToken.token(unixSeconds, TRUSTED_CLIENT_TOKEN)

    fun synthesisUrl(connectionId: String, unixSeconds: Double) =
        "$BASE_URL&ConnectionId=$connectionId&Sec-MS-GEC=${secMsGec(unixSeconds)}&Sec-MS-GEC-Version=$SEC_MS_GEC_VERSION"

    // A 36-character UUID passes the handshake but then gets a 1002 protocol error.
    fun connectionId() = UUID.randomUUID().toString().replace("-", "")

    fun escapeXml(text: String) = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;").replace("'", "&apos;")

    fun prosodyRate(speed: Double): String {
        val percent = ((speed - 1) * 100).roundToInt()
        return (if (percent >= 0) "+" else "") + "$percent%"
    }

    fun timestamp(): String = Instant.ofEpochMilli(System.currentTimeMillis()).toString()

    fun configMessage(timestamp: String) =
        "X-Timestamp:$timestamp\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n" +
            """{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"true"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}"""

    fun ssmlMessage(requestId: String, voice: String, text: String, speed: Double, timestamp: String) =
        "X-RequestId:$requestId\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:$timestamp\r\nPath:ssml\r\n\r\n" +
            "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>" +
            "<voice name='$voice'><prosody rate='${prosodyRate(speed)}'>${escapeXml(text)}</prosody></voice></speak>"

    fun parseTextFrame(frame: String): EdgeTextFrame {
        val headers = frame.substringBefore("\r\n\r\n")
        if ("Path:turn.end" in headers) return EdgeTextFrame.TurnEnd
        if ("Path:audio.metadata" !in headers) return EdgeTextFrame.Other
        return try {
            val metadata = JSONObject(frame.substringAfter("\r\n\r\n")).getJSONArray("Metadata")
            EdgeTextFrame.Words((0 until metadata.length()).map { metadata.getJSONObject(it) }
                .filter { it.optString("Type") == "WordBoundary" }
                .map { it.getJSONObject("Data") }
                .map { WordBoundary(it.getDouble("Offset") / TICKS_PER_SECOND, it.optDouble("Duration", 0.0) / TICKS_PER_SECOND, it.optJSONObject("text")?.optString("Text").orEmpty()) })
        } catch (_: JSONException) {
            EdgeTextFrame.Other
        }
    }

    fun parseBinaryFrame(frame: ByteArray): ByteArray? {
        if (frame.size < 2) return null
        val headerEnd = 2 + ((frame[0].toInt() and 0xff) shl 8) + (frame[1].toInt() and 0xff)
        if (frame.size <= headerEnd || "Path:audio" !in frame.decodeToString(2, headerEnd)) return null
        return frame.copyOfRange(headerEnd, frame.size)
    }
}

// Maps spoken time onto the words of a sentence.
class WordTimeline(sentence: String, words: List<WordBoundary>) {
    private val entries = buildList {
        var cursor = 0
        for (word in words.filter { it.text.isNotEmpty() }) {
            val start = sentence.indexOf(word.text, cursor)
            if (start < 0) continue
            cursor = start + word.text.length
            add(word.offset to WordRange(start, cursor))
        }
    }

    fun rangeAt(time: Double): WordRange? = entries.lastOrNull { it.first <= time }?.second
}
