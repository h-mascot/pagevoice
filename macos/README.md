# PageVoice for Mac

A tiny menu-bar app (no Dock icon) that reads text aloud from anywhere on your Mac:

- **⌥⎋ — read the selection** in any app. Press it again while it's reading to stop, or select
  something new and press it to switch to that text.
- **⌥⇧O — read a screen region.** Drag a box with the macOS screenshot crosshair (Esc cancels);
  the text in it is recognised on this Mac with Apple's Vision framework and read out.
- **Read Clipboard** from the menu-bar menu.

While it reads, a small pill floats at the bottom of the screen with the current sentence (the
word being spoken is highlighted), play/pause, stop, speed and close. It never takes focus from
the app you're in and hides itself when reading ends.

Drag the pill by any part that isn't a button to put it anywhere, on any display. It reopens where
you left it; if that display is gone it goes back to bottom-centre. **Reset Player Position** in
the menu (shown once you've moved it) puts it back there too.

## Voices

| Engine | Notes |
|---|---|
| macOS voice (default) | Built-in system voices, fully offline — nothing leaves the Mac. Also the fallback: if Edge or Kokoro fails mid-read, reading carries on from the same sentence with this voice and the pill says so. |
| Edge TTS | Free Microsoft neural voices, online — opt-in. Same protocol as the Chrome extension. |
| Kokoro | Your local Kokoro server at `127.0.0.1:8881` — see [../docs/kokoro-setup.md](../docs/kokoro-setup.md). |

Pick the engine, voice and speed (0.5×–3×) from the menu-bar menu. Speed changes take effect from
the next sentence. Settings are kept between launches.

## Build and install

Needs macOS 14 or later and Swift 5.10+ (the Xcode Command Line Tools are enough).

```bash
bash macos/scripts/build-app.sh          # writes macos/dist/PageVoice.app (ad-hoc signed)
cp -R macos/dist/PageVoice.app /Applications/
open /Applications/PageVoice.app
```

### From a zip

Unzip it, drag `PageVoice.app` into `/Applications`, and open it once. The build is not
notarized, so a copy that came through a browser or chat is blocked with
*"Apple could not verify “PageVoice” is free of malware that may harm your Mac or compromise
your privacy."* — the app is not damaged; that dialog just has no Open button. Open
**System Settings → Privacy & Security**, scroll to the blocked-app message and click
**Open Anyway** (on macOS 14 you can instead right-click the app → **Open**). That is a one-time
step per copy; a copy you build yourself from source never shows it. Check the zip against the
published SHA-256 (`shasum -a 256 PageVoice-0.1.0-macos.zip`).

## Permissions

PageVoice asks the first time you use each feature:

- **Accessibility** — to read the selected text in other apps (and, for apps such as Chrome or
  Electron apps that don't expose the selection, to press ⌘C for you; your previous clipboard is
  put back straight afterwards).
- **Screen Recording** — for region OCR. macOS may ask you to reopen PageVoice after granting it.
  Captures are read on this Mac and deleted immediately.

The menu's **Permissions** submenu shows what's allowed and opens the right System Settings pane.

> The build is ad-hoc signed, so macOS treats every rebuild as a new app: after rebuilding, turn
> PageVoice off and on again (or remove and re-add it) in both permission lists.

## Shortcuts

Change either shortcut from **Keyboard Shortcuts…** in the menu. A shortcut must include ⌘, ⌥ or ⌃,
and the two actions can't share one. The defaults deliberately avoid the Chrome extension's
`⌥⇧P/S/Q/R` and VoiceOver's `⌃⌥`.

## Privacy

Same stance as the extension: no accounts, analytics or telemetry. The default macOS voice keeps
everything on this Mac; text goes to Microsoft only if you pick Edge TTS, and OCR always runs on-device.

## Development

```bash
cd macos
swift build
swift run PageVoiceChecks                       # logic checks (also run by scripts/ctrl-gate-runner.sh)
swift run PageVoice --say "Hello there." --engine edge   # speak from the terminal, no UI
swift run PageVoice --ocr path/to/image.png              # print the OCR text of an image
```

`PageVoiceChecks` is a plain executable rather than an XCTest/Swift Testing target so it runs with
only the Command Line Tools installed.

| Path | Role |
|---|---|
| `Sources/PageVoiceCore/` | Engines (Edge, Kokoro, macOS voice), reader with fallback, text chunking, OCR text assembly, clipboard fallback, hotkey and settings models |
| `Sources/PageVoice/` | Menu bar, overlay pill, global hotkeys, selection capture, region OCR, permissions, shortcuts window |
| `Sources/PageVoiceChecks/` | Checks for the Core logic |
| `scripts/build-app.sh` | Builds and ad-hoc signs `PageVoice.app` |
