package app.pagevoice.core

private const val SHORTEST_WRAPPED_LINE = 30
private const val PARAGRAPH_GAP_RATIO = 0.75

// PDFs break every printed line. A line close to full width continues on the next one, even across
// a page break, so only short lines and blank lines end a paragraph.
fun joinPdfPages(pages: List<String>): String {
    val lines = pages.flatMap { page ->
        page.split(lineBreak).map { it.trim() }
            .dropLastWhile { it.isEmpty() || isPageNumber(it) }
            .dropWhile { it.isEmpty() || isPageNumber(it) }
    }
    val lengths = lines.filter { it.isNotEmpty() }.map { it.length }.sorted()
    if (lengths.isEmpty()) return ""
    val typical = lengths[lengths.size / 2]

    val paragraphs = mutableListOf<String>()
    var continues = false
    for (line in lines) {
        if (line.isEmpty()) {
            continues = false
            continue
        }
        if (continues && paragraphs.isNotEmpty()) paragraphs += appendLine(paragraphs.removeAt(paragraphs.lastIndex), line) else paragraphs += line
        continues = typical >= SHORTEST_WRAPPED_LINE && line.length >= typical * 0.6
    }
    return paragraphs.joinToString("\n")
}

private fun isPageNumber(line: String) = line.length <= 4 && line.all { it.isDigit() }

// A recognised line of a scan. Only the proportions matter, so any unit works; y grows downward.
data class OcrLine(val text: String, val minX: Double, val minY: Double, val maxX: Double, val maxY: Double) {
    val midY get() = (minY + maxY) / 2
}

private class OcrRow(first: OcrLine) {
    val lines = mutableListOf(first)
    var minY = first.minY
    var maxY = first.maxY
}

fun joinOcrLines(lines: List<OcrLine>): String {
    val rows = mutableListOf<OcrRow>()
    for (line in lines.filter { it.text.isNotBlank() }.sortedWith(compareBy({ it.minY }, { it.minX }))) {
        val last = rows.lastOrNull()
        if (last != null && line.midY in last.minY..last.maxY) {
            last.lines += line
            last.minY = minOf(last.minY, line.minY)
            last.maxY = maxOf(last.maxY, line.maxY)
        } else {
            rows += OcrRow(line)
        }
    }
    if (rows.isEmpty()) return ""
    val medianHeight = rows.map { it.maxY - it.minY }.sorted()[rows.size / 2]

    val paragraphs = mutableListOf<String>()
    var previous: OcrRow? = null
    for (row in rows) {
        val text = row.lines.sortedBy { it.minX }.joinToString(" ") { it.text.trim() }
        if (previous == null || row.minY - previous.maxY > medianHeight * PARAGRAPH_GAP_RATIO) paragraphs += text
        else paragraphs += appendLine(paragraphs.removeAt(paragraphs.lastIndex), text)
        previous = row
    }
    return paragraphs.joinToString("\n\n")
}

private fun appendLine(paragraph: String, line: String): String {
    val hyphenated = paragraph.endsWith("-") && paragraph.dropLast(1).lastOrNull()?.isLetter() == true && line.first().isLowerCase()
    return if (hyphenated) paragraph.dropLast(1) + line else "$paragraph $line"
}
