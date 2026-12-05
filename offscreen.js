/**
 * offscreen.js — PageVoice Offscreen Document (v2)
 *
 * Handles ALL audio playback:
 *   - Edge TTS  (free, Bing WebSocket + Google Translate TTS backup, default)
 *   - OpenAI TTS (API key, REST)
 *   - ElevenLabs  (API key, REST)
 *   - Browser Local TTS (SpeechSynthesis)
 *
 * Also handles PDF text extraction (issue #5) with the vendored pdf.js
 * (vendor/pdfjs, pinned 3.11.174), lazy-loaded here on first import so
 * ordinary playback never pays the parse cost.
 *
 * Lives as a persistent hidden HTML page so audio continues when popup closes.
 * Communicates exclusively with background.js via chrome.runtime.sendMessage.
 */

const DEFAULT_ELEVENLABS_KEY = "";
// KOKORO_BASE_URL + probe helpers live in lib/pv-kokoro.js (loaded first
// by offscreen.html); the 60s TTS request timeout stays here — synthesis
// of a large chunk legitimately takes seconds, unlike the fast probe.
const KOKORO_REQUEST_TIMEOUT_MS = 60000;
const EDGE_STREAM_WATCHDOG_MS = 15000;

// ─── Playback state ───────────────────────────────────────────────────────────

let currentAudio    = null;
let isStopped       = false;
let isPaused        = false;
let currentState    = "stopped";
let currentStatus   = "";
let statusBeforePause = "";
let playbackSpeed   = 1;
let localHighlightTimer = null;
const activeEdgeStreams = new Set();
let activeAudioCleanup = null;

// ─── PDF import — vendored pdf.js, lazy-loaded (issue #5) ────────────────────
//
// background transfers the PDF bytes here in base64 CHUNKS (pdf-extract-begin
// / pdf-extract-chunk / pdf-extract-end — the same lib/pv-transport.js
// protocol the popup/content senders use, because this hop JSON-serializes
// messages exactly like the sender→background hop: an ArrayBuffer payload
// does not survive it, which is how v2.2.1's { buffer } transfer died);
// extraction logic itself is lib/pv-pdf.js (unit-tested in
// Node against the same vendored files). Load order matters: the worker
// script must define globalThis.pdfjsWorker BEFORE pdf.min.js evaluates —
// pdf.js then runs its worker on the main thread of this document, so no
// `new Worker` and no workerSrc fetch ever happen (MV3-safe; see
// vendor/pdfjs/VENDOR.md). ~1.5 MB of parse only happens on first import.

let _pdfJsLoad = null;

function loadScriptOnce(src) {
  return new Promise((resolve, reject) => {
    const el = document.createElement("script");
    el.src = chrome.runtime.getURL(src);
    el.onload = () => resolve();
    el.onerror = () => reject(new Error("Failed to load " + src));
    document.head.appendChild(el);
  });
}

let _pvStreamLoad = null;
async function ensureEdgeStreamPolicy() {
  if (typeof globalThis !== "undefined" && typeof globalThis.shouldResumeEdgeStream === "function") {
    return globalThis.shouldResumeEdgeStream;
  }
  if (typeof document?.createElement !== "function") return null;
  if (!_pvStreamLoad) _pvStreamLoad = loadScriptOnce("lib/pv-stream.js");
  try { await _pvStreamLoad; }
  catch (error) { _pvStreamLoad = null; throw error; }
  return typeof globalThis.shouldResumeEdgeStream === "function"
    ? globalThis.shouldResumeEdgeStream : null;
}

function ensurePdfJs() {
  if (window.pdfjsLib && window.pdfjsWorker) return Promise.resolve(window.pdfjsLib);
  if (!_pdfJsLoad) {
    _pdfJsLoad = (async () => {
      try {
        await loadScriptOnce("vendor/pdfjs/legacy/build/pdf.worker.min.js");
        await loadScriptOnce("vendor/pdfjs/legacy/build/pdf.min.js");
        if (!window.pdfjsLib || !window.pdfjsWorker) {
          throw new Error("pdf.js globals missing after script load");
        }
        return window.pdfjsLib;
      } catch (err) {
        _pdfJsLoad = null; // allow a retry on the next import (script load
                           // failure included — a cached rejected promise
                           // would brick every later import until reload)
        throw err;
      }
    })();
  }
  return _pdfJsLoad;
}

// In-flight extraction sessions (issue #20 chunked transport):
// id → { session, timer }. A 60 s idle GC drops sessions whose sender
// (the background import flow) died before pdf-extract-end.
const _pdfExtractSessions = new Map();
let _pdfExtractSeq = 0;
const PDF_EXTRACT_SESSION_MS = 60_000;

async function extractPdfOffscreen(data) {
  let lib;
  try {
    lib = await ensurePdfJs();
  } catch (_) {
    return { ok: false, code: "load-failed", error: PDF_ERRORS["load-failed"] };
  }
  return extractPdfText(lib, data, {
    onProgress: (page, total) => {
      // Best-effort progress for the popup (it may already be closed —
      // background completes the import either way).
      chrome.runtime.sendMessage({
        target:  "popup",
        type:    "pdfImportProgress",
        payload: { page, total },
      }).catch(() => {});
    },
  });
}

// ─── Message Router ───────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.target !== "offscreen") return false;

  (async () => {
    switch (message.type) {

      case "play": {
        isStopped = false;
        isPaused  = false;
        localPlaybackId++;
        resetHighlight(); // a fresh play re-emits highlight events from the top
        const { text, engine, voice, speed, apiKey } = message.payload;
        playbackSpeed = Number(speed) || 1;
        // Listening-queue resume: 0-based index of the first chunk to play.
        const startChunk = Number.isFinite(message.payload?.startChunk)
          ? message.payload.startChunk
          : 0;

        // Fire-and-forget — state updates are pushed to background
        switch (engine) {
          case "edge":       speakWithEdgeTTS(text, voice, speed, startChunk);       break;
          case "openai":     speakWithOpenAI(text, voice, speed, apiKey, startChunk); break;
          case "elevenlabs": speakWithElevenLabs(text, voice, speed, apiKey, startChunk); break;
          case "kokoro":     speakWithKokoro(text, voice, speed, startChunk);        break;
          default:           speakWithLocalTTS(text, voice, speed, startChunk);      break;
        }
        sendResponse({ ok: true });
        break;
      }

      case "pause": {
        isPaused = true;
        statusBeforePause = currentStatus;
        // A paused player must let Chrome close the document again (resume
        // knows how to restart it); a loop left running would escalate to the tone.
        stopKeepAlive();
        if (currentAudio) { currentAudio.pause(); }
        else if (typeof speechSynthesis !== "undefined") { speechSynthesis.pause(); }
        reportState("paused", "Paused");
        sendResponse({ ok: true });
        break;
      }

      case "resume": {
        isPaused = false;
        let audioResume = null;
        let hasAudioHook = false;
        if (currentAudio) {
          const resume = currentAudio.__pvResume;
          hasAudioHook = typeof resume === "function";
          const playing = typeof resume === "function" ? resume() : currentAudio.play();
          audioResume = playing;
          if (playing && typeof playing.catch === "function") playing.catch(() => {});
        }
        else if (typeof speechSynthesis !== "undefined") { speechSynthesis.resume(); }
        if (audioResume?.held) reportState("playing", audioResume.status || "Buffering…");
        else if (!currentAudio || !hasAudioHook || !currentAudio.__pvResumeReportsState) {
          reportState("playing", statusBeforePause || currentStatus);
        }
        sendResponse({ ok: true });
        break;
      }

      case "stop": {
        isStopped = true;
        localPlaybackId++;
        if (localHighlightTimer) clearInterval(localHighlightTimer);
        localHighlightTimer = null;
        stopKeepAlive();
        for (const stream of [...activeEdgeStreams]) {
          try { stream.cancel(); } catch (_) {}
        }
        if (activeAudioCleanup) {
          try { activeAudioCleanup(); } catch (_) {}
        }
        if (currentAudio) { currentAudio.pause(); currentAudio = null; }
        if (typeof speechSynthesis !== "undefined") { speechSynthesis.cancel(); }
        sendResponse({ ok: true });
        break;
      }

      case "setSpeed": {
        const rate = Number(message.payload?.speed);
        if (Number.isFinite(rate) && rate >= 0.5 && rate <= 3) {
          playbackSpeed = rate;
          if (currentAudio) {
            currentAudio.playbackRate = rate;
            if (typeof currentAudio.__pvSpeedChange === "function") currentAudio.__pvSpeedChange();
          }
          sendResponse({ ok: true });
        } else {
          sendResponse({ ok: false });
        }
        break;
      }

      // ── PDF text extraction (issue #5; chunked transport issue #20) ────
      // background transfers the bytes in base64 chunks over the same
      // begin/chunk/end protocol the popup/content senders use (this hop
      // JSON-serializes messages the same way — an ArrayBuffer does not
      // survive it). Assembled bytes are byte-verified before extraction.
      // Per-page progress is pushed separately as pdfImportProgress → popup.
      case "pdf-extract-begin": {
        if (!isValidPdfTransportBegin(message.payload)) {
          sendResponse({ ok: false, code: "invalid", error: "No PDF data received." });
          break;
        }
        const id = `pdf-extract-${++_pdfExtractSeq}-${Date.now()}`;
        const s = makePdfTransportSession();
        s.expectedTotal = message.payload.totalBytes;
        s.expectedCount = message.payload.chunkCount;
        _pdfExtractSessions.set(id, {
          session: s,
          timer: setTimeout(() => _pdfExtractSessions.delete(id), PDF_EXTRACT_SESSION_MS),
        });
        sendResponse({ ok: true, sessionId: id });
        break;
      }
      case "pdf-extract-chunk": {
        const entry = _pdfExtractSessions.get(message.payload?.sessionId);
        if (!entry) {
          sendResponse({ ok: false, error: "extraction session expired" });
          break;
        }
        if (!pdfSessionAddChunk(entry.session, message.payload)) {
          clearTimeout(entry.timer);
          _pdfExtractSessions.delete(message.payload.sessionId); // bad chunk — drop the session
          sendResponse({ ok: false, error: "bad chunk" });
          break;
        }
        sendResponse({ ok: true, received: entry.session.received });
        break;
      }
      case "pdf-extract-end": {
        const entry = _pdfExtractSessions.get(message.payload?.sessionId);
        if (!entry) {
          sendResponse({ ok: false, code: "invalid", error: "No PDF data received." });
          break;
        }
        clearTimeout(entry.timer);
        _pdfExtractSessions.delete(message.payload.sessionId);
        const bytes = pdfSessionAssemble(
          entry.session,
          entry.session.expectedTotal,
          entry.session.expectedCount
        );
        if (!bytes) {
          sendResponse({ ok: false, code: "invalid", error: "No PDF data received." });
          break;
        }
        sendResponse(await extractPdfOffscreen(bytes));
        break;
      }

      default:
        sendResponse({ ok: false, error: "Unknown message type" });
    }
  })();

  return true;
});

