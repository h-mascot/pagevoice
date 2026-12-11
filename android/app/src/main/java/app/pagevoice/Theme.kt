package app.pagevoice

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val light = lightColorScheme(
    primary = Color(0xFF4A3AA7),
    onPrimary = Color.White,
    primaryContainer = Color(0xFFDCD6FF),
    onPrimaryContainer = Color(0xFF1B1147),
    secondary = Color(0xFF14746F),
    background = Color(0xFFFCFBFF),
    surface = Color(0xFFFCFBFF),
    surfaceContainer = Color(0xFFF1EFF8),
    surfaceContainerHigh = Color(0xFFEAE7F3),
)

private val dark = darkColorScheme(
    primary = Color(0xFFC3B9FF),
    onPrimary = Color(0xFF24186A),
    primaryContainer = Color(0xFF4A3AA7),
    onPrimaryContainer = Color(0xFFEAE6FF),
    secondary = Color(0xFF7FD6CF),
    background = Color(0xFF131218),
    surface = Color(0xFF131218),
    surfaceContainer = Color(0xFF201E27),
    surfaceContainerHigh = Color(0xFF2A2833),
)

@Composable
fun PageVoiceTheme(content: @Composable () -> Unit) = MaterialTheme(colorScheme = if (isSystemInDarkTheme()) dark else light, content = content)
