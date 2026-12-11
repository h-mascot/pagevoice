package app.pagevoice.core

import kotlin.math.roundToInt

enum class EngineId(val key: String, val displayName: String) {
    // Declaration order is the menu order: the offline default first.
    SYSTEM("system", "Phone voice"),
    EDGE("edge", "Edge TTS"),
}

interface SettingsStore {
    operator fun get(key: String): String?
    operator fun set(key: String, value: String?)
}

class AppSettings(private val store: SettingsStore) {
    // The phone's own voice by default, so nothing leaves the phone until the user picks Edge.
    var engine: EngineId
        get() = EngineId.entries.firstOrNull { it.key == store["engine"] } ?: EngineId.SYSTEM
        set(value) { store["engine"] = value.key }

    var speed: Double
        get() = normalizedSpeed(store["speed"]?.toDoubleOrNull() ?: 1.0)
        set(value) { store["speed"] = normalizedSpeed(value).toString() }

    fun voice(engine: EngineId): String? = store["voice.${engine.key}"] ?: if (engine == EngineId.EDGE) EdgeTts.DEFAULT_VOICE else null

    fun setVoice(voice: String?, engine: EngineId) { store["voice.${engine.key}"] = voice }

    companion object {
        const val SPEED_STEP = 0.25
        val speeds = (2..12).map { it * SPEED_STEP }

        fun normalizedSpeed(value: Double) =
            if (value.isNaN()) 1.0 else ((value / SPEED_STEP).coerceIn(0.0, 100.0).roundToInt() * SPEED_STEP).coerceIn(speeds.first(), speeds.last())

        fun speedLabel(value: Double) = value.toBigDecimal().stripTrailingZeros().toPlainString() + "×"
    }
}
