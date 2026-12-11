package app.pagevoice

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.pagevoice.core.AppSettings
import app.pagevoice.core.EdgeTts
import app.pagevoice.core.EngineId
import app.pagevoice.core.WordRange

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PlayerScreen(state: AppState, model: AppModel, onClose: () -> Unit) {
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(state.current?.title.orEmpty(), maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleMedium) },
                navigationIcon = { IconButton(onClose) { Icon(painterResource(R.drawable.ic_down), stringResource(R.string.close)) } },
            )
        },
        bottomBar = { PlayerControls(state, model) },
    ) { padding ->
        Box(Modifier.padding(padding).fillMaxSize()) {
            val error = state.current?.error ?: state.reading.error
            when {
                error != null -> Column(Modifier.align(Alignment.Center).padding(32.dp), Arrangement.spacedBy(16.dp), Alignment.CenterHorizontally) {
                    Text(error, textAlign = TextAlign.Center)
                    Button({ state.currentId?.let(model::open) }) { Text(stringResource(R.string.try_again)) }
                }
                state.sentences.isEmpty() -> Column(Modifier.align(Alignment.Center), Arrangement.spacedBy(16.dp), Alignment.CenterHorizontally) {
                    CircularProgressIndicator()
                    Text(stringResource(R.string.getting_text))
                }
                else -> Sentences(state, model)
            }
        }
    }
}

@Composable
private fun Sentences(state: AppState, model: AppModel) {
    val list = rememberLazyListState(initialFirstVisibleItemIndex = maxOf(0, state.reading.index - SENTENCES_ABOVE))
    LaunchedEffect(state.currentId, state.reading.index) { list.animateScrollToItem(maxOf(0, state.reading.index - SENTENCES_ABOVE)) }
    LazyColumn(Modifier.fillMaxSize(), list, PaddingValues(horizontal = 12.dp, vertical = 8.dp)) {
        itemsIndexed(state.sentences) { index, sentence ->
            val isCurrent = index == state.reading.index
            Text(
                if (isCurrent && state.reading.sentence == sentence) highlighted(sentence, state.reading.word, MaterialTheme.colorScheme.primaryContainer) else AnnotatedString(sentence),
                Modifier.fillMaxWidth().selectable(isCurrent) { model.jump(index) }.padding(8.dp),
                color = if (isCurrent) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.75f),
                style = MaterialTheme.typography.titleLarge,
            )
        }
    }
}

private fun highlighted(sentence: String, word: WordRange?, color: Color) = buildAnnotatedString {
    append(sentence)
    if (word != null && word.start < word.end && word.end <= sentence.length) addStyle(SpanStyle(background = color), word.start, word.end)
}

@Composable
private fun PlayerControls(state: AppState, model: AppModel) {
    val isReady = state.sentences.isNotEmpty()
    Surface(color = MaterialTheme.colorScheme.surfaceContainer) {
        Column(Modifier.navigationBarsPadding().padding(horizontal = 20.dp, vertical = 16.dp), Arrangement.spacedBy(12.dp)) {
            state.reading.notice?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
            if (state.sentences.size > 1) {
                val position = stringResource(R.string.sentence_of, state.reading.index + 1, state.sentences.size)
                LinearProgressIndicator({ (state.reading.index + 1f) / state.sentences.size }, Modifier.fillMaxWidth().semantics { contentDescription = position })
            }
            Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween, Alignment.CenterVertically) {
                SpeedMenu(state.speed, model::setSpeed)
                IconButton({ model.skip(-1) }, enabled = isReady && state.reading.index > 0) { Icon(painterResource(R.drawable.ic_previous), stringResource(R.string.previous_sentence)) }
                FilledIconButton(model::togglePause, Modifier.size(68.dp), enabled = isReady) {
                    Icon(painterResource(if (state.isPlaying) R.drawable.ic_pause else R.drawable.ic_play), stringResource(if (state.isPlaying) R.string.pause else R.string.play), Modifier.size(36.dp))
                }
                IconButton({ model.skip(1) }, enabled = isReady && state.reading.index < state.sentences.lastIndex) { Icon(painterResource(R.drawable.ic_next), stringResource(R.string.next_sentence)) }
                Spacer(Modifier.width(SPEED_WIDTH))
            }
        }
    }
}

@Composable
private fun SpeedMenu(speed: Double, onChoose: (Double) -> Unit) {
    var isOpen by remember { mutableStateOf(false) }
    val description = stringResource(R.string.speed_is, AppSettings.speedLabel(speed))
    Box(Modifier.width(SPEED_WIDTH)) {
        TextButton({ isOpen = true }, Modifier.semantics { contentDescription = description }) { Text(AppSettings.speedLabel(speed)) }
        DropdownMenu(isOpen, { isOpen = false }) {
            AppSettings.speeds.forEach {
                DropdownMenuItem(text = { Text(AppSettings.speedLabel(it)) }, onClick = {
                    isOpen = false
                    onChoose(it)
                })
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(state: AppState, model: AppModel, phoneVoices: suspend () -> List<VoiceChoice>, onClose: () -> Unit) {
    val installed by produceState(listOf(VoiceChoice(null, stringResource(R.string.default_voice)))) {
        try {
            value = phoneVoices()
        } catch (e: SpeechException) {
            model.report(e.message)
        }
    }
    val voices = if (state.engine == EngineId.EDGE) EdgeTts.voices.map { VoiceChoice(it.first, it.second) } else installed
    Scaffold(topBar = {
        TopAppBar(
            title = { Text(stringResource(R.string.settings)) },
            navigationIcon = { IconButton(onClose) { Icon(painterResource(R.drawable.ic_back), stringResource(R.string.close)) } },
        )
    }) { padding ->
        LazyColumn(Modifier.padding(padding).fillMaxSize()) {
            item { Heading(stringResource(R.string.engine)) }
            items(EngineId.entries.size) { index ->
                val engine = EngineId.entries[index]
                Choice(engine.displayName, engine == state.engine) { model.setEngine(engine) }
            }
            item {
                Text(
                    stringResource(if (state.engine == EngineId.EDGE) R.string.edge_privacy else R.string.phone_privacy),
                    Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodySmall,
                )
                Heading(stringResource(R.string.voice))
            }
            itemsIndexed(voices) { _, voice -> Choice(voice.label, voice.id == state.voice) { model.setVoice(voice.id) } }
        }
    }
}

@Composable
private fun Heading(text: String) = Text(text, Modifier.padding(start = 20.dp, top = 16.dp, bottom = 4.dp), color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.titleSmall)

@Composable
private fun Choice(label: String, isChosen: Boolean, onChoose: () -> Unit) {
    Row(Modifier.fillMaxWidth().selectable(isChosen, role = Role.RadioButton, onClick = onChoose).padding(horizontal = 20.dp, vertical = 12.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        RadioButton(isChosen, null)
        Text(label)
    }
}

private const val SENTENCES_ABOVE = 2
private val SPEED_WIDTH = 72.dp
