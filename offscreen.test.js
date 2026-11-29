const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { splitIntoSentences } = require("./lib/pv-utils.js");
const { countWords, wordOrdinalFromFraction } = require("./lib/pv-highlight.js");

test("Browser TTS waits for voices and keeps the selected voice across sentences", async () => {
  const spoken = [];
  const messages = [];
  const listeners = new Map();
  let voices = [];
  const selected = { name: "Chosen voice" };
  const synthesis = {
    cancel() {},
    getVoices: () => voices,
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener: (name) => listeners.delete(name),
    speak: (utterance) => spoken.push(utterance),
  };
  const context = {
    window: {},
    document: {},
    chrome: { runtime: { onMessage: { addListener() {} }, sendMessage: async (message) => {
      messages.push(message);
      return {};
    } } },
    speechSynthesis: synthesis,
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
    splitIntoSentences,
    clampStartIndex: (index) => index,
    wordOrdinalAtRawChar: () => 0,
    setTimeout,
    clearTimeout,
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(require.resolve("./offscreen.js"), "utf8"), context);

  const playback = context.speakWithLocalTTS("One sentence. Two sentences.", selected.name, 1);
  assert.equal(spoken.length, 0);
  voices = [selected, { name: "Other voice" }];
  listeners.get("voiceschanged")();
  await playback;
  assert.equal(spoken.length, 1);
  assert.equal(spoken[0].voice, selected);
  spoken[0].onend();
  assert.equal(spoken.length, 2);
  assert.equal(spoken[1].voice, selected);
  const sentBeforeLateEvent = messages.length;
  spoken[0].onboundary({ name: "word", charIndex: 4 });
  spoken[0].onend();
  assert.equal(messages.length, sentBeforeLateEvent);
  assert.equal(spoken.length, 2);
});

test("Edge TTS keeps the first working provider for later chunks", async () => {
  const context = {
    window: {}, document: {},
    chrome: { runtime: { onMessage: { addListener() {} }, sendMessage: async () => ({}) } },
    buildEngineChunks: () => [
      { text: "First.", sentenceStart: 0 },
      { text: "Second.", sentenceStart: 1 },
    ],
    clampStartIndex: (index) => index,
    splitIntoSentences,
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(require.resolve("./offscreen.js"), "utf8"), context);
  let bingCalls = 0;
  let googleCalls = 0;
  context.edgeTTSChunkViaBing = async () => { bingCalls++; throw new Error("Bing unavailable"); };
  context.edgeTTSChunkViaGoogle = async () => { googleCalls++; return {}; };
  context.playAudioBlob = async () => {};
  context.makeHighlightTracker = () => () => {};

  await context.speakWithEdgeTTS("First. Second.", "voice", 1);
  assert.equal(bingCalls, 1);
  assert.equal(googleCalls, 2);
});

test("Edge TTS Bing handshake URL carries a v2 Sec-MS-GEC token and a ConnectionId", async () => {
  // Microsoft answers the legacy handshake (token + ConnectionId only) with
  // HTTP 403 since 2026-10-12; this pins the URL the code REALLY hands to
  // new WebSocket(), through the real edgeSynthWsUrl, not a re-typed string.
  const { edgeSynthWsUrl, edgeSecMsGecV2, EDGE_SEC_MS_GEC_VERSION } = require("./lib/pv-utils.js");
  const pvUtils = require("./lib/pv-utils.js");
  const NOW_MS = 1764348000123;
  const sockets = [];
  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.sent = [];
      sockets.push(this);
    }
    send(frame) { this.sent.push(frame); }
    close() { this.onclose && this.onclose(); }
  }
  const context = {
    window: {}, document: {},
    chrome: { runtime: { onMessage: { addListener() {} }, sendMessage: async () => ({}) } },
    WebSocket: FakeWebSocket, Blob, TextDecoder, DataView,
    // The REAL lib/pv-utils.js globals, exactly as offscreen.html loads them.
    ...pvUtils,
    setTimeout, clearTimeout,
    Date: class extends Date { static now() { return NOW_MS; } },
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(require.resolve("./offscreen.js"), "utf8"), context);

  const pending = context.edgeTTSChunkViaBing("en-GB-SoniaNeural", "Hello there.", 1);
  assert.equal(sockets.length, 1);
  const ws = sockets[0];
  assert.ok(ws.url.startsWith(
    "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1"
    + "?TrustedClientToken=6A5AA1D4EAFF4E9FB37E23D68491D6F4&ConnectionId="), ws.url);
  assert.ok(/[?&]ConnectionId=[0-9a-f]{32}&/.test(ws.url), ws.url);
  assert.ok(ws.url.includes(`&Sec-MS-GEC=${edgeSecMsGecV2(NOW_MS / 1000)}`), ws.url);
  assert.ok(ws.url.endsWith(`&Sec-MS-GEC-Version=${EDGE_SEC_MS_GEC_VERSION}`), ws.url);
  assert.equal(ws.binaryType, "arraybuffer");

  ws.onopen();
  assert.equal(ws.sent.length, 2, "config + ssml frames on open");
  assert.ok(ws.sent[0].includes("wordBoundaryEnabled"));
  // 36-char ids get a 1002 protocol error after this frame (2026-11-28).
  assert.match(ws.sent[1], /^X-RequestId:[0-9a-f]{32}\r\nContent-Type:application\/ssml\+xml/, ws.sent[1].slice(0, 80));
  assert.match(ws.sent[1], /<voice name='en-GB-SoniaNeural'>/);
  ws.onmessage({ data: "X-RequestId:abc\r\nPath:turn.end\r\n" });
  const result = await pending;
  assert.equal(result.blob.type, "audio/mpeg");
  assert.equal(result.wordEvents.length, 0);
});

