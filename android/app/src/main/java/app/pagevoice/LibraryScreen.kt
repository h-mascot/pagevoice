package app.pagevoice

import android.text.format.DateFormat
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.pagevoice.core.SavedItem
import app.pagevoice.core.hostOf
import java.util.Date

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LibraryScreen(
    state: AppState,
    model: AppModel,
    onScan: () -> Unit,
    onPhotos: () -> Unit,
    onPdf: () -> Unit,
    onSettings: () -> Unit,
    onPlayer: () -> Unit,
) {
    var isAddingText by rememberSaveable { mutableStateOf(false) }
    var deleting by remember { mutableStateOf<SavedItem?>(null) }
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.app_name), fontWeight = FontWeight.SemiBold) },
                actions = {
                    IconButton(onSettings) { Icon(painterResource(R.drawable.ic_settings), stringResource(R.string.settings)) }
                    AddMenu(onScan, onPhotos, onPdf) { isAddingText = true }
                },
            )
        },
        bottomBar = { if (state.currentId != null) MiniPlayer(state, model, onPlayer) },
    ) { padding ->
        Box(Modifier.padding(padding).fillMaxSize()) {
            if (state.library.items.isEmpty()) {
                Text(
                    stringResource(R.string.empty_list),
                    Modifier.align(Alignment.Center).padding(40.dp),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                )
            }
            LazyColumn(Modifier.fillMaxSize()) {
                items(state.library.items, key = { it.id }) { item ->
                    ItemRow(item, isLoading = item.id in state.loading, isCurrent = item.id == state.currentId, onDelete = { deleting = item }) {
                        model.open(item.id)
                        onPlayer()
                    }
                    HorizontalDivider()
                }
            }
            if (state.isScanning) {
                Surface(Modifier.align(Alignment.Center), shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.surfaceContainerHigh) {
                    Column(Modifier.padding(24.dp), Arrangement.spacedBy(16.dp), Alignment.CenterHorizontally) {
                        CircularProgressIndicator()
                        Text(stringResource(R.string.reading_page))
                    }
                }
            }
        }
    }
    if (isAddingText) {
        AddTextDialog(onDismiss = { isAddingText = false }) {
            model.addText(it)
            isAddingText = false
        }
    }
    deleting?.let { item ->
        AlertDialog(
            onDismissRequest = { deleting = null },
            title = { Text(stringResource(R.string.delete_question)) },
            text = { Text(item.title) },
            confirmButton = {
                TextButton({
                    model.remove(item.id)
                    deleting = null
                }) { Text(stringResource(R.string.delete)) }
            },
            dismissButton = { TextButton({ deleting = null }) { Text(stringResource(R.string.cancel)) } },
        )
    }
}

@Composable
private fun AddMenu(onScan: () -> Unit, onPhotos: () -> Unit, onPdf: () -> Unit, onText: () -> Unit) {
    var isOpen by remember { mutableStateOf(false) }
    Box {
        IconButton({ isOpen = true }) { Icon(painterResource(R.drawable.ic_add), stringResource(R.string.add)) }
        DropdownMenu(isOpen, { isOpen = false }) {
            listOf(R.string.scan_pages to onScan, R.string.choose_photos to onPhotos, R.string.choose_pdf to onPdf, R.string.paste_text to onText).forEach { (label, action) ->
                DropdownMenuItem(text = { Text(stringResource(label)) }, onClick = {
                    isOpen = false
                    action()
                })
            }
        }
    }
}

@Composable
private fun ItemRow(item: SavedItem, isLoading: Boolean, isCurrent: Boolean, onDelete: () -> Unit, onOpen: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick = onOpen).padding(start = 16.dp, top = 8.dp, bottom = 8.dp, end = 4.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
            Text(
                item.title,
                color = if (item.finished) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
                fontWeight = FontWeight.Medium,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                detail(item, isLoading),
                color = if (item.error == null) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.error,
                style = MaterialTheme.typography.bodySmall,
            )
        }
        when {
            isLoading -> CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
            isCurrent -> Icon(painterResource(R.drawable.ic_speaker), stringResource(R.string.now_playing), tint = MaterialTheme.colorScheme.primary)
            item.finished -> Icon(painterResource(R.drawable.ic_check), null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        IconButton(onDelete) { Icon(painterResource(R.drawable.ic_delete), stringResource(R.string.delete_item, item.title), tint = MaterialTheme.colorScheme.onSurfaceVariant) }
    }
}

@Composable
private fun detail(item: SavedItem, isLoading: Boolean): String {
    if (isLoading) return stringResource(R.string.getting_text)
    item.error?.let { return it }
    val parts = listOfNotNull(
        item.url?.let(::hostOf),
        if (item.finished) stringResource(R.string.finished) else null,
        if (item.position > 0) stringResource(R.string.stopped_at, item.position + 1) else null,
    )
    return parts.joinToString(" · ").ifEmpty { DateFormat.getMediumDateFormat(LocalContext.current).format(Date(item.addedAt)) }
}

@Composable
private fun AddTextDialog(onDismiss: () -> Unit, onSave: (String) -> Unit) {
    var text by rememberSaveable { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.paste_text)) },
        text = {
            OutlinedTextField(text, { text = it }, Modifier.fillMaxWidth().heightIn(min = 160.dp, max = 320.dp), placeholder = { Text(stringResource(R.string.paste_hint)) })
        },
        confirmButton = { TextButton({ onSave(text) }, enabled = text.isNotBlank()) { Text(stringResource(R.string.save)) } },
        dismissButton = { TextButton(onDismiss) { Text(stringResource(R.string.cancel)) } },
    )
}

@Composable
private fun MiniPlayer(state: AppState, model: AppModel, onOpen: () -> Unit) {
    Surface(color = MaterialTheme.colorScheme.surfaceContainer) {
        Row(Modifier.navigationBarsPadding().clickable(onClickLabel = stringResource(R.string.open_player), onClick = onOpen).padding(start = 16.dp, end = 4.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(state.current?.title.orEmpty(), fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(
                    state.current?.error ?: state.reading.sentence ?: stringResource(R.string.getting_text),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodySmall,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            IconButton(model::togglePause) {
                Icon(painterResource(if (state.isPlaying) R.drawable.ic_pause else R.drawable.ic_play), stringResource(if (state.isPlaying) R.string.pause else R.string.play))
            }
            IconButton(model::stop) { Icon(painterResource(R.drawable.ic_close), stringResource(R.string.stop)) }
        }
    }
}