// ─── State Reporter ───────────────────────────────────────────────────────────

function reportState(state, statusText, extra = {}) {
  currentState  = state;
  currentStatus = statusText;
  // A stopped player must let Chrome close the document again.
  if (state === "stopped") stopKeepAlive();
  chrome.runtime.sendMessage({
    target: "background",
    type:   "stateUpdate",
    payload: { state, statusText, ...extra },
  }).catch(() => {});
}

// ─── Offscreen keep-alive ─────────────────────────────────────────────────────
//
// Chrome closes an AUDIO_PLAYBACK offscreen document 30 s after its last
// AUDIBLE audio (see lib/pv-utils.js: a silent stream does not count — it was
// measured, the document was torn down anyway). Cloud engines fetch a WHOLE
// chunk before the first sample, and on a slow network that fetch can outlive
// the window; the document and the playback then die mid-fetch behind a dead
// status.
//
// The loop therefore starts silent — normal 1–2 s fetch gaps have nothing to
// hear — and switches to a 30 Hz tone (below the threshold of hearing for
// most people and under the range of most speakers, but counted by Chrome)
// only after KEEP_ALIVE_ESCALATE_MS of silence in the same gap. Best-effort
// throughout: nothing here may break playback if Audio is unavailable, and
// the loop is time-bounded so it can never outlive the fetch it protects.

let keepAliveAudio         = null;
let keepAliveSilentUrl     = null;
let keepAliveToneUrl       = null;
let keepAliveTimer         = null; // hard cap for one silent period
let keepAliveEscalateTimer = null; // silent → tone, once per silent period

// Longest engine request cap is 60 s (Kokoro). If an engine loop ever dies
// between starting a fetch and playing or reporting a stop, the loop stops by
// itself here and Chrome can close the document again.
const KEEP_ALIVE_MAX_MS = 120000;

// Chrome's teardown fires 30 s after the document goes inaudible. Escalating
// at 20 s leaves Chrome's audibility detection a comfortable margin.
const KEEP_ALIVE_ESCALATE_MS = 20000;

function startKeepAlive(reason = "fetch") {
  if (isStopped) return;
  // A buffering media element is still the active player, but Chrome marks
  // the document inaudible while it waits for more bytes. The explicit
  // buffering reason is the only path allowed to start the helper alongside
  // a currently-playing element.
  if (currentAudio && !currentAudio.paused && reason !== "buffering") return;
  try {
    if (!keepAliveAudio) {
      keepAliveAudio      = new Audio(URL.createObjectURL(new Blob([silentWavBytes(2)], { type: "audio/wav" })));
      keepAliveAudio.loop = true;
      keepAliveSilentUrl  = keepAliveAudio.src;
    }
    if (keepAliveTimer) clearTimeout(keepAliveTimer);
    keepAliveTimer = setTimeout(stopKeepAlive, KEEP_ALIVE_MAX_MS);
    // One escalation per silent period: a second chunk fetched inside the
    // same gap must not restart the countdown.
    if (keepAliveEscalateTimer === null && keepAliveAudio.src === keepAliveSilentUrl) {
      keepAliveEscalateTimer = setTimeout(escalateKeepAlive, KEEP_ALIVE_ESCALATE_MS);
    }
    const playing = keepAliveAudio.play();
    if (playing && typeof playing.catch === "function") playing.catch(() => {});
  } catch (_) { stopKeepAlive(); }
}

function escalateKeepAlive() {
  keepAliveEscalateTimer = null;
  if (!keepAliveAudio || keepAliveAudio.src !== keepAliveSilentUrl) return;
  if (isStopped || (currentAudio && !currentAudio.paused)) return;
  try {
    if (!keepAliveToneUrl) {
      keepAliveToneUrl = URL.createObjectURL(new Blob([keepAliveToneWavBytes(2)], { type: "audio/wav" }));
    }
    keepAliveAudio.src = keepAliveToneUrl;
    const playing = keepAliveAudio.play();
    if (playing && typeof playing.catch === "function") playing.catch(() => {});
  } catch (_) { /* best effort: playback must not depend on this */ }
}

function stopKeepAlive() {
  if (keepAliveTimer) { clearTimeout(keepAliveTimer); keepAliveTimer = null; }
  if (keepAliveEscalateTimer !== null) { clearTimeout(keepAliveEscalateTimer); keepAliveEscalateTimer = null; }
  if (!keepAliveAudio) return;
  try {
    keepAliveAudio.pause();
    // The next silent period starts silent again.
    if (keepAliveSilentUrl && keepAliveAudio.src !== keepAliveSilentUrl) keepAliveAudio.src = keepAliveSilentUrl;
  } catch (_) {}
}

// ─── Highlight reporting (issue #4) ──────────────────────────────────────────
//
// Word/sentence highlight events are high-frequency and deliberately do NOT
// flow through reportState (they would flood chrome.storage.session). They
// go straight to background.js, which forwards them to the active tab's
// content script. Payload: { engine, sentence, word } where `sentence` is
// the 0-based GLOBAL sentence index (over the whole article, as segmented
// by splitIntoSentences on the same text content.js extracted) and `word`
// is the 0-based word index inside that sentence. Events are deduped by
// (engine, sentence, word); the key resets on every new play message so a
// replay re-emits from the top.

let _lastHighlightKey = "";

function resetHighlight() {
  _lastHighlightKey = "";
}

function reportHighlight(engine, chunk, localSentence, word) {
  const base = typeof chunk?.sentenceStart === "number" ? chunk.sentenceStart : null;
  if (base === null) return;
  const sentence = base + Math.max(0, Math.floor(localSentence || 0));
  const key = `${engine}:${sentence}:${word}`;
  if (key === _lastHighlightKey) return;
  _lastHighlightKey = key;
  chrome.runtime.sendMessage({
    target: "background",
    type:   "highlightUpdate",
    payload: { engine, sentence, word },
  }).catch(() => {});
}

