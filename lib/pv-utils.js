/**
 * lib/pv-utils.js — PageVoice pure logic
 *
 * Side-effect-free helpers used by offscreen.js: text chunking, sentence
 * splitting, speed clamping, XML escaping, and the StreamElements voice
 * mapping. Kept in a separate file so they can be unit-tested with
 * `node --test` (colocated pv-utils.test.js) per TESTING.md — DOM/network
 * wiring stays in offscreen.js.
 *
 * Loading (no build step, MV3-safe): offscreen.html loads this file as a
 * classic script BEFORE offscreen.js, so the top-level declarations below
 * are globals for offscreen.js. The Node export block at the bottom is
 * inert in the browser.
 */

// ─── StreamElements voice mapping (Edge TTS fallback path) ───────────────────

const EDGE_STREAMELEMENTS_VOICE_MAP = {
  "en-GB-SoniaNeural":   "Amy",
  "en-GB-RyanNeural":    "Brian",
  "en-US-JennyNeural":   "Joanna",
  "en-US-GuyNeural":     "Matthew",
  "en-AU-NatashaNeural": "Nicole",
  "en-AU-WilliamNeural": "Russell",
  "en-US-AriaNeural":    "Joanna",
};

function getStreamElementsVoice(voiceName) {
  return EDGE_STREAMELEMENTS_VOICE_MAP[voiceName] || "Amy";
}

// ─── XML escaping (Edge TTS SSML) ────────────────────────────────────────────

function escapeXml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// ─── Speed clamping ──────────────────────────────────────────────────────────
// Audio playback rate and the OpenAI TTS request speed share the 0.25–4.0
// range; Kokoro accepts 0.5–3.0. Falsy/absent values fall back to 1.0.

function clampAudioRate(rate) {
  return Math.min(4.0, Math.max(0.25, rate || 1.0));
}

function clampKokoroSpeed(rate) {
  return Math.min(3.0, Math.max(0.5, rate || 1.0));
}

// ─── Resume-position clamping (listening queue) ─────────────────────────────

// Clamp a 0-based chunk index for resuming playback: falsy/negative → 0,
// beyond the end → the last chunk. An empty chunk list resumes at 0.
function clampStartIndex(startChunk, totalChunks) {
  const total = Math.max(0, Math.floor(totalChunks || 0));
  if (total === 0) return 0;
  const start = Math.floor(startChunk || 0);
  if (start < 0) return 0;
  return Math.min(total - 1, start);
}

// ─── Edge TTS prosody conversion ─────────────────────────────────────────────

// Convert numeric speed (1.0) to an Edge TTS prosody rate string
// ("+0%", "+50%", "-25%", …).

function speedToProsodyRate(speedRate) {
  const pct = Math.round((speedRate - 1) * 100);
  return (pct >= 0 ? "+" : "") + pct + "%";
}

// ─── Sentence splitting / text chunking ──────────────────────────────────────

