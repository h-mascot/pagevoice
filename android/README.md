# PageVoice for Android

Save an article or scan a page, then listen, even with the screen locked.

- **Share.** In your browser or any app, tap Share and choose PageVoice. It takes web pages, links, selected
  text and PDFs, and saves them to your list. Tap **Listen** on the card, or open the app later.
  Many apps also offer **Listen** when you select text.
- **Scan.** Tap **+ → Scan pages** to photograph one or more pages, or **Choose photos**. The text is
  recognised on the phone and read out straight away.
- **Listen.** The spoken word is highlighted, if your phone's voice reports its words. Pause, skip by sentence, tap any sentence to jump to it, and
  set the speed from 0.5× to 3×. The lock screen, notification and headphone buttons work too.
- **List.** Items remember where you stopped and play one after another.

Needs Android 10 or later. Scanning with the camera needs Google Play services; without them, take photos
and use **Choose photos**. Scans can be in languages that use the Latin alphabet.

## Voices

| Engine | Notes |
|---|---|
| Phone voice (default) | Your phone's own text-to-speech. Only voices that work offline are offered. Also the fallback: if Edge fails mid-read, reading carries on from the same sentence with this voice and the player says so. |
| Edge TTS | Free Microsoft neural voices, online — opt-in. Same protocol as the Chrome extension. |

Kokoro isn't offered: its server runs on a computer.

## Put it on your phone

1. Download `PageVoice-android` from the latest "Android App" run on GitHub Actions and unzip it.
2. Copy `app-release.apk` to the phone and open it. Android asks you to allow installs from the app you
   opened it with. Play Protect may also warn that it doesn't know the app.

It doesn't expire. But there is no permanent signing key yet and each build is signed with a new one, so
**uninstall the old version before installing a new one, which clears your list**.

If reading stops when the phone is locked, the phone is closing apps to save battery. Open
**Settings → Apps → PageVoice → Battery** and choose **Unrestricted**. Samsung and Xiaomi phones are the
most likely to need this.

## Privacy

Same stance as the extension: no accounts, analytics or telemetry. Your list, scans and the phone voice stay
on the phone and out of Google's backups. A saved link is opened from the site it belongs to, and its cookies
are cleared afterwards. Text goes to Microsoft only if you pick Edge TTS. Scans are read by Google's ML Kit on
the phone, with its usage reports removed from the app. The camera scanner itself is part of Google Play services.

## Development

```bash
cd android
./gradlew testDebugUnitTest lintRelease    # logic tests and lint; needs the Android SDK and Java 17 or later
./gradlew assembleRelease                  # writes app/build/outputs/apk/release/app-release.apk
bash scripts/test-on-emulator.sh           # device tests, on an emulator that is already running
```

`.github/workflows/android.yml` runs all of these on every change, with simulated phones on Android 10 and 15, and
keeps screenshots.

| Path | Role |
|---|---|
| `core/` | Same rules as the Mac app's `PageVoiceCore`: sentences, reader, list, PDF and scan text, Edge protocol |
| `AppModel.kt` | What the app is doing: the list, loading and playing |
| `AudioControls.kt`, `ReadingService.kt` | Calls, lock screen and headphone buttons, staying awake |
| `ShareActivity.kt` | The card shown after sharing |
| `../ios/Shared/extract-article.js` | Finds the article on a page; shared with the iPhone app |

### Check by hand before a release

1. Share a page, a PDF and some selected text. Tap **Listen** on the card.
2. Scan two pages with the camera.
3. Lock the phone and listen past several sentences and into the next item, with each engine.
4. Use the lock screen and headphone buttons. Unplug or disconnect headphones: it should pause.
5. Take a call while listening: it should pause, then carry on.