// Build the onTime(mediaTimeSec, durationSec) callback for an audio chunk.
// Word events (Edge TTS Bing path) give exact word timing; otherwise the
// position is estimated proportionally from the audio element's media
// position. Both are anchored to MEDIA time (currentTime), so highlighting
// stays in sync at any playbackRate (0.5x–3x) — currentTime reaches a
// word's media offset at the same media position regardless of rate.
//
// Issue #15: the event → word mapping is POSITION-based, not ordinal-based.
// Bing WordBoundary events do not map 1:1 to whitespace tokens (numbers
// expand: "1,000" → "one" + "thousand"), so counting events shifted the
// ordinal for the rest of the chunk. Each event's spoken text is matched
// into the chunk text (monotone cursor); the matched offset then resolves
// to sentence + word. Unmatched events inherit the last matched offset.
// The fraction path (no metadata) estimates the word from the media
// fraction — per-sentence kokoro chunks keep that estimate inside the
// sentence actually playing.
function makeHighlightTracker(engine, chunk, wordEvents) {
  const sentences = splitIntoSentences(chunk.text);
  const starts = sentenceStartOffsets(sentences);
  // Bing metadata arrives interleaved with audio. Recompute lazily only when
  // the array grows; this keeps every already-mapped event stable while
  // allowing a tracker created before the first metadata frame to catch up.
  let mappedEventCount = -1;
  let eventOffsets = null;
  const sourceText = typeof chunk?.highlightSourceText === "string"
    ? chunk.highlightSourceText
    : chunk.text;
  const sourceSentences = splitIntoSentences(sourceText);
  const sourceStarts = sentenceStartOffsets(sourceSentences);
  const sourceCharOffset = Math.max(0, Math.floor(Number(chunk?.highlightCharOffset) || 0));

  const refreshEventOffsets = () => {
    if (!Array.isArray(wordEvents)) return null;
    if (mappedEventCount !== wordEvents.length) {
      eventOffsets = mapWordEventsToCharOffsets(chunk.text, wordEvents);
      mappedEventCount = wordEvents.length;
    }
    return eventOffsets;
  };

  return (mediaTimeSec, durationSec) => {
    if (isStopped) return;
    let sw = null;
    const currentOffsets = refreshEventOffsets();
    if (currentOffsets && currentOffsets.length > 0) {
      const ordinal = wordOrdinalAtMediaTime(wordEvents, mediaTimeSec);
      const off = ordinal >= 0 && ordinal < currentOffsets.length ? currentOffsets[ordinal] : -1;
      sw = off >= 0
        ? charOffsetToSentenceWord(sourceSentences, sourceStarts, sourceCharOffset + off)
        : null;
    } else if (Number.isFinite(durationSec) && durationSec > 0) {
      const fraction = Math.min(1, Math.max(0, mediaTimeSec / durationSec));
      const off = sourceCharOffset + fractionToCharOffset(chunk.text, fraction);
      sw = charOffsetToSentenceWord(sourceSentences, sourceStarts, off);
    } else {
      return; // duration not known yet — wait for the next timeupdate
    }
    if (sw) reportHighlight(engine, chunk, sw.sentence, sw.word);
  };
}

// ─── Shared audio player ──────────────────────────────────────────────────────

// onTime, when provided, receives (mediaTimeSec, durationSec) on every
// audio timeupdate — used by the highlighting trackers (issue #4). Optional
// onPlaying/onEnded hooks expose actual media lifecycle without changing the
// long-standing three-argument seam used by tests and other engines.
function playAudioBlob(blob, playbackRate = 1.0, onTime = null, onPlaying = null, onEnded = null) {
  return new Promise((resolve, reject) => {
    if (isStopped) { resolve(); return; }
    // The real audio takes over the document's AUDIO_PLAYBACK justification.
    stopKeepAlive();
    const url      = URL.createObjectURL(blob);
    const audio    = new Audio(url);
    const safeRate = clampAudioRate(playbackRate);

    audio.defaultPlaybackRate = safeRate;
    audio.playbackRate        = safeRate;
    currentAudio = audio;

    let settled = false;
    let cleaned = false;
    let started = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      audio.ontimeupdate = null;
      audio.onwaiting = null;
      audio.onplaying = null;
      audio.onpause = null;
      audio.onended = null;
      audio.onerror = null;
      audio.__pvResume = null;
      audio.__pvResumeReportsState = false;
      try { audio.pause(); } catch (_) {}
      URL.revokeObjectURL(url);
      if (currentAudio === audio) currentAudio = null;
      if (activeAudioCleanup === abortPlayback || activeAudioCleanup === cleanup) activeAudioCleanup = null;
    };
    const abortPlayback = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    activeAudioCleanup = abortPlayback;

    const startPlayback = () => {
      if (started || isPaused || isStopped) return;
      started = true;
      const playing = audio.play();
      if (playing && typeof playing.catch === "function") playing.catch((error) => {
        if (error?.name === "AbortError" && (isPaused || isStopped)) return;
        if (settled) return;
        cleanup();
        settled = true;
        reject(error);
      });
      return playing;
    };
    audio.__pvResume = startPlayback;
    audio.__pvResumeReportsState = typeof onPlaying === "function";

    if (onTime) {
      audio.ontimeupdate = () => {
        try { onTime(audio.currentTime, audio.duration); } catch (_) {}
      };
    }
    audio.onwaiting = () => {
      if (isPaused || isStopped) return;
      startKeepAlive("buffering");
    };
    audio.onplaying = () => {
      if (isPaused || isStopped) return;
      stopKeepAlive();
      try { if (typeof onPlaying === "function") onPlaying(audio); } catch (_) {}
    };
    audio.onpause = () => stopKeepAlive();

    audio.onended = () => {
      if (settled) return;
      try { if (typeof onEnded === "function") onEnded(Number(audio.currentTime) || 0, audio); } catch (_) {}
      stopKeepAlive();
      settled = true;
      cleanup();
      resolve();
    };
    audio.onerror = () => {
      if (settled) return;
      cleanup();
      settled = true;
      reject(new Error("Audio playback error"));
    };
    startPlayback();
  });
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`);
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function readResponseError(res) {
  const fallback = [res.statusText, `HTTP ${res.status}`].filter(Boolean).join(": ");

  try {
    const raw = (await res.text()).trim();
    if (!raw) return fallback;

    try {
      const data = JSON.parse(raw);
      const code = [
        data?.error?.code,
        data?.error?.type,
        data?.detail?.status,
        data?.code,
      ].find((value) => typeof value === "string" && value.trim());
      const message = [
        data?.error?.message,
        data?.detail?.message,
        data?.message,
        typeof data?.detail === "string" ? data.detail : "",
      ].find((value) => typeof value === "string" && value.trim());

      if (code && message && !message.toLowerCase().includes(code.toLowerCase())) {
        return `${code}: ${message}`;
      }
      return message || code || raw;
    } catch {
      return raw;
    }
  } catch {
    return fallback;
  }
}

// ─── Edge TTS (Bing WebSocket primary, Google Translate TTS backup) ─────────
//
// Primary protocol reference: https://github.com/rany2/edge-tts
// wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1
// ?TrustedClientToken=6A5AA1D4EAFF4E9FB37E23D68491D6F4&ConnectionId=<UUID>
//   &Sec-MS-GEC=<v2 token>&Sec-MS-GEC-Version=2-143.0.3650.75
//
// Since 2026-10-12 Microsoft answers that handshake with HTTP 403 unless the
// URL carries a v2 Sec-MS-GEC token AND the User-Agent looks like Edge. The
// token comes from edgeSynthWsUrl() (lib/pv-utils.js); the User-Agent is set
// by the static declarativeNetRequest rule rules/edge-tts-user-agent.json
// (pages cannot set WebSocket headers themselves; the manifest grants the
// host-scoped declarativeNetRequestWithHostAccess permission, verified
// sufficient in Chromium 151 — see manifest.test.js). ConnectionId and
// X-RequestId must be 32-hex UUIDs (mkConnectionId) — a 36-char id passes
// the handshake and then gets a 1002 protocol error. Without any of these,
// every "Edge" playback silently ran on the Google Translate fallback.

const EDGE_TOKEN  = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_WS_URL = `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=${EDGE_TOKEN}`;

// Pure logic (XML escaping, speed clamps,
// prosody conversion, sentence splitting, text chunking) lives in
// lib/pv-utils.js — loaded by offscreen.html BEFORE this file, so its
// top-level declarations are globals here and unit-testable in Node.

function mkConnectionId() {
  // UUIDv4 without dashes (32 hex) — the shape the Edge client and the
  // edge-tts reference send for ConnectionId / X-RequestId. The old 36-char
  // id passes the handshake but gets a 1002 protocol error after the ssml
  // frame (seen 2026-11-28), which reads as "no audio received".
  return "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx".replace(/x/g, () =>
    Math.floor(Math.random() * 16).toString(16)
  );
}

function isoNow() {
  return new Date().toISOString();
}

function edgeConfigMsg() {
  return (
    `X-Timestamp:${isoNow()}\r\n` +
    `Content-Type:application/json; charset=utf-8\r\n` +
    `Path:speech.config\r\n\r\n` +
    JSON.stringify({
      context: {
        synthesis: {
          audio: {
            metadataoptions: {
              sentenceBoundaryEnabled: "false",
              wordBoundaryEnabled:     "true",
            },
            outputFormat: "audio-24khz-48kbitrate-mono-mp3",
          },
        },
      },
    })
  );
}

function edgeSsmlMsg(requestId, voiceName, text, speedRate) {
  // Convert numeric speed (1.0) to Edge TTS prosody rate (+0%, +50%, -25%, etc.)
  const rateStr = speedToProsodyRate(speedRate);
  const ssml = [
    `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>`,
    `<voice name='${voiceName}'>`,
    `<prosody rate='${rateStr}'>${escapeXml(text)}</prosody>`,
    `</voice></speak>`,
  ].join("");

  return (
    `X-RequestId:${requestId}\r\n` +
    `Content-Type:application/ssml+xml\r\n` +
    `X-Timestamp:${isoNow()}\r\n` +
    `Path:ssml\r\n\r\n` +
    ssml
  );
}

// Voice → Google Translate language code mapping
const EDGE_GTTS_LANG_MAP = {
  "en-GB-SoniaNeural":   "en-GB",
  "en-GB-RyanNeural":    "en-GB",
  "en-US-JennyNeural":   "en-US",
  "en-US-GuyNeural":     "en-US",
  "en-AU-NatashaNeural": "en-AU",
  "en-AU-WilliamNeural": "en-AU",
  "en-US-AriaNeural":    "en-US",
};

// Synthesise via Google Translate TTS (free, no auth, ~200 char limit per request)
// For longer text, we split into small chunks and concatenate the blobs
async function edgeTTSChunkViaGoogle(voiceName, text) {
  const lang = EDGE_GTTS_LANG_MAP[voiceName] || "en-GB";
  // Split text into ~180 char sentence-aware chunks for Google's limit
  const miniChunks = [];
  const sentences = splitIntoSentences(text);
  let current = "";
  for (const s of sentences) {
    const next = current ? `${current} ${s}` : s;
    if (next.length > 180) {
      if (current) miniChunks.push(current.trim());
      current = s;
    } else {
      current = next;
    }
  }
  if (current.trim()) miniChunks.push(current.trim());

  const audioBlobs = [];
  for (const chunk of miniChunks) {
    const url = `https://translate.google.com/translate_tts?ie=UTF-8&tl=${encodeURIComponent(lang)}&client=tw-ob&q=${encodeURIComponent(chunk)}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Google TTS ${res.status}`);
    audioBlobs.push(await res.blob());
  }

  // Concatenate all blobs
  return new Blob(audioBlobs, { type: "audio/mpeg" });
}

