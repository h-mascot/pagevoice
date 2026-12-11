package app.pagevoice.core

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID

// One thing to listen to. Links and PDFs arrive without text until the app has loaded them.
data class SavedItem(
    val title: String,
    val text: String = "",
    val url: String? = null,
    val pdfFile: String? = null,
    val position: Int = 0,
    val finished: Boolean = false,
    val error: String? = null,
    val id: String = UUID.randomUUID().toString(),
    val addedAt: Long = System.currentTimeMillis(),
) {
    val needsLoading get() = text.isEmpty() && (url != null || pdfFile != null)
}

data class Library(val items: List<SavedItem> = emptyList()) {
    operator fun get(id: String?): SavedItem? = items.firstOrNull { it.id == id }

    fun add(item: SavedItem) = if (get(item.id) == null) Library(items + item) else this

    fun update(id: String, change: (SavedItem) -> SavedItem) = Library(items.map { if (it.id == id) change(it) else it })

    fun remove(id: String) = Library(items.filter { it.id != id })

    fun setPosition(position: Int, id: String) = update(id) { it.copy(position = position, finished = false) }

    fun finish(id: String) = update(id) { it.copy(position = 0, finished = true) }

    fun nextAfter(id: String): SavedItem? {
        val index = items.indexOfFirst { it.id == id }
        return if (index < 0) null else items.drop(index + 1).firstOrNull { !it.finished && it.error == null }
    }
}

class LibraryFile(private val folder: File) {
    private val file = File(folder, "library.json")

    fun load(): Library {
        if (!file.exists()) return Library()
        return try {
            val items = JSONObject(file.readText()).getJSONArray("items")
            Library((0 until items.length()).map { itemFrom(items.getJSONObject(it)) })
        } catch (_: JSONException) {
            file.renameTo(File(folder, "library-damaged.json"))
            Library()
        }
    }

    @Throws(IOException::class)
    fun save(library: Library) {
        folder.mkdirs()
        val draft = File(folder, "library.json.new")
        draft.writeText(JSONObject().put("items", JSONArray(library.items.map(::toJson))).toString())
        Files.move(draft.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
    }
}

private fun toJson(item: SavedItem) = JSONObject()
    .put("id", item.id).put("title", item.title).put("text", item.text)
    .putOpt("url", item.url).putOpt("pdfFile", item.pdfFile).putOpt("error", item.error)
    .put("position", item.position).put("finished", item.finished).put("addedAt", item.addedAt)

private fun itemFrom(json: JSONObject): SavedItem {
    fun optional(key: String) = if (json.has(key)) json.getString(key) else null
    return SavedItem(
        id = json.getString("id"), title = json.getString("title"), text = json.getString("text"),
        url = optional("url"), pdfFile = optional("pdfFile"), error = optional("error"),
        position = json.getInt("position"), finished = json.getBoolean("finished"), addedAt = json.getLong("addedAt"),
    )
}
