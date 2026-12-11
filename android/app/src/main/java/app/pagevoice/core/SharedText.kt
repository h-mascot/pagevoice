package app.pagevoice.core

import java.net.URL

sealed interface SharedText {
    data class Link(val url: String, val title: String?) : SharedText
    data class Passage(val text: String) : SharedText

    companion object {
        private const val LONGEST_CAPTION = 200

        // Many apps share a link as plain text, often with a short caption around it.
        fun parse(raw: String): SharedText? {
            val text = raw.trim()
            if (text.isEmpty()) return null
            val (links, words) = text.split(whitespace).partition { hostOf(it) != null }
            val link = links.singleOrNull() ?: return Passage(text)
            val caption = words.joinToString(" ").trim(' ', ':', '-', '–', '—')
            return when {
                // Chrome shares selected text as a quotation followed by a link that points at it.
                ":~:text=" in link && caption.isNotEmpty() -> Passage(text.replace(link, "").trim().trim('"', '“', '”').trim())
                caption.length > LONGEST_CAPTION -> Passage(text)
                else -> Link(link, caption.ifEmpty { null })
            }
        }
    }
}

// The site a web address belongs to, or null when it isn't a web address.
fun hostOf(address: String): String? {
    val url = runCatching { URL(address) }.getOrNull() ?: return null
    return url.host.takeIf { url.protocol.lowercase() in setOf("http", "https") && it.isNotEmpty() }
}

private const val LONGEST_TITLE = 80

fun titleFromText(text: String): String = shortened(text.split(lineBreak).map { it.trim() }.firstOrNull { it.isNotEmpty() }.orEmpty())

// Same rule as titleFromFilename in lib/pv-pdf.js.
fun titleFromFileName(name: String): String {
    val base = if (name.endsWith(".pdf", ignoreCase = true)) name.dropLast(4) else name
    return shortened(base.split('.', '_', '-', ' ').filter { it.isNotEmpty() }.joinToString(" "))
}

private fun shortened(title: String): String = when {
    title.isEmpty() -> "Untitled"
    title.length <= LONGEST_TITLE -> title
    else -> title.take(LONGEST_TITLE - 1) + "…"
}
