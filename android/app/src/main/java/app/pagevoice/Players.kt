package app.pagevoice

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaDataSource
import android.media.MediaPlayer
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import app.pagevoice.core.EdgeTextFrame
import app.pagevoice.core.EdgeTts
import app.pagevoice.core.SentencePlayer
import app.pagevoice.core.WordBoundary
import app.pagevoice.core.WordRange
import app.pagevoice.core.WordTimeline
import kotlinx.coroutines.CancellableContinuation
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.Buffer
import okio.ByteString
import java.io.IOException
import java.util.Locale
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

class SpeechException(message: String) : Exception(message)

val speechAudio: AudioAttributes = AudioAttributes.Builder()
    .setUsage(AudioAttributes.USAGE_MEDIA)
    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
    .build()

data class VoiceChoice(val id: String?, val label: String)

// The phone's own text-to-speech.
class SystemVoicePlayer(private val context: Context, private val scope: CoroutineScope) : SentencePlayer {
    private class Utterance(val text: String, val onWord: (WordRange) -> Unit, val done: CancellableContinuation<Unit>) {
        var reached = 0
    }

    private var speech: TextToSpeech? = null
    private var current: Utterance? = null
    private var spokenId = 0
    private var spokenFrom = 0
    private var paused = false
    private var request = 0

    suspend fun voices(): List<VoiceChoice> {
        val offered = offlineVoices(connect()).sortedWith(compareBy({ it.locale.displayCountry }, { -it.quality }, { it.name }))
        // Android's voice names are codes such as en-gb-x-rjs-local, so number them within each country instead.
        val labels = offered.groupBy { it.locale }.flatMap { (locale, voices) ->
            voices.mapIndexed { index, voice -> VoiceChoice(voice.name, "${locale.displayName} ${index + 1}") }
        }
        return listOf(VoiceChoice(null, "Phone's default")) + labels
    }

    override suspend fun play(text: String, voice: String?, speed: Double, onWord: (WordRange) -> Unit) {
        val started = ++request
        val speech = connect()
        if (started != request) throw SpeechException("Stopped")
        chooseVoice(speech, voice)
        speech.setSpeechRate(speed.toFloat())
        suspendCancellableCoroutine { done ->
            current = Utterance(text, onWord, done)
            if (!paused) speak(0)
        }
    }

    // Android can't pause speech, so stop it and later carry on from the last word it reached.
    override fun pause() {
        paused = true
        spokenId += 1
        speech?.stop()
    }

    override fun resume() {
        paused = false
        current?.let { speak(it.reached) }
    }

    override fun stop() {
        request += 1
        paused = false
        spokenId += 1
        speech?.stop()
        finish(SpeechException("Stopped"))
    }

    private fun speak(from: Int) {
        val utterance = current ?: return
        spokenId += 1
        spokenFrom = from
        val result = speech?.speak(utterance.text.substring(from), TextToSpeech.QUEUE_FLUSH, Bundle(), spokenId.toString())
        if (result != TextToSpeech.SUCCESS) lostConnection()
    }

    private fun lostConnection() {
        speech?.shutdown()
        speech = null
        finish(SpeechException("The phone's voice stopped working. Try again."))
    }

    private fun finish(error: Exception?) {
        val utterance = current ?: return
        current = null
        if (!utterance.done.isActive) return
        if (error == null) utterance.done.resume(Unit) else utterance.done.resumeWithException(error)
    }

    private suspend fun connect(): TextToSpeech {
        speech?.let { return it }
        var opened: TextToSpeech? = null
        val status = withTimeoutOrNull(CONNECT_TIMEOUT_MS) {
            suspendCancellableCoroutine { ready ->
                opened = TextToSpeech(context) { status -> scope.launch { if (ready.isActive) ready.resume(status) } }
            }
        }
        val connected = opened
        if (status != TextToSpeech.SUCCESS || connected == null) {
            connected?.shutdown()
            throw SpeechException("This phone has no voice that works. Turn on text-to-speech in its accessibility settings.")
        }
        speech?.let {
            connected.shutdown()
            return it
        }
        connected.setAudioAttributes(speechAudio)
        connected.setOnUtteranceProgressListener(progress)
        speech = connected
        return connected
    }