function splitIntoSentences(text) {
  const input = (text || "").trim();
  if (!input) return [];
  return (input.match(/[^.!?]+(?:[.!?]+|$)/g) || [input])
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

// Chunk the text while remembering sentence provenance: each chunk is
// { text, sentenceStart, sentenceCount } — the 0-based range of sentences
// (as produced by splitIntoSentences) it covers. A sentence longer than
// maxLen is hard-split into several chunks that all carry the same sentence
// index (count 1). This is the highlighting sync primitive (issue #4):
// offscreen.js uses it to map chunk/word progress back to a global sentence
// index that content.js agrees on (both call splitIntoSentences on the same
// article text).
function buildTextChunks(text, maxLen) {
  const sentences = splitIntoSentences(text);
  const chunks    = [];
  let cur         = null; // { text, sentenceStart, sentenceCount }

  const flush = () => {
    if (cur && cur.text.trim()) chunks.push(cur);
    cur = null;
  };

  for (let i = 0; i < sentences.length; i++) {
    const s = sentences[i];
    if (s.length > maxLen) {
      // Very long sentence: split by commas or just cut hard
      flush();
      const parts = s.match(new RegExp(`.{1,${maxLen}}`, "g")) || [s];
      parts.forEach((p) => chunks.push({ text: p.trim(), sentenceStart: i, sentenceCount: 1 }));
    } else {
      const joined = cur ? `${cur.text} ${s}` : s;
      if (joined.length > maxLen) {
        flush();
        cur = { text: s, sentenceStart: i, sentenceCount: 1 };
      } else if (cur) {
        cur = {
          text:           joined,
          sentenceStart:  cur.sentenceStart,
          sentenceCount:  cur.sentenceCount + 1,
        };
      } else {
        cur = { text: s, sentenceStart: i, sentenceCount: 1 };
      }
    }
  }

  flush();
  return chunks;
}

// Sentence-level chunking (issue #15): one chunk per sentence. Engines whose
// audio carries no word metadata (Kokoro) estimate the playing word from the
// audio fraction; per-sentence chunks keep that estimate inside the sentence
// actually playing instead of across a multi-sentence chunk. Sentences longer
// than maxLen hard-split exactly like buildTextChunks (parts share the
// sentence index), so provenance stays exact.
function buildSentenceChunks(text, maxLen) {
  const sentences = splitIntoSentences(text);
  const len = Math.max(1, Math.floor(Number(maxLen) || 2500));
  const chunks = [];
  for (let i = 0; i < sentences.length; i++) {
    const s = sentences[i];
    if (s.length > len) {
      const parts = s.match(new RegExp(`.{1,${len}}`, "g")) || [s];
      parts.forEach((p) => chunks.push({ text: p.trim(), sentenceStart: i, sentenceCount: 1 }));
    } else {
      chunks.push({ text: s, sentenceStart: i, sentenceCount: 1 });
    }
  }
  return chunks;
}

// Plain-string chunking (same boundaries as buildTextChunks).
function splitText(text, maxLen) {
  return buildTextChunks(text, maxLen)
    .map((chunk) => chunk.text)
    .filter(Boolean);
}

// ─── Edge TTS handshake: Sec-MS-GEC v2 token + Edge User-Agent ──────────────
//
// Since 2026-10-12 the Edge Read-Aloud WebSocket (speech.platform.bing.com)
// answers the handshake with HTTP 403 unless BOTH hold:
//   1. the URL carries a v2 "Sec-MS-GEC" token, and
//   2. the request User-Agent looks like Microsoft Edge (… Chrome/x … Edg/x).
// Before this fix every "Edge" playback silently ran on the Google Translate
// fallback. A page cannot set WebSocket headers, so (2) is enforced by the
// static declarativeNetRequest rule rules/edge-tts-user-agent.json, which sets
// EDGE_USER_AGENT for that host — keep the two in sync.
//
// Token algorithm reference: rany2/edge-tts PR #492 (HarryXiaoCN), reverse
// engineered from Microsoft Edge 155. Independent 32-bit re-implementation;
// lib/pv-utils.test.js pins it to vectors from that reference implementation.

const EDGE_TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_SEC_MS_GEC_VERSION    = "2-143.0.3650.75";
const EDGE_USER_AGENT            = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0";
// Seconds between the Windows file-time epoch (1601-01-01) and Unix time.
const EDGE_WIN_EPOCH_SECONDS = 11644473600;

// FIPS 180-4 SHA-256 round constants.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

// The token hash is a SHA-256 variant whose first 57 bytes are a secret
// Microsoft prefix. Its effect is pre-absorbed into these constants: the
// working registers after rounds 0–13, the prefix's share of the message
// schedule, and an adjusted round-14 constant.
const SEC_GEC_V2_IV = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);
const SEC_GEC_V2_BLOCK1_REGISTERS = new Uint32Array([
  0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a, 0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2,
]);
const SEC_GEC_V2_SCHEDULE_PREFIX = new Uint32Array([
  0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba, 0xa622ee8c, 0xd1dd9491, 0xc0dd25a0, 0xf9e70ab6,
  0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33, 0xd258b060, 0x72766564,
]);
const SEC_GEC_V2_ROUND14_CONSTANT = 0xc9dc06a7;
const SEC_GEC_V2_SIGMA1_XOR       = 0x000b92c0;
const SEC_GEC_V2_SIGMA0_XOR       = 0x059c0b80;

