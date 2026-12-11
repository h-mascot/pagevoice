package app.pagevoice

import app.pagevoice.core.AppSettings
import app.pagevoice.core.EngineId
import app.pagevoice.core.Library
import app.pagevoice.core.LibraryFile
import app.pagevoice.core.Phase
import app.pagevoice.core.Reader
import app.pagevoice.core.ReaderUpdate
import app.pagevoice.core.SavedItem
import app.pagevoice.core.SentencePlayer
import app.pagevoice.core.SharedText
import app.pagevoice.core.buildSentenceChunks
import app.pagevoice.core.hostOf
import app.pagevoice.core.titleFromText
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.io.File
import java.io.IOException

data class LoadedText(val title: String?, val text: String)

// Asks Android for the right to play, and gives it back.
interface AudioHost {
    fun activate(): Boolean
    fun deactivate()
}

data class AppState(
    val library: Library = Library(),
    val currentId: String? = null,
    val sentences: List<String> = emptyList(),
    val reading: ReaderUpdate = ReaderUpdate(),
    val loading: Set<String> = emptySet(),
    val isScanning: Boolean = false,
    val problem: String? = null,
    val engine: EngineId = EngineId.SYSTEM,
    val voice: String? = null,
    val speed: Double = 1.0,
) {
    val current get() = library[currentId]
    val isPlaying get() = reading.phase == Phase.PLAYING || reading.phase == Phase.LOADING
}

