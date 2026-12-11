package app.pagevoice

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Paint
import android.graphics.pdf.PdfDocument
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.PowerManager
import android.provider.MediaStore
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import androidx.test.uiautomator.Until
import app.pagevoice.core.EngineId
import app.pagevoice.core.Phase
import app.pagevoice.core.WordRange
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

// Uses the real app as a person would, with the phone's real voice.
@RunWith(AndroidJUnit4::class)
class ListeningTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val app = context as PageVoiceApp
    private val device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
    private val screenshots = File(context.getExternalFilesDir(null), "screenshots").apply { mkdirs() }
    private val story = "Reading asks for your eyes. Listening gives them back. You can cook, walk or rest while the words carry on. " +
        "Put the phone in your pocket. The voice keeps going. Nobody needs to look at a screen. This is the last sentence."

    private val now get() = app.model.state.value

    private fun onMain(action: () -> Unit) = InstrumentationRegistry.getInstrumentation().runOnMainSync(action)

    private fun waitFor(what: String, seconds: Int = 30, condition: () -> Boolean) {
        val end = System.currentTimeMillis() + seconds * 1000
        while (!condition()) {
            if (System.currentTimeMillis() > end) {
                screenshot("failed-${what.replace(' ', '-')}")
                throw AssertionError("Timed out waiting for: $what. ${now.reading} ${now.problem.orEmpty()} ${now.library.items.map { it.error }}")
            }
            Thread.sleep(50)
        }
    }

    private fun find(selector: BySelector, seconds: Int = 20): UiObject2 {
        val found = device.wait(Until.findObject(selector), seconds * 1000L)
        if (found == null) screenshot("failed-missing")
        assertNotNull("Missing on screen: $selector", found)
        return found
    }

    private fun screenshot(name: String) = device.takeScreenshot(File(screenshots, "$name.png"))

    private fun pressMediaButton(name: String) {
        val tool = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) "cmd media_session" else "media"
        device.executeShellCommand("$tool dispatch $name")
    }

    private fun launch() {
        context.startActivity(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK))
        find(By.text("PageVoice"))
    }

    private fun play(text: String = story) = onMain { app.model.open(app.model.addPassage(text, "Why we listen").id) }

    @Before
    fun startClean() {
        device.wakeUp()
        device.executeShellCommand("wm dismiss-keyguard")
        onMain {
            app.model.stop()
            app.model.setEngine(EngineId.SYSTEM)
            app.model.setSpeed(1.0)
            app.model.state.value.library.items.forEach { app.model.remove(it.id) }
        }
    }

    @After
    fun stop() {
        onMain { app.model.stop() }
        device.wakeUp()
        device.executeShellCommand("wm dismiss-keyguard")
    }

    @Test
    fun theRealVoiceReportsWordsAndContinuesAfterAPause() = runBlocking {
        val words = mutableListOf<String>()
        val text = "Hello there from PageVoice on this phone."
        withContext(Dispatchers.Main) {
            val reading = async { app.phoneVoice.play(text, null, 1.0) { range: WordRange -> words += text.substring(range.start, range.end) } }
            val end = System.currentTimeMillis() + 60_000
            while (words.size < 2 && System.currentTimeMillis() < end) delay(10)
            app.phoneVoice.pause()
            val heard = words.size
            delay(1500)
            assertEquals("It kept talking after the pause: $words", heard, words.size)
            app.phoneVoice.resume()
            reading.await()
        }
        assertEquals("Hello", words.first())
        assertEquals("phone", words.last().trim('.'))
    }

    @Test
    fun readingContinuesWithTheScreenOffAndAnswersHeadphoneButtons() {
        launch()
        play()
        waitFor("the first words", 60) { now.reading.word != null }
        device.pressHome()
        device.sleep()
        waitFor("the screen to turn off") { !context.getSystemService(PowerManager::class.java).isInteractive }
        val from = now.reading.index
        waitFor("three more sentences with the screen off", 60) { now.reading.index >= from + 3 }

        pressMediaButton("pause")
        waitFor("the pause button") { now.reading.phase == Phase.PAUSED }
        val paused = now.reading.index
        pressMediaButton("next")
        waitFor("the next button") { now.reading.index == paused + 1 }
        pressMediaButton("headsethook")
        waitFor("the headphone button to pause") { now.reading.phase == Phase.PAUSED }

        device.wakeUp()
        device.executeShellCommand("wm dismiss-keyguard")
        device.openNotification()
        find(By.text("Why we listen"))
        Thread.sleep(1000)
        screenshot("5-notification")
        device.pressBack()
        val shown = device.executeShellCommand("dumpsys activity services app.pagevoice")
        assertTrue(shown, "isForeground=true" in shown)
    }

    @Test
    fun aCallPausesAndReadingContinuesAfterwards() {
        launch()
        play()
        waitFor("the first words", 60) { now.reading.word != null }
        val audio = context.getSystemService(AudioManager::class.java)
        val call = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT).setOnAudioFocusChangeListener {}.build()
        assertEquals(AudioManager.AUDIOFOCUS_REQUEST_GRANTED, audio.requestAudioFocus(call))
        waitFor("the call to pause it") { now.reading.phase == Phase.PAUSED }
        val paused = now.reading
        Thread.sleep(1000)
        assertEquals(paused, now.reading)
        audio.abandonAudioFocusRequest(call)
        waitFor("reading to continue") { now.isPlaying }
        waitFor("the next sentence") { now.reading.index >= 1 }
    }

    @Test
    fun thePlayerPausesSkipsAndChangesSpeed() {
        launch()
        play()
        find(By.text("Why we listen")).click()
        find(By.desc("Close"))
        waitFor("a highlighted word", 60) { now.reading.word != null }
        screenshot("2-player")
        find(By.desc("Pause")).click()
        waitFor("the pause") { now.reading.phase == Phase.PAUSED }
        find(By.desc("Speed, 1×")).click()
        find(By.text("2×")).click()
        waitFor("the speed") { now.speed == 2.0 }
        val index = now.reading.index
        find(By.desc("Next sentence")).click()
        waitFor("the next sentence") { now.reading.index > index }
        find(By.text("Reading asks for your eyes.")).click()
        waitFor("the first sentence again") { now.reading.index == 0 }
        find(By.desc("Close")).click()
        find(By.desc("Stop"))
        screenshot("3-list-and-mini-player")
    }

    @Test
    fun textCanBeAddedDeletedAndVoicesChosen() {
        launch()
        screenshot("1-empty-list")
        find(By.desc("Add")).click()
        find(By.text("Paste text or a link")).click()
        find(By.clazz("android.widget.EditText")).text = "Typed by hand. Read aloud."
        find(By.text("Save")).click()
        find(By.text("Typed by hand. Read aloud."))
        find(By.desc("Settings")).click()
        find(By.text("Phone voice"))
        find(By.textContains("1")).let { screenshot("4-settings") }
        find(By.text("Edge TTS")).click()
        find(By.text("Ryan — British male")).click()
        waitFor("the choice") { now.engine == EngineId.EDGE && now.voice == "en-GB-RyanNeural" }
        device.pressBack()
        find(By.desc("Delete Typed by hand. Read aloud.")).click()
        find(By.text("Delete")).click()
        waitFor("the item to go") { now.library.items.isEmpty() }
    }

    @Test
    fun sharingAPageFromChromeSavesItAndListenPlaysIt() {
        context.startActivity(
            Intent(Intent.ACTION_VIEW, android.net.Uri.parse("$SITE/article.html")).setPackage("com.android.chrome").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK),
        )
        // Chrome may ask about its own notifications first.
        device.wait(Until.findObject(By.text("No thanks")), 10_000)?.click()
        find(By.textContains("A quiet harbour"), 60)
        val share = By.desc(java.util.regex.Pattern.compile("Share.*"))
        if (!device.hasObject(share)) find(By.desc(java.util.regex.Pattern.compile("(More options|Customize and control Google Chrome).*"))).click()
        (device.wait(Until.findObject(share), 5000) ?: find(By.textStartsWith("Share"))).click()
        // The menu suggests a few apps first and lists the rest below.
        var scrolls = 0
        while (!device.wait(Until.hasObject(By.text("PageVoice")), 3000) && scrolls++ < 6) {
            device.swipe(device.displayWidth / 2, device.displayHeight * 4 / 5, device.displayWidth / 2, device.displayHeight / 5, 30)
        }
        screenshot("6-share-menu")
        find(By.text("PageVoice")).click()
        find(By.text("Saved to PageVoice"))
        screenshot("7-saved")
        find(By.text("Listen")).click()
        waitFor("the article to be read aloud", 60) { now.reading.word != null }
        assertTrue(now.sentences.first(), now.sentences.first().startsWith("The harbour wakes slowly"))
        screenshot("8-shared-article-playing")
    }

    @Test
    fun aSharedPdfIsCopiedReadAndCleanedUp() {
        val downloads = context.contentResolver
        val file = downloads.insert(
            MediaStore.Downloads.EXTERNAL_CONTENT_URI,
            ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, "harbour_report.pdf")
                put(MediaStore.MediaColumns.MIME_TYPE, "application/pdf")
            },
        )!!
        try {
            val document = PdfDocument()
            val page = document.startPage(PdfDocument.PageInfo.Builder(595, 842, 1).create())
            page.canvas.drawText("The harbour report is short and clear.", 60f, 100f, Paint().apply { textSize = 14f })
            document.finishPage(page)
            downloads.openOutputStream(file)!!.use(document::writeTo)
            document.close()
            share("application/pdf") { putExtra(Intent.EXTRA_STREAM, file) }
            find(By.text("Saved to PageVoice"))
            waitFor("the PDF's text") { now.library.items.singleOrNull()?.text == "The harbour report is short and clear." }
            assertTrue(now.library.items[0].title, now.library.items[0].title.startsWith("harbour report"))
            waitFor("the copy to be deleted") { app.model.pdfFolder.list().orEmpty().isEmpty() }
        } finally {
            downloads.delete(file, null, null)
        }
    }

    // Skipped, not failed, when Microsoft can't be reached: that says nothing about a change to the app.
    @Test
    fun edgeReadsAndReportsWords() {
        launch()
        onMain { app.model.setEngine(EngineId.EDGE) }
        play()
        waitFor("the first words", 60) { now.reading.word != null }
        waitFor("the third sentence", 60) { now.reading.index >= 2 || now.reading.notice != null }
        assumeTrue("Edge TTS couldn't be reached", now.reading.notice == null)
        onMain { app.model.pause() }
        val paused = now.reading
        Thread.sleep(1500)
        assertEquals(paused, now.reading)
        onMain { app.model.resume() }
        waitFor("the fifth sentence", 60) { now.reading.index >= 4 }
        assertEquals(null, now.reading.notice)
    }

    private fun share(type: String, change: Intent.() -> Unit) {
        context.startActivity(Intent(Intent.ACTION_SEND).setType(type).setClass(context, ShareActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).apply(change))
    }

    @Test
    fun selectedTextAndEmptySharesAreHandled() {
        share("text/plain") { putExtra(Intent.EXTRA_TEXT, "A passage someone selected.") }
        find(By.text("Saved to PageVoice"))
        waitFor("the passage") { now.library.items.singleOrNull()?.text == "A passage someone selected." }
        assertFalse(now.isPlaying)
        assertTrue("The card should go away by itself", device.wait(Until.gone(By.text("Saved to PageVoice")), 15_000))
        share("text/plain") { putExtra(Intent.EXTRA_TEXT, " ") }
        find(By.text("There's no text here to read."))
        assertEquals(1, now.library.items.size)
    }
}