// Synthesise one Bing chunk. The returned Promise preserves the legacy
// `{ blob, wordEvents }` handshake contract and is augmented with stream
// callbacks for a live MediaSource sink.
function edgeTTSChunkViaBing(voiceName, text, speedRate, live = false) {
  let resolveDone;
  let rejectDone;
  const done = new Promise((resolve, reject) => { resolveDone = resolve; rejectDone = reject; });
  const listeners = new Set();
  const audioChunks = [];
  const wordEvents = [];
  const connectionId = mkConnectionId();
  const requestId = mkConnectionId();
  const wsUrl = edgeSynthWsUrl(EDGE_WS_URL, connectionId, Date.now() / 1000);
  let ws = null;
  let turnDone = false;
  let settled = false;
  let cancelled = false;
  let stalled = false;
  let finalResult = null;
  let streamTimer = null;
  const clearTimers = () => {
    if (streamTimer) { clearTimeout(streamTimer); streamTimer = null; }
  };
  const mergeBlob = () => new Blob(audioChunks, { type: "audio/mpeg" });
  const notifyChunk = (chunk) => {
    for (const listener of [...listeners]) {
      try { listener(chunk); } catch (_) {}
    }
  };
  const stream = {
    get wordEvents() { return wordEvents; },
    get chunks() { return audioChunks; },
    get stalled() { return stalled; },
    get completed() { return settled; },
    get result() { return finalResult; },
    done,
    onChunk(callback) {
      if (typeof callback !== "function") return () => {};
      listeners.add(callback);
      for (const chunk of audioChunks) {
        try { callback(chunk); } catch (_) {}
      }
      return () => listeners.delete(callback);
    },
    cancel() {
      if (settled) return;
      cancelled = true;
      clearTimers();
      try { if (ws && typeof ws.close === "function") ws.close(); } catch (_) {}
      finish({ blob: mergeBlob(), wordEvents, chunks: audioChunks, cancelled: true });
    },
  };
  const finish = (result, error) => {
    if (settled) return;
    settled = true;
    finalResult = result || null;
    clearTimers();
    activeEdgeStreams.delete(stream);
    if (error) rejectDone(error);
    else resolveDone(result);
  };
  const closeAfterStall = () => {
    stalled = true;
    finish({ blob: mergeBlob(), wordEvents, chunks: audioChunks, stalled });
    try { if (ws && typeof ws.close === "function") ws.close(); } catch (_) {}
  };
  const armWatchdog = () => {
    if (streamTimer) clearTimeout(streamTimer);
    streamTimer = setTimeout(() => {
      if (audioChunks.length === 0) {
        try { ws.close(); } catch (_) {}
        finish(null, new Error("Edge TTS timeout"));
      } else {
        closeAfterStall();
      }
    }, EDGE_STREAM_WATCHDOG_MS);
  };
  activeEdgeStreams.add(stream);
  done.stream = stream;
  done.onChunk = stream.onChunk.bind(stream);
  done.cancel = stream.cancel.bind(stream);
  Object.defineProperty(done, "wordEvents", { get: () => wordEvents });
  Object.defineProperty(done, "completed", { get: () => settled });
  Object.defineProperty(done, "result", { get: () => finalResult });

  try {
    ws = new WebSocket(wsUrl);
  } catch (err) {
    finish(null, err);
    return done;
  }
  ws.binaryType = "arraybuffer";
  armWatchdog();
  ws.onopen = () => {
    if (cancelled) return;
    ws.send(edgeConfigMsg());
    ws.send(edgeSsmlMsg(requestId, voiceName, text, speedRate));
  };
  ws.onmessage = (event) => {
    if (settled || cancelled) return;
    if (audioChunks.length > 0) armWatchdog();
    if (typeof event.data === "string") {
      if (event.data.includes("Path:turn.end")) {
        turnDone = true;
        clearTimers();
        if (live) finish({ blob: mergeBlob(), wordEvents, chunks: audioChunks, turnDone: true });
        try { ws.close(); } catch (_) {}
      } else if (event.data.includes("Path:audio.metadata")) {
        try {
          const headerEnd = event.data.indexOf("\r\n\r\n");
          const body = headerEnd === -1 ? "" : event.data.slice(headerEnd + 4);
          const meta = JSON.parse(body);
          for (const m of meta?.Metadata || []) {
            if (m?.Type === "WordBoundary" && Number.isFinite(m?.Data?.Offset)) {
              wordEvents.push({ offset: m.Data.Offset, duration: m.Data.Duration || 0,
                text: m.Data?.text?.Text || "" });
            }
          }
        } catch (_) { /* malformed metadata frame — ignore */ }
      }
      return;
    }
    try {
      const buf = event.data;
      const view = new DataView(buf);
      const headerLen = view.getUint16(0);
      const header = new TextDecoder().decode(new Uint8Array(buf, 2, headerLen));
      if (!header.includes("Path:audio")) return;
      const audioData = buf.slice(2 + headerLen);
      if (!audioData || audioData.byteLength === 0) return;
      audioChunks.push(audioData);
      armWatchdog();
      notifyChunk(audioData);
    } catch (_) { /* malformed binary frame — ignore */ }
  };
  ws.onclose = () => {
    if (settled) return;
    clearTimers();
    if (audioChunks.length === 0 && !turnDone && !cancelled) {
      finish(null, new Error("Edge TTS: no audio received"));
      return;
    }
    // A close that arrives before turn.end ends the turn early, so whatever
    // arrived is a partial part.  An abnormal close fires onerror first and
    // already went through closeAfterStall; a clean server close fires only
    // onclose, so mark it here.  Without this the partial audio played to its
    // end and the loop advanced, silently dropping the unheard words.
    if (!turnDone && !cancelled && audioChunks.length > 0) stalled = true;
    finish({ blob: mergeBlob(), wordEvents, chunks: audioChunks, stalled, cancelled });
  };
  ws.onerror = () => {
    if (settled) return;
    if (audioChunks.length > 0) closeAfterStall();
    else {
      try { ws.close(); } catch (_) {}
      finish(null, new Error("Edge TTS WebSocket error"));
    }
  };
  return done;
}

function edgeStreamFromSource(source) {
  if (source && source.done && typeof source.done.then === "function") return source;
  if (source && typeof source.then === "function") {
    return {
      done: source,
      get completed() { return Boolean(source.completed); },
      get result() { return source.result || null; },
      onChunk: typeof source.onChunk === "function" ? source.onChunk.bind(source) : () => () => {},
      cancel: typeof source.cancel === "function" ? source.cancel.bind(source) : () => {},
      wordEvents: source.wordEvents || [],
    };
  }
  return { done: Promise.resolve(source), completed: true, result: source, onChunk: () => () => {}, cancel: () => {}, wordEvents: [] };
}

function edgeMseSupported() {
  try {
    return typeof MediaSource !== "undefined"
      && typeof MediaSource.isTypeSupported === "function"
      && MediaSource.isTypeSupported("audio/mpeg");
  } catch (_) { return false; }
}

function edgeBufferedAhead(audio) {
  try {
    const ranges = audio.buffered;
    if (!ranges || ranges.length === 0) return 0;
    const now = Number(audio.currentTime) || 0;
    let current = -1;
    for (let i = 0; i < ranges.length; i++) {
      if (now >= ranges.start(i) - 0.05 && now <= ranges.end(i) + 0.05) {
        current = i;
        break;
      }
    }
    if (current < 0) return 0;
    let end = ranges.end(current);
    for (let i = current + 1; i < ranges.length; i++) {
      const start = ranges.start(i);
      if (start > end + 0.05) break;
      end = Math.max(end, ranges.end(i));
    }
    return Math.max(0, end - now);
  } catch (_) { return 0; }
}

