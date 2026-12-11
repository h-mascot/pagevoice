# PageVoice for iPhone

Save an article or scan a page, then listen, even with the screen locked.

- **Share.** In Safari or any app, tap Share and choose PageVoice. It takes web pages, links, selected text
  and PDFs, and saves them to your list. Tap the "Tap to listen" notification, or open the app later.
- **Scan.** Tap **+ → Scan Pages** to photograph one or more pages, or **Choose Photos**. The text is
  recognised on the iPhone and read out straight away.
- **Listen.** The spoken word is highlighted. Pause, skip by sentence, tap any sentence to jump to it, and
  set the speed from 0.5× to 3×. The lock screen and headphone buttons work too.
- **List.** Items remember where you stopped and play one after another. Swipe left to delete.

Needs iOS 17 or later.

## Voices

| Engine | Notes |
|---|---|
| iPhone voice (default) | Built in, fully offline. Also the fallback: if Edge fails mid-read, reading carries on from the same sentence with this voice and the player says so. |
| Edge TTS | Free Microsoft neural voices, online — opt-in. Same protocol as the Chrome extension. |

Kokoro isn't offered: its server runs on a computer.

## Put it on your iPhone

Apple only lets an iPhone run apps signed with an Apple ID, so the build from GitHub can't be opened
directly. A free Apple ID is enough, but Apple makes apps signed that way expire after 7 days, and you then
install again. A paid Apple Developer account removes that limit and allows TestFlight.

**Without Xcode.** Download `PageVoice-iphone-unsigned` from the latest "iPhone App" run on GitHub Actions
and unzip it. Install the `.ipa` with a re-signing tool such as AltStore or Sideloadly. These are not made by
Apple or by us, and they ask for your Apple ID, so consider using a spare one.

**With Xcode.** Open `ios/PageVoice.xcodeproj`, plug in the iPhone, and:

1. In the project's build settings change `PV_BUNDLE_ID` to something of your own, such as `com.yourname.pagevoice`.
2. Choose your team under **Signing & Capabilities** for both `PageVoicePhone` and `PageVoiceShare`.
3. Press Run.

If the share button says sharing isn't available, the app was signed without its app group. Everything else
still works; use **+ → Paste Text or a Link** instead.

## Privacy

Same stance as the extension: no accounts, analytics or telemetry. Your list, scans and the iPhone voice stay
on the phone. A saved link is opened from the site it belongs to. Text goes to Microsoft only if you pick Edge TTS.

## Development

```bash
cd macos && swift run PageVoiceChecks      # shared logic; needs no Xcode
npm test                                   # includes the article finder used by the share button
bash ios/scripts/build-ipa.sh              # needs Xcode; writes ios/build/PageVoice-<version>-unsigned.ipa
```

App and screen tests run on a simulated iPhone in `.github/workflows/ios.yml`, which also keeps screenshots.
The Safari sharing test needs `python3 -m http.server 8123 --directory ios/Tests/Site`.

`PageVoice.xcodeproj` is generated. After adding or removing files, change `project.yml` if needed and run
[XcodeGen](https://github.com/yonaskolb/XcodeGen) 2.46.0 in `ios/`; CI fails if the two differ.

| Path | Role |
|---|---|
| `App/` | List, player, scanning, importing, lock screen and headphone controls |
| `ShareExtension/` | The PageVoice button in the share sheet |
| `Shared/` | Used by both: the shared folder and the article finder (same rules as `content.js`) |
| `../macos/Sources/PageVoiceCore/` | Shared with the Mac app: voices, reader, sentence splitting, the list, PDF and OCR text |

### Check by hand before a release

1. Share a page from Safari, a link from Chrome, and a PDF from Files. Tap the notification.
2. Scan two pages with the camera.
3. Lock the phone and listen past several sentences and into the next item, with each engine.
4. Use the lock screen and headphone buttons. Unplug or disconnect headphones: it should pause.
5. Take a call while listening: it should pause, then carry on from the same sentence.