// "CS64": the second half of the token — a keyed 64-bit checksum of the same
// input, seeded from the first 8 digest bytes.
const CS64_COEFFICIENTS = [
  [0xe82e91b1, 0xb32700d0], [0x44de24c6, 0x88dff51d], [0x3beb65bc, 0x29514038], [0xc89c5933, 0xb328cbdf],
  [0x8d1ec211, 0xd405b4d5], [0x314ef5d5, 0x26e55f3c], [0xe92491b1, 0x607801c6], [0xf0a5b9d5, 0x82b2c1fb],
  [0x06064cf3, 0xfa51a3da], [0xda79fa60, 0x207cc464], [0xbed20560, 0x3c3c74f3], [0x89f9c9f8, 0xd2d14b61],
  [0x35fa38c6, 0xbb04a2c1], [0xcb49e3c6, 0xc5626167],
];
const CS64_FACTOR      = 0x82893933;
const CS64_ADJUSTMENT0 = 0xf2f90b1a;
const CS64_ADJUSTMENT1 = 0x0b1a0000;

const rotr32 = (x, n) => ((x >>> n) | (x << (32 - n))) >>> 0;
const rotl16 = (x) => ((x << 16) | (x >>> 16)) >>> 0;
const bswap32 = (x) => (((x & 0xff) << 24) | ((x & 0xff00) << 8) | ((x >>> 8) & 0xff00) | (x >>> 24)) >>> 0;
const bigSigma0   = (x) => rotr32(x, 2) ^ rotr32(x, 13) ^ rotr32(x, 22);
const bigSigma1   = (x) => rotr32(x, 6) ^ rotr32(x, 11) ^ rotr32(x, 25);
const smallSigma0 = (x) => rotr32(x, 7) ^ rotr32(x, 18) ^ (x >>> 3);
const smallSigma1 = (x) => rotr32(x, 17) ^ rotr32(x, 19) ^ (x >>> 10);

function expandSha256Schedule(words, from) {
  for (let i = Math.max(from, 16); i < 64; i++) {
    words[i] = (smallSigma1(words[i - 2]) + words[i - 7] + smallSigma0(words[i - 15]) + words[i - 16]) >>> 0;
  }
}

// SHA-256 rounds firstRound..63. Returns the working registers WITHOUT the
// feed-forward add. round14Constant overrides K[14] for the token's first block.
function sha256Rounds(registers, words, firstRound, round14Constant) {
  let [a, b, c, d, e, f, g, h] = registers;
  for (let i = firstRound; i < 64; i++) {
    const k = (i === 14 && round14Constant !== undefined) ? round14Constant : SHA256_K[i];
    const t1 = (h + bigSigma1(e) + (((e & f) ^ (~e & g)) >>> 0) + k + words[i]) >>> 0;
    const t2 = (bigSigma0(a) + (((a & b) ^ (a & c) ^ (b & c)) >>> 0)) >>> 0;
    h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
  }
  return [a, b, c, d, e, f, g, h];
}

