package app.pagevoice

import android.annotation.SuppressLint
import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import android.view.View
import android.webkit.CookieManager
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.core.net.toUri
import app.pagevoice.core.OcrLine
import app.pagevoice.core.hostOf
import app.pagevoice.core.joinOcrLines
import app.pagevoice.core.joinPdfPages
import app.pagevoice.core.titleFromFileName
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.io.MemoryUsageSetting
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.pdmodel.encryption.InvalidPasswordException
import com.tom_roush.pdfbox.text.PDFTextStripper
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import org.json.JSONTokener
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.util.UUID
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

class ImportException(message: String) : Exception(message) {
    companion object {
        fun noArticle() = ImportException("There's no article on this page.")
        fun unreachable(reason: String) = ImportException("This page couldn't be opened. $reason")
        fun noTextInScan() = ImportException("No text was found. Try again in better light, with the page filling the frame.")
        fun unreadablePhotos() = ImportException("Those photos couldn't be opened.")
        fun lockedPdf() = ImportException("This PDF is password-protected. Remove the password and try again.")
        fun scannedPdf() = ImportException("This PDF is made of pictures, so it has no text to read. Scan the pages with the camera instead.")
        fun unreadablePdf() = ImportException("This file isn't a PDF PageVoice can open.")
        fun largePdf() = ImportException("This PDF is larger than 50 MB. Use a smaller one.")
    }
}

// Same limits as lib/pv-pdf.js.
private const val LARGEST_PDF = 50L * 1024 * 1024
private const val FEWEST_PDF_CHARACTERS = 24

class PdfImporter(private val context: Context, private val client: OkHttpClient) {
    class Copy(val fileName: String, val title: String)

    // Another app lends the file only briefly, so keep a copy until its text has been read.
    suspend fun copy(uri: Uri, folder: File): Copy = withContext(Dispatchers.IO) {
        // A file path could point at this app's own private files.
        if (uri.scheme != ContentResolver.SCHEME_CONTENT) throw ImportException.unreadablePdf()
        val name = try {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
        } catch (_: RuntimeException) {
            null
        }
        val file = File(folder, "${UUID.randomUUID()}.pdf")
        try {
            (context.contentResolver.openInputStream(uri) ?: throw ImportException.unreadablePdf()).use { save(it, file) }
        } catch (_: SecurityException) {
            throw ImportException.unreadablePdf()
        } catch (_: IOException) {
            throw ImportException.unreadablePdf()
        }
        Copy(file.name, titleFromFileName(name ?: "PDF"))
    }

    suspend fun download(url: String): File = withContext(Dispatchers.IO) {
        val file = File.createTempFile("download", ".pdf", context.cacheDir)
        try {
            client.newCall(Request.Builder().url(url).build()).execute().use { save(it.body.byteStream(), file) }
        } catch (_: IOException) {
            file.delete()
            throw ImportException.unreachable("Check your connection and try again.")
        }
        file
    }

    private fun save(source: InputStream, file: File) {
        file.parentFile?.mkdirs()
        var size = 0L
        val isTooLarge = file.outputStream().use { output ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val count = source.read(buffer)
                if (count < 0) break
                size += count
                if (size > LARGEST_PDF) return@use true
                output.write(buffer, 0, count)
            }
            false
        }
        if (isTooLarge) {
            file.delete()
            throw ImportException.largePdf()
        }
    }

    suspend fun read(file: File): String = withContext(Dispatchers.IO) {
        PDFBoxResourceLoader.init(context)
        val pages = try {
            PDDocument.load(file, MemoryUsageSetting.setupTempFileOnly().setTempDir(context.cacheDir)).use { document ->
                (1..document.numberOfPages).map { page ->
                    PDFTextStripper().apply {
                        startPage = page
                        endPage = page
                        sortByPosition = true
                    }.getText(document)
                }
            }
        } catch (_: InvalidPasswordException) {
            throw ImportException.lockedPdf()
        } catch (_: IOException) {
            throw ImportException.unreadablePdf()
        }
        joinPdfPages(pages).also { text ->
            if (text.count { !it.isWhitespace() } < FEWEST_PDF_CHARACTERS) throw ImportException.scannedPdf()
        }
    }
}