test("Edge TTS Google fallback says so in the status (backup voice)", async () => {
  const states = [];
  const context = {
    window: {}, document: {},
    chrome: { runtime: {
      onMessage: { addListener() {} },
      sendMessage: async (message) => { states.push(message.payload); return {}; },
    } },
    buildEngineChunks: () => [
      { text: "First.", sentenceStart: 0 },
      { text: "Second.", sentenceStart: 1 },
    ],
    clampStartIndex: (index) => index,
    splitIntoSentences,
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(require.resolve("./offscreen.js"), "utf8"), context);
  context.edgeTTSChunkViaBing = async () => { throw new Error("HTTP 403"); };
  context.edgeTTSChunkViaGoogle = async () => ({});
  context.playAudioBlob = async () => {};
  context.makeHighlightTracker = () => () => {};

  await context.speakWithEdgeTTS("First. Second.", "voice", 1);
  const playing = states.filter((s) => /^Playing/.test(s.statusText));
  assert.deepEqual(playing.map((s) => s.statusText), [
    "Playing… 1/2 (backup voice)",
    "Playing… 2/2 (backup voice)",
  ]);
  assert.deepEqual(playing.map((s) => s.provider), ["google", "google"]);
  assert.ok(!states.some((s) => /connection lost/.test(s.statusText)),
    "a 403 before any audio is not a mid-stream loss");
});

