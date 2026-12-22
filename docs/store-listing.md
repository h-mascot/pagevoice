# Chrome Web Store Listing — Draft

Everything needed for the first submission. Owner account actions marked
**[human]**. Target version: **v2.2.11** (the newest entry in CHANGELOG.md).
Every version named in this draft — this line, the zip name, the release tag —
has to match `manifest.json`: `scripts/package-zip.sh` refuses to build the
upload zip while it does not.

## Store account prerequisites **[human]**

- [ ] Register Chrome Web Store developer account — one-time **$5 fee**
- [ ] Enable **2-Step Verification** on that Google account (required before
      publishing)
- [ ] Decide publisher display name (suggest: `Henry Mascot` or `PageVoice`)

## Listing identity

- **Name:** PageVoice — Read Articles Aloud
- **Summary** (≤132 chars):
  `Read articles and PDFs aloud. Queue pages like a podcast, follow word-by-word. Free voices or premium — bring your own key.`
- **Category:** Productivity → Accessibility
- **Language:** English

## Detailed description

PageVoice turns any article, blog post, or documentation page into audio you
can listen to while you do something else.

CHOOSE YOUR VOICE
• Browser Local — built-in OS voices. Free, offline, no key, nothing leaves
  your device.
• Edge TTS — natural neural voices, free, no account needed.
• OpenAI TTS — premium voices with your own API key.
• ElevenLabs — lifelike voices with your own API key.
• Kokoro — self-hosted on your own machine; free, private, one-click setup
  (optional; see the repo's kokoro-setup guide).

WHY PEOPLE USE IT
• Catch up on reading while commuting, cooking, or at the gym
• Give your eyes a break from screens
• Supports dyslexia, low vision, and ADHD reading workflows
• Works on documentation, wikis, long-form journalism, and blogs

FEATURES
• Smart article extraction — grabs the article, skips nav and clutter
• Listening queue — save pages and play through like a podcast, with
  auto-advance and per-item resume
• Word highlighting (on by default, toggle in Settings) — follow along karaoke-style, in sync across
  engines and speeds
• PDF import — read local PDFs aloud right in the queue (text-layer PDFs);
  drop a PDF onto the page itself, or onto the queue view
• Playback that survives closing the popup (offscreen audio)
• Keyboard shortcuts — play/pause, stop, and save-to-queue without opening
  the popup (defaults Alt+Shift+P / S / Q, rebindable at
  chrome://extensions/shortcuts)
• Read from here — select text and use the hint bubble or Alt+Shift+R, or
  right-click a paragraph, to start listening at that point
• Speed control from 0.5x to 3x
• Floating mini-player on the page
• Settings and voices persist across sessions
• Private by design: no accounts, no analytics, no telemetry. Text only ever
  goes to the TTS engine YOU pick — and with local voices it never leaves
  your device.

Bring your own API key for paid engines — PageVoice never proxies or resells
voice minutes.

PRIVACY
See PRIVACY.md in the repository. No data collection, no tracking.

## Screenshots (1280x800 or 640x400) — to capture **[human or agent]**

1. Popup open on a long article, engine selector visible
2. Listening queue view with several saved items + the 📄 PDF import button
3. Article mid-read with word highlighting on the active sentence
4. Floating mini-player mid-article with play/pause controls
5. Settings view with API key field + voice dropdown
6. Optional: dark-mode variant

## Privacy tab answers (developer dashboard)

The dashboard makes the account holder certify these; they are drafted here
to match `PRIVACY.md` exactly. Re-check every line if the manifest changes.

- **Single purpose:** Read web article text aloud using the text-to-speech
  engine the user selects.
- **Website content:** Yes — the extension reads the content of the page the
  user is on, only when the user triggers reading. With a cloud voice (Edge
  TTS, OpenAI, ElevenLabs) the text of what you asked it to read is sent to
  that provider to be turned into audio; with Browser Local or Kokoro it
  never leaves the device.
- **Authentication information:** Yes, limited — if the user enters an
  OpenAI or ElevenLabs API key, it is stored in the browser and sent only to
  the provider that issued it. PageVoice has no accounts of its own.
- **Data sold / transferred to third parties / used for unrelated
  purposes:** No to all. Text goes to the chosen voice provider only to
  produce the audio the user asked for — the single purpose, not an
  unrelated transfer.
- **Remote code:** None. Every library the extension runs ships inside the
  package (pdf.js, pinned).
- **Privacy policy URL:** https://github.com/h-mascot/pagevoice/blob/main/PRIVACY.md
  — the public repository (visibility verified 2026-11-29). The raw view,
  https://raw.githubusercontent.com/h-mascot/pagevoice/main/PRIVACY.md,
  answered HTTP 200 with the policy. Paste one of these; the earlier note
  "link the rendered PRIVACY.md" was never a URL the form accepts.

## Permission justifications (Privacy practices → each permission)

One entry per permission, written for the justification box the dashboard
shows next to it. Two tests keep this list and `manifest.json` in step:

- `scripts/check-store-listing.js` — run first by `scripts/package-zip.sh`,
  and against the real files in `npm test` — fails while any permission or
  host in the manifest has no bold entry below, so a new permission ships
  with its justification or not at all.
- `manifest.test.js` — fails `npm test` while a host permission has no
  reference in the shipped code, so an entry here never justifies a host the
  extension no longer contacts.

- **`storage`** — Remembers settings (engine, voice, speed, highlighting),
  the listening queue and the text being read so playback survives the popup
  closing; if the user enters an OpenAI/ElevenLabs API key it is kept here.
  Nothing leaves the browser through this API.
- **`activeTab`** — Reads the article text of the tab the user is on, only
  after they click the toolbar button, press a shortcut or pick the menu
  item.
- **`scripting`** — Injects the extension's own content script into the
  active tab to extract the article and show the floating player. It is a
  no-op when the script is already on the page; it matters on tabs opened
  before the extension was installed or reloaded. The file ships in the
  package; no remote code.
- **`tabs`** — Reads the URL and title of the current tab to label items
  saved to the listening queue (including via the Alt+Shift+Q shortcut and
  auto-advance, when no popup is open) and to send play/pause/highlight
  messages to the page.
- **`offscreen`** — Opens the extension's own offscreen document to play
  audio and extract PDF text after the popup closes (Manifest V3 service
  workers cannot play audio).
- **`contextMenus`** — Adds the "Read from here" item to the page's
  right-click menu.
- **`declarativeNetRequestWithHostAccess`** — Exactly one static rule
  (`rules/edge-tts-user-agent.json`) that sets an Edge `User-Agent` on the
  WebSocket requests PageVoice itself makes to `speech.platform.bing.com`;
  Microsoft rejects the handshake without it and a page cannot set
  WebSocket headers. It blocks nothing and never touches a website's own
  requests.
- **Host `https://speech.platform.bing.com/*` and
  `wss://speech.platform.bing.com/*`** — Edge TTS (default voice): sends the
  text the user asked to read to Microsoft's speech endpoint and receives
  audio. The `wss` pattern covers the WebSocket; `https` patterns do not.
- **Host `https://translate.google.com/*`** — Backup voice when the Edge
  endpoint is unreachable: the same text goes to Google Translate's
  text-to-speech endpoint. The popup says "(backup voice)" while it is in
  use.
- **Host `https://api.openai.com/*`** — OpenAI TTS, only if the user selects
  it and enters their own API key.
- **Host `https://api.elevenlabs.io/*`** — ElevenLabs, only if the user
  selects it and enters their own API key.
- **Host `http://127.0.0.1:8881/*`** — Optional self-hosted Kokoro server on
  the user's own machine; nothing is sent there unless the user selects
  Kokoro.
- **Host `<all_urls>`** — the content script that extracts the article and
  shows the floating player, on whatever page the user is reading; it acts
  only on user action (see Review risk notes).

## Review risk notes

- The `<all_urls>` content script (needed for the floating player) triggers
  slower review and a justification prompt. Justification: "The extension
  must extract article text and show a floating player on whatever page the
  user is reading; it activates only on user action."
- Review typically completes within a few days; can stretch to weeks.
- After approval you have 30 days to publish.

## Upload package

- [ ] Zip for this submission: `dist/pagevoice-2.2.11.zip` — `bash scripts/package-zip.sh`
      from a clean checkout of the `v2.2.11` tag. It holds the extension's
      runtime files only (no tests, docs or dev tooling). After any release
      newer than the one named here, rebuild and update this draft first; a
      zip that predates a fix re-submits the defect.
- [ ] Or download the same build: the `v2.2.11` GitHub release asset
      (`pagevoice-2.2.11.zip` under Releases) — the same runtime files as a
      local build of this version. (Zip containers can differ in timestamps;
      compare the `unzip -l` file list and sizes.) Prefer the local build
      when the file lists differ; that means the draft is behind the
      manifest.

## Post-submission checklist

- [ ] Verify listing renders correctly in incognito preview
- [ ] Test the "installed from store" build end-to-end (not just unpacked)
- [ ] Mirror listing to Edge Add-ons (same Chromium package)
