package app.pagevoice

import app.pagevoice.core.EdgeTextFrame
import app.pagevoice.core.EdgeTts
import app.pagevoice.core.WordBoundary
import app.pagevoice.core.WordRange
import app.pagevoice.core.WordTimeline
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EdgeTtsTest {
    @Test
    fun `the token matches the reference vectors pinned in lib pv-utils test`() {
        val vectors = mapOf(
            0.0 to "52BC7A17B50DFEC9-28C4394775C8751CD2F6859C030C06DB1489ACAB3B3A7651831FC26895177ED6",
            1.0 to "52BC7A17B50DFEC9-28C4394775C8751CD2F6859C030C06DB1489ACAB3B3A7651831FC26895177ED6",
            1700000000.0 to "2CD23A2CA0B2595A-F3C846C370E05F9CC83ACC5F995C5F5D87A4D0F14CE8936A0F902E64099E38A2",
            1764348000.0 to "CE6CB15D565ED5CC-E4C76B08A338E9F8E18D33148F6F63F45540A46134458B44EE310124C15E3DA0",
            1764355199.0 to "D8C6CFE92D7FC7A1-7DE2C77B8F5A39184D73CB21EB88D86C196A90F790A5F11BADA32A892833A51B",
            1764355200.0 to "2531DFED1254345B-83096D256CA5F4A0725FD0A3210C15A734C3B7F0241A7AAB773E350C3F6386C4",
            4102444800.0 to "DD230DB44FEE2FD7-DA0D4FA797866E36C992FABB81DD2F9DB37EB74D675D63228277003DCD3F9F8C",
        )
        vectors.forEach { (seconds, token) -> assertEquals("at $seconds", token, EdgeTts.secMsGec(seconds)) }
        assertEquals(EdgeTts.secMsGec(1764348000.0), EdgeTts.secMsGec(1764348299.9))
        assertNotEquals(EdgeTts.secMsGec(1764348000.0), EdgeTts.secMsGec(1764348300.0))
    }

    @Test
    fun `the address carries the connection id, token and version`() {
        val url = EdgeTts.synthesisUrl("abc", 1764348000.0)
        assertTrue(url.startsWith("wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=6A5AA1D4EAFF4E9FB37E23D68491D6F4&ConnectionId=abc&"))
        assertTrue(url.endsWith("&Sec-MS-GEC=${EdgeTts.secMsGec(1764348000.0)}&Sec-MS-GEC-Version=2-143.0.3650.75"))
        assertTrue(EdgeTts.connectionId().matches(Regex("[0-9a-f]{32}")))
    }

    @Test
    fun `messages escape the text and carry the speed`() {
        assertEquals("Tom &amp; &quot;Jerry&quot; &lt;b&gt;&apos;x&apos;&lt;/b&gt;", EdgeTts.escapeXml("Tom & \"Jerry\" <b>'x'</b>"))
        assertEquals(listOf("+0%", "+50%", "-25%", "+200%"), listOf(1.0, 1.5, 0.75, 3.0).map(EdgeTts::prosodyRate))
        val message = EdgeTts.ssmlMessage("rid", "en-GB-SoniaNeural", "A < B", 2.0, "T")
        assertTrue(message.startsWith("X-RequestId:rid\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:T\r\nPath:ssml\r\n\r\n"))
        assertTrue(message.endsWith("<voice name='en-GB-SoniaNeural'><prosody rate='+100%'>A &lt; B</prosody></voice></speak>"))
        assertTrue("\"wordBoundaryEnabled\":\"true\"" in EdgeTts.configMessage("T"))
    }

    @Test
    fun `text frames carry word times and the end of the turn`() {
        assertEquals(EdgeTextFrame.TurnEnd, EdgeTts.parseTextFrame("X-RequestId:1\r\nPath:turn.end\r\n\r\n{}"))
        val metadata = "X-RequestId:1\r\nPath:audio.metadata\r\n\r\n" +
            """{"Metadata":[{"Type":"WordBoundary","Data":{"Offset":1000000,"Duration":2500000,"text":{"Text":"Hello"}}},{"Type":"SentenceBoundary","Data":{"Offset":0}}]}"""
        assertEquals(EdgeTextFrame.Words(listOf(WordBoundary(0.1, 0.25, "Hello"))), EdgeTts.parseTextFrame(metadata))
        assertEquals(EdgeTextFrame.Other, EdgeTts.parseTextFrame("Path:audio.metadata\r\n\r\n{not json"))
        assertEquals(EdgeTextFrame.Other, EdgeTts.parseTextFrame("Path:turn.start\r\n\r\n{}"))
    }

    @Test
    fun `binary frames carry audio after their header`() {
        val header = "X-RequestId:1\r\nPath:audio\r\n".toByteArray()
        val start = byteArrayOf(0, header.size.toByte()) + header
        assertArrayEquals(byteArrayOf(1, 2, 3), EdgeTts.parseBinaryFrame(start + byteArrayOf(1, 2, 3)))
        assertNull(EdgeTts.parseBinaryFrame(start))
        assertNull(EdgeTts.parseBinaryFrame(byteArrayOf(0)))
        assertNull(EdgeTts.parseBinaryFrame(byteArrayOf(0, 200.toByte(), 1, 2)))
    }

    @Test
    fun `word times map onto the sentence, skipping words it doesn't contain`() {
        val words = listOf(0.0 to "Hello", 0.3 to "there", 0.6 to "missing", 0.9 to "world", 1.2 to "Hello").map { WordBoundary(it.first, 0.2, it.second) }
        val timeline = WordTimeline("Hello there, world. Hello!", words)
        assertNull(timeline.rangeAt(-1.0))
        assertEquals(WordRange(0, 5), timeline.rangeAt(0.05))
        assertEquals(WordRange(6, 11), timeline.rangeAt(0.5))
        assertEquals(WordRange(13, 18), timeline.rangeAt(1.0))
        assertEquals(WordRange(20, 25), timeline.rangeAt(5.0))
    }
}