function playEdgeStream(source, playbackRate, onTime, onStarted, onStatus) {
  const stream = edgeStreamFromSource(source);
  if (!edgeMseSupported() || stream.completed) {
    return stream.done.then(async (result) => {
      if (result?.cancelled) return { cancelled: true };
      if (result?.blob?.size === 0) throw new Error("Edge TTS: no audio received");
      let lastTime = 0;
      let started = false;
      const playing = () => {
        started = true;
        if (typeof onStarted === "function") onStarted(result || {});
      };
      const ended = (time) => { lastTime = Number(time) || 0; };
      await playAudioBlob(result?.blob, playbackRate, onTime, playing, ended);
      // Test seams often replace playAudioBlob with a three-argument mock.
      // Preserve their behavior while real Audio uses the actual playing hook.
      if (!started && typeof onStarted === "function") onStarted(result || {});
      return { ...(result || {}), lastTime };
    });
  }

  return new Promise((resolve, reject) => {
    let mediaSource;
    let audio;
    let sourceBuffer = null;
    let queue = [];
    let streamResult = null;
    let sourceEnded = false;
    let eosSent = false;
    let playbackStarted = false;
    let everPlayed = false;
    let holdForBuffer = false;
    let bufferPausePending = false;
    let underruns = 0;
    let lastTime = 0;
    let done = false;
    let cleaned = false;
    let startedNotified = false;
    let unsubscribe = () => {};
    let sourceOpenHandler = null;
    let sourceUpdateHandler = null;
    let objectUrl = "";
    let abortPlayer = null;
    let policy = typeof globalThis !== "undefined" && typeof globalThis.shouldResumeEdgeStream === "function"
      ? globalThis.shouldResumeEdgeStream : null;

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      unsubscribe();
      if (sourceBuffer && sourceUpdateHandler && typeof sourceBuffer.removeEventListener === "function") {
        sourceBuffer.removeEventListener("updateend", sourceUpdateHandler);
      }
      if (sourceBuffer?.updating && typeof sourceBuffer.abort === "function") {
        try { sourceBuffer.abort(); } catch (_) {}
      }
      if (sourceBuffer && sourceUpdateHandler && sourceBuffer.onupdateend === sourceUpdateHandler) {
        sourceBuffer.onupdateend = null;
      }
      if (mediaSource && sourceOpenHandler && typeof mediaSource.removeEventListener === "function") {
        mediaSource.removeEventListener("sourceopen", sourceOpenHandler);
      }
      if (mediaSource && mediaSource.onsourceopen === sourceOpenHandler) mediaSource.onsourceopen = null;
      if (audio) {
        try { audio.pause(); } catch (_) {}
        audio.ontimeupdate = null; audio.onwaiting = null; audio.onplaying = null;
        audio.onpause = null; audio.onended = null; audio.onerror = null;
        audio.__pvResume = null; audio.__pvResumeReportsState = false; audio.__pvSpeedChange = null;
        audio.__pvHeld = false; audio.__pvBufferingStatus = null;
      }
      if (mediaSource && mediaSource.readyState === "open") {
        try { mediaSource.endOfStream(); } catch (_) {}
      }
      if (objectUrl) { try { URL.revokeObjectURL(objectUrl); } catch (_) {} }
      if (audio) {
        try {
          if (typeof audio.removeAttribute === "function") audio.removeAttribute("src");
          audio.load?.();
        } catch (_) {}
      }
      if (currentAudio === audio) currentAudio = null;
      if (activeAudioCleanup === abortPlayer || activeAudioCleanup === cleanup) activeAudioCleanup = null;
    };
    const finish = (result, error) => {
      if (done) return;
      done = true;
      if (error) {
        try { stream.cancel(); } catch (_) {}
      }
      cleanup();
      if (error && !isStopped) reject(error);
      else resolve({ ...(result || {}), lastTime, stalled: Boolean(result?.stalled) });
    };
    const setStatus = (name) => { if (typeof onStatus === "function") onStatus(name); };
    const notifyStarted = () => {
      if (startedNotified) return false;
      startedNotified = true;
      if (typeof onStarted === "function") onStarted(streamResult || {});
      return true;
    };
    const maybeResume = () => {
      if (!audio || !holdForBuffer || isPaused || isStopped || audio.ended) return;
      if (!policy) return;
      const allowed = policy({ rate: clampAudioRate(audio.playbackRate), aheadSec: edgeBufferedAhead(audio),
        underruns, streamEnded: eosSent });
      if (!allowed) return;
      holdForBuffer = false;
      audio.__pvHeld = false;
      const playing = audio.play();
      if (playing && typeof playing.catch === "function") playing.catch((error) => {
        if (error?.name !== "AbortError") finish(streamResult, error);
      });
    };
    const startPlayback = () => {
      if (done || playbackStarted || !audio || !sourceBuffer) return;
      playbackStarted = true;
      if (!isPaused) {
        const playing = audio.play();
        if (playing && typeof playing.catch === "function") playing.catch((error) => {
          if (error?.name !== "AbortError") finish(streamResult, error);
        });
      }
    };
    const appendNext = () => {
      if (!sourceBuffer || sourceBuffer.updating || queue.length === 0 || done) {
        if (sourceEnded && !eosSent && sourceBuffer && !sourceBuffer.updating && queue.length === 0
            && mediaSource?.readyState === "open") {
          try { mediaSource.endOfStream(); }
          catch (error) { finish(streamResult, error); return; }
          eosSent = true;
          maybeResume();
          if (audio?.ended) queueMicrotask(() => { if (!done) finish(streamResult); });
        }
        return;
      }
      try { sourceBuffer.appendBuffer(queue.shift()); }
      catch (error) { finish(streamResult, error); }
    };
    const setupSource = () => {
      if (!mediaSource || sourceBuffer || done) return;
      try {
        sourceBuffer = mediaSource.addSourceBuffer("audio/mpeg");
        sourceUpdateHandler = () => { if (done) return; startPlayback(); appendNext(); maybeResume(); };
        if (typeof sourceBuffer.addEventListener === "function") sourceBuffer.addEventListener("updateend", sourceUpdateHandler);
        else sourceBuffer.onupdateend = sourceUpdateHandler;
        appendNext();
      } catch (error) { finish(streamResult, error); }
    };
    try {
      mediaSource = new MediaSource();
      objectUrl = URL.createObjectURL(mediaSource);
      audio = new Audio(objectUrl);
      audio.defaultPlaybackRate = clampAudioRate(playbackRate);
      audio.playbackRate = clampAudioRate(playbackRate);
      currentAudio = audio;
      abortPlayer = () => finish({ cancelled: true });
      activeAudioCleanup = abortPlayer;
      audio.__pvResume = () => {
        if (!playbackStarted) return;
        if (holdForBuffer) {
          startKeepAlive("buffering");
          maybeResume();
          return holdForBuffer
            ? { held: true, status: audio.__pvBufferingStatus || "Buffering…" }
            : undefined;
        }
        const playing = audio.play();
        if (playing && typeof playing.catch === "function") playing.catch((error) => {
          if (error?.name !== "AbortError") finish(streamResult, error);
        });
        return playing;
      };
      audio.__pvResumeReportsState = typeof onStarted === "function";
      audio.__pvSpeedChange = maybeResume;
      audio.ontimeupdate = () => {
        lastTime = Number(audio.currentTime) || 0;
        if (onTime) { try { onTime(audio.currentTime, audio.duration); } catch (_) {} }
      };
      audio.onplaying = () => {
        if (isStopped || isPaused) return;
        everPlayed = true; holdForBuffer = false; audio.__pvHeld = false;
        stopKeepAlive();
        const firstPlay = notifyStarted();
        if (!firstPlay || typeof onStarted !== "function") setStatus("playing");
      };
      audio.onwaiting = () => {
        if (isStopped || isPaused) return;
        if (!everPlayed && !(Number(audio.currentTime) > 0)) return;
        if (holdForBuffer) return;
        underruns += 1;
        holdForBuffer = true;
        audio.__pvHeld = true;
        setStatus("buffering");
        audio.__pvBufferingStatus = currentStatus;
        // Pause deliberately so a first underrun waits for the policy
        // threshold and a second underrun stays held until EOS.
        bufferPausePending = true;
        try { audio.pause(); } catch (_) { bufferPausePending = false; }
        startKeepAlive("buffering");
        maybeResume();
      };
      audio.onpause = () => {
        // A second underrun is intentionally held until EOS. Keep Chrome's
        // document audible while the element is paused at that hold; an
        // explicit user pause still clears it through the message router.
        if (bufferPausePending) {
          bufferPausePending = false;
          return;
        }
        if (!(holdForBuffer && underruns >= 2 && !isPaused)) stopKeepAlive();
      };
      audio.onended = () => {
        lastTime = Number(audio.currentTime) || 0;
        stopKeepAlive();
        finish(streamResult);
      };
      audio.onerror = () => {
        try { stream.cancel(); } catch (_) {}
        finish(streamResult, new Error("Audio playback error"));
      };
      sourceOpenHandler = setupSource;
      if (typeof mediaSource.addEventListener === "function") mediaSource.addEventListener("sourceopen", sourceOpenHandler);
      mediaSource.onsourceopen = sourceOpenHandler;
      if (mediaSource.readyState === "open") setupSource();
    } catch (error) { finish(streamResult, error); return; }
    unsubscribe = stream.onChunk((chunk) => { if (!done) { queue.push(chunk); appendNext(); } });
    stream.done.then((result) => {
      streamResult = result || {};
      if (result?.cancelled) { finish(result); return; }
      if (result?.blob?.size === 0 && queue.length === 0) {
        finish(result, new Error("Edge TTS: no audio received")); return;
      }
      sourceEnded = true; appendNext(); maybeResume();
    }, (error) => finish(streamResult, error));
    ensureEdgeStreamPolicy().then((loaded) => {
      policy = loaded || policy;
      maybeResume();
    }).catch(() => {
      // If the lazy policy script cannot load, never strand a held element at
      // EOS; the completed stream is still safe to resume.
      policy = ({ streamEnded }) => Boolean(streamEnded);
      maybeResume();
    });
  });
}

