# PageVoice for Windows

A small tray app that reads text aloud from anywhere on your PC:

- **Ctrl+Alt+R — read the selection** in any app. Press it again while it's reading to stop, or select
  something new and press it to switch to that text.
- **Ctrl+Alt+O — read a screen region.** Drag a box on any monitor (Esc cancels); the text in it is
  recognised on this PC with Windows' built-in OCR and read out.
- **Read Clipboard** from the tray menu.

While it reads, a small player floats at the bottom of the screen with the current sentence (the word
being spoken is highlighted), pause, stop, speed and close. It never takes focus from the app you're in.
Drag it anywhere; it reopens where you left it, and **Reset Player Position** in the tray menu puts it back.

## Install

Needs 64-bit Windows 10 (version 2004 or later) or Windows 11. .NET does not need to be installed.

1. Unzip `PageVoice-<version>-windows-x64.zip` and run `PageVoice.exe`.
2. The build is not code-signed, so Windows may show **"Windows protected your PC"** the first time.
   Click **More info → Run anyway**. Check the zip against the published SHA-256 first
   (`Get-FileHash PageVoice-*.zip` in PowerShell).

PageVoice then lives in the system tray. If you don't see its icon, click the **^** arrow.

## Voices

| Engine | Notes |
|---|---|
| Windows voice (default) | Built-in voices, fully offline. Also the fallback: if Edge or Kokoro fails mid-read, reading carries on from the same sentence with this voice and the player says so. |
| Edge TTS | Free Microsoft neural voices, online — opt-in. Same protocol as the Chrome extension. |
| Kokoro | Your local Kokoro server at `127.0.0.1:8881` — see [../docs/kokoro-setup.md](../docs/kokoro-setup.md). |

Pick the engine, voice and speed (0.5×–3×) from the tray menu. Speed changes take effect from the next
sentence. Change either shortcut from **Keyboard Shortcuts…**; one already used by another app is flagged.

## Good to know

- Windows doesn't let normal apps read windows that run as administrator, so PageVoice can't either
  (unless you run it as administrator too).
- In apps that don't share their selection, PageVoice presses Ctrl+C for you and puts your clipboard back.
  If Windows clipboard history is on, the copied text also appears there. It never presses Ctrl+C in a
  terminal, where that would stop the running command.
- On keyboards with an **AltGr** key, AltGr counts as Ctrl+Alt. If you type letters with AltGr+R or AltGr+O
  (Polish `ó`, for example), change the shortcuts in **Keyboard Shortcuts…**.
- OCR and the Windows voice use the languages installed in Windows. Add more in
  **Settings → Time & language**.

## Privacy

Same stance as the extension: no accounts, analytics or telemetry. The default Windows voice and OCR run
on this PC; text goes to Microsoft only if you pick Edge TTS. Settings are in `%APPDATA%\PageVoice`.

## Development

Needs the .NET 10 SDK.

```bash
dotnet test windows/tests/PageVoice.Core.Tests   # logic; runs on Windows, macOS and Linux
dotnet test windows/tests/PageVoice.App.Tests    # Windows only: real keys, mouse, clipboard, OCR and speech
pwsh windows/scripts/build-app.ps1               # writes windows/dist/PageVoice-<version>-windows-x64.zip
```

The app tests take over the mouse, keyboard and clipboard for about a minute. Playback tests are skipped
on a machine with no sound device.

| Path | Role |
|---|---|
| `src/PageVoice.Core/` | Engines (Edge, Kokoro), reader with fallback, text chunking, OCR text assembly, clipboard fallback, shortcuts and settings |
| `src/PageVoice.App/` | Tray menu, player, global shortcuts, selection capture, region OCR, Windows voices, audio output |
| `tests/` | Tests for each |

### Check by hand before a release

1. Read a selection in Chrome, Word, a PDF and Notepad, and confirm your clipboard is unchanged.
2. Read a region on each monitor, ideally with different display scaling.
3. Drag the player to the second monitor, quit, reopen and read again; then unplug that monitor and read.
4. Listen to each engine at 1× and 2×, and check the highlight keeps up with the voice.
5. Press the shortcut over an app running as administrator and check the message.
