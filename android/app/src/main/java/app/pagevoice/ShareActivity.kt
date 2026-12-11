package app.pagevoice

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.accessibility.AccessibilityManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.IntentCompat
import androidx.lifecycle.lifecycleScope
import app.pagevoice.core.SavedItem
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// What you see after choosing PageVoice in another app's share menu: a card over that app.
class ShareActivity : ComponentActivity() {
    private val app get() = application as PageVoiceApp
    private var saved by mutableStateOf<SavedItem?>(null)
    private var problem by mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        // Turning the phone must not save the item twice.
        if (savedInstanceState != null) return finish()
        setContent {
            PageVoiceTheme {
                Box(Modifier.fillMaxSize().clickable(remember { MutableInteractionSource() }, null, onClick = ::finish).safeDrawingPadding(), Alignment.BottomCenter) {
                    if (saved != null || problem != null) ShareCard(saved, problem, ::listen)
                }
                LaunchedEffect(saved, problem) {
                    if (saved == null && problem == null) return@LaunchedEffect
                    delay(cardTime())
                    finish()
                }
            }
        }
        lifecycleScope.launch {
            try {
                saved = save(intent)
            } catch (e: ImportException) {
                problem = e.message
            }
        }
    }

    private suspend fun save(intent: Intent): SavedItem {
        val file = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
        if (intent.type == "application/pdf" && file != null) {
            val pdf = app.pdfs.copy(file, app.model.pdfFolder)
            return app.model.addPdf(pdf.fileName, pdf.title)
        }
        val selection = intent.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT)?.toString()?.trim()
        val item = if (selection != null) {
            selection.takeIf { it.isNotEmpty() }?.let { app.model.addPassage(it) }
        } else {
            app.model.addText(intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty(), intent.getStringExtra(Intent.EXTRA_SUBJECT)?.trim()?.ifEmpty { null })
        }
        return item ?: throw ImportException(getString(R.string.nothing_to_read))
    }

    private fun listen() {
        startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra(MainActivity.LISTEN_TO, saved?.id))
        finish()
    }

    // People who use a screen reader or a switch can ask Android for more time.
    private fun cardTime() = getSystemService(AccessibilityManager::class.java)
        .getRecommendedTimeoutMillis(CARD_TIME_MS, AccessibilityManager.FLAG_CONTENT_TEXT or AccessibilityManager.FLAG_CONTENT_CONTROLS).toLong()

    private companion object {
        const val CARD_TIME_MS = 5000
    }
}

@Composable
private fun ShareCard(saved: SavedItem?, problem: String?, onListen: () -> Unit) {
    Surface(Modifier.padding(16.dp).fillMaxWidth(), shape = MaterialTheme.shapes.extraLarge, color = MaterialTheme.colorScheme.surfaceContainerHigh, shadowElevation = 8.dp) {
        Row(Modifier.padding(20.dp), Arrangement.spacedBy(16.dp), Alignment.CenterVertically) {
            Column(Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite }) {
                Text(stringResource(if (saved != null) R.string.saved else R.string.not_saved), style = MaterialTheme.typography.titleMedium)
                Text(
                    saved?.title ?: problem.orEmpty(),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                    maxLines = if (saved != null) 1 else 4,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (saved != null) Button(onListen) { Text(stringResource(R.string.listen)) }
        }
    }
}