test("Cloud fetch holds the offscreen document open: a silent loop that only turns audible after 20 s, released when the real audio plays", async () => {
  // Chrome closes an AUDIO_PLAYBACK offscreen document 30 s after its last
  // AUDIBLE audio, and a silent stream is not audible (measured 2026-11-29:
  // the document was torn down anyway). So a fetch gap starts silent —
  // normal 1–2 s fetches never make a sound — and only a gap that already
  // threatens the document switches to the tone. Driven through the REAL
  // message router, player and state reporter; only the network fetch, the
  // Audio elements and the timers are fake.
  const hostSetTimeout = setTimeout;
  const audios = [];
  const seen = {};
  const states = [];
  const timers = new Map();
  let timerSeq = 0;
  let onMessage = null;

  class FakeAudio {
    constructor(src) {
      this.src = src; this.paused = true; this.loop = false;
      this.currentTime = 0; this.duration = 1;
      audios.push(this);
    }
    play() {
      this.paused = false;
      if (!this.loop) seen.realPlay = read("({ paused: keepAliveAudio && keepAliveAudio.paused })");
      // The clip ends on a later task, like a real element.
      hostSetTimeout(() => {
        if (!this.paused && this.onended) { this.paused = true; this.onended(); }
      }, 0);
      return Promise.resolve();
    }
    pause() { this.paused = true; }
  }

  const context = {
    window: {}, document: {},
    chrome: { runtime: {
      onMessage: { addListener: (listener) => { onMessage = listener; } },
      sendMessage: async (message) => {
        if (message.type === "stateUpdate") states.push(message.payload);
        return {};
      },
    } },
    Audio: FakeAudio, Blob, URL,
    setTimeout: (fn, ms) => { timers.set(++timerSeq, { fn, ms }); return timerSeq; },
    clearTimeout: (id) => { timers.delete(id); },
  };
  vm.createContext(context);
  // The REAL lib globals, in the order offscreen.html loads them.
  for (const file of ["lib/pv-utils.js", "lib/pv-highlight.js", "lib/pv-shortcuts.js",
                      "lib/pv-pdf.js", "lib/pv-kokoro.js", "lib/pv-transport.js", "offscreen.js"]) {
    vm.runInContext(fs.readFileSync(require.resolve("./" + file), "utf8"), context);
  }
  // Top-level `let`/`const` bindings of a script are lexical, not properties of
  // the context object — read them through the context itself.
  // Cross-realm vm objects fail deepStrictEqual — normalize through JSON.
  const read = (expr) => {
    const value = vm.runInContext(expr, context);
    return value && typeof value === "object" ? JSON.parse(JSON.stringify(value)) : value;
  };

  const clip = () => ({ blob: new Blob([new Uint8Array([1, 2, 3])], { type: "audio/mpeg" }), wordEvents: [] });
  context.edgeTTSChunkViaBing = async () => {
    seen.duringFetch = read("({ loop: keepAliveAudio.loop, paused: keepAliveAudio.paused, src: String(keepAliveAudio.src).slice(0, 5) })");
    return clip();
  };

  const waitFor = async (predicate) => {
    const deadline = Date.now() + 2000;
    while (!predicate() && Date.now() < deadline) {
      await new Promise((resolve) => hostSetTimeout(resolve, 5));
    }
    return predicate();
  };

  const send = (message) => onMessage({ target: "offscreen", ...message }, {}, () => {});
  const kaPlaying = () => read("!!(keepAliveAudio && !keepAliveAudio.paused)");
  const finished = () => /^Finished/.test(states.at(-1)?.statusText || "");
  const pendingFetch = (held) => { context.edgeTTSChunkViaBing = held; };
  const fire = (ms) => {
    // A real fired timeout is gone from the queue; do the same in the fake.
    const entry = [...timers.entries()].find(([, timer]) => timer.ms === ms);
    assert.ok(entry, `a ${ms} ms timer is armed`);
    timers.delete(entry[0]);
    entry[1].fn();
  };

  // ── a normal fetch: silent loop, never a tone ─────────────────────────────
  send({ type: "play", payload: { text: "First.", engine: "edge", voice: "voice", speed: 1 } });
  assert.ok(await waitFor(finished), "playback finishes: " + JSON.stringify(states.map((s) => s.statusText)));
  assert.deepEqual(seen.duringFetch, { loop: true, paused: false, src: "blob:" });
  assert.deepEqual(seen.realPlay, { paused: true }, "real audio owns the document");
  assert.equal(kaPlaying(), false, "Finished ✓ lets Chrome close the document");
  assert.equal(audios.filter((a) => a.loop).length, 1, "one keep-alive element is reused, not one per chunk");
  assert.equal(audios.length, 2, "the keep-alive plus the one real clip");
  assert.ok(states.some((s) => /^Playing/.test(s.statusText) && s.provider === "bing"),
    "the chunk played on the Bing path");
  assert.equal(timers.size, 0, "the keep-alive bounds are cleared once the real audio took over");
  assert.equal(read("keepAliveToneUrl"), null, "a normal fetch never escalates: no tone source is ever created");

  // ── a long gap: silent first, the tone after 20 s, once ───────────────────
  let releaseFetch = null;
  pendingFetch(() => new Promise((resolve) => { releaseFetch = resolve; }));
  send({ type: "play", payload: { text: "Second.", engine: "edge", voice: "voice", speed: 1 } });
  assert.ok(await waitFor(() => kaPlaying()), "keep-alive starts while the fetch is pending");
  assert.equal(read("keepAliveAudio.src === keepAliveSilentUrl"), true, "the gap starts silent");
  assert.equal(read("keepAliveToneUrl"), null, "nothing to hear after a moment of silence");
  assert.deepEqual([...timers.values()].map((t) => t.ms), [120000, 20000],
    "bounded at 2× the longest engine request cap, with one escalation armed");
  fire(20000); // 20 s into the same gap
  assert.equal(read("keepAliveAudio.src === keepAliveToneUrl"), true, "the loop switched to the tone Chrome can hear");
  assert.equal(kaPlaying(), true, "and keeps playing");
  assert.ok(/^blob:/.test(read("String(keepAliveToneUrl)")), "the tone is a real audio source");
  assert.equal(read("keepAliveEscalateTimer"), null);
  read("startKeepAlive()"); // the next chunk fetched inside the same gap
  assert.equal(read("keepAliveAudio.src === keepAliveToneUrl"), true, "stays on the tone");
  assert.equal(timers.size, 1, "no second escalation for the same gap; only the hard cap is re-armed");

  // ── real audio takes over: released, and the next gap starts silent ──────
  releaseFetch(clip());
  assert.ok(await waitFor(finished), "plays after the slow fetch");
  assert.equal(kaPlaying(), false, "real audio owns the document again");
  assert.equal(read("keepAliveAudio.src === keepAliveSilentUrl"), true, "the next gap starts silent again");
  assert.equal(read("keepAliveEscalateTimer"), null);
  assert.equal(timers.size, 0);

  // ── stop mid-fetch releases the document too ──────────────────────────────
  pendingFetch(() => new Promise(() => {}));
  send({ type: "play", payload: { text: "Third.", engine: "edge", voice: "voice", speed: 1 } });
  assert.ok(await waitFor(() => kaPlaying()), "keep-alive starts while the fetch is pending");
  send({ type: "stop", payload: {} });
  assert.equal(kaPlaying(), false);
  assert.equal(timers.size, 0);
  read("startKeepAlive()");
  assert.equal(kaPlaying(), false, "no keep-alive once stopped");

  // ── a paused player must let Chrome close the document (resume restarts it) ──
  send({ type: "play", payload: { text: "Fourth.", engine: "edge", voice: "voice", speed: 1 } });
  assert.ok(await waitFor(() => kaPlaying()), "keep-alive starts while the fetch is pending");
  fire(20000);
  assert.equal(read("keepAliveAudio.src === keepAliveToneUrl"), true);
  send({ type: "pause", payload: {} });
  assert.equal(kaPlaying(), false, "pause releases the keep-alive");
  assert.equal(read("keepAliveAudio.src === keepAliveSilentUrl"), true, "and resets it to silent");
  assert.equal(timers.size, 0, "including the escalation: nothing audible while paused");

  // ── fail-safe: a fetch that never answers cannot hold the document forever ──
  send({ type: "play", payload: { text: "Fifth.", engine: "edge", voice: "voice", speed: 1 } });
  assert.ok(await waitFor(() => kaPlaying()), "keep-alive starts while the fetch is pending");
  fire(120000); // the cap fires
  assert.equal(kaPlaying(), false, "the loop stops by itself at the cap");
  assert.equal(read("keepAliveAudio.src === keepAliveSilentUrl"), true, "and resets to silent");
  assert.equal(timers.size, 0);
  send({ type: "stop", payload: {} });
});

