package app.pagevoice

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia.ImageOnly
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.lifecycleScope
import com.google.mlkit.vision.documentscanner.GmsDocumentScannerOptions
import com.google.mlkit.vision.documentscanner.GmsDocumentScanning
import com.google.mlkit.vision.documentscanner.GmsDocumentScanningResult
import kotlinx.coroutines.launch

private enum class Screen { LIST, PLAYER, SETTINGS }

class MainActivity : ComponentActivity() {
    private val app get() = application as PageVoiceApp
    private val model get() = app.model
    private var screen by mutableStateOf(Screen.LIST)

    private val scanner = registerForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { result ->
        read(GmsDocumentScanningResult.fromActivityResultIntent(result.data)?.pages.orEmpty().map { it.imageUri })
    }
    private val photos = registerForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(MOST_PHOTOS)) { read(it) }
    private val files = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri -> if (uri != null) addPdf(uri) }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) follow(intent) else screen = Screen.valueOf(savedInstanceState.getString(SCREEN, Screen.LIST.name))
        setContent {
            PageVoiceTheme {
                val state by model.state.collectAsState()
                BackHandler(enabled = screen != Screen.LIST) { screen = Screen.LIST }
                when {
                    screen == Screen.SETTINGS -> SettingsScreen(state, model, app.phoneVoice::voices) { screen = Screen.LIST }
                    screen == Screen.PLAYER && state.currentId != null -> PlayerScreen(state, model) { screen = Screen.LIST }
                    else -> LibraryScreen(
                        state = state,
                        model = model,
                        onScan = ::scan,
                        onPhotos = { photos.launch(PickVisualMediaRequest(ImageOnly)) },
                        onPdf = { files.launch(arrayOf("application/pdf")) },
                        onSettings = { screen = Screen.SETTINGS },
                        onPlayer = { screen = Screen.PLAYER },
                    )
                }
                state.problem?.let { problem ->
                    AlertDialog(
                        onDismissRequest = { model.report(null) },
                        confirmButton = { TextButton(onClick = { model.report(null) }) { Text(stringResource(R.string.ok)) } },
                        text = { Text(problem) },
                    )
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        model.loadWaiting()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        follow(intent)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(SCREEN, screen.name)
    }

    private fun follow(intent: Intent) {
        intent.getStringExtra(LISTEN_TO)?.let {
            model.open(it)
            screen = Screen.PLAYER
        }
        if (intent.getBooleanExtra(SHOW_PLAYER, false)) screen = Screen.PLAYER
    }

    private fun scan() {
        val options = GmsDocumentScannerOptions.Builder()
            .setGalleryImportAllowed(false)
            .setResultFormats(GmsDocumentScannerOptions.RESULT_FORMAT_JPEG)
            .setScannerMode(GmsDocumentScannerOptions.SCANNER_MODE_BASE)
            .build()
        GmsDocumentScanning.getClient(options).getStartScanIntent(this)
            .addOnSuccessListener { scanner.launch(IntentSenderRequest.Builder(it).build()) }
            .addOnFailureListener { model.report(getString(R.string.no_scanner)) }
    }

    private fun read(pages: List<Uri>) {
        if (pages.isNotEmpty()) model.addScan({ recognizePages(app, pages) }) { screen = Screen.PLAYER }
    }

    private fun addPdf(uri: Uri) {
        lifecycleScope.launch {
            try {
                val pdf = app.pdfs.copy(uri, model.pdfFolder)
                model.addPdf(pdf.fileName, pdf.title)
            } catch (e: ImportException) {
                model.report(e.message)
            }
        }
    }

    companion object {
        const val LISTEN_TO = "app.pagevoice.LISTEN_TO"
        const val SHOW_PLAYER = "app.pagevoice.SHOW_PLAYER"
        private const val SCREEN = "screen"
        private const val MOST_PHOTOS = 20
    }
}