function be32(bytes, offset) {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

// Chaining state after the token hash's first block (57 secret bytes + the
// first 7 input bytes). Depends only on those 7 bytes, which change every
// ~2.8 hours, so the last result is memoised.
let secGecV2Block1CacheKey = null;
let secGecV2Block1Cache = null;

function secGecV2Block1State(data) {
  const key = String.fromCharCode.apply(null, data.subarray(0, 7));
  if (key === secGecV2Block1CacheKey) return secGecV2Block1Cache;

  const words = new Uint32Array(64);
  words[14] = ((data[0] << 16) | (data[1] << 8) | data[2]) >>> 0;
  words[15] = be32(data, 3);
  for (let i = 16; i < 30; i++) {
    let value = SEC_GEC_V2_SCHEDULE_PREFIX[i - 16];
    value += (i === 16 ? (smallSigma1(words[i - 2]) ^ SEC_GEC_V2_SIGMA1_XOR) : smallSigma1(words[i - 2]));
    if (i - 7 >= 14) value += words[i - 7];
    if (i - 15 >= 14) value += (i === 29 ? (smallSigma0(words[i - 15]) ^ SEC_GEC_V2_SIGMA0_XOR) : smallSigma0(words[i - 15]));
    words[i] = value >>> 0;
  }
  words[30] = (smallSigma1(words[28]) + words[23] + smallSigma0(words[15]) + words[14]
    + SEC_GEC_V2_ROUND14_CONSTANT - SHA256_K[14]) >>> 0;
  expandSha256Schedule(words, 31);

  const working = sha256Rounds(SEC_GEC_V2_BLOCK1_REGISTERS, words, 14, SEC_GEC_V2_ROUND14_CONSTANT);
  secGecV2Block1Cache = working.map((word, i) => (word + SEC_GEC_V2_IV[i]) >>> 0);
  secGecV2Block1CacheKey = key;
  return secGecV2Block1Cache;
}

// Token hash digest: 8 big-endian words, as 32 bytes.
function secGecV2DigestBytes(data) {
  const state = secGecV2Block1State(data).slice();
  const bitLength = (57 + data.length) * 8;
  const padZeros = (((55 - (57 + data.length)) % 64) + 64) % 64;
  const padded = new Uint8Array(data.length - 7 + 1 + padZeros + 8);
  padded.set(data.subarray(7), 0);
  padded[data.length - 7] = 0x80;
  const tail = padded.length - 8;
  const high = Math.floor(bitLength / 4294967296);
  const low = bitLength >>> 0;
  padded[tail] = (high >>> 24) & 255; padded[tail + 1] = (high >>> 16) & 255;
  padded[tail + 2] = (high >>> 8) & 255;  padded[tail + 3] = high & 255;
  padded[tail + 4] = (low >>> 24) & 255;  padded[tail + 5] = (low >>> 16) & 255;
  padded[tail + 6] = (low >>> 8) & 255;   padded[tail + 7] = low & 255;

  const words = new Uint32Array(64);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) words[i] = be32(padded, offset + i * 4);
    expandSha256Schedule(words, 16);
    const working = sha256Rounds(state, words, 0);
    for (let i = 0; i < 8; i++) state[i] = (state[i] + working[i]) >>> 0;
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i++) {
    out[i * 4] = (state[i] >>> 24) & 255; out[i * 4 + 1] = (state[i] >>> 16) & 255;
    out[i * 4 + 2] = (state[i] >>> 8) & 255; out[i * 4 + 3] = state[i] & 255;
  }
  return out;
}

// Two 32-bit words: the CS64 checksum of the input, keyed by the digest.
function secGecV2Cs64Words(data, digest) {
  let keyA = (bswap32(be32(digest, 0)) | 1) >>> 0;
  let keyB = (bswap32(be32(digest, 4)) | 1) >>> 0;
  const factorA = Math.imul(keyA, CS64_FACTOR) >>> 0;
  const factorB = Math.imul(keyB, CS64_FACTOR) >>> 0;

  const terms = [];
  const offsets = [];
  CS64_COEFFICIENTS.forEach(([coefficient, offset], i) => {
    terms.push(Math.imul(coefficient, i % 2 === 0 ? factorA : factorB) >>> 0);
    offsets.push(offset);
  });

  // Little-endian 32-bit words over 0x00 || data, zero-padded to an even count.
  const count = Math.ceil((data.length + 1) / 4);
  const words = new Uint32Array(count + (count % 2));
  for (let i = 0; i < data.length; i++) words[(i + 1) >> 2] |= data[i] << (((i + 1) & 3) * 8);

  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    const even = index % 2 === 0;
    let term = Math.imul(word, even ? keyA : keyB);
    let offset = Math.imul(rotl16(word), even ? 0xef0569fb : 0xc31713db);
    if (index === 0) {
      term += Math.imul(CS64_ADJUSTMENT0, factorA);
      offset += CS64_ADJUSTMENT1;
    }
    terms.push(term >>> 0);
    offsets.push(offset >>> 0);
  }

  let swapAcc = 0;
  let swapLast = 0;
  let state = 0;
  let acc = 0;
  for (let index = 0; index < terms.length; index += 2) {
    const x = terms[index];
    const y = terms[index + 1];
    let t = rotl16((offsets[index] + x) >>> 0);
    let q = Math.imul(t, 0x76f50f34) >>> 0;
    swapAcc += (Math.imul(rotl16(q), 0xc3efea97) + q) >>> 0;
    t = rotl16((offsets[index + 1] + y) >>> 0);
    q = Math.imul(t, 0x1881ce3c) >>> 0;
    swapLast = (Math.imul(rotl16(q), 0x35bd1ec9) + q) >>> 0;
    swapAcc = (swapAcc + swapLast) >>> 0;

    state = (Math.imul(state, keyA) + x) >>> 0;
    state = Math.imul(rotl16(state), 0xcf98b111) >>> 0;
    state = Math.imul(rotl16(state), 0x87085b9f) >>> 0;
    state = Math.imul(rotl16(state), 0x12ceb96d) >>> 0;
    state = Math.imul(rotl16(state), 0x257e1d83) >>> 0;
    acc += state;
    t = (Math.imul(state, keyB) + y) >>> 0;
    t = Math.imul(rotl16(t), 0xa27416f5) >>> 0;
    t = Math.imul(rotl16(t), 0xd38396ff) >>> 0;
    t = Math.imul(rotl16(t), 0x7c932b89) >>> 0;
    state = Math.imul(rotl16(t), 0xbfa49f69) >>> 0;
    acc = (acc + state) >>> 0;
  }
  return [(swapLast ^ state) >>> 0, (swapAcc ^ acc) >>> 0];
}

