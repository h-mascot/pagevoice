# PageVoice — Project Context

## Overview
Chrome extension (Manifest V3) that reads web articles aloud using multiple TTS engines.

## URLs
- **Repo:** github.com/henrino3/pagevoice
- **No deployment** — local Chrome extension loaded unpacked from `~/Extensions/pagevoice/`

## Tech Stack
- Plain JavaScript (no build step, no npm/webpack)
- Chrome Extension Manifest V3
- Offscreen Document API for persistent audio playback
- `chrome.storage.sync` for settings persistence

## Architecture
| File | Role |
|------|------|
| `manifest.json` | Extension manifest (MV3) |
| `popup.html/js/css` | UI — player controls + settings view |
| `background.js` | Service worker — message routing, offscreen lifecycle |
| `offscreen.html/js` | Persistent audio playback (survives popup close) |
| `content.js` | Article text extraction + floating mini-player overlay |
| `content-player.css` | Styles for floating mini-player |

## TTS Engines
1. **Edge TTS** (default) — Free, WebSocket to `speech.platform.bing.com`; the handshake needs a v2 `Sec-MS-GEC` token and an Edge `User-Agent` (set by one static DNR rule). Falls back to Google Translate TTS when it fails.
2. **OpenAI TTS** — `tts-1` model, requires API key. OpenAI has deprecated this
   model with a shutdown date of 2027-01-06; its stated replacement is the
   Realtime API (`gpt-realtime-2.1-mini`), which this extension does not use yet.
3. **ElevenLabs** — requires API key (no key is bundled); `eleven_multilingual_v2`
   model (the earlier `eleven_monolingual_v1` was removed by ElevenLabs on 2026-07-09)
4. **Browser Local** — `speechSynthesis` API, free, works offline

## Key Issues
- Edge TTS WebSocket failed with "Edge TTS WebSocket error" — fixed in v2.2.4 (see CHANGELOG)
- Chrome closes the offscreen document 30 s after it goes inaudible, and a silent audio stream
  does not count. The keep-alive switches to a quiet 30 Hz tone after 20 s of silence and
  resume restarts the chunk that was playing — fixed in v2.2.5
- Extension source: `/tmp/pagevoice/` → copied to `~/Extensions/pagevoice/`

## Last Updated
2026-11-29
