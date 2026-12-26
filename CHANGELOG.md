# Changelog

## PageVoice for Android 0.1.0 — unreleased

First version of the Android app (Phase 3), in `android/`, for Android 10 and
later. Share a web page, link, selected text or PDF to save it to a listening
list, or scan pages with the camera (on-device OCR) and hear them straight away.
Plays with the screen locked, highlights the spoken word, remembers where you
stopped and moves on to the next item. The phone's own voice is the default;
Edge TTS is optional and falls back to it from the same sentence. Built and
tested on GitHub; `android/README.md` explains how to install it.

## PageVoice for iPhone 0.1.0 — unreleased

First version of the iPhone app (Phase 3), in `ios/`, for iOS 17 and later.
Share a web page, link, selected text or PDF to save it to a listening list, or
scan pages with the camera (on-device OCR) and hear them straight away. Plays
with the screen locked, highlights the spoken word, remembers where you stopped
and moves on to the next item. The built-in iPhone voice is the default; Edge
TTS is optional and falls back to it from the same sentence. Built and tested on
GitHub; not signed, so `ios/README.md` explains how to install it. The Mac app
shares the same core, and gains a fix: pausing right at the end of a sentence no
longer lets the macOS voice start the next one.

## PageVoice for Windows 0.1.0 — unreleased

First version of the Windows app (Phase 2), in `windows/`. A .NET tray app for
Windows 10 (2004+) and 11 that matches PageVoice for Mac: `Ctrl+Alt+R` reads
the selection in any app, `Ctrl+Alt+O` reads the text in a screen region with
Windows' on-device OCR, and the tray menu can read the clipboard. The built-in
Windows voice is the default (nothing leaves the PC); Edge TTS and Kokoro are
optional, and a failure of either continues on the Windows voice from the same
sentence. A floating player highlights the spoken word and reopens where you
drag it. Ships as a zip that needs no .NET install and is not code-signed yet.

## PageVoice for Mac 0.1.0 — unreleased

First version of the desktop app (Phase 2), in `macos/`. A native Swift
menu-bar app: `⌥⎋` reads the selection in any app (Accessibility API, with a
⌘C fallback that restores the clipboard), `⌥⇧O` reads the text in a screen
region via the system crosshair and on-device Vision OCR, and the menu can
read the clipboard. The built-in macOS voice is the default (nothing leaves the
Mac); Edge TTS and Kokoro are optional engines, and a failure of either
continues on the macOS voice from the same sentence. A floating
pill shows the sentence with the current word highlighted; drag it anywhere
(on any display) and it reopens there, with **Reset Player Position** in the
menu to bring it back to bottom-centre. Both shortcuts can be rebound. The
Chrome extension and its store zip are unchanged.

## v2.2.12 — unreleased

