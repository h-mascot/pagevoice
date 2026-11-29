/**
 * lib/pv-utils.test.js — colocated tests for the pure logic in pv-utils.js
 *
 * Run: `npm test` (node --test). Per TESTING.md: pure logic only, real
 * assertions, boundary values (0, 1, max, empty, null), no DOM/network.
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
  getStreamElementsVoice,
  escapeXml,
  clampAudioRate,
  clampKokoroSpeed,
  clampStartIndex,
  speedToProsodyRate,
  splitIntoSentences,
  buildTextChunks,
  splitText,
  edgeSecMsGecV2,
  edgeSynthWsUrl,
  silentWavBytes,
  EDGE_TRUSTED_CLIENT_TOKEN,
  EDGE_SEC_MS_GEC_VERSION,
} = require("./pv-utils.js");

// ─── splitIntoSentences ───────────────────────────────────────────────────────

describe("splitIntoSentences", () => {
  it("returns [] for empty, whitespace, null, and undefined input", () => {
    assert.deepEqual(splitIntoSentences(""), []);
    assert.deepEqual(splitIntoSentences("   \n\t "), []);
    assert.deepEqual(splitIntoSentences(null), []);
    assert.deepEqual(splitIntoSentences(undefined), []);
  });

  it("splits on ., !, and ? keeping the terminator", () => {
    assert.deepEqual(splitIntoSentences("One. Two! Three?"), ["One.", "Two!", "Three?"]);
  });

  it("keeps a trailing fragment without punctuation", () => {
    assert.deepEqual(splitIntoSentences("One. Two"), ["One.", "Two"]);
  });

  it("keeps runs of terminators together", () => {
    assert.deepEqual(splitIntoSentences("Wow!! Really??"), ["Wow!!", "Really??"]);
  });

  it("returns the whole text as one sentence when unmarked", () => {
    assert.deepEqual(splitIntoSentences("hello world"), ["hello world"]);
  });

  it("trims each sentence", () => {
    assert.deepEqual(splitIntoSentences("  One.   Two.  "), ["One.", "Two."]);
  });
});

// ─── splitText ────────────────────────────────────────────────────────────────

describe("splitText", () => {
  it("returns [] for empty, whitespace, null, and undefined input", () => {
    assert.deepEqual(splitText("", 900), []);
    assert.deepEqual(splitText("   ", 900), []);
    assert.deepEqual(splitText(null, 900), []);
    assert.deepEqual(splitText(undefined, 900), []);
  });

  it("returns a single chunk when text fits maxLen", () => {
    assert.deepEqual(splitText("One. Two!", 100), ["One. Two!"]);
  });

  it("starts a new chunk when adding the next sentence would exceed maxLen", () => {
    // "A. B." is 5 chars; "A. B. C." would be 8 > 7 → split before "C."
    assert.deepEqual(splitText("A. B. C.", 7), ["A. B.", "C."]);
  });

  it("hard-splits a single sentence longer than maxLen into maxLen-sized parts", () => {
    const long = "word ".repeat(6).trim(); // "word word word word word word" (29 chars)
    const chunks = splitText(long, 10);
    assert.ok(chunks.length >= 3);
    for (const c of chunks) assert.ok(c.length <= 10, `chunk too long: "${c}"`);
    assert.equal(chunks.join(" "), long); // no content lost
  });

  it("flushes the pending chunk before a hard split", () => {
    // First sentence short (queued), second very long (forces flush + hard split).
    const long2 = "x".repeat(25);
    const chunks = splitText(`Short. ${long2}`, 10);
    assert.equal(chunks[0], "Short.");
    assert.deepEqual(chunks.slice(1), ["x".repeat(10), "x".repeat(10), "x".repeat(5)]);
  });

  it("preserves all content across sentence-aware chunking", () => {
    const text = "Alpha sentence here. Beta sentence there. Gamma.";
    const chunks = splitText(text, 30);
    assert.ok(chunks.length >= 2);
    for (const c of chunks) assert.ok(c.length <= 30, `chunk too long: "${c}"`);
    assert.equal(chunks.join(" "), text);
  });

  it("returns a single short sentence unchanged", () => {
    assert.deepEqual(splitText("Ok.", 5), ["Ok."]);
  });
});

// ─── buildTextChunks (word-highlighting sync, issue #4) ─────────────────────

describe("buildTextChunks", () => {
  it("matches splitText exactly over a matrix of texts and lengths", () => {
    const texts = [
      "",
      "One. Two! Three?",
      "A. B. C.",
      "word ".repeat(6).trim(),
      `Short. ${"x".repeat(25)}`,
      "Alpha sentence here. Beta sentence there. Gamma.",
      "no punctuation at all just words",
      ["Para one has words here.", "Para two has words too."].join("\n\n"),
      " ".repeat(50),
      null,
      undefined,
    ];
    const lens = [5, 10, 30, 900, 2500, 4000];
    for (const text of texts) {
      for (const maxLen of lens) {
        const plain = splitText(text, maxLen);
        const built = buildTextChunks(text, maxLen).map((c) => c.text);
        assert.deepEqual(built, plain, `text=${JSON.stringify(text)} maxLen=${maxLen}`);
      }
    }
  });

  it("covers every sentence exactly once, in order (provenance invariant)", () => {
    const text = Array.from({ length: 30 }, (_, i) => `Sentence number ${i} ends.`).join(" ");
    const sentences = splitIntoSentences(text);
    for (const maxLen of [20, 40, 900, 4000]) {
      const chunks = buildTextChunks(text, maxLen);
      // Ordered, gapless ranges: chunk 0 starts at sentence 0; each chunk
      // either continues the same (hard-split) sentence or lands exactly at
      // the end of the previous chunk's coverage; the last chunk finishes
      // the final sentence. Together: full coverage, no double counting
      // except hard-split parts of one sentence.
      assert.equal(chunks[0].sentenceStart, 0, `maxLen=${maxLen}`);
      for (let k = 1; k < chunks.length; k++) {
        const prev = chunks[k - 1];
        const nextStart = chunks[k].sentenceStart;
        assert.ok(
          nextStart === prev.sentenceStart ||
            nextStart === prev.sentenceStart + prev.sentenceCount,
          `maxLen=${maxLen} chunk ${k} jumps ${JSON.stringify(prev)} → ${JSON.stringify(chunks[k])}`
        );
        assert.ok(chunks[k].sentenceCount >= 1);
        assert.ok(nextStart + chunks[k].sentenceCount <= sentences.length);
      }
      const last = chunks[chunks.length - 1];
      assert.equal(last.sentenceStart + last.sentenceCount, sentences.length, `maxLen=${maxLen}`);
    }
  });

  it("tags every chunk with its sentences or a slice of one hard-split sentence", () => {
    const text = "One one. Two two. Three three.";
    const maxLen = 7;
    const sentences = splitIntoSentences(text);
    const chunks = buildTextChunks(text, maxLen); // forces splits
    assert.ok(chunks.length >= 2);
    for (const c of chunks) {
      const whole = sentences[c.sentenceStart];
      if (whole.length > maxLen) {
        // hard-split part: chunk text is a slice of the sentence
        assert.ok(whole.includes(c.text), JSON.stringify(c));
        assert.equal(c.sentenceCount, 1);
      } else {
        const expected = sentences
          .slice(c.sentenceStart, c.sentenceStart + c.sentenceCount)
          .join(" ");
        assert.equal(c.text, expected, JSON.stringify(c));
      }
    }
  });

  it("hard-split parts of one long sentence share its index", () => {
    const long = "x".repeat(25);
    const chunks = buildTextChunks(`Short. ${long}`, 10);
    assert.equal(chunks[0].sentenceStart, 0);
    assert.equal(chunks[0].sentenceCount, 1);
    for (const part of chunks.slice(1)) {
      assert.equal(part.sentenceStart, 1);
      assert.equal(part.sentenceCount, 1);
    }
  });

  it("engine sizes (900 / 2500 / 4000) keep the resume invariant intact", () => {
    // Long enough that 900 and 2500 both produce several chunks.
    const text = Array.from({ length: 700 }, (_, i) => `Sentence ${i}.`).join(" ");
    const sentences = splitIntoSentences(text);
    for (const maxLen of [200, 900, 2500, 4000]) {
      const chunks = buildTextChunks(text, maxLen);
      if (maxLen === 200 || maxLen === 900) assert.ok(chunks.length >= 2, `maxLen=${maxLen}`);
      // sentenceStart is non-decreasing, starts at 0, in range…
      let prev = -1;
      for (const c of chunks) {
        assert.ok(c.sentenceStart > prev, `sentenceStart must strictly increase: ${JSON.stringify(c)}`);
        prev = c.sentenceStart;
        assert.ok(c.sentenceStart + c.sentenceCount <= sentences.length);
        assert.ok(c.sentenceCount >= 1);
        // …and the chunk actually starts with that sentence's head (the
        // property queue resume + highlight chunk-start events rely on).
        assert.ok(c.text.startsWith(sentences[c.sentenceStart].slice(0, 4)), JSON.stringify(c));
      }
      assert.equal(chunks[0].sentenceStart, 0);
    }
  });

  it("returns [] for empty input", () => {
    assert.deepEqual(buildTextChunks("", 900), []);
    assert.deepEqual(buildTextChunks(null, 900), []);
  });
});

// ─── escapeXml ────────────────────────────────────────────────────────────────

describe("escapeXml", () => {
  it("escapes all five XML special characters", () => {
    assert.equal(escapeXml("It's <b>&\"q\"</b>"), "It&apos;s &lt;b&gt;&amp;&quot;q&quot;&lt;/b&gt;");
  });

  it("escapes & first so double-escaping does not occur", () => {
    assert.equal(escapeXml("&amp;"), "&amp;amp;");
  });

  it("returns input unchanged when no specials present", () => {
    assert.equal(escapeXml("plain text 123"), "plain text 123");
  });

  it("returns empty string for empty input", () => {
    assert.equal(escapeXml(""), "");
  });
});

// ─── clampAudioRate (0.25–4.0, default 1.0) ───────────────────────────────────

describe("clampAudioRate", () => {
  it("passes through rates inside the range", () => {
    assert.equal(clampAudioRate(1.0), 1.0);
    assert.equal(clampAudioRate(2.5), 2.5);
    assert.equal(clampAudioRate(0.25), 0.25);
    assert.equal(clampAudioRate(4.0), 4.0);
  });

  it("clamps out-of-range rates to the bounds", () => {
    assert.equal(clampAudioRate(10.0), 4.0);
    assert.equal(clampAudioRate(0.1), 0.25);
    assert.equal(clampAudioRate(-3.0), 0.25);
  });

  it("falls back to 1.0 for missing/falsy rates", () => {
    assert.equal(clampAudioRate(undefined), 1.0);
    assert.equal(clampAudioRate(null), 1.0);
    assert.equal(clampAudioRate(0), 1.0); // 0 is falsy → treated as unset
  });
});

// ─── clampKokoroSpeed (0.5–3.0, default 1.0) ─────────────────────────────────

describe("clampKokoroSpeed", () => {
  it("passes through speeds inside the range", () => {
    assert.equal(clampKokoroSpeed(1.0), 1.0);
    assert.equal(clampKokoroSpeed(2.0), 2.0);
    assert.equal(clampKokoroSpeed(0.5), 0.5);
  });

  it("clamps out-of-range speeds to the bounds", () => {
    assert.equal(clampKokoroSpeed(3.5), 3.0);
    assert.equal(clampKokoroSpeed(0.1), 0.5);
  });

  it("falls back to 1.0 for missing/falsy speeds", () => {
    assert.equal(clampKokoroSpeed(undefined), 1.0);
    assert.equal(clampKokoroSpeed(0), 1.0);
  });
});

// ─── speedToProsodyRate ───────────────────────────────────────────────────────

describe("speedToProsodyRate", () => {
  it("maps 1.0 to +0%", () => {
    assert.equal(speedToProsodyRate(1.0), "+0%");
  });

  it("maps faster speeds to positive percentages", () => {
    assert.equal(speedToProsodyRate(1.5), "+50%");
    assert.equal(speedToProsodyRate(2.0), "+100%");
  });

  it("maps slower speeds to negative percentages (no plus sign)", () => {
    assert.equal(speedToProsodyRate(0.75), "-25%");
    assert.equal(speedToProsodyRate(0.5), "-50%");
  });

  it("rounds to whole percent", () => {
    assert.equal(speedToProsodyRate(1.37), "+37%");
    assert.equal(speedToProsodyRate(1.26), "+26%");
  });
});

// ─── clampStartIndex (listening-queue resume position) ─────────────────────

describe("clampStartIndex", () => {
  it("passes through valid 0-based indices", () => {
    assert.equal(clampStartIndex(0, 5), 0);
    assert.equal(clampStartIndex(3, 5), 3);
    assert.equal(clampStartIndex(4, 5), 4); // last chunk
  });

  it("clamps negative and falsy starts to 0", () => {
    assert.equal(clampStartIndex(-2, 5), 0);
    assert.equal(clampStartIndex(null, 5), 0);
    assert.equal(clampStartIndex(undefined, 5), 0);
    assert.equal(clampStartIndex(NaN, 5), 0);
  });

  it("clamps a start beyond the end to the last chunk", () => {
    assert.equal(clampStartIndex(5, 5), 4);
    assert.equal(clampStartIndex(99, 5), 4);
  });

  it("floors fractional starts", () => {
    assert.equal(clampStartIndex(2.9, 5), 2);
  });

  it("returns 0 for an empty chunk list", () => {
    assert.equal(clampStartIndex(0, 0), 0);
    assert.equal(clampStartIndex(7, 0), 0);
    assert.equal(clampStartIndex(3, undefined), 0);
  });
});

// ─── getStreamElementsVoice ───────────────────────────────────────────────────

describe("getStreamElementsVoice", () => {
  it("maps known Edge voices to StreamElements names", () => {
    assert.equal(getStreamElementsVoice("en-GB-SoniaNeural"), "Amy");
    assert.equal(getStreamElementsVoice("en-GB-RyanNeural"), "Brian");
    assert.equal(getStreamElementsVoice("en-US-AriaNeural"), "Joanna");
    assert.equal(getStreamElementsVoice("en-AU-WilliamNeural"), "Russell");
  });

  it("falls back to Amy for unknown or missing voices", () => {
    assert.equal(getStreamElementsVoice("fr-FR-HenriNeural"), "Amy");
    assert.equal(getStreamElementsVoice(undefined), "Amy");
    assert.equal(getStreamElementsVoice(""), "Amy");
  });
});

// ─── edgeSecMsGecV2 / edgeSynthWsUrl (Edge TTS handshake) ───────────────────
//
// Vectors generated with the reference implementation (rany2/edge-tts 7.3.1,
// edge_tts.drm.generate_sec_ms_gec_v2). A 3300-input random differential run
// matched 3300/3300 on 2026-11-28; these fixed points pin the port.

describe("edgeSecMsGecV2", () => {
  it("matches the reference vectors", () => {
    const vectors = [
      [0, "52BC7A17B50DFEC9-28C4394775C8751CD2F6859C030C06DB1489ACAB3B3A7651831FC26895177ED6"],
      [1, "52BC7A17B50DFEC9-28C4394775C8751CD2F6859C030C06DB1489ACAB3B3A7651831FC26895177ED6"],
      [1700000000, "2CD23A2CA0B2595A-F3C846C370E05F9CC83ACC5F995C5F5D87A4D0F14CE8936A0F902E64099E38A2"],
      [1764348000, "CE6CB15D565ED5CC-E4C76B08A338E9F8E18D33148F6F63F45540A46134458B44EE310124C15E3DA0"],
      [1764355199, "D8C6CFE92D7FC7A1-7DE2C77B8F5A39184D73CB21EB88D86C196A90F790A5F11BADA32A892833A51B"],
      [1764355200, "2531DFED1254345B-83096D256CA5F4A0725FD0A3210C15A734C3B7F0241A7AAB773E350C3F6386C4"],
      [4102444800, "DD230DB44FEE2FD7-DA0D4FA797866E36C992FABB81DD2F9DB37EB74D675D63228277003DCD3F9F8C"],
    ];
    for (const [ts, expected] of vectors) assert.equal(edgeSecMsGecV2(ts), expected, `ts=${ts}`);
  });

  it("emits the 16-64 upper-hex token shape Microsoft expects", () => {
    for (const ts of [0, 1, 1764348000, 4102444800]) {
      assert.match(edgeSecMsGecV2(ts), /^[0-9A-F]{16}-[0-9A-F]{64}$/);
    }
  });

  it("quantizes to the 5-minute window (floor of ts/300)", () => {
    assert.equal(edgeSecMsGecV2(1764348000), edgeSecMsGecV2(1764348299));
    assert.notEqual(edgeSecMsGecV2(1764348000), edgeSecMsGecV2(1764348300));
    assert.equal(edgeSecMsGecV2(1764355199), edgeSecMsGecV2(1764355200 - 300 + 1));
  });

  it("floors fractional timestamps (Date.now()/1000)", () => {
    assert.equal(edgeSecMsGecV2(1764348000.987), edgeSecMsGecV2(1764348000));
  });

  it("accepts numeric strings exactly like numbers", () => {
    assert.equal(edgeSecMsGecV2("1764348000"), edgeSecMsGecV2(1764348000));
  });

  it("throws TypeError on non-finite or empty input instead of sending a bad token", () => {
    for (const bad of [NaN, undefined, null, "", "abc", Infinity, {}, true]) {
      assert.throws(() => edgeSecMsGecV2(bad), TypeError, String(bad));
    }
  });
});

describe("edgeSynthWsUrl", () => {
  const base = "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=6A5AA1D4EAFF4E9FB37E23D68491D6F4";

  it("appends ConnectionId + v2 Sec-MS-GEC + version to the base URL", () => {
    const url = edgeSynthWsUrl(base, "conn-123", 1764348000);
    assert.ok(url.startsWith(`${base}&ConnectionId=conn-123&`));
    assert.ok(url.includes(`&Sec-MS-GEC=${edgeSecMsGecV2(1764348000)}`), url);
    assert.ok(url.endsWith(`&Sec-MS-GEC-Version=${EDGE_SEC_MS_GEC_VERSION}`), url);
  });

  it("keeps the trusted client token constant in sync with offscreen.js", () => {
    assert.equal(EDGE_TRUSTED_CLIENT_TOKEN, "6A5AA1D4EAFF4E9FB37E23D68491D6F4");
    assert.match(EDGE_SEC_MS_GEC_VERSION, /^2-\d+\.\d+\.\d+\.\d+$/);
  });

  it("rejects a non-finite clock instead of minting a token for ts=NaN", () => {
    assert.throws(() => edgeSynthWsUrl(base, "c", NaN), TypeError);
  });
});

// ─── silentWavBytes (offscreen keep-alive) ───────────────────────────────────

describe("silentWavBytes", () => {
  it("builds an 8 kHz 8-bit mono PCM WAV header with the right sizes", () => {
    const bytes = silentWavBytes(2);
    const view  = new DataView(bytes.buffer);
    const text  = (o, n) => String.fromCharCode(...bytes.subarray(o, o + n));
    assert.equal(bytes.length, 44 + 16000);
    assert.equal(text(0, 4), "RIFF");
    assert.equal(view.getUint32(4, true), 36 + 16000);
    assert.equal(text(8, 4), "WAVE");
    assert.equal(text(12, 4), "fmt ");
    assert.equal(view.getUint32(16, true), 16);
    assert.equal(view.getUint16(20, true), 1);   // PCM
    assert.equal(view.getUint16(22, true), 1);   // mono
    assert.equal(view.getUint32(24, true), 8000);
    assert.equal(view.getUint32(28, true), 8000);
    assert.equal(view.getUint16(32, true), 1);
    assert.equal(view.getUint16(34, true), 8);
    assert.equal(text(36, 4), "data");
    assert.equal(view.getUint32(40, true), 16000);
  });

  it("is DC silence — every sample byte is the 8-bit midpoint", () => {
    const bytes = silentWavBytes(1);
    assert.ok(bytes.subarray(44).every((b) => b === 0x80));
  });

  it("handles boundary durations: 0, negative, NaN and junk give a header-only clip", () => {
    for (const bad of [0, -5, NaN, "abc", null, undefined]) {
      assert.equal(silentWavBytes(bad).length, 44, String(bad));
    }
    assert.equal(silentWavBytes("2").length, 44 + 16000, "numeric strings work like numbers");
  });
});

// ─── Offscreen keep-alive tone ───────────────────────────────────────────────
// Chrome only counts AUDIBLE audio toward an offscreen document's lifetime
// (see the keep-alive note in pv-utils.js for the measurement). These tests
// pin the signal that exists because of that: a quiet 30 Hz sine.

describe("keepAliveToneWavBytes", () => {
  const tone = require("./pv-utils.js");
  const {
    keepAliveToneWavBytes, silentWavBytes,
    KEEP_ALIVE_TONE_SAMPLE_RATE, KEEP_ALIVE_TONE_HZ, KEEP_ALIVE_TONE_AMPLITUDE,
  } = tone;

  const samples = (bytes) => {
    const view = new DataView(bytes.buffer);
    const out = [];
    for (let offset = 44; offset + 1 < bytes.length; offset += 2) out.push(view.getInt16(offset, true));
    return out;
  };

  it("is a 16-bit mono PCM WAV with a correct header and exact length", () => {
    const bytes = keepAliveToneWavBytes(2);
    const view  = new DataView(bytes.buffer);
    const text  = (from, to) => String.fromCharCode(...bytes.slice(from, to));
    assert.equal(text(0, 4), "RIFF");
    assert.equal(text(8, 12), "WAVE");
    assert.equal(text(12, 16), "fmt ");
    assert.equal(text(36, 40), "data");
    assert.equal(view.getUint32(4, true), bytes.length - 8, "RIFF size covers everything after it");
    assert.equal(view.getUint32(16, true), 16, "PCM fmt chunk size");
    assert.equal(view.getUint16(20, true), 1, "PCM");
    assert.equal(view.getUint16(22, true), 1, "mono");
    assert.equal(view.getUint32(24, true), KEEP_ALIVE_TONE_SAMPLE_RATE, "sample rate");
    assert.equal(view.getUint32(28, true), KEEP_ALIVE_TONE_SAMPLE_RATE * 2, "byte rate = 16-bit mono");
    assert.equal(view.getUint16(32, true), 2, "block align");
    assert.equal(view.getUint16(34, true), 16, "bits per sample");
    assert.equal(view.getUint32(40, true), bytes.length - 44, "data chunk size");
    assert.equal(bytes.length, 44 + 2 * KEEP_ALIVE_TONE_SAMPLE_RATE * 2);
  });

  it("is a sine at the configured frequency and amplitude — not silence", () => {
    const data = samples(keepAliveToneWavBytes(1));
    assert.equal(data.length, KEEP_ALIVE_TONE_SAMPLE_RATE);
    let peak = 0, sumSquares = 0, crossings = 0;
    for (let i = 0; i < data.length; i++) {
      peak = Math.max(peak, Math.abs(data[i]));
      sumSquares += data[i] * data[i];
      if (i > 0 && data[i - 1] < 0 && data[i] >= 0) crossings++;
    }
    assert.ok(peak >= KEEP_ALIVE_TONE_AMPLITUDE - 1 && peak <= KEEP_ALIVE_TONE_AMPLITUDE, `peak ${peak}`);
    const rms = Math.sqrt(sumSquares / data.length);
    assert.ok(Math.abs(rms - KEEP_ALIVE_TONE_AMPLITUDE / Math.SQRT2) < 1, `rms ${rms} of a sine`);
    assert.ok(Math.abs(crossings - KEEP_ALIVE_TONE_HZ) <= 1, `${crossings} rising zero crossings in 1 s`);
    assert.ok(data.filter((sample) => sample !== 0).length > data.length * 0.9, "a continuous tone, not sparse clicks");
    // DC-free: a sine must not push the speaker cone to one side.
    const mean = data.reduce((sum, sample) => sum + sample, 0) / data.length;
    assert.ok(Math.abs(mean) < 0.01, `mean ${mean}`);
    assert.notDeepEqual(
      [...keepAliveToneWavBytes(1).slice(0, 44)],
      [...silentWavBytes(1).slice(0, 44)],
      "a different format from the silent source (16-bit vs 8-bit)",
    );
  });

  it("loops seamlessly at the 2 s the product uses (a whole number of cycles)", () => {
    const data = samples(keepAliveToneWavBytes(2));
    assert.equal((data.length * KEEP_ALIVE_TONE_HZ) % KEEP_ALIVE_TONE_SAMPLE_RATE, 0,
      "2 s holds a whole number of cycles, so the loop point is continuous");
    assert.equal(data[0], 0, "starts at the zero crossing");
    const step = (2 * Math.PI * KEEP_ALIVE_TONE_HZ) / KEEP_ALIVE_TONE_SAMPLE_RATE;
    const lastExpected = KEEP_ALIVE_TONE_AMPLITUDE * Math.sin(step * (data.length - 1));
    assert.ok(Math.abs(data[data.length - 1] - lastExpected) <= 1, "the last sample continues the curve into sample 0");
  });

  it("sits at the level Chrome counts, with margin over the measured threshold", () => {
    // Measured in Chromium 151: 8 LSB ignored, 16 LSB counted (440 Hz, 16-bit).
    assert.ok(KEEP_ALIVE_TONE_AMPLITUDE >= 4 * 16, "at least 12 dB above the lowest level Chrome counted");
    assert.ok(KEEP_ALIVE_TONE_AMPLITUDE <= 32767 / 16, "quiet: no louder than about -24 dBFS");
    assert.ok(KEEP_ALIVE_TONE_HZ <= 40, "sub-bass: below what laptop speakers and most earbuds reproduce");
    assert.ok(KEEP_ALIVE_TONE_HZ >= 20, "still a tone, not DC");
  });

  it("boundary values: 0, negative, non-numeric and oversized seconds", () => {
    for (const seconds of [0, -5, NaN, undefined, null, "", "abc", {}]) {
      assert.equal(keepAliveToneWavBytes(seconds).length, 44, `header only for ${String(seconds)}`);
    }
    assert.equal(keepAliveToneWavBytes(0.5).length, 44 + KEEP_ALIVE_TONE_SAMPLE_RATE, "half a second");
    assert.equal(keepAliveToneWavBytes(1000).length, 44 + 10 * KEEP_ALIVE_TONE_SAMPLE_RATE * 2, "clamped to 10 s");
    assert.equal(keepAliveToneWavBytes("2").length, keepAliveToneWavBytes(2).length, "numeric strings like Number()");
  });

  it("is deterministic and is a fresh buffer each call", () => {
    const first = keepAliveToneWavBytes(2);
    const second = keepAliveToneWavBytes(2);
    assert.deepEqual([...first], [...second]);
    assert.notEqual(first.buffer, second.buffer, "callers may keep their own copy");
  });
});
