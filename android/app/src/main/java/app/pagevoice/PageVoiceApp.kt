package app.pagevoice

import android.app.Application
import androidx.core.content.edit
import app.pagevoice.core.AppSettings
import app.pagevoice.core.EngineId
import app.pagevoice.core.SettingsStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.MainScope
import okhttp3.OkHttpClient

class PageVoiceApp : Application() {
    private val scope = MainScope()
    private val client by lazy { OkHttpClient() }
    val phoneVoice by lazy { SystemVoicePlayer(this, scope) }
    val pdfs by lazy { PdfImporter(this, client) }
    val articles by lazy { ArticleLoader(this, pdfs) }

    lateinit var model: AppModel
        private set
    lateinit var audio: AudioControls
        private set

    @OptIn(ExperimentalCoroutinesApi::class)
    override fun onCreate() {
        super.onCreate()
        val preferences = getSharedPreferences("settings", MODE_PRIVATE)
        val store = object : SettingsStore {
            override fun get(key: String) = preferences.getString(key, null)
            override fun set(key: String, value: String?) = preferences.edit { putString(key, value) }
        }
        model = AppModel(
            scope = scope,
            disk = Dispatchers.IO.limitedParallelism(1),
            folder = filesDir,
            settings = AppSettings(store),
            players = mapOf(EngineId.SYSTEM to phoneVoice, EngineId.EDGE to EdgePlayer(client, scope)),
            loadArticle = { articles.load(it) },
            readPdf = { pdfs.read(it) },
        )
        audio = AudioControls(this, model, scope)
        model.audio = audio
    }
}