    private fun chooseVoice(speech: TextToSpeech, wanted: String?) {
        val offline = offlineVoices(speech)
        val standard = speech.defaultVoice
        speech.voice = offline.firstOrNull { it.name == wanted }
            ?: offline.firstOrNull { it.name == standard?.name }
            ?: offline.sortedByDescending { it.quality }.let { best -> best.firstOrNull { it.locale.country == Locale.getDefault().country } ?: best.firstOrNull() }
            ?: standard
            ?: return
    }

    // Some of the phone's voices send the text to their maker; only offer those that don't.
    private fun offlineVoices(speech: TextToSpeech): List<Voice> = speech.voices.orEmpty().filter {
        it.locale.language == Locale.getDefault().language && !it.isNetworkConnectionRequired &&
            TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features.orEmpty()
    }

    // Called on the voice's own thread.
    private val progress = object : UtteranceProgressListener() {
        override fun onStart(id: String) = Unit

        override fun onRangeStart(id: String, start: Int, end: Int, frame: Int) = onMain(id) {
            val utterance = current ?: return@onMain
            utterance.reached = (spokenFrom + start).coerceAtMost(utterance.text.length)
            utterance.onWord(WordRange(utterance.reached, (spokenFrom + end).coerceAtMost(utterance.text.length)))
        }

        override fun onDone(id: String) = onMain(id) { finish(null) }

        @Deprecated("Replaced by the version with a code")
        override fun onError(id: String) = onMain(id) { lostConnection() }

        override fun onError(id: String, code: Int) = onMain(id) { lostConnection() }

        private fun onMain(id: String, action: () -> Unit) {
            scope.launch { if (id == spokenId.toString()) action() }
        }
    }

    private companion object {
        const val CONNECT_TIMEOUT_MS = 15_000L
    }
}

private class EdgeSynthesis(val audio: ByteArray, val words: List<WordBoundary>)

// Microsoft's online voices, over the same protocol as the Chrome extension.
class EdgePlayer(private val client: OkHttpClient, private val scope: CoroutineScope) : SentencePlayer {
    private class Prepared(val key: String, val synthesis: Deferred<Result<EdgeSynthesis>>)

    private var prepared: Prepared? = null
    private var player: MediaPlayer? = null
    private var done: CancellableContinuation<Unit>? = null
    private var isReady = false
    private var paused = false
    private var request = 0

    override fun prefetch(text: String, voice: String?, speed: Double) {
        if (prepared?.key != keyOf(text, voice, speed)) prepared = prepare(text, voice, speed)
    }

    override suspend fun play(text: String, voice: String?, speed: Double, onWord: (WordRange) -> Unit) {
        val started = ++request
        val next = prepared?.takeIf { it.key == keyOf(text, voice, speed) } ?: prepare(text, voice, speed)
        if (prepared === next) prepared = null
        val synthesis = next.synthesis.await().getOrThrow()
        if (started != request) throw SpeechException("Stopped")
        val timeline = WordTimeline(text, synthesis.words)
        val words = scope.launch {
            var last: WordRange? = null
            while (isActive) {
                delay(WORD_CHECK_MS)
                val playing = player?.takeIf { isReady && it.isPlaying } ?: continue
                val word = timeline.rangeAt(playing.currentPosition / 1000.0)
                if (word != null && word != last) onWord(word)
                last = word ?: last
            }
        }
        try {
            playClip(synthesis.audio)
        } finally {
            words.cancel()
            release()
        }
    }

    override fun pause() {
        paused = true
        if (isReady) player?.pause()
    }

    override fun resume() {
        paused = false
        if (isReady) player?.start()
    }

    override fun stop() {
        request += 1
        paused = false
        prepared?.synthesis?.cancel()
        prepared = null
        finish(SpeechException("Stopped"))
        release()
    }

