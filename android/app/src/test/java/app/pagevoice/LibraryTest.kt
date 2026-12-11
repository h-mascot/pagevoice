package app.pagevoice

import app.pagevoice.core.AppSettings
import app.pagevoice.core.EngineId
import app.pagevoice.core.Library
import app.pagevoice.core.LibraryFile
import app.pagevoice.core.SavedItem
import app.pagevoice.core.SettingsStore
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class MemoryStore : SettingsStore {
    val values = mutableMapOf<String, String?>()
    override fun get(key: String) = values[key]
    override fun set(key: String, value: String?) { values[key] = value }
}

class LibraryTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val a = SavedItem("A", "a")
    private val b = SavedItem("B", "b")
    private val c = SavedItem("C", "c")

    @Test
    fun `items play in the order they were added, skipping finished and failed ones`() {
        var library = Library().add(a).add(b).add(c).add(a)
        assertEquals(listOf(a, b, c), library.items)
        assertEquals(b, library.nextAfter(a.id))
        library = library.finish(b.id)
        assertEquals(c, library.nextAfter(a.id))
        assertNull(library.nextAfter(c.id))
        assertNull(library.nextAfter("missing"))
        assertNull(library.update(c.id) { it.copy(error = "There's no article on this page.") }.nextAfter(a.id))
        assertEquals(listOf("A", "B"), library.remove(c.id).items.map { it.title })
    }

    @Test
    fun `a position is remembered and finishing starts over next time`() {
        val started = Library().add(a).setPosition(1, a.id)
        assertEquals(1, started[a.id]?.position)
        val finished = started.finish(a.id)
        assertEquals(a.copy(position = 0, finished = true), finished[a.id])
        assertEquals(false, finished.setPosition(1, a.id)[a.id]?.finished)
    }

    @Test
    fun `the list survives a restart and a damaged file is set aside, not lost`() {
        val file = LibraryFile(folder.root)
        assertEquals(Library(), file.load())
        val library = Library().add(a.copy(url = "https://example.com/a", position = 2, error = "x")).add(SavedItem("P", pdfFile = "p.pdf"))
        file.save(library)
        assertEquals(library, LibraryFile(folder.root).load())
        assertTrue(library.items[1].needsLoading)
        File(folder.root, "library.json").writeText("{broken")
        assertEquals(Library(), file.load())
        assertEquals("{broken", File(folder.root, "library-damaged.json").readText())
    }

    @Test
    fun `settings start private and sensible, and are remembered`() {
        val store = MemoryStore()
        val settings = AppSettings(store)
        assertEquals(EngineId.SYSTEM, settings.engine)
        assertEquals(1.0, settings.speed, 0.0)
        assertNull(settings.voice(EngineId.SYSTEM))
        assertEquals("en-GB-SoniaNeural", settings.voice(EngineId.EDGE))
        settings.engine = EngineId.EDGE
        settings.speed = 2.25
        settings.setVoice("en-GB-RyanNeural", EngineId.EDGE)
        val reopened = AppSettings(store)
        assertEquals(EngineId.EDGE, reopened.engine)
        assertEquals(2.25, reopened.speed, 0.0)
        assertEquals("en-GB-RyanNeural", reopened.voice(EngineId.EDGE))
        store.values["engine"] = "garbage"
        store.values["speed"] = "garbage"
        assertEquals(EngineId.SYSTEM, reopened.engine)
        assertEquals(1.0, reopened.speed, 0.0)
    }

    @Test
    fun `speed stays between half and three times, in quarter steps`() {
        assertEquals(listOf(3.0, 0.5, 1.25, 1.0), listOf(9.0, 0.1, 1.3, Double.NaN).map(AppSettings::normalizedSpeed))
        assertEquals(listOf("1×", "1.25×", "1.5×", "0.5×", "3×"), listOf(1.0, 1.25, 1.5, 0.5, 3.0).map(AppSettings::speedLabel))
        assertEquals(0.5, AppSettings.speeds.first(), 0.0)
        assertEquals(3.0, AppSettings.speeds.last(), 0.0)
    }
}