function chunkAfterEdgeStall(chunk, wordEvents, mediaTimeSec) {
  const normalized = normalizeWhitespace(chunk?.text);
  if (!normalized || !Array.isArray(wordEvents) || wordEvents.length === 0) return null;

  // `wordOrdinalAtMediaTime` deliberately clamps to the first/last event for
  // highlighting.  A recovery cut cannot clamp: before the first boundary it
  // would replay from the wrong word, and after the final boundary it would
  // make an unmapped stream look like a complete one.  Only use a boundary
  // whose start was actually reached by the media element at the stall.
  const mediaTime = Number(mediaTimeSec);
  if (!Number.isFinite(mediaTime) || mediaTime < 0) return null;
  const heardAt = mediaTime * 1e7;
  const offsets = mapWordEventsToCharOffsets(normalized, wordEvents);
  let heardOffset = -1;
  let heardText = "";
  let mappingCursor = 0;

  for (let i = 0; i < wordEvents.length; i++) {
    const event = wordEvents[i] || {};
    const eventText = normalizeWhitespace(event.text);
    const mapped = Number(offsets[i]);
    const exact = eventText ? normalized.indexOf(eventText, mappingCursor) : -1;
    if (exact !== -1) mappingCursor = exact + eventText.length;
    const eventOffset = Number(event.offset);
    const eventDuration = Number(event.duration);
    const hasDuration = Number.isFinite(eventDuration) && eventDuration > 0;
    const eventHeard = Number.isFinite(eventOffset)
      && eventOffset <= heardAt
      && (!hasDuration || eventOffset + eventDuration <= heardAt);
    if (!eventHeard) continue;
    // mapWordEventsToCharOffsets intentionally lets an unmatched spoken form
    // inherit the previous match for highlighting.  That inherited position
    // is not safe as an audio recovery cut, so require the event text to match
    // the source at the mapped position exactly.
    if (!eventText || !Number.isFinite(mapped) || mapped < 0
        || exact !== mapped || normalized.slice(mapped, mapped + eventText.length) !== eventText) continue;
    heardOffset = mapped;
    heardText = eventText;
  }

  // No metadata, no boundary reached yet, and an event that could not be
  // aligned all mean that replaying only a suffix could lose speech.  The
  // caller deliberately sends the whole part to Google in this case.
  if (heardOffset < 0 || !heardText) return null;

  let remainderStart = heardOffset + heardText.length;
  while (remainderStart < normalized.length && normalized[remainderStart] === " ") remainderStart += 1;
  const remainderText = normalized.slice(remainderStart).trim();

  // Bing's word text normally excludes terminal punctuation.  Punctuation by
  // itself is not a spoken remainder, so a final mapped word is a reliable
  // end-of-part cut rather than a request for a punctuation-only retry.
  if (!remainderText || /^[^\p{L}\p{N}]+$/u.test(remainderText)) {
    return { complete: true, sentenceStart: chunk.sentenceStart };
  }

  return {
    text: remainderText,
    sentenceStart: chunk.sentenceStart,
    highlightSourceText: chunk.text,
    highlightCharOffset: remainderStart,
  };
}

async function speakWithEdgeTTS(text, voiceName, speed, startChunk = 0) {
  const playbackId = localPlaybackId;
  const isCurrentPlayback = () => !isStopped && localPlaybackId === playbackId;
  const voice  = voiceName || "en-GB-SoniaNeural";
  const chunks = buildEngineChunks(text, "edge");
  const startAt = clampStartIndex(startChunk, chunks.length);
  let provider = null;
  let bingHeard = false;
  let prefetch = null;

  // A new play message invalidates any previous Edge loop.  The message
  // router increments localPlaybackId before calling this function; cleaning
  // up here also covers a direct caller and prevents an old socket or live
  // element from publishing into the new playback.
  for (const stream of [...activeEdgeStreams]) {
    try { stream.cancel(); } catch (_) {}
  }
  if (activeAudioCleanup) {
    try { activeAudioCleanup(); } catch (_) {}
  }
  if (currentAudio) {
    try { currentAudio.pause(); } catch (_) {}
    currentAudio = null;
  }

  const cancelPrefetch = () => {
    if (!prefetch) return;
    try { prefetch.stream.cancel(); } catch (_) {}
    prefetch = null;
  };
  const startPrefetch = (index) => {
    if (!isCurrentPlayback() || index >= chunks.length || prefetch || provider !== "bing") return;
    let source;
    try {
      source = edgeTTSChunkViaBing(voice, chunks[index].text, 1, edgeMseSupported());
    } catch (error) {
      // Do not report or retry a prefetch failure while the current part is
      // audible.  Handover observes this stored error and applies the normal
      // later-Bing-loss policy once the current part actually ends.
      const failedDone = Promise.reject(error);
      failedDone.catch(() => {});
      const failedSource = {
        done: failedDone,
        completed: true,
        result: null,
        cancel() {},
        onChunk() { return () => {}; },
        wordEvents: [],
      };
      prefetch = { index, source: failedSource, stream: failedSource };
      return;
    }
    const stream = edgeStreamFromSource(source);
    const entry = { index, source, stream };
    prefetch = entry;
    // Observe speculative failures so they cannot become unhandled rejections
    // or interrupt the part currently playing. The same source is consumed
    // once at handover; playEdgeStream applies the normal later-Bing policy.
    Promise.resolve(stream.done).catch(() => {});
  };
  const reportBingPlaying = (i, _chunk) => {
    if (!isCurrentPlayback()) return;
    provider = "bing";
    bingHeard = true;
    reportState("playing", `Playing… ${i + 1}/${chunks.length}`, {
      chunk: i + 1, totalChunks: chunks.length, engine: "edge", provider: "bing",
    });
    startPrefetch(i + 1);
  };
  const playGoogle = async (chunk, i) => {
    cancelPrefetch();
    if (!isCurrentPlayback()) return { stale: true };
    startKeepAlive();
    const blob = await edgeTTSChunkViaGoogle(voice, chunk.text);
    if (!isCurrentPlayback()) return { stale: true };
    // A pause may arrive while Google is fetching. Do not start (or report)
    // the clip until the user resumes the still-current playback.
    while (isPaused && isCurrentPlayback()) await sleep(100);
    if (!isCurrentPlayback()) return { stale: true };
    provider = "google";
    reportState("playing", `Playing… ${i + 1}/${chunks.length} (backup voice)`, {
      chunk: i + 1, totalChunks: chunks.length, engine: "edge", provider: "google",
    });
    await playAudioBlob(blob, playbackSpeed, makeHighlightTracker("edge", chunk, null));
    while (isPaused && isCurrentPlayback()) await sleep(100);
    return {};
  };

  const reportBingStatus = (i, status) => {
    if (!isCurrentPlayback()) return;
    reportState("playing", status === "buffering"
      ? `Buffering… ${i + 1}/${chunks.length}` : `Playing… ${i + 1}/${chunks.length}`, {
      chunk: i + 1, totalChunks: chunks.length, engine: "edge", provider: "bing",
    });
  };
  const reportBingStopped = (i) => {
    if (!isCurrentPlayback()) return;
    reportState("stopped", "Edge TTS connection lost. Press play to retry.", {
      chunk: i + 1, totalChunks: chunks.length, engine: "edge", provider: "bing",
    });
  };
  const reportGoogleStopped = (i) => {
    if (!isCurrentPlayback()) return;
    reportState("stopped", "Google TTS connection lost. Press play to retry.", {
      chunk: i + 1, totalChunks: chunks.length, engine: "edge", provider: "google",
    });
  };
  const streamWordEvents = (source, stream, result = null) => {
    if (Array.isArray(stream?.wordEvents) && stream.wordEvents.length > 0) return stream.wordEvents;
    if (Array.isArray(source?.wordEvents)) return source.wordEvents;
    if (Array.isArray(result?.wordEvents)) return result.wordEvents;
    return stream?.wordEvents || [];
  };

  for (let i = startAt; i < chunks.length; i++) {
    if (!isCurrentPlayback()) { cancelPrefetch(); return; }
    while (isPaused && isCurrentPlayback()) { await sleep(100); }
    if (!isCurrentPlayback()) { cancelPrefetch(); return; }

    reportState("playing", `Fetching audio… ${i + 1}/${chunks.length}`, {
      chunk: i + 1, totalChunks: chunks.length, engine: "edge",
    });
    startKeepAlive();
    reportHighlight("edge", chunks[i], 0, 0);

    if (provider === "google") {
      try { await playGoogle(chunks[i], i); }
      catch (_) { reportGoogleStopped(i); return; }
      continue;
    }

    let source;
    let stream;
    let sourceEntry = null;
    if (prefetch && prefetch.index === i) {
      sourceEntry = prefetch;
      prefetch = null;
      // A completed entry carries its final Blob and playEdgeStream detects
      // that through the source's `completed` hook. A live entry is attached
      // to the same stream object, including every chunk already received.
      // Both paths therefore share the exact playback/start/stall lifecycle.
      source = sourceEntry.source;
      stream = sourceEntry.stream;
    } else {
      try { source = edgeTTSChunkViaBing(voice, chunks[i].text, 1, edgeMseSupported()); }
      catch (error) { source = Promise.reject(error); }
      stream = edgeStreamFromSource(source);
    }
    if (!stream) stream = edgeStreamFromSource(source);

    try {
      const tracker = makeHighlightTracker("edge", chunks[i], streamWordEvents(source, stream));
      const result = await playEdgeStream(source, playbackSpeed, tracker,
        () => reportBingPlaying(i, chunks[i]),
        (status) => reportBingStatus(i, status));
      if (!isCurrentPlayback()) { try { stream.cancel(); } catch (_) {} return; }
      if (result?.cancelled) return;

      if (result?.stalled) {
        const recoveryChunk = chunkAfterEdgeStall(chunks[i],
          streamWordEvents(source, stream, result), result.lastTime);
        if (recoveryChunk && recoveryChunk.complete) {
          // The last reliably mapped word already reaches the actual end of
          // the part.  Do not replay a punctuation-only suffix or invoke a
          // provider switch; the next original part is safe to advance to.
          continue;
        }
        if (recoveryChunk) {
          if (isCurrentPlayback()) {
            reportState("playing", `Fetching audio… ${i + 1}/${chunks.length}`, {
              chunk: i + 1, totalChunks: chunks.length, engine: "edge", provider: "bing",
            });
            startKeepAlive();
          }
          try {
            const retry = edgeTTSChunkViaBing(voice, recoveryChunk.text, 1, edgeMseSupported());
            const retryStream = edgeStreamFromSource(retry);
            const retryResult = await playEdgeStream(retry, playbackSpeed,
              makeHighlightTracker("edge", recoveryChunk, streamWordEvents(retry, retryStream)),
              () => reportBingPlaying(i, recoveryChunk),
              (status) => reportBingStatus(i, status));
            if (!isCurrentPlayback()) { try { retryStream.cancel(); } catch (_) {} return; }
            // A second stall intentionally drains whatever was received and
            // advances.  There is no recursive retry and no replay from the
            // beginning of the part.
            if (retryResult?.cancelled) return;
          } catch (_) {
            provider = null;
            cancelPrefetch();
            try { await playGoogle(recoveryChunk, i); }
            catch (_) { reportGoogleStopped(i); return; }
          }
        } else {
          // No mapped boundary is unsafe even for a one-word part: silently
          // advancing would lose the only word.  Replay the full part on
          // Google, then keep Google sticky for subsequent parts.
          provider = null;
          cancelPrefetch();
          try { await playGoogle(chunks[i], i); }
          catch (_) { reportGoogleStopped(i); return; }
        }
      }
    } catch (bingErr) {
      if (!isCurrentPlayback()) { cancelPrefetch(); return; }
      if (bingHeard || provider === "bing") {
        cancelPrefetch();
        reportBingStopped(i);
        return;
      }
      cancelPrefetch();
      try { await playGoogle(chunks[i], i); }
      catch (googleErr) {
        if (provider === "google") {
          reportGoogleStopped(i);
          return;
        }
        // Last resort: Browser Local TTS
        if (isCurrentPlayback()) {
          reportState("playing", "Network TTS unavailable, using Browser TTS…", {
            chunk: i + 1,
            totalChunks: chunks.length,
            engine: "local",
          });
          speakWithLocalTTS(
            chunks.slice(i).map((c) => c.text).join(" "),
            null, playbackSpeed, 0, chunks[i].sentenceStart
          );
        }
        cancelPrefetch();
        return;
      }
    }
  }

  cancelPrefetch();
  if (isCurrentPlayback()) {
    reportState("stopped", "Finished ✓");
  }
}