    private suspend fun playClip(audio: ByteArray) = suspendCancellableCoroutine { continuation ->
        done = continuation
        val clip = MediaPlayer()
        player = clip
        clip.setAudioAttributes(speechAudio)
        clip.setOnPreparedListener {
            isReady = true
            if (!paused) it.start()
        }
        clip.setOnCompletionListener { finish(null) }
        clip.setOnErrorListener { _, _, _ ->
            finish(SpeechException("Edge TTS returned audio that could not be played"))
            true
        }
        clip.setDataSource(AudioBytes(audio))
        clip.prepareAsync()
    }

    private fun finish(error: Exception?) {
        val waiting = done ?: return
        done = null
        if (!waiting.isActive) return
        if (error == null) waiting.resume(Unit) else waiting.resumeWithException(error)
    }

    private fun release() {
        isReady = false
        player?.release()
        player = null
    }

    private fun keyOf(text: String, voice: String?, speed: Double) = "$voice|$speed|$text"

    private fun prepare(text: String, voice: String?, speed: Double) = Prepared(
        keyOf(text, voice, speed),
        scope.async {
            try {
                Result.success(withTimeoutOrNull(TIMEOUT_MS) { synthesize(text, voice ?: EdgeTts.DEFAULT_VOICE, speed) } ?: throw SpeechException("Edge TTS timed out"))
            } catch (e: IOException) {
                Result.failure(e)
            } catch (e: SpeechException) {
                Result.failure(e)
            }
        },
    )

    private suspend fun synthesize(text: String, voice: String, speed: Double): EdgeSynthesis = suspendCancellableCoroutine { result ->
        val request = Request.Builder()
            .url(EdgeTts.synthesisUrl(EdgeTts.connectionId(), System.currentTimeMillis() / 1000.0))
            .header("User-Agent", EdgeTts.USER_AGENT)
            .header("Origin", EdgeTts.ORIGIN)
            .header("Pragma", "no-cache")
            .header("Cache-Control", "no-cache")
            .build()
        val listener = object : WebSocketListener() {
            private val audio = Buffer()
            private val words = mutableListOf<WordBoundary>()

            override fun onOpen(webSocket: WebSocket, response: Response) {
                val now = EdgeTts.timestamp()
                webSocket.send(EdgeTts.configMessage(now))
                webSocket.send(EdgeTts.ssmlMessage(EdgeTts.connectionId(), voice, text, speed, now))
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                when (val frame = EdgeTts.parseTextFrame(text)) {
                    is EdgeTextFrame.Words -> words += frame.words
                    EdgeTextFrame.TurnEnd -> {
                        webSocket.close(NORMAL_CLOSURE, null)
                        if (audio.size == 0L) fail(SpeechException("Edge TTS returned no audio"))
                        else if (result.isActive) result.resume(EdgeSynthesis(audio.readByteArray(), words))
                    }
                    EdgeTextFrame.Other -> Unit
                }
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                EdgeTts.parseBinaryFrame(bytes.toByteArray())?.let { audio.write(it) }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(NORMAL_CLOSURE, null)
                fail(SpeechException("Edge TTS closed the connection early"))
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = fail(IOException("Edge TTS couldn't be reached", t))

            private fun fail(error: Exception) {
                if (result.isActive) result.resumeWithException(error)
            }
        }
        val socket = client.newWebSocket(request, listener)
        result.invokeOnCancellation { socket.cancel() }
    }

    private class AudioBytes(private val bytes: ByteArray) : MediaDataSource() {
        override fun getSize() = bytes.size.toLong()

        override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
            if (position >= bytes.size) return -1
            val count = minOf(size, bytes.size - position.toInt())
            bytes.copyInto(buffer, offset, position.toInt(), position.toInt() + count)
            return count
        }

        override fun close() = Unit
    }

    private companion object {
        const val TIMEOUT_MS = 15_000L
        const val WORD_CHECK_MS = 50L
        const val NORMAL_CLOSURE = 1000
    }
}
