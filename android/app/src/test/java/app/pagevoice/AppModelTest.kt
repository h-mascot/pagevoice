package app.pagevoice

import app.pagevoice.core.AppSettings
import app.pagevoice.core.EngineId
import app.pagevoice.core.Phase
import app.pagevoice.core.SentencePlayer
import app.pagevoice.core.WordRange
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class FakePlayer(private val holds: Boolean = false) : SentencePlayer {
    val spoken = mutableListOf<String>()
    val speeds = mutableListOf<Double>()
    var failing = false
    var onSpeak: () -> Unit = {}
    private var waiting: CompletableDeferred<Unit>? = null

    override suspend fun play(text: String, voice: String?, speed: Double, onWord: (WordRange) -> Unit) {
        if (failing) throw SpeechException("No connection")
        spoken += text
        speeds += speed
        onWord(WordRange(0, 2))
        onSpeak()
        if (holds) CompletableDeferred<Unit>().also { waiting = it }.await()
    }

    fun finishSentence() { waiting?.complete(Unit) }
    override fun pause() = Unit
    override fun resume() = Unit
    override fun stop() { waiting?.completeExceptionally(SpeechException("Stopped")) }
}

class FakeAudio : AudioHost {
    var isActive = false
    var isBusy = false
    override fun activate(): Boolean {
        isActive = !isBusy
        return isActive
    }
    override fun deactivate() { isActive = false }
}

