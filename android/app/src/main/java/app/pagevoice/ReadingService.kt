package app.pagevoice

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import android.util.Log

// Keeps the app alive while it reads with the screen off.
class ReadingService : Service() {
    private val app get() = application as PageVoiceApp

    override fun onCreate() {
        super.onCreate()
        running = this
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startForeground(AudioControls.NOTIFICATION_ID, app.audio.notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        when (intent?.action) {
            PLAY -> app.model.resume()
            PAUSE -> app.model.pause()
            NEXT -> app.model.skip(1)
            PREVIOUS -> app.model.skip(-1)
            STOP -> app.model.stop()
        }
        if (!app.audio.isActive) end()
        return START_NOT_STICKY
    }

    // Swiping the app away while it is paused means you are done with it.
    override fun onTaskRemoved(rootIntent: Intent?) {
        if (!app.model.state.value.isPlaying) app.model.stop()
    }

    override fun onDestroy() {
        running = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun end() {
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    companion object {
        const val PLAY = "app.pagevoice.PLAY"
        const val PAUSE = "app.pagevoice.PAUSE"
        const val NEXT = "app.pagevoice.NEXT"
        const val PREVIOUS = "app.pagevoice.PREVIOUS"
        const val STOP = "app.pagevoice.STOP"

        private var running: ReadingService? = null

        fun start(context: Context) {
            try {
                context.startForegroundService(Intent(context, ReadingService::class.java))
            } catch (e: IllegalStateException) {
                // Android refuses when the app is in the background. Reading still works until the phone sleeps.
                Log.w("PageVoice", "Playing without a foreground service", e)
            }
        }

        // A service that hasn't started yet ends itself in onStartCommand; stopping it sooner would crash the app.
        fun finish() {
            running?.end()
        }
    }
}