// Recognises the text of photographed pages on the phone.
suspend fun recognizePages(context: Context, pages: List<Uri>): String = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS).use { recognizer ->
    val texts = pages.map { page ->
        val image = withContext(Dispatchers.IO) {
            try {
                InputImage.fromFilePath(context, page)
            } catch (_: IOException) {
                throw ImportException.unreadablePhotos()
            }
        }
        val result = suspendCancellableCoroutine { done ->
            recognizer.process(image).addOnSuccessListener { done.resume(it) }.addOnFailureListener { done.resumeWithException(it) }
        }
        joinOcrLines(result.textBlocks.flatMap { it.lines }.mapNotNull { line ->
            line.boundingBox?.let { OcrLine(line.text, it.left.toDouble(), it.top.toDouble(), it.right.toDouble(), it.bottom.toDouble()) }
        })
    }
    texts.filter { it.isNotEmpty() }.joinToString("\n\n").ifEmpty { throw ImportException.noTextInScan() }
}

// Opens a saved link out of sight and finds its article.
class ArticleLoader(private val context: Context, private val pdfs: PdfImporter) {
    private val oneAtATime = Mutex()
    private val script by lazy { context.assets.open("extract-article.js").bufferedReader().use { it.readText() } }

    suspend fun load(url: String): LoadedText = oneAtATime.withLock {
        val page = Page()
        val web = open(url, page)
        try {
            read(url, web, page)
        } finally {
            web.stopLoading()
            web.destroy()
            // Leave no trace of the sites whose articles were saved.
            CookieManager.getInstance().removeAllCookies(null)
            WebStorage.getInstance().deleteAllData()
        }
    }

    private suspend fun read(url: String, web: WebView, page: Page): LoadedText {
        var steps = 0
        var stepsSinceLoaded = 0
        while (steps < STEPS_WHILE_LOADING && stepsSinceLoaded < STEPS_ONCE_LOADED) {
            delay(STEP_MS)
            page.pdf?.let { return readPdf(it) }
            page.failure?.let { throw it }
            steps += 1
            if (page.isLoaded) stepsSinceLoaded += 1
            // Some pages never finish loading, so start looking half-way through the wait.
            if (!page.isLoaded && steps <= STEPS_WHILE_LOADING / 2) continue
            findArticle(web)?.let { return it }
        }
        throw if (page.isLoaded) ImportException.noArticle() else ImportException.unreachable("It took too long to load.")
    }

    private suspend fun findArticle(web: WebView): LoadedText? {
        val found = suspendCancellableCoroutine { done ->
            web.evaluateJavascript("(function () {\n$script\nreturn JSON.stringify(pageVoiceArticle());\n})()") { done.resume(it) }
        }
        // The script's answer arrives as JSON text inside a JSON string.
        val article = (JSONTokener(found).nextValue() as? String)?.let(::JSONObject) ?: return null
        val text = article.getString("text")
        return if (text.isEmpty()) null else LoadedText(article.optString("title").ifEmpty { null }, text)
    }

    private suspend fun readPdf(address: String): LoadedText {
        val file = pdfs.download(address)
        try {
            return LoadedText(titleFromFileName(address.toUri().lastPathSegment ?: "PDF"), pdfs.read(file))
        } finally {
            file.delete()
        }
    }

    // Finding the article needs the page's own scripts to run.
    @SuppressLint("SetJavaScriptEnabled")
    private fun open(url: String, page: Page) = WebView(context).apply {
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.blockNetworkImage = true
        webViewClient = page
        setDownloadListener { address, _, _, type, _ -> if (type == "application/pdf") page.pdf = address else page.failure = ImportException.noArticle() }
        // Pages lay out their text only when the view has a size.
        measure(View.MeasureSpec.makeMeasureSpec(WIDTH, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(HEIGHT, View.MeasureSpec.EXACTLY))
        layout(0, 0, WIDTH, HEIGHT)
        loadUrl(url)
    }

    private class Page : WebViewClient() {
        var isLoaded = false
        var pdf: String? = null
        var failure: ImportException? = null

        override fun onPageFinished(view: WebView, url: String) { isLoaded = true }

        // Stay on the web: some sites try to open their own app instead.
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = hostOf(request.url.toString()) == null

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame) failure = failure ?: ImportException.unreachable("Check your connection and try again.")
        }

        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
            if (request.isForMainFrame) failure = failure ?: ImportException.unreachable("The site answered with error ${response.statusCode}.")
        }
    }

    private companion object {
        const val STEP_MS = 400L
        const val STEPS_WHILE_LOADING = 50
        const val STEPS_ONCE_LOADED = 10
        const val WIDTH = 1080
        const val HEIGHT = 2340
    }
}