@OptIn(ExperimentalCoroutinesApi::class)
class AppModelTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val store = MemoryStore()
    private val audio = FakeAudio()
    private val pages = mutableMapOf<String, LoadedText>()

    private fun TestScope.model(phone: FakePlayer, edge: FakePlayer = FakePlayer(), readPdf: suspend (File) -> String = { it.readText() }) = AppModel(
        scope = CoroutineScope(backgroundScope.coroutineContext + StandardTestDispatcher(testScheduler)),
        disk = StandardTestDispatcher(testScheduler),
        folder = folder.root,
        settings = AppSettings(store),
        players = mapOf(EngineId.SYSTEM to phone, EngineId.EDGE to edge),
        loadArticle = { pages[it] ?: throw ImportException.noArticle() },
        readPdf = readPdf,
    ).also { it.audio = audio }

    private val AppModel.now get() = state.value
    private fun AppModel.id(index: Int) = now.library.items[index].id

    @Test
    fun `items play one after another, are marked finished and then give the sound back`() = runTest {
        val phone = FakePlayer()
        val model = model(phone)
        model.addText("One. Two.")
        model.addText("Three.")
        model.open(model.id(0))
        runCurrent()
        assertEquals(listOf("One.", "Two.", "Three."), phone.spoken)
        assertTrue(model.now.library.items.all { it.finished && it.position == 0 })
        assertFalse(audio.isActive)
    }

    @Test
    fun `listening continues from where it stopped after a restart`() = runTest {
        val phone = FakePlayer(holds = true)
        val model = model(phone)
        model.addText("One. Two. Three.")
        model.open(model.id(0))
        phone.finishSentence()
        runCurrent()
        model.stop()
        runCurrent()
        assertNull(model.now.currentId)

        val reopened = model(phone)
        assertEquals(1, reopened.now.library.items[0].position)
        reopened.open(reopened.id(0))
        runCurrent()
        assertEquals(listOf("One.", "Two.", "Two."), phone.spoken)
        assertEquals(3, reopened.now.reading.total)
    }

    @Test
    fun `skipping moves by sentence and stays in range`() = runTest {
        val phone = FakePlayer(holds = true)
        val model = model(phone)
        model.addText("One. Two.")
        model.open(model.id(0))
        model.skip(1)
        runCurrent()
        model.skip(1)
        runCurrent()
        model.skip(-9)
        runCurrent()
        assertEquals(listOf("One.", "Two.", "Two.", "One."), phone.spoken)
        assertEquals(WordRange(0, 2), model.now.reading.word)
    }

    @Test
    fun `pausing as a sentence ends holds the next one until you resume`() = runTest {
        val phone = FakePlayer()
        val model = model(phone)
        phone.onSpeak = { model.pause() }
        model.addText("One. Two.")
        model.addText("Three.")
        model.open(model.id(0))
        runCurrent()
        assertEquals(listOf("One."), phone.spoken)
        assertEquals(Phase.PAUSED, model.now.reading.phase)
        model.resume()
        runCurrent()
        assertEquals(listOf("One.", "Two."), phone.spoken)
        model.stop()
        runCurrent()
        assertEquals(Phase.IDLE, model.now.reading.phase)
        assertEquals(listOf("One.", "Two."), phone.spoken)
    }

    @Test
    fun `when Edge fails the phone voice carries on from the same sentence`() = runTest {
        val phone = FakePlayer()
        val edge = FakePlayer()
        val model = model(phone, edge)
        model.setEngine(EngineId.EDGE)
        edge.onSpeak = { edge.failing = true }
        model.addText("One. Two. Three.")
        model.open(model.id(0))
        runCurrent()
        assertEquals(listOf("One."), edge.spoken)
        assertEquals(listOf("Two.", "Three."), phone.spoken)
        assertEquals("Edge TTS unavailable — continuing with the phone voice", model.now.reading.notice)
    }

    @Test
    fun `a failure of the phone voice itself is explained and can be retried`() = runTest {
        val phone = FakePlayer().apply { failing = true }
        val model = model(phone)
        model.addText("One.")
        model.open(model.id(0))
        runCurrent()
        assertEquals("No connection", model.now.reading.error)
        assertFalse(audio.isActive)
        phone.failing = false
        model.togglePause()
        runCurrent()
        assertEquals(listOf("One."), phone.spoken)
    }

    @Test
    fun `a speed change applies from the next sentence and a voice change straight away`() = runTest {
        val phone = FakePlayer(holds = true)
        val edge = FakePlayer(holds = true)
        val model = model(phone, edge)
        model.addText("One. Two.")
        model.open(model.id(0))
        model.setSpeed(2.0)
        phone.finishSentence()
        runCurrent()
        assertEquals(listOf(1.0, 2.0), phone.speeds)
        model.setEngine(EngineId.EDGE)
        runCurrent()
        assertEquals(listOf("Two."), edge.spoken)
        model.pause()
        model.setEngine(EngineId.SYSTEM)
        model.resume()
        runCurrent()
        assertEquals(listOf("One.", "Two.", "Two."), phone.spoken)
    }

    @Test
    fun `a shared link is fetched and plays when it arrives`() = runTest {
        val url = "https://example.com/story"
        pages[url] = LoadedText("Story", "Fetched text.")
        val phone = FakePlayer()
        val model = model(phone)
        val item = model.addText(url)!!
        assertEquals("example.com", item.title)
        model.open(item.id)
        assertTrue(item.id in model.now.loading)
        runCurrent()
        assertEquals(listOf("Fetched text."), phone.spoken)
        assertEquals("Story", model.now.library[item.id]?.title)
    }

    @Test
    fun `a page without an article says so and can be retried`() = runTest {
        val url = "https://example.com/login"
        val phone = FakePlayer()
        val model = model(phone)
        val id = model.addText(url)!!.id
        runCurrent()
        assertEquals("There's no article on this page.", model.now.library[id]?.error)
        pages[url] = LoadedText(null, "Now it works.")
        model.open(id)
        runCurrent()
        assertEquals(listOf("Now it works."), phone.spoken)
        assertNull(model.now.library[id]?.error)
    }

    @Test
    fun `an item that cannot be opened is skipped, even when it fails while its turn comes`() = runTest {
        val phone = FakePlayer(holds = true)
        val model = model(phone)
        model.addText("One.")
        model.open(model.id(0))
        model.addText("https://example.com/login")
        model.addText("Three.")
        phone.finishSentence()
        runCurrent()
        assertEquals(listOf("One.", "Three."), phone.spoken)
        assertNotNull(model.now.library.items[1].error)
    }

    @Test
    fun `links left over from last time are loaded`() = runTest {
        val url = "https://example.com/story"
        model(FakePlayer()).addText(url)
        testScheduler.runCurrent()
        File(folder.root, "library.json").let { it.writeText(it.readText().replace(Regex(""""error":"[^"]*","""), "").replace(Regex(""","error":"[^"]*""""), "")) }
        pages[url] = LoadedText("Story", "Fetched text.")
        val reopened = model(FakePlayer())
        reopened.loadWaiting()
        runCurrent()
        assertEquals("Fetched text.", reopened.now.library.items[0].text)
    }

    @Test
    fun `a PDF is deleted once its text is saved, or when its item is`() = runTest {
        val model = model(FakePlayer())
        model.pdfFolder.mkdirs()
        val file = File(model.pdfFolder, "a.pdf").apply { writeText("From the PDF.") }
        model.addPdf("a.pdf", "Report")
        runCurrent()
        assertEquals("From the PDF.", model.now.library.items[0].text)
        assertEquals("Report", model.now.library.items[0].title)
        assertFalse(file.exists())

        val locked = model(FakePlayer()) { throw ImportException.lockedPdf() }
        file.writeText("x")
        val id = locked.addPdf("a.pdf", "Locked").id
        runCurrent()
        assertEquals("This PDF is password-protected. Remove the password and try again.", locked.now.library[id]?.error)
        locked.remove(id)
        assertFalse(file.exists())
    }

    @Test
    fun `a scan plays straight away and an empty one is explained`() = runTest {
        val phone = FakePlayer()
        val model = model(phone)
        var opened = false
        model.addScan({ "From the page." }) { opened = true }
        assertTrue(model.now.isScanning)
        runCurrent()
        assertTrue(opened)
        assertEquals(listOf("From the page."), phone.spoken)
        model.addScan({ throw ImportException.noTextInScan() }) {}
        runCurrent()
        assertFalse(model.now.isScanning)
        assertEquals("No text was found. Try again in better light, with the page filling the frame.", model.now.problem)
        assertEquals(1, model.now.library.items.size)
    }

    @Test
    fun `nothing plays during a call`() = runTest {
        val phone = FakePlayer()
        val model = model(phone)
        audio.isBusy = true
        model.addText("One.")
        model.open(model.id(0))
        runCurrent()
        assertEquals(emptyList<String>(), phone.spoken)
        assertNotNull(model.now.problem)
    }

    @Test
    fun `a call that starts while the next item is loading keeps it quiet`() = runTest {
        val url = "https://example.com/story"
        pages[url] = LoadedText("Story", "Fetched text.")
        val phone = FakePlayer()
        val model = model(phone)
        val item = model.addText(url)!!
        model.open(item.id)
        audio.isActive = true
        audio.isBusy = true
        runCurrent()
        assertEquals(emptyList<String>(), phone.spoken)
        assertFalse(audio.isActive)
        audio.isBusy = false
        model.resume()
        runCurrent()
        assertEquals(listOf("Fetched text."), phone.spoken)
    }

    @Test
    fun `deleting the item being read stops it`() = runTest {
        val phone = FakePlayer(holds = true)
        val model = model(phone)
        model.addText("One. Two.")
        model.open(model.id(0))
        model.remove(model.id(0))
        runCurrent()
        assertNull(model.now.currentId)
        assertEquals(Phase.IDLE, model.now.reading.phase)
        assertFalse(audio.isActive)
        assertEquals(listOf("One."), phone.spoken)
        assertTrue(model(phone).now.library.items.isEmpty())
    }
}
