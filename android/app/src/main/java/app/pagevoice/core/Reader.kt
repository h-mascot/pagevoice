package app.pagevoice.core

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

enum class Phase { IDLE, LOADING, PLAYING, PAUSED, FINISHED, FAILED }

data class WordRange(val start: Int, val end: Int)

data class ReaderUpdate(
    val phase: Phase = Phase.IDLE,
    val sentence: String? = null,
    val index: Int = 0,
    val total: Int = 0,
    val word: WordRange? = null,
    val notice: String? = null,
    val error: String? = null,
)

// Plays one sentence at a time. stop() makes a play() in progress throw.
interface SentencePlayer {
    suspend fun play(text: String, voice: String?, speed: Double, onWord: (WordRange) -> Unit)
    fun prefetch(text: String, voice: String?, speed: Double) {}
    fun pause()
    fun resume()
    fun stop()
}

// Reads a text sentence by sentence. Use it from one thread only.
class Reader(private val players: Map<EngineId, SentencePlayer>, private val onUpdate: (ReaderUpdate) -> Unit) {
    var state = ReaderUpdate()
        private set
    var speed = 1.0

    private var generation = 0
    private var currentPlayer: SentencePlayer? = null
    private var held: CompletableDeferred<Unit>? = null

    suspend fun read(text: String, engine: EngineId, voice: String?, speed: Double, from: Int = 0): Boolean {
        val chunks = buildSentenceChunks(text)
        if (chunks.isEmpty()) return false
        halt()
        val token = generation
        this.speed = speed
        var currentEngine = if (engine in players) engine else FALLBACK
        var currentVoice = voice
        var notice: String? = null
        val first = if (from in chunks.indices) from else 0
        var index = first

        while (index < chunks.size) {
            held?.await()
            if (token != generation) return true
            val player = players.getValue(currentEngine)
            currentPlayer = player
            val sentence = chunks[index].text
            publish(ReaderUpdate(if (index == first) Phase.LOADING else Phase.PLAYING, sentence, index, chunks.size, notice = notice))
            chunks.getOrNull(index + 1)?.let { player.prefetch(it.text, currentVoice, this.speed) }
            try {
                player.play(sentence, currentVoice, this.speed) { word ->
                    if (token == generation) publish(state.copy(phase = if (state.phase == Phase.LOADING) Phase.PLAYING else state.phase, word = word))
                }
                index += 1
            } catch (e: Exception) {
                currentCoroutineContext().ensureActive()
                if (token != generation) return true
                if (currentEngine == FALLBACK || FALLBACK !in players) {
                    currentPlayer = null
                    publish(state.copy(phase = Phase.FAILED, error = e.message ?: "The voice stopped working."))
                    return true
                }
                notice = "${currentEngine.displayName} unavailable — continuing with the phone voice"
                currentEngine = FALLBACK
                currentVoice = null
            }
        }
        // A pause can land as a sentence ends, when the player has nothing left to pause.
        held?.await()
        if (token != generation) return true
        currentPlayer = null
        publish(state.copy(phase = Phase.FINISHED, word = null))
        return true
    }

    fun pause() {
        if (state.phase != Phase.PLAYING && state.phase != Phase.LOADING) return
        held = CompletableDeferred()
        currentPlayer?.pause()
        publish(state.copy(phase = Phase.PAUSED))
    }

    fun resume() {
        if (state.phase != Phase.PAUSED) return
        val waiting = held
        held = null
        currentPlayer?.resume()
        publish(state.copy(phase = Phase.PLAYING))
        waiting?.complete(Unit)
    }

    fun stop() {
        halt()
        publish(ReaderUpdate())
    }

    private fun halt() {
        generation += 1
        val waiting = held
        held = null
        currentPlayer = null
        players.values.forEach { it.stop() }
        waiting?.complete(Unit)
    }

    private fun publish(update: ReaderUpdate) {
        val isHeld = held != null && (update.phase == Phase.PLAYING || update.phase == Phase.LOADING)
        state = if (isHeld) update.copy(phase = Phase.PAUSED) else update
        onUpdate(state)
    }

    companion object {
        val FALLBACK = EngineId.SYSTEM
    }
}