const hex32 = (word) => bswap32(word).toString(16).padStart(8, "0").toUpperCase();

// v2 Sec-MS-GEC token for a Unix timestamp (seconds): "<16 hex>-<64 hex>".
// The hashed input is the time rounded DOWN to a 5-minute window (Windows
// file-time ticks, 100 ns units) followed by the trusted client token.
function edgeSecMsGecV2(unixSeconds) {
  // Number(null) and Number("") are 0 — a silent epoch token is worse than a
  // loud failure, so those (and booleans) are rejected like NaN.
  if (unixSeconds === null || unixSeconds === undefined || unixSeconds === ""
      || typeof unixSeconds === "boolean") {
    throw new TypeError("edgeSecMsGecV2: unixSeconds must be a finite number");
  }
  const seconds = Number(unixSeconds);
  if (!Number.isFinite(seconds)) {
    throw new TypeError("edgeSecMsGecV2: unixSeconds must be a finite number");
  }
  let ticks = seconds + EDGE_WIN_EPOCH_SECONDS;
  ticks -= ticks % 300;
  ticks *= 1e7;

  const input = String(ticks) + EDGE_TRUSTED_CLIENT_TOKEN;
  const data = new Uint8Array(input.length);
  for (let i = 0; i < input.length; i++) data[i] = input.charCodeAt(i);

  const digest = secGecV2DigestBytes(data);
  const [csA, csB] = secGecV2Cs64Words(data, digest);
  const digestHex = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
  return `${hex32(csA)}${hex32(csB)}-${digestHex}`;
}

// Full synthesis WebSocket URL: base + ConnectionId + v2 token + version.
function edgeSynthWsUrl(baseUrl, connectionId, unixSeconds) {
  return `${baseUrl}&ConnectionId=${connectionId}`
    + `&Sec-MS-GEC=${edgeSecMsGecV2(unixSeconds)}`
    + `&Sec-MS-GEC-Version=${EDGE_SEC_MS_GEC_VERSION}`;
}

// ─── Offscreen keep-alive audio ───────────────────────────────────────────────
//
// Chrome closes an AUDIO_PLAYBACK offscreen document 30 s after its last
// AUDIBLE audio: the rule follows WebContents audibility, not "a media element
// is playing". Cloud engines fetch a WHOLE chunk before the first sample, so
// a slow fetch can outlive that window and the document — and the playback
// with it — dies mid-fetch behind a dead status.
//
// A looping silent WAV does NOT hold the document open. Measured in Chromium
// 151 (2026-11-29): a document playing only the silent loop was torn down
// 30.4 s after its last real audio, exactly as if nothing played. The first
// keep-alive (2026-11-28) assumed otherwise and never protected anything.
// What Chrome counts is a signal of roughly -66 dBFS or louder (440 Hz sine:
// ignored at 8 LSB of 16-bit, counted from 16 LSB), and the check is
// frequency-blind — a 30 Hz tone counts the same as 440 Hz.
//
// Two sources, both pure bytes so they are testable:
//   silentWavBytes        8 kHz, 8-bit PCM, mono, DC silence (0x80 samples)
//   keepAliveToneWavBytes 8 kHz, 16-bit PCM, mono, 30 Hz sine at -48 dBFS
// The tone sits at or below the threshold of hearing and under the range of
// laptop speakers and most earbuds. offscreen.js still keeps every gap silent
// and switches to the tone only once a fetch has ALREADY taken long enough to
// threaten the document.