// Everything the screens, the share card and the lock screen act on. Use it from the main thread only.
class AppModel(
    private val scope: CoroutineScope,
    private val disk: CoroutineDispatcher,
    private val folder: File,
    private val settings: AppSettings,
    players: Map<EngineId, SentencePlayer>,
    private val loadArticle: suspend (String) -> LoadedText,
    private val readPdf: suspend (File) -> String,
) {
    private val file = LibraryFile(folder)
    private val mutableState = MutableStateFlow(
        AppState(library = file.load(), engine = settings.engine, voice = settings.voice(settings.engine), speed = settings.speed),
    )
    val state: StateFlow<AppState> = mutableState.asStateFlow()
    var audio: AudioHost? = null

    private val reader = Reader(players, ::readerChanged)
    private var waitingToPlay: String? = null
    private var isAdvancing = false
    private var voiceChangedWhilePaused = false

    private val now get() = mutableState.value

    // Adding

    fun addText(raw: String, title: String? = null): SavedItem? = when (val shared = SharedText.parse(raw)) {
        is SharedText.Link -> add(SavedItem(title = shared.title ?: title ?: hostOf(shared.url) ?: "Link", url = shared.url))
        is SharedText.Passage -> addPassage(shared.text, title)
        null -> null
    }

    fun addPassage(text: String, title: String? = null): SavedItem = add(SavedItem(title = title ?: titleFromText(text), text = text))

    // The PDF must already be in pdfFolder; it is deleted once its text has been read.
    fun addPdf(fileName: String, title: String): SavedItem = add(SavedItem(title = title, pdfFile = fileName))

    val pdfFolder get() = File(folder, "pdfs")

    // Scans are read out straight away: the page is in front of you.
    fun addScan(recognize: suspend () -> String, onReady: () -> Unit) {
        mutableState.update { it.copy(isScanning = true) }
        scope.launch {
            try {
                open(addPassage(recognize()).id)
                onReady()
            } catch (e: Exception) {
                report(messageOf(e))
            } finally {
                mutableState.update { it.copy(isScanning = false) }
            }
        }
    }

    fun remove(id: String) {
        if (id == now.currentId) stop()
        now.library[id]?.pdfFile?.let { File(pdfFolder, it).delete() }
        change { it.remove(id) }
    }

    fun report(problem: String?) = mutableState.update { it.copy(problem = problem) }

    // Android may have closed the app before a shared link finished loading.
    fun loadWaiting() = now.library.items.filter { it.needsLoading && it.error == null }.forEach { load(it.id) }

    private fun add(item: SavedItem): SavedItem {
        change { it.add(item) }
        load(item.id)
        return item
    }

    private fun change(edit: (Library) -> Library) {
        mutableState.update { it.copy(library = edit(it.library)) }
        val library = now.library
        scope.launch(disk) {
            try {
                file.save(library)
            } catch (_: IOException) {
                report("Your list couldn't be saved. Check that your phone has free space.")
            }
        }
    }

    private fun load(id: String) {
        val item = now.library[id] ?: return
        if (!item.needsLoading || id in now.loading) return
        mutableState.update { it.copy(loading = it.loading + id) }
        if (item.error != null) change { library -> library.update(id) { it.copy(error = null) } }
        scope.launch {
            try {
                val pdf = item.pdfFile?.let { File(pdfFolder, it) }
                val loaded = if (pdf != null) LoadedText(null, readPdf(pdf)) else loadArticle(item.url!!)
                change { library -> library.update(id) { it.copy(text = loaded.text, title = loaded.title ?: it.title, pdfFile = null) } }
                pdf?.delete()
                mutableState.update { it.copy(loading = it.loading - id) }
                if (waitingToPlay == id) play(id)
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                mutableState.update { it.copy(loading = it.loading - id) }
                change { library -> library.update(id) { it.copy(error = messageOf(e)) } }
                if (waitingToPlay == id) loadFailed(id)
            }
        }
    }

    private fun loadFailed(id: String) {
        waitingToPlay = null
        if (isAdvancing) advance(id) else audio?.deactivate()
    }

    // Playing

    // Plays an item, loading it first if it is still only a link or a PDF.
    fun open(id: String) {
        val item = now.library[id] ?: return
        if (id == now.currentId) {
            if (now.reading.phase == Phase.PAUSED) return resume()
            if (now.isPlaying) return
        }
        isAdvancing = false
        start(item)
    }

    private fun start(item: SavedItem) {
        if (!item.needsLoading) return play(item.id)
        reader.stop()
        mutableState.update { it.copy(currentId = item.id, sentences = emptyList()) }
        waitingToPlay = item.id
        load(item.id)
    }

    fun play(id: String, from: Int? = null) {
        val item = now.library[id] ?: return
        waitingToPlay = null
        voiceChangedWhilePaused = false
        val sentences = if (now.currentId == id && now.sentences.isNotEmpty()) now.sentences else buildSentenceChunks(item.text).map { it.text }
        if (sentences.isEmpty()) return change { library -> library.update(id) { it.copy(error = "There's no text here to read.") } }
        if (now.currentId != id) reader.stop()
        mutableState.update { it.copy(currentId = id, sentences = sentences) }
        if (!canPlay()) {
            reader.stop()
            audio?.deactivate()
            return
        }
        // Undispatched, so a stop straight afterwards can't be overtaken by the reading it should end.
        scope.launch(start = CoroutineStart.UNDISPATCHED) { reader.read(item.text, now.engine, now.voice, now.speed, from ?: item.position) }
    }

    fun togglePause() = if (now.isPlaying) pause() else resume()

    fun pause() = reader.pause()

    fun resume() {
        val id = now.currentId ?: return
        if (now.isPlaying || id in now.loading) return
        if (now.reading.phase != Phase.PAUSED) return open(id)
        if (voiceChangedWhilePaused) return play(id, now.reading.index)
        if (canPlay()) reader.resume()
    }

    private fun canPlay(): Boolean {
        if (audio?.activate() != false) return true
        report("Your phone is using its sound for something else, such as a call. Try again afterwards.")
        return false
    }

    fun skip(step: Int) = jump(now.reading.index + step)

    fun jump(sentence: Int) {
        val id = now.currentId ?: return
        if (now.sentences.isNotEmpty()) play(id, sentence.coerceIn(now.sentences.indices))
    }

    fun stop() {
        waitingToPlay = null
        reader.stop()
        mutableState.update { it.copy(currentId = null, sentences = emptyList()) }
        audio?.deactivate()
    }

    private fun advance(finished: String) {
        val next = now.library.nextAfter(finished)
        if (next == null) {
            audio?.deactivate()
        } else {
            isAdvancing = true
            start(next)
        }
    }

    private fun readerChanged(update: ReaderUpdate) {
        mutableState.update { it.copy(reading = update) }
        val item = now.current ?: return
        when (update.phase) {
            Phase.LOADING, Phase.PLAYING ->
                if (item.position != update.index || item.finished) change { it.setPosition(update.index, item.id) }
            Phase.FINISHED -> {
                change { it.finish(item.id) }
                advance(item.id)
            }
            Phase.FAILED -> audio?.deactivate()
            Phase.IDLE, Phase.PAUSED -> Unit
        }
    }

    // Settings

    fun setEngine(engine: EngineId) {
        settings.engine = engine
        voiceChanged()
    }

    fun setVoice(voice: String?) {
        settings.setVoice(voice, now.engine)
        voiceChanged()
    }

    fun setSpeed(speed: Double) {
        settings.speed = speed
        reader.speed = settings.speed
        mutableState.update { it.copy(speed = settings.speed) }
    }

    private fun voiceChanged() {
        mutableState.update { it.copy(engine = settings.engine, voice = settings.voice(settings.engine)) }
        val id = now.currentId ?: return
        if (now.isPlaying) play(id, now.reading.index) else voiceChangedWhilePaused = true
    }

    private fun messageOf(error: Exception) = error.message ?: "Something went wrong. Try again."
}