v2.2.11 fixed Bible.com (issue #74) but regressed ordinary pages (issue #77):
on BBC News, NPR's text-only site, Wikipedia and MDN, Play started with short
non-article label rows — image credits, breadcrumbs, hatnotes, infobox
labels, maintenance boxes — where v2.2.10 had started at the article. This
release restores the v2.2.10 start on those pages while keeping everything
from #74/#76.

### Fixed

- **Label rows no longer beat the article** (issue #77). `div` rows whose
  ancestors include a label container — `figure`/`figcaption`, table
  `th`/`td` cells, `li`, `role="note"`, Wikipedia's `spoken-wikipedia` block,
  and the BBC `ContributorDetails`/`MetadataSnippetWrapper`/`ButtonWrapper`
  wrappers — are skipped before ranking. Nothing is keyed on build-hash
  class prefixes; the accepted signals are tags, roles and the stable class
  names listed above.
- **Breadcrumb rows are dropped whatever their tag** (issue #77). A row that
  contains at least one link and whose text outside the links is nothing but
  whitespace and separator characters (`>` `›` `»` `/` `|` `•` `·` `—` `–`
  `-`), with at least one separator present, is navigation, never prose, and
  is dropped before ranking — NPR's text site carried it as a `p.slug-line`
  ("NPR > Only on NPR"). The row builder now carries the text outside the
  links so the rule can be applied in the ranking module. No length cutoff
  is applied to short rows: one dropped a real two-word paragraph ("We
  waited").
- **The link-density filter measures collapsed whitespace** (issue #77).
  Source indentation between two links made a breadcrumb row measure as
  prose; the filter now compares the link character count against the
  whitespace-collapsed row length while the spoken text keeps its line
  breaks.
- **HTML comments inside a paragraph are no longer spoken or highlighted.**
  Both text walkers accepted any string-valued node, so editor comments
  (`<!-- … -->`) inside a paragraph were read and highlighted; they now
  accept only text nodes and element nodes.
- **Mixed `p`/`div`/`blockquote` articles are read in full** (issue #77).
  The v2.2.10 extractor kept only `<p>` rows, so an article that mixes
  paragraphs, `div` rows and quotations lost everything but its `<p>` rows;
  the ranked-row extractor keeps them all.

### Not yet tested

- The owner's retest on live pages is the final check and is pending; the
  agent-side verification (unit suite, control gate, real-browser rigs,
  three-build live sweep on BBC, Guardian, NPR text and main, Wikipedia,
  MDN, paulgraham.com and gutenberg.org, and the saved Bible.com page) is
  recorded in the PR.

## v2.2.11 — unreleased

One fix out of the owner's retest round on v2.2.10, plus three ordinary-page
regressions caught in the round's review and fixed in the same PR.

### Fixed

- **Play starts at the chapter text on verse-style pages, not at the version
  copyright block** (issue #74). On bible.com the reader keeps its chapter
  text in inline verse spans (a verse-number label span followed by a text
  content span, grouped into paragraph divs inside `div[chapter-content]` —
  structure verified against the owner's saved copy of the page), so no verse
  was ever a `<p>` row and the extractor's only qualifying rows were the
  version copyright block's three paragraphs, which come first in document
  order. Paragraph rows now also come from paragraph-like blocks (block
  elements whose content is inline text only: `p`, `div`, `blockquote`),
  with the same clutter and link-ratio ranking as before. The version
  copyright block is never read as the start of the article: containers whose
  own name marks them as a copyright notice are clutter, and copyright and
  licence notices are dropped as whole rows only in the leading and trailing
  runs of the row list — a copyright phrase inside a content paragraph is
  article text and is never dropped, and a page made only of notices still
  reads them. Verse numbers are separated from the verse text (the label span
  and the content span sit next to each other with no whitespace, which glued
  into "1In the beginning") and a bare chapter-number label is never read as
  a sentence of its own. Nothing is keyed on the site's build-hash class
  prefixes. News, blog, short and list pages keep their start points.
- **A paragraph's read text is exactly its rendered text** (review round).
  The row text follows innerText's rules so ordinary pages read correctly:
  text hidden with `display:none` or `visibility:hidden` (on the element or
  an ancestor) is never read — Chrome's `checkVisibility()` only notices
  `visibility:hidden` when asked with `{ visibilityProperty: true }` — and
  `<br>` reads as a line break. Only block-level element children start a
  line before and after themselves; inline-level children (`inline`,
  `contents`, `inline-block`, `inline-flex`, `inline-grid`, `inline-table`)
  stay inside the line. A digit-to-letter junction across a text-node
  boundary is still read with a space (the verse-number rule above; an
  opening quotation mark counts as a word start, so `26"I baptize` is not
  glued). The highlight walk applies the same rules — hidden text never
  highlights, and a sentence after a `<br>` or block child is highlighted
  on its own words. The collector also skips the in-page player's own text
  by its id selector, and a `content-visibility:auto` section far below the
  first screen keeps being read.
- **A real-browser extraction rig guards the extractor** (review round).
  `scripts/pv-extract-fixture-rig.py` drives the packaged build in Chromium
  against twelve fixture pages in `scripts/fixtures/` through the real
  `getArticleData` popup message and asserts the full extracted text (the
  `content-visibility:auto` page by its closing sentence and 29 blocks, the
  verse page by three rule checks); the verse rig gains highlight cases for
  a paragraph with a `<br>` and a hidden span, and for a paragraph with a
  `visibility:hidden` span and an inline-block glued word.

### Not yet tested

- The real bible.com page could not be loaded by automation: it serves an
  image CAPTCHA to automated browsers, and the challenge was not bypassed.
  The fix is verified against local fixture pages modelled on the owner's
  saved copy of the page (unit suite, control gate, page rig); the owner's
  retest on the live page is the final check and is pending.

## v2.2.10 — unreleased

Nine fixes on top of the previous release candidate, gathered for the first
store submission. Most came out of the owner's testing round on it: what the
popup and the selection bubble show now reflects the shortcuts Chrome
actually assigned, playback starts where the reader means it to, and the
highlight no longer drifts after a rebuilt session.

### Fixed

- **The popup shows the shortcuts Chrome actually assigned** (issue #53).
  The four bindings are read from `chrome.commands.getAll()` when the popup
  opens instead of the manifest's suggested keys; a command another
  extension already owns shows "Not set" with a link to
  chrome://extensions/shortcuts.
- **A PDF open in Chrome's own viewer gets a working answer** (issue #55).
  Play and Save to queue recognise the browser's PDF viewer, explain that
  no text can be extracted there, and offer Import PDF, which opens the
  queue's existing file picker.
- **Play names a paused reading from another document** (issue #57). When
  the paused article or queued PDF is not the active tab, the popup names
  it and offers "Read this page instead", which extracts the active page
  first, then stops the previous session and starts at its first sentence;
  an unreadable page leaves the previous reading paused.
- **Read from here starts at the selected sentence** (issue #59).
  Selections are matched across sentences and case differences, the
  selected block and its section are kept when extraction omitted them,
  and grouped voices start at the selected sentence; a notice appears when
  the selection is gone.
- **Play starts at the article and skips navigation, banners and author
  lines** (issue #61). Paragraphs are ranked by article markup, length,
  count and link density, hidden content is excluded, and speech and
  highlighting use the same paragraphs. Chrome's shared article extractor
  remains the fallback when there is no clear article; this is a heuristic,
  and unusual layouts can still include unrelated text.
- **The selection bubble shows the assigned Read-from-here shortcut or
  "Not set"** (issue #62). The bubble asks the service worker for Chrome's
  current shortcuts each time it opens and stays clickable either way; a
  late reply cannot update a newer bubble.
- **The highlight no longer shifts by one character after a rebuilt
  session** (issue #66). Unwrapping sentence spans left separators in
  separate text nodes that the next text walk skipped; each affected
  parent is now normalised after all spans are removed, and the active
  highlight is rechecked after the settings read so overlapping playback
  updates cannot wrap the same text twice.
- **The page is told a session ended before the offscreen document
  closes** (issue #67). One `stopped` update now reaches the page before
  the close delay, so the finished selection's highlight is cleared before
  the next Play and a delayed duplicate cannot remove the new session's
  player.

### Changed

- **Word highlighting is on by default; the switch stays** (issue #70).
  A missing `highlightEnabled` key now means on, and off only when the
  stored value is exactly `false`. This replaces the opt-in default that
  issue #4 asked for — the owner decided people should get highlighting
  and switch it off if they want, not opt in.

373 tests, all green at baseline speed.

### Not yet tested

Not yet exercised on Windows Chrome — the owner's test machine; her retest
of this version is the release's verification round. The browser checks for
the page-side fixes used the built-in local voice plus a simulated voice
that packs two sentences per chunk, not the online voices.

## v2.2.9 — 2026-12-05

Fixes issue #42. With an ElevenLabs API key entered, PageVoice asked
ElevenLabs for a speech model ElevenLabs had already retired: the request
named `eleven_monolingual_v1`, which ElevenLabs says it removed on
2026-07-09. Every 2.2 release so far sent that model id, and no test read
the request, so the suite stayed green. PageVoice now asks for
`eleven_multilingual_v2`, the replacement ElevenLabs names in the same
notice. Nothing else about the engine changes: same voices, same route and
key header, same 2,500-character chunks (the replacement accepts 10,000).
This fix was not exercised with a live key — none is available to the build
rig, and the provider checks the key before the model, so the retired-model
failure is taken from ElevenLabs' notice rather than reproduced. A
regression test now drives the real ElevenLabs code and reads the request
it sends (it fails on the v2.2.8 sources); a live play with a key is part
of this release's verification round.
331 tests, all green at baseline speed.

### Fixed

- **ElevenLabs requests a model ElevenLabs still serves.** The request body
  carries `model_id: "eleven_multilingual_v2"` instead of the retired
  `eleven_monolingual_v1` (issue #42).

### Known issue

- **OpenAI TTS stops working on 2027-01-06.** OpenAI has deprecated `tts-1`
  (the model this extension sends) with that shutdown date. Until then the
  OpenAI engine behaves as before. What replaces it is an open decision
  (issue #43).

## v2.2.8 — 2026-11-30

Fixes issue #35. If Bing's Edge TTS connection closed cleanly before it
signalled the end of a part, PageVoice played whatever audio had arrived
and then moved on to the next part as if the part were complete, so the
rest of that part was never spoken — with no error shown. An abnormal
disconnect was already handled as a stall; a clean close was not. A close
before the end of a part is now treated as a stall: the words not yet
spoken are requested again from Bing (or spoken by the Google backup voice
when no reliable cut exists). Normal completions are unchanged.
316 tests, all green at baseline speed; the two new regression tests fail
on the v2.2.7 sources.

### Fixed

- **A connection closed before the end of a part no longer drops words.**
  `ws.onclose` before `turn.end` (after audio has started) now marks the
  part as stalled so the existing stall recovery runs, on both the
  streaming (MediaSource) and the whole-file paths (issue #35).

## v2.2.7 — 2026-11-29

Fixes issue #33. On a cold Bing Edge TTS stream the first audible word
could wait 14–40 s, and when a part ran past the 30 s backup timer the
Edge audio that had already arrived was thrown away for the Google voice.
The cause was structural: a part was played only after its whole MP3 had
been received. PageVoice now plays Edge audio as the MP3 frames arrive.
314 tests, all green at baseline speed; the new streaming, prefetch,
stall-recovery and fallback tests fail on the v2.2.6 sources.

### Changed

- **Edge TTS audio streams while it downloads.** Each part's MP3 frames are
  appended to a MediaSource as Bing sends them and playback starts at the
  first frame, so a cold part begins speaking in a few seconds instead of
  waiting for the whole stream (issue #33, option A). Browsers without
  MediaSource keep the whole-file path.
- **One part is prefetched ahead.** While a part plays, the next part's
  stream starts, so the hand-over between parts no longer waits for a cold
  connection. A prefetch that fails never interrupts the part that is
  playing; the normal Edge-loss policy applies when that part comes up.
- **A stalled stream keeps what it received.** If Bing stops sending audio
  part-way through a part, PageVoice plays what arrived, then asks Bing for
  only the words not yet spoken (the word-boundary metadata gives the cut).
  If no reliable cut exists, or the retry returns no audio, the Google
  backup voice speaks the rest and stays selected. A part that yields no
  audio at all keeps the existing rule: Google before any Edge audio has
  played, otherwise the "connection lost" stop.
- **Buffering is now visible and bounded.** Bing sends audio in bursts a
  few seconds apart, so a stream can run dry while it is still arriving. The
  status shows `Buffering…` while audio refills and the keep-alive covers
  the pause; a resume policy (pure, unit-tested in `lib/pv-stream.js`)
  waits for 6, 10, 15 and then 20 media seconds ahead after successive
  underruns — scaled by playback speed, kept between 2 and 20 seconds —
  instead of stuttering or holding until the end of the stream.

## v2.2.6 — 2026-11-29

A release-hygiene release ahead of the first Chrome Web Store submission.
Nothing about playback changes — and nothing in this release stops
contacting a host it ever contacted: the host it stops asking permission
for was never contacted by any shipped version. 287 tests, all green at
baseline speed.

### Changed

- **Removed an unused host permission.** The manifest still asked for access
  to `api.streamelements.com`, a leftover from an early Edge TTS path that
  the Bing WebSocket replaced before the first release. Chrome shows every
  host permission to the user at install, and the Web Store asks for a
  justification for each; a host the code never contacts has none. The dead
  constant and voice map that kept it looking alive are gone, and a new test
  now fails the suite whenever a host permission has no reference in shipped
  code.
- **The store-listing draft now justifies every permission and host** the
  manifest requests, for the dashboard's per-permission fields, and names a
  public privacy-policy URL to paste instead of a placeholder.

## v2.2.5 — 2026-11-29

Two defects with one cause: Chrome closes an offscreen document 30 seconds
after it stops being *audible*, and PageVoice assumed its audio document
would stay open. Both were reproduced in real Chromium 151 from the packaged
zip; the new tests fail on the v2.2.4 sources. 275 tests, all green at
baseline speed.

### Fixed

- **Playback could die during a slow fetch, stuck on "Fetching audio…"** —
  Chrome ignores digitally silent audio when deciding whether an offscreen
  document is still in use (measured: a document playing only the silent
  loop was torn down 30.4 s after its last real audio). v2.2.4 said a silent
  loop held the document open; it never did. The loop now stays silent for
  normal 1–2 s fetches and, only once a fetch has already taken 20 s, switches
  to a very quiet 30 Hz tone that Chrome does count — around the threshold of
  hearing for most adults and under the range of laptop speakers and most
  earbuds. It stops the moment real audio plays, on stop, on pause, or by
  itself after two minutes.
- **Resume did nothing after a pause longer than 30 seconds** — Chrome had
  already closed the audio document, so "resume" had no receiver: the popup
  sat on "Paused" with the controls claiming playback, and reopening it reset
  the player to "stopped". Resume now restarts the chunk that was playing in
  a fresh document (pages and queue items alike, keeping the queue cursor),
  and reopening the popup keeps a paused player paused.
- **New in-repo coverage for `background.js`** — `background.test.js` drives
  the real message router: resume across the document's lifetime, the queue
  path, the hotkey toggle, and the popup's state read.

## v2.2.4 — 2026-11-29

Edge TTS (the default engine) had been silently falling back to the Google
Translate voice after Microsoft tightened the speech endpoint: the handshake
now needs a v2 `Sec-MS-GEC` token and an Edge `User-Agent`. Found in the
round-3 real-browser smoke. 260 tests, all green at baseline speed.

### Fixed

- **Edge TTS never reached Microsoft's voices** — every "Edge" playback ran
  on the Google Translate fallback (the status said "Playing… (backup
  voice)"). The handshake URL now carries a v2 `Sec-MS-GEC` token (the token
  implementation is pinned to the reference implementation by differential
  vectors), 32-hex `ConnectionId` / `X-RequestId` ids, and the Edge
  `User-Agent` set by one static `declarativeNetRequest` rule
  (`rules/edge-tts-user-agent.json`: websocket requests to
  `speech.platform.bing.com` only). Proven in real Chromium 151 from the
  packaged zip: the handshake answers `101` and returns word-boundary
  metadata and audio; with the rule removed the handshake fails.
- **Playback could stop with an empty status during a slow fetch** — Chrome
  closes an offscreen document 30 s after its last audio, which a slow
  whole-chunk fetch can outlive. A looping silent WAV now holds the document
  open from the first fetch until the real audio takes over, and stops on
  play, stop or finish — or by itself after two minutes at most.

## v2.2.3 — 2026-11-27

Operator contribution (fikayo1, direct commit 2619ad9): fixed word
highlighting and playback speed on the real audio path, with 24 new tests
(content.test.js, offscreen.test.js). Suite 241/241.

### Fixed

- **Playback speed was not applied to cloud/local audio** — chunks were
  fetched at the speaking rate but played at 1.0x. Now fetched at 1x and
  played at `currentAudio.playbackRate` with a live `setSpeed` handler
  (clamped 0.5–3), and the highlight timer respects the active speed.
- **Highlight drift after text-node splits** — sentence-wrapping cursors
  were per-sentence, so a later sentence re-entering a node an earlier
  sentence had split mapped to the wrong offsets. Cursors are now
  session-scoped.
- Stale playback callbacks guarded by `localPlaybackId`; Edge TTS
  provider loss now reports "connection lost, press play to retry"
  instead of stalling silently.

## v2.2.2 — 2026-11-26

Operator verification round 2 (issues #19/#20/#21 fix wave). 236 tests (was
215), all green at baseline speed. Fix method per the round-2 standing
lesson: real-path evidence (real message-serialization semantics in CI +
channel smoke with recorded output), not green unit tests alone.

### Fixed

- **PDF import broken end-to-end (#20)** — both the file-pick and the
  page-level drop paths died with "No PDF data received — pick the file
  again." Root cause: `chrome.runtime.sendMessage` JSON-serializes messages,
  so the `{ buffer: ArrayBuffer }` payload arrived as a plain empty object
  and the `instanceof ArrayBuffer` check in background failed. Pure-logic
  unit tests never caught it because the real channel semantics were never
  exercised. The bytes now travel as base64 STRING chunks over a
  begin/chunk/end protocol (`lib/pv-transport.js`, 2 MiB chunks, 60 s
  session GC) on BOTH hops (sender→background and background→offscreen);
  new channel-semantics tests round-trip every message through
  `JSON.parse(JSON.stringify(msg))` — the exact semantics that broke
  v2.2.1 — and a vm smoke drives the real background.js + offscreen.js
  routers over a JSON-serializing channel end-to-end.
- **Highlighting regression (#19)** — the v2.2.1 long-range re-anchor
  (`findResyncLong`) took the FIRST 12-gram occurrence with no validation;
  on repetitive text that is routinely a wrong distant duplicate, and every
  later sentence then mapped onto it (the highlight "jumped to the wrong
  distant sentence" — worse than round 1). Resync now enumerates windowed +
  long-range candidates and validates: small jumps (≤64 chars) are trusted
  as local edits, large jumps need ≥96 chars of multi-sentence corroboration
  (or end-of-stream), the smallest validated jump wins, backward extension
  is bounded, and the DOM-walk fallback no longer borrows a distant
  sentence's identity (the highlight freezes gracefully instead). When
  nothing validates, positions stay unmapped. Regression tests reproduce
  the round-2 failure on the old code (60-sentence substitution sweep:
  58/60 sentences mapped to the wrong source sentence before, 0/60 after;
  the monotone and hidden-block tests fail there too).
- **Hotkey chip styling (#21)** — the shortcut key chips in the popup
  (`.shortcut-hints .key`) had a near-white `#e5e7eb` background clashing
  with the dark UI; the on-page read-from-here chip
  (`.pv-hint-key`) washed out to a pale background. Both are now dark
  key-caps matching the theme tokens.

### Build

- `scripts/package-zip.sh` now globs `lib/pv-*.js` (excluding colocated
  tests) instead of a hardcoded module list, and runs a new
  `scripts/verify-zip-contents.js` guard that fails the build when any
  script/style referenced by the manifest, html pages, or `importScripts`
  calls is absent from the zip. The first v2.2.2 zip silently omitted
  `lib/pv-transport.js` while `offscreen.html` referenced it — caught before
  submission; the rebuilt zip carries all 24 runtime files and the guard
  passes.

## v2.2.1 — 2026-11-26

Operator verification round 1 (issue #15 fix wave): highlight drift fix plus
two discoverability fixes. 215 tests (was 193), all green at baseline speed.

### Fixed

- **Highlight drift (#15)** — highlighting now tracks the spoken word within
  one word across speeds 0.5x–3x on both engines, and lands on the right
  sentence. Three mechanisms fixed: (1) Web Speech `onboundary` reports
  `charIndex` into the RAW sentence text — it was being fed to the
  normalized-position word counter, drifting forward past collapsed
  whitespace (new `wordOrdinalAtRawChar`); (2) Edge TTS WordBoundary events
  don't map 1:1 to whitespace tokens ("1,000" → "one" + "thousand") — the
  ordinal-based mapping shifted for the rest of the chunk (new
  position-matching `mapWordEventsToCharOffsets` +
  `charOffsetToSentenceWord`); (3) Kokoro estimates the word from the audio
  fraction — over a 2500-char multi-sentence chunk that drifted by whole
  sentences (Kokoro now chunks per sentence via `buildSentenceChunks`/
  `buildEngineChunks`). The DOM-walk↔innerText alignment also survives
  >512-char hidden-text insertions (cookie banners, collapsed accordions)
  instead of orphaning every sentence after them, and rejects false resync
  anchors on repetitive sentence tails. Regression tests written first and
  verified failing on the drift before the fix landed.

### Added

- **Read-from-here shortcut + visible hint (#16)** — `Alt+Shift+R` command
  (manifest, same handler as the context menu), a clickable
  **▶ Read from here** bubble under any selection, shortcut hints in the
  popup, and updated docs.
- **Page-level PDF drop (#17)** — dropping a PDF anywhere on the page shows
  a full-viewport overlay and imports through the same background pipeline
  as the queue view; in-page toast feedback; popup path unchanged.

## v2.2.0 — 2026-11-25

Phase 1 "daily-habit" release: five features, each shipped as its own PR with
colocated tests (193 total, all green), on top of a new test foundation.

### Added

- **Listening queue** (#9) — save any page to a persistent playlist
  (`chrome.storage.local`, schema-versioned) and play through like a podcast:
  auto-advance on natural finish, per-item resume position, reorder/remove,
  live count badge in the popup, and a ＋ save button on the page
  mini-player. The queue keeps its own place — plain page playback is
  separate.
- **Word highlighting** (#10) — opt-in karaoke-style highlighting synced to
  playback on every engine and speed: layout-safe DOM wrapping, sentence
  auto-scroll, exact word timing on Edge TTS, proportional tracking on the
  others, instant clear on opt-out.
- **Keyboard shortcuts + read-from-here** (#11) — global `Alt+Shift+P / S / Q`
  commands (rebindable at chrome://extensions/shortcuts) driving the same
  playback core as the popup, and a right-click **Read from here** on any
  paragraph or selection.
- **PDF import** (#12) — read local PDFs aloud (up to 50 MB) from the queue
  view's 📄 button or drag-and-drop. pdf.js vendored at 3.11.174 (no remote
  code, MV3-safe worker loading); clear operator-facing errors for
  encrypted, scanned-only, and oversized files.
- **Kokoro one-click detection** (#13) — optional self-hosted Kokoro TTS at
  `127.0.0.1:8881`: live status in settings, dynamic voice list from the
  server, a two-step setup guide, and graceful fallback to browser voices
  when the server is down.
- **Test foundation** (#8) — `node --test` runner wired into `npm test` and
  CI; pure logic extracted into `lib/` modules with colocated suites
  (pv-utils, pv-queue, pv-highlight, pv-shortcuts, pv-pdf, pv-kokoro).

### Fixed

- Kokoro queue items now auto-advance like every other engine (the finish
  marker was not being matched).
- A dead Kokoro server no longer stalls playback for 60 s — the probe fails
  fast and playback falls back to local voices with a clear notice.
- A failed PDF.js script load no longer bricks later imports until reload
  (cached rejected promise now resets).

### Notes

- Manifest 2.1.0 → 2.2.0; full regression green (193/193 tests, CI).
- `scripts/package-zip.sh` builds the Chrome Web Store upload zip.

## v2.1.0

Initial public groundwork: article extraction, five TTS engines (Edge TTS,
OpenAI, ElevenLabs, browser local, StreamElements), offscreen audio that
survives popup close, floating mini-player, MIT license, privacy policy, and
the store-listing draft.