test("Kokoro reports a later connection loss without changing voices", async () => {
  const states = [];
  const context = {
    window: {}, document: {},
    chrome: { runtime: {
      onMessage: { addListener() {} },
      sendMessage: async (message) => { states.push(message); return {}; },
    } },
    buildEngineChunks: () => [
      { text: "First.", sentenceStart: 0 },
      { text: "Second.", sentenceStart: 1 },
    ],
    clampStartIndex: (index) => index,
    clampKokoroSpeed: (speed) => speed,
    KOKORO_BASE_URL: "http://127.0.0.1:8881",
    classifyKokoroFailure: () => "unreachable",
    shouldFallbackToBrowserLocal: () => true,
    splitIntoSentences,
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(require.resolve("./offscreen.js"), "utf8"), context);
  context.probeKokoroServer = async () => ({ reachable: true });
  let requests = 0;
  context.fetchWithTimeout = async () => {
    if (++requests === 2) throw new Error("connection lost");
    return { ok: true, blob: async () => ({}) };
  };
  context.playAudioBlob = async () => {};
  context.makeHighlightTracker = () => () => {};
  let browserFallbacks = 0;
  context.speakWithLocalTTS = () => { browserFallbacks++; };

  await context.speakWithKokoro("First. Second.", "af_heart", 1);
  assert.equal(requests, 2);
  assert.equal(browserFallbacks, 0);
  assert.ok(states.some((message) => message.payload?.statusText ===
    "Kokoro connection lost. Press play to retry."));
});

test("Browser TTS moves word progress without boundary events and applies speed to the next sentence", async () => {
  const messages = [];
  const spoken = [];
  let onMessage;
  let tick;
  let now = 0;
  const context = {
    window: {}, document: {},
    chrome: { runtime: {
      onMessage: { addListener: (listener) => { onMessage = listener; } },
      sendMessage: async (message) => { messages.push(message); return {}; },
    } },
    speechSynthesis: {
      cancel() {}, getVoices: () => [{ name: "Emma" }],
      speak: (utterance) => spoken.push(utterance),
    },
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
    splitIntoSentences,
    clampStartIndex: (index) => index,
    countWords,
    wordOrdinalFromFraction,
    Date: { now: () => now },
    setInterval: (callback) => { tick = callback; return 1; },
    clearInterval() {},
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(require.resolve("./offscreen.js"), "utf8"), context);
  await context.speakWithLocalTTS("First sentence has several words to read. Second sentence follows.", "Emma", 1);
  spoken[0].onstart();
  now = 1300;
  tick();
  assert.ok(messages.some((message) => message.type === "highlightUpdate" && message.payload.word > 0));

  onMessage({ target: "offscreen", type: "setSpeed", payload: { speed: 2 } }, {}, () => {});
  await Promise.resolve();
  spoken[0].onend();
  assert.equal(spoken[1].rate, 2);
});