// ─── OpenAI TTS ───────────────────────────────────────────────────────────────

async function speakWithOpenAI(text, voice, speed, apiKey, startChunk = 0) {
  if (!apiKey || !apiKey.trim()) {
    reportState("stopped", "OpenAI API key required — add it in Settings");
    return;
  }

  const effectiveVoice = voice || "nova";
  const chunks         = buildEngineChunks(text, "openai"); // single source (issue #15)
  const startAt        = clampStartIndex(startChunk, chunks.length);

  for (let i = startAt; i < chunks.length; i++) {
    if (isStopped) return;
    while (isPaused && !isStopped) { await sleep(100); }
    if (isStopped) return;

    reportState("playing", `Fetching audio… ${i + 1}/${chunks.length}`, {
      chunk: i + 1, totalChunks: chunks.length, engine: "openai",
    });
    startKeepAlive();
    reportHighlight("openai", chunks[i], 0, 0);

    try {
      const res = await fetch("https://api.openai.com/v1/audio/speech", {
        method:  "POST",
        headers: {
          "Authorization": `Bearer ${apiKey.trim()}`,
          "Content-Type":  "application/json",
        },
        body: JSON.stringify({
          model: "tts-1",
          input: chunks[i].text,
          voice: effectiveVoice,
          speed: 1,
        }),
      });

      if (!res.ok) {
        const msg = await readResponseError(res);
        throw new Error(`OpenAI API ${res.status}: ${msg}`);
      }

      const blob = await res.blob();
      if (isStopped) return;

      reportState("playing", `Playing… ${i + 1}/${chunks.length}`, {
        chunk: i + 1, totalChunks: chunks.length, engine: "openai",
      });

      await playAudioBlob(blob, playbackSpeed, makeHighlightTracker("openai", chunks[i], null));

      while (isPaused && !isStopped) { await sleep(100); }
    } catch (err) {
      if (!isStopped) {
        reportState("stopped", `OpenAI TTS error: ${err.message}`);
      }
      return;
    }
  }

  if (!isStopped) {
    reportState("stopped", "Finished ✓");
  }
}

// ─── ElevenLabs TTS ───────────────────────────────────────────────────────────

