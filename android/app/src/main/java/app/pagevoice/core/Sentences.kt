package app.pagevoice.core

data class SentenceChunk(val text: String, val sentenceIndex: Int)

internal val lineBreak = Regex("\\r\\n|[\\n\\r\\u000B\\u000C\\u0085\\u2028\\u2029]")
internal val whitespace = Regex("[\\s\\p{Z}]+")
private val hyphenBreak = Regex("(\\p{L})-[ \\t]*\\r?\\n[ \\t]*(\\p{L})")
private val sentence = Regex("[^.!?]+(?:[.!?]+|$)")

// Same sentence rule as splitIntoSentences in lib/pv-utils.js, but line breaks also end a
// sentence: shared or scanned text has headings and list items without terminal punctuation.
fun splitIntoSentences(text: String): List<String> =
    text.replace(hyphenBreak, "$1$2").split(lineBreak)
        .map { it.replace(whitespace, " ").trim() }
        .flatMap { line -> sentence.findAll(line).map { it.value.trim() } }
        .filter { it.isNotEmpty() }

fun buildSentenceChunks(text: String, maxLength: Int = 1000): List<SentenceChunk> =
    splitIntoSentences(text).flatMapIndexed { index, whole ->
        val parts = mutableListOf<SentenceChunk>()
        var rest = whole
        while (rest.isNotEmpty()) {
            var end = minOf(maxLength, rest.length)
            if (end < rest.length && rest[end].isLowSurrogate() && end > 1) end -= 1
            val part = rest.substring(0, end).trim()
            if (part.isNotEmpty()) parts += SentenceChunk(part, index)
            rest = rest.substring(end)
        }
        parts
    }
