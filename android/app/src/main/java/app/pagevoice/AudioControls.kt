package app.pagevoice

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.drawable.Icon
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.PowerManager
import app.pagevoice.core.Phase
import app.pagevoice.core.hostOf
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.distinctUntilChangedBy
import kotlinx.coroutines.launch

// Sound focus and calls, lock screen and headphone buttons, and staying awake while the screen is off.
class AudioControls(private val context: Context, private val model: AppModel, scope: CoroutineScope) : AudioHost {
    private val audioManager = context.getSystemService(AudioManager::class.java)
    private val notifications = context.getSystemService(NotificationManager::class.java)
    private val wakeLock = context.getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "PageVoice:reading")
        .apply { setReferenceCounted(false) }
    private val session = MediaSession(context, "PageVoice")
    private var hasFocus = false
    private var pausedByInterruption = false

    var isActive = false
        private set

    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
        .setAudioAttributes(speechAudio)
        .setWillPauseWhenDucked(true)
        .setOnAudioFocusChangeListener(::focusChanged)
        .build()

    // Unplugged headphones: don't carry on out loud.
    private val unplugged = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = model.pause()
    }

    init {
        notifications.createNotificationChannel(
            NotificationChannel(CHANNEL, context.getString(R.string.playback_channel), NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) },
        )
        session.setSessionActivity(openApp())
        session.setCallback(object : MediaSession.Callback() {
            override fun onPlay() = model.resume()
            override fun onPause() = model.pause()
            override fun onSkipToNext() = model.skip(1)
            override fun onSkipToPrevious() = model.skip(-1)
            override fun onStop() = model.stop()
        })
        scope.launch {
            model.state.distinctUntilChangedBy { listOf(it.currentId, it.current?.title, it.reading.phase, it.reading.index) }.collect { if (isActive) show(it) }
        }
    }

    override fun activate(): Boolean {
        if (!hasFocus) hasFocus = audioManager.requestAudioFocus(focus) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        if (!hasFocus) return false
        pausedByInterruption = false
        if (isActive) return true
        isActive = true
        claimMediaButtons()
        session.isActive = true
        context.registerReceiver(unplugged, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY))
        show(model.state.value)
        ReadingService.start(context)
        return true
    }

    override fun deactivate() {
        audioManager.abandonAudioFocusRequest(focus)
        hasFocus = false
        pausedByInterruption = false
        if (!isActive) return
        isActive = false
        session.isActive = false
        context.unregisterReceiver(unplugged)
        if (wakeLock.isHeld) wakeLock.release()
        ReadingService.finish()
    }

    private fun focusChanged(change: Int) {
        when (change) {
            AudioManager.AUDIOFOCUS_GAIN -> {
                hasFocus = true
                if (pausedByInterruption) model.resume()
                pausedByInterruption = false
            }
            AudioManager.AUDIOFOCUS_LOSS -> {
                hasFocus = false
                pausedByInterruption = false
                model.pause()
            }
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT, AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
                // Asking again before playing anything else is what keeps the next item quiet during a call.
                hasFocus = false
                pausedByInterruption = pausedByInterruption || model.state.value.isPlaying
                model.pause()
            }
        }
    }

    // Headphone buttons go to the app that last made a sound itself, and the phone's voice speaks from another app.
    private fun claimMediaButtons() {
        val silence = ByteArray(SILENCE_RATE / 5)
        val track = AudioTrack.Builder()
            .setAudioAttributes(speechAudio)
            .setAudioFormat(AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(SILENCE_RATE).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
            .setTransferMode(AudioTrack.MODE_STATIC)
            .setBufferSizeInBytes(silence.size)
            .build()
        track.write(silence, 0, silence.size)
        track.notificationMarkerPosition = silence.size / 2
        track.setPlaybackPositionUpdateListener(object : AudioTrack.OnPlaybackPositionUpdateListener {
            override fun onMarkerReached(track: AudioTrack) = track.release()
            override fun onPeriodicNotification(track: AudioTrack) = Unit
        })
        track.play()
    }

    // Android shows playback controls without asking for the notification permission.
    @SuppressLint("NotificationPermission")
    private fun show(state: AppState) {
        // The time limit only matters if the app breaks; every sentence renews it.
        if (state.isPlaying || state.currentId in state.loading) wakeLock.acquire(WAKE_LIMIT_MS) else if (wakeLock.isHeld) wakeLock.release()
        session.setMetadata(
            MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, state.current?.title.orEmpty())
                .putString(MediaMetadata.METADATA_KEY_ARTIST, siteOf(state))
                .putLong(MediaMetadata.METADATA_KEY_DURATION, -1)
                .build(),
        )
        val playback = when {
            state.isPlaying -> PlaybackState.STATE_PLAYING
            state.currentId in state.loading -> PlaybackState.STATE_BUFFERING
            state.reading.phase == Phase.PAUSED -> PlaybackState.STATE_PAUSED
            else -> PlaybackState.STATE_STOPPED
        }
        session.setPlaybackState(
            PlaybackState.Builder()
                .setState(playback, PlaybackState.PLAYBACK_POSITION_UNKNOWN, if (state.isPlaying) 1f else 0f)
                .setActions(
                    PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_STOP or
                        PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_SKIP_TO_PREVIOUS,
                )
                .build(),
        )
        notifications.notify(NOTIFICATION_ID, notification(state))
    }

    fun notification(state: AppState = model.state.value): Notification {
        val toggle = if (state.isPlaying) action(R.drawable.ic_pause, R.string.pause, ReadingService.PAUSE) else action(R.drawable.ic_play, R.string.play, ReadingService.PLAY)
        return Notification.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_speaker)
            .setContentTitle(state.current?.title.orEmpty())
            .setContentText(siteOf(state))
            .setContentIntent(openApp())
            .setDeleteIntent(command(ReadingService.STOP))
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setOngoing(state.isPlaying)
            .addAction(action(R.drawable.ic_previous, R.string.previous_sentence, ReadingService.PREVIOUS))
            .addAction(toggle)
            .addAction(action(R.drawable.ic_next, R.string.next_sentence, ReadingService.NEXT))
            .setStyle(Notification.MediaStyle().setMediaSession(session.sessionToken).setShowActionsInCompactView(0, 1, 2))
            .build()
    }

    private fun siteOf(state: AppState) = state.current?.url?.let(::hostOf) ?: context.getString(R.string.app_name)

    private fun action(icon: Int, label: Int, command: String) =
        Notification.Action.Builder(Icon.createWithResource(context, icon), context.getString(label), command(command)).build()

    private fun command(action: String) =
        PendingIntent.getService(context, 0, Intent(context, ReadingService::class.java).setAction(action), PendingIntent.FLAG_IMMUTABLE)

    private fun openApp() = PendingIntent.getActivity(
        context, 0, Intent(context, MainActivity::class.java).putExtra(MainActivity.SHOW_PLAYER, true), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    companion object {
        const val NOTIFICATION_ID = 1
        private const val CHANNEL = "reading"
        private const val SILENCE_RATE = 8000
        private const val WAKE_LIMIT_MS = 10 * 60 * 1000L
    }
}
