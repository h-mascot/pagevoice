package app.pagevoice

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.pdf.PdfDocument
import android.net.Uri
import android.text.StaticLayout
import android.text.TextPaint
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.pagevoice.core.splitIntoSentences
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.pdmodel.encryption.AccessPermission
import com.tom_roush.pdfbox.pdmodel.encryption.StandardProtectionPolicy
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

// The computer running the emulator. android/scripts/test-on-emulator.sh serves ios/Tests/Site there.
const val SITE = "http://10.0.2.2:8123"

@RunWith(AndroidJUnit4::class)
class ImportingTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val app = context as PageVoiceApp
    private val folder = File(context.cacheDir, "tests").apply { mkdirs() }

    private fun assertFails(message: String, work: suspend () -> Unit) = runBlocking {
        try {
            work()
            fail("Expected: $message")
        } catch (e: ImportException) {
            assertEquals(message, e.message)
        }
    }

    private suspend fun load(url: String) = withContext(Dispatchers.Main) { app.articles.load(url) }

    @Test
    fun aLinkBecomesItsArticleWithoutTheMenus() = runBlocking {
        val article = load("$SITE/article.html")
        assertEquals("A quiet harbour", article.title)
        assertTrue(article.text, article.text.startsWith("The harbour wakes slowly") && article.text.endsWith("the old sea wall."))
        assertFalse("Log in" in article.text)
    }

    @Test
    fun pagesThatCannotBeReadAreExplained() {
        assertFails("There's no article on this page.") { load("$SITE/empty.html") }
        assertFails("This page couldn't be opened. The site answered with error 404.") { load("$SITE/missing.html") }
        assertFails("This page couldn't be opened. Check your connection and try again.") { load("http://127.0.0.1:8199/") }
    }

    private fun makePdf(name: String, vararg pages: String): File {
        val document = PdfDocument()
        pages.forEachIndexed { index, text ->
            val page = document.startPage(PdfDocument.PageInfo.Builder(595, 842, index + 1).create())
            page.canvas.translate(60f, 60f)
            StaticLayout.Builder.obtain(text, 0, text.length, TextPaint().apply { textSize = 14f }, 470).build().draw(page.canvas)
            document.finishPage(page)
        }
        return File(folder, name).also { file ->
            file.outputStream().use(document::writeTo)
            document.close()
        }
    }

    @Test
    fun pdfLinesAreRejoinedIntoSentences() = runBlocking {
        val first = "People listen to long articles while they travel, cook and walk, and most of them stop before the end of the piece."
        val text = app.pdfs.read(makePdf("text.pdf", first, "The second page starts here."))
        assertEquals(listOf(first, "The second page starts here."), splitIntoSentences(text))
    }

    @Test
    fun pdfProblemsAreExplained() {
        PDFBoxResourceLoader.init(context)
        val locked = File(folder, "locked.pdf")
        PDDocument.load(makePdf("open.pdf", "Secret text that is long enough to read.")).use {
            it.protect(StandardProtectionPolicy("owner", "pw", AccessPermission()).apply { encryptionKeyLength = 128 })
            it.save(locked)
        }
        val fake = File(folder, "fake.pdf").apply { writeText("hello") }
        assertFails("This PDF is password-protected. Remove the password and try again.") { app.pdfs.read(locked) }
        assertFails("This PDF is made of pictures, so it has no text to read. Scan the pages with the camera instead.") { app.pdfs.read(makePdf("blank.pdf", "")) }
        assertFails("This file isn't a PDF PageVoice can open.") { app.pdfs.read(fake) }
    }

    @Test
    fun otherAppsCannotPointTheAppAtItsOwnFiles() =
        assertFails("This file isn't a PDF PageVoice can open.") { app.pdfs.copy(Uri.fromFile(File(context.filesDir, "library.json")), folder) }

    private fun picture(name: String, text: String): Uri {
        val bitmap = Bitmap.createBitmap(1200, 400, Bitmap.Config.ARGB_8888)
        Canvas(bitmap).apply {
            drawColor(Color.WHITE)
            drawText(text, 60f, 200f, Paint(Paint.ANTI_ALIAS_FLAG).apply { textSize = 64f })
        }
        val file = File(folder, name)
        file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        return Uri.fromFile(file)
    }

    @Test
    fun scannedPagesAreReadInOrder() = runBlocking {
        assertEquals("The first page.\n\nThe second page.", recognizePages(context, listOf(picture("1.png", "The first page."), picture("2.png", "The second page."))))
        assertFails("No text was found. Try again in better light, with the page filling the frame.") { recognizePages(context, listOf(picture("3.png", ""))) }
    }

    @Test
    fun scanningSendsGoogleNoUsageReports() {
        val info = context.packageManager.getPackageInfo(context.packageName, android.content.pm.PackageManager.GET_SERVICES or android.content.pm.PackageManager.GET_RECEIVERS)
        val parts = info.services.orEmpty().map { it.name } + info.receivers.orEmpty().map { it.name }
        assertEquals(emptyList<String>(), parts.filter { "datatransport" in it })
    }
}
