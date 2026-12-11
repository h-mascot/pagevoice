package app.pagevoice

import app.pagevoice.core.OcrLine
import app.pagevoice.core.SentenceChunk
import app.pagevoice.core.SharedText
import app.pagevoice.core.buildSentenceChunks
import app.pagevoice.core.hostOf
import app.pagevoice.core.joinOcrLines
import app.pagevoice.core.joinPdfPages
import app.pagevoice.core.splitIntoSentences
import app.pagevoice.core.titleFromFileName
import app.pagevoice.core.titleFromText
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// The same cases as macos/Sources/PageVoiceChecks, so every app reads a text the same way.
class TextTest {
    @Test
    fun `splits sentences like the extension`() {
        assertEquals(listOf("Hello world.", "How are you?", "Fine!"), splitIntoSentences("Hello world. How are you? Fine!"))
        assertEquals(listOf("No terminal punctuation"), splitIntoSentences("No terminal punctuation"))
        assertEquals(listOf("Wait...", "what?!", "Yes."), splitIntoSentences("Wait... what?! Yes."))
        assertEquals(emptyList<String>(), splitIntoSentences("   \n\t "))
    }

    @Test
    fun `line breaks end a sentence and hyphenated ones are rejoined`() {
        assertEquals(listOf("Introduction", "The body starts here.", "It continues."), splitIntoSentences("Introduction\nThe body starts here. It continues."))
        assertEquals(listOf("• one", "• two", "last"), splitIntoSentences("• one\n• two\r\n\r\nlast"))
        assertEquals(listOf("An example sentence."), splitIntoSentences("An exam-\nple sentence."))
    }

    @Test
    fun `long sentences are split without losing their index or breaking an emoji`() {
        val chunks = buildSentenceChunks("Short one. " + "a".repeat(25) + ".", 10)
        assertEquals(SentenceChunk("Short one.", 0), chunks.first())
        assertEquals(4, chunks.size)
        assertTrue(chunks.drop(1).all { it.sentenceIndex == 1 && it.text.length <= 10 })
        assertEquals(listOf("aaa", "😀b"), buildSentenceChunks("aaa😀b", 4).map { it.text })
    }

    @Test
    fun `a lone web address, or one with a short caption, is a link to fetch`() {
        assertEquals(SharedText.Link("https://example.com/a?b=1", null), SharedText.parse(" https://example.com/a?b=1 \n"))
        assertEquals(SharedText.Link("https://example.com/a", "Worth a read"), SharedText.parse("Worth a read: https://example.com/a"))
    }

    @Test
    fun `a passage that mentions a web address is text to read`() {
        val passage = "A long passage of words. ".repeat(12) + "https://example.com"
        assertEquals(SharedText.Passage(passage), SharedText.parse(passage))
        assertEquals(SharedText.Passage("Compare https://a.com with https://b.com"), SharedText.parse("Compare https://a.com with https://b.com"))
        assertEquals(SharedText.Passage("mailto:a@b.com"), SharedText.parse("mailto:a@b.com"))
        assertNull(SharedText.parse("  \n"))
    }

    @Test
    fun `text selected in Chrome is read without the link Chrome adds to it`() {
        assertEquals(SharedText.Passage("The harbour wakes slowly."), SharedText.parse("\"The harbour wakes slowly.\"\n https://example.com/a#:~:text=The%20harbour"))
    }

    @Test
    fun `only web addresses have a host`() {
        assertEquals("example.com", hostOf("https://example.com/a"))
        assertNull(hostOf("file:///data/data/app.pagevoice/files/library.json"))
        assertNull(hostOf("intent://example.com"))
        assertNull(hostOf("https://"))
    }

    @Test
    fun `titles come from the first line or the file name`() {
        assertEquals("A heading", titleFromText("\n  A heading \nBody text"))
        assertEquals(80, titleFromText("word ".repeat(40)).length)
        assertEquals("Untitled", titleFromText(""))
        assertEquals("my great book", titleFromFileName("my_great-book.PDF"))
        assertEquals("Untitled", titleFromFileName(".pdf"))
    }

    @Test
    fun `wrapped PDF lines are rejoined into sentences, across pages`() {
        val pages = listOf(
            "Introduction\nThis paper looks at how people listen to long arti-\ncles while they travel, and what makes them stop before\n12",
            "the end of the piece. Most stop early.\n\nA second paragraph begins here and it runs on for a while.",
        )
        assertEquals(
            "Introduction\nThis paper looks at how people listen to long articles while they travel, and what makes them stop before the end of the piece. Most stop early.\nA second paragraph begins here and it runs on for a while.",
            joinPdfPages(pages),
        )
        assertEquals("Milk\nEggs\nBread", joinPdfPages(listOf("Milk\nEggs\nBread")))
        assertEquals("", joinPdfPages(listOf(" ", "")))
    }

    @Test
    fun `scanned lines are put in reading order and grouped into paragraphs`() {
        val page = listOf(
            OcrLine("second line of para one", 0.1, 0.14, 0.9, 0.18),
            OcrLine("Para one starts", 0.1, 0.10, 0.9, 0.14),
            OcrLine("Para two after a gap", 0.1, 0.30, 0.9, 0.34),
        )
        assertEquals("Para one starts second line of para one\n\nPara two after a gap", joinOcrLines(page))
        val fragments = listOf(
            OcrLine("right", 0.5, 0.10, 0.6, 0.14),
            OcrLine("left", 0.1, 0.105, 0.2, 0.145),
            OcrLine("an exam-", 0.1, 0.15, 0.5, 0.19),
            OcrLine("ple here", 0.1, 0.20, 0.5, 0.24),
        )
        assertEquals("left right an example here", joinOcrLines(fragments))
        assertEquals("", joinOcrLines(listOf(OcrLine("  ", 0.0, 0.0, 1.0, 0.1))))
    }
}