async function speakWithElevenLabs(text, voice, speed, apiKey, startChunk = 0) {
  const effectiveKey   = (apiKey && apiKey.trim()) || DEFAULT_ELEVENLABS_KEY;
  const effectiveVoice = voice || "21m00Tcm4TlvDq8ikWAM"; // Rachel
  const chunks         = buildEngineChunks(text, "elevenlabs"); // single source (issue #15)
  const startAt        = clampStartIndex(startChunk, chunks.length);

  if (!effectiveKey) {
    reportState("stopped", "ElevenLabs API key required — add it in Settings");
    return;
  }

  for (let i = startAt; i < chunks.length; i++) {
    if (isStopped) return;
    while (isPaused && !isStopped) { await sleep(100); }
    if (isStopped) return;

    reportState("playing", `Fetching audio… ${i + 1}/${chunks.length}`, {
      chunk: i + 1, totalChunks: chunks.length, engine: "elevenlabs",
    });
    startKeepAlive();
    reportHighlight("elevenlabs", chunks[i], 0, 0);

    try {
      const res = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${effectiveVoice}`,
        {
          method:  "POST",
          headers: {
            Accept:           "audio/mpeg",
            "Content-Type":   "application/json",
            "xi-api-key":     effectiveKey,
          },
          body: JSON.stringify({
            text:           chunks[i].text,
            // eleven_monolingual_v1 was removed on 2026-07-09 (ElevenLabs
            // changelog, 2026-06-08); eleven_multilingual_v2 is the replacement
            // the provider names and uses in its own API reference. Chunks
            // stay at 2500 chars (lib/pv-shortcuts.js), inside its input limit.
            model_id:       "eleven_multilingual_v2",
            voice_settings: { stability: 0.5, similarity_boost: 0.75 },
          }),
        }
      );

      if (!res.ok) {
        const msg = await readResponseError(res);
        throw new Error(`ElevenLabs API ${res.status}: ${msg}`);
      }

      const blob = await res.blob();
      if (isStopped) return;

      reportState("playing", `Playing… ${i + 1}/${chunks.length}`, {
        chunk: i + 1, totalChunks: chunks.length, engine: "elevenlabs",
      });

      await playAudioBlob(blob, playbackSpeed, makeHighlightTracker("elevenlabs", chunks[i], null));

      while (isPaused && !isStopped) { await sleep(100); }
    } catch (err) {
      if (!isStopped) {
        reportState("stopped", `ElevenLabs error: ${err.message}`);
      }
      return;
    }
  }

  if (!isStopped) {
    reportState("stopped", "Finished ✓");
  }
}

// ─── Browser Local TTS ────────────────────────────────────────────────────────

// sentenceBase: the GLOBAL sentence index of the first sentence in `text`
// (non-zero only when this is the network-unavailable fallback inside
// speakWithEdgeTTS, where playback resumes mid-article). Sentence-level
// highlight is exact (one utterance = one sentence); word-level uses
// utterance.onboundary where the platform fires it.
let localPlaybackId = 0;

function localVoicesReady() {
  const voices = speechSynthesis.getVoices();
  if (voices.length) return Promise.resolve(voices);
  return new Promise((resolve) => {
    const ready = () => {
      const loaded = speechSynthesis.getVoices();
      if (loaded.length) finish(loaded);
    };
    const finish = (loaded) => {
      clearTimeout(timer);
      speechSynthesis.removeEventListener("voiceschanged", ready);
      resolve(loaded);
    };
    const timer = setTimeout(() => finish(speechSynthesis.getVoices()), 2000);
    speechSynthesis.addEventListener("voiceschanged", ready);
    ready();
  });
}

async function speakWithLocalTTS(text, voiceName, speed, startChunk = 0, sentenceBase = 0) {
  if (typeof speechSynthesis === "undefined") {
    reportState("stopped", "Speech synthesis unavailable");
    return;
  }

  speechSynthesis.cancel();
  playbackSpeed = Number(speed) || playbackSpeed;
  if (localHighlightTimer) clearInterval(localHighlightTimer);
  localHighlightTimer = null;
  const playbackId = ++localPlaybackId;
  const voices = await localVoicesReady();
  if (isStopped || playbackId !== localPlaybackId) return;
  const selectedVoice = voices.find((v) => v.name === voiceName) ||
    voices.find((v) => v.default) || voices[0] || null;

  const sentences = splitIntoSentences(text);
  const startAt   = clampStartIndex(startChunk, sentences.length);
  let   index     = startAt;

  reportState("playing", "Reading…", {
    chunk: Math.min(startAt + 1, Math.max(1, sentences.length)),
    totalChunks: sentences.length, engine: "local",
  });

  function speakNext() {
    if (isStopped) return;
    if (index >= sentences.length) {
      reportState("stopped", "Finished ✓");
      return;
    }

    const sentenceIndex = index;
    const utterance  = new SpeechSynthesisUtterance(sentences[sentenceIndex]);
    utterance.rate   = playbackSpeed;

    if (selectedVoice) utterance.voice = selectedVoice;

    reportHighlight("local", { sentenceStart: sentenceBase }, sentenceIndex, 0);

    let elapsedMs = 0;
    let lastTick = 0;
    let lastBoundaryAt = 0;
    let timer = null;
    utterance.onstart = () => {
      lastTick = Date.now();
      lastBoundaryAt = lastTick;
      const sentence = sentences[sentenceIndex];
      const estimatedMs = Math.max(600, countWords(sentence) * 350 / utterance.rate);
      timer = setInterval(() => {
        const now = Date.now();
        if (isStopped || playbackId !== localPlaybackId || sentenceIndex !== index) {
          clearInterval(timer);
          if (localHighlightTimer === timer) localHighlightTimer = null;
          return;
        }
        if (!isPaused) elapsedMs += now - lastTick;
        lastTick = now;
        if (isPaused || now - lastBoundaryAt < Math.max(350, 700 / utterance.rate)) return;
        const fraction = Math.min(0.99, elapsedMs / estimatedMs);
        reportHighlight("local", { sentenceStart: sentenceBase }, sentenceIndex,
          wordOrdinalFromFraction(sentence, fraction));
      }, 100);
      localHighlightTimer = timer;
    };

    utterance.onboundary = (e) => {
      if (isStopped || playbackId !== localPlaybackId || sentenceIndex !== index) return;
      if (e.name && e.name !== "word") return;
      if (typeof e.charIndex !== "number") return;
      // charIndex is into the RAW sentence string (original whitespace
      // runs). Counting on the raw text is correct by construction; the
      // normalized-position path shifts forward past multi-whitespace and
      // the highlight runs ahead of the audio (issue #15).
      const ordinal = wordOrdinalAtRawChar(sentences[sentenceIndex], e.charIndex);
      lastBoundaryAt = Date.now();
      reportHighlight("local", { sentenceStart: sentenceBase }, sentenceIndex, ordinal);
    };

    utterance.onend = () => {
      if (timer) clearInterval(timer);
      if (localHighlightTimer === timer) localHighlightTimer = null;
      if (isStopped || playbackId !== localPlaybackId || sentenceIndex !== index) return;
      index++;
      if (!isStopped) {
        reportState("playing", `Reading…`, {
          chunk: Math.min(index + 1, sentences.length),
          totalChunks: sentences.length,
          engine: "local",
        });
        speakNext();
      }
    };

    utterance.onerror = (e) => {
      if (timer) clearInterval(timer);
      if (localHighlightTimer === timer) localHighlightTimer = null;
      if (!isStopped && e.error !== "interrupted") {
        reportState("stopped", `Speech error: ${e.error}`);
      }
    };

    speechSynthesis.speak(utterance);
  }

  speakNext();
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function speakWithKokoro(text, voice, speedRate, startChunk = 0) {
  const effectiveVoice = voice || "af_heart"; // default Kokoro voice
  // Sentence-level chunks (issue #15): Kokoro audio has no word metadata,
  // so the tracker estimates the word from the audio fraction — per-
  // sentence chunks keep the estimate inside the sentence actually playing.
  const chunks = buildEngineChunks(text, "kokoro");
  const startAt = clampStartIndex(startChunk, chunks.length);

  // Empty text: nothing to synthesize — same finish contract as every
  // other engine (and no probe).
  if (chunks.length === 0) {
    reportState("stopped", "Finished ✓");
    return;
  }

  // Pre-playback probe (issue #7): fail fast with a clear fallback when
  // the server is down, instead of making the operator wait out the
  // 60s TTS timeout to learn the same thing.
  const probe = await probeKokoroServer();
  if (isStopped) return;
  if (!probe.reachable && shouldFallbackToBrowserLocal(probe.failure)) {
    fallbackFromChunk(startAt, probe.failure);
    return;
  }
  if (!probe.reachable) {
    reportState("stopped", `Kokoro server at ${KOKORO_BASE_URL} is misbehaving (${probe.failure})`);
    return;
  }

  for (let i = startAt; i < chunks.length; i++) {
    if (isStopped) return;
    while (isPaused && !isStopped) { await sleep(100); }
    if (isStopped) return;

    reportState("playing", `Fetching Kokoro audio… ${i + 1}/${chunks.length}`, {
      chunk: i + 1, totalChunks: chunks.length, engine: "kokoro",
    });
    startKeepAlive();
    reportHighlight("kokoro", chunks[i], 0, 0);

    try {
      const res = await fetchWithTimeout(`${KOKORO_BASE_URL}/v1/text-to-speech/${effectiveVoice}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: chunks[i].text, speed: 1 }),
      }, KOKORO_REQUEST_TIMEOUT_MS);

      if (!res.ok) {
        throw new Error(`Kokoro API ${res.status}: ${res.statusText}`);
      }

      const blob = await res.blob();
      if (isStopped) return;

      reportState("playing", `Playing… ${i + 1}/${chunks.length}`, {
        chunk: i + 1, totalChunks: chunks.length, engine: "kokoro",
      });

      await playAudioBlob(blob, playbackSpeed, makeHighlightTracker("kokoro", chunks[i], null));
      if (isStopped) return;
    } catch (err) {
      if (isStopped) return;

      // Server died mid-playback (or first request after a racing
      // shutdown): same contract as Edge TTS's network fallback — resume
      // Browser Local playback from the failing chunk's first sentence
      // with a non-blocking notice. HTTP-level errors stay honest errors.
      const failure = classifyKokoroFailure(err);
      if (shouldFallbackToBrowserLocal(failure)) {
        if (i === startAt) fallbackFromChunk(i, failure);
        else reportState("stopped", "Kokoro connection lost. Press play to retry.");
        return;
      }

      const message = err?.message && /timed out/i.test(err.message)
          ? `Kokoro request timed out after ${Math.round(KOKORO_REQUEST_TIMEOUT_MS / 1000)}s`
        : `Kokoro error: ${err.message}`;
      reportState("stopped", message);
      return;
    }
  }

  if (!isStopped) {
    reportState("stopped", "Finished ✓");
  }

  // Browser-Local fallback: plays the remaining Kokoro chunks' text,
  // sentence-anchored so word highlighting stays at the right page
  // offsets (sentenceBase = global index of the first sentence in the
  // slice). Mirrors the Edge TTS fallback contract.
  async function fallbackFromChunk(i, failure) {
    reportState("playing", kokoroFallbackNotice(failure), {
      chunk: i + 1, totalChunks: chunks.length, engine: "local", fallback: true,
    });
    speakWithLocalTTS(
      chunks.slice(i).map((c) => c.text).join(" "),
      null, speedRate, 0, chunks[i].sentenceStart
    );
  }
}

// Liveness probe: any HTTP response (even a 404 from an older server
// without /v1/voices) means the process is alive — only connection
// errors and probe timeouts count as unreachable. The voice list is
// parsed best-effort; playback never depends on it.
async function probeKokoroServer() {
  try {
    const res = await fetchWithTimeout(kokoroVoicesUrl(), { method: "GET" }, KOKORO_PROBE_TIMEOUT_MS);
    let voices = null;
    try { voices = parseKokoroVoices(await res.text()); } catch (_) { /* best-effort */ }
    return { reachable: true, voices };
  } catch (err) {
    return { reachable: false, failure: classifyKokoroFailure(err) };
  }
}