const SILENT_WAV_SAMPLE_RATE = 8000;

function silentWavBytes(seconds) {
  const count = Math.max(0, Math.round(Number(seconds) || 0) * SILENT_WAV_SAMPLE_RATE);
  const bytes = new Uint8Array(44 + count);
  const view  = new DataView(bytes.buffer);
  const wstr  = (offset, text) => {
    for (let i = 0; i < text.length; i++) bytes[offset + i] = text.charCodeAt(i);
  };
  wstr(0, "RIFF");
  view.setUint32(4, 36 + count, true);
  wstr(8, "WAVE");
  wstr(12, "fmt ");
  view.setUint32(16, 16, true);            // PCM fmt chunk size
  view.setUint16(20, 1, true);             // PCM
  view.setUint16(22, 1, true);             // mono
  view.setUint32(24, SILENT_WAV_SAMPLE_RATE, true);
  view.setUint32(28, SILENT_WAV_SAMPLE_RATE, true); // byte rate (8-bit mono)
  view.setUint16(32, 1, true);             // block align
  view.setUint16(34, 8, true);             // bits per sample
  wstr(36, "data");
  view.setUint32(40, count, true);
  bytes.fill(0x80, 44);
  return bytes;
}

const KEEP_ALIVE_TONE_SAMPLE_RATE = 8000;
const KEEP_ALIVE_TONE_HZ          = 30;
// 18 dB above the lowest level Chrome counted in the measurement above.
const KEEP_ALIVE_TONE_AMPLITUDE   = 128; // of 32767 → -48 dBFS peak

function keepAliveToneWavBytes(seconds) {
  const clamped = Math.min(10, Math.max(0, Number(seconds) || 0));
  const count   = Math.round(clamped * KEEP_ALIVE_TONE_SAMPLE_RATE);
  const bytes   = new Uint8Array(44 + count * 2);
  const view    = new DataView(bytes.buffer);
  const wstr    = (offset, text) => {
    for (let i = 0; i < text.length; i++) bytes[offset + i] = text.charCodeAt(i);
  };
  wstr(0, "RIFF");
  view.setUint32(4, 36 + count * 2, true);
  wstr(8, "WAVE");
  wstr(12, "fmt ");
  view.setUint32(16, 16, true);                              // PCM fmt chunk size
  view.setUint16(20, 1, true);                               // PCM
  view.setUint16(22, 1, true);                               // mono
  view.setUint32(24, KEEP_ALIVE_TONE_SAMPLE_RATE, true);
  view.setUint32(28, KEEP_ALIVE_TONE_SAMPLE_RATE * 2, true); // byte rate (16-bit mono)
  view.setUint16(32, 2, true);                               // block align
  view.setUint16(34, 16, true);                              // bits per sample
  wstr(36, "data");
  view.setUint32(40, count * 2, true);
  const step = (2 * Math.PI * KEEP_ALIVE_TONE_HZ) / KEEP_ALIVE_TONE_SAMPLE_RATE;
  for (let i = 0; i < count; i++) {
    view.setInt16(44 + i * 2, Math.round(KEEP_ALIVE_TONE_AMPLITUDE * Math.sin(step * i)), true);
  }
  return bytes;
}

// ─── Node test-runner export (inert in the browser) ─────────────────────────

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    EDGE_STREAMELEMENTS_VOICE_MAP,
    getStreamElementsVoice,
    escapeXml,
    clampAudioRate,
    clampKokoroSpeed,
    clampStartIndex,
    speedToProsodyRate,
    splitIntoSentences,
    buildTextChunks,
    buildSentenceChunks,
    splitText,
    EDGE_TRUSTED_CLIENT_TOKEN,
    EDGE_SEC_MS_GEC_VERSION,
    EDGE_USER_AGENT,
    edgeSecMsGecV2,
    silentWavBytes,
    KEEP_ALIVE_TONE_SAMPLE_RATE,
    KEEP_ALIVE_TONE_HZ,
    KEEP_ALIVE_TONE_AMPLITUDE,
    keepAliveToneWavBytes,
    edgeSynthWsUrl,
  };
}
