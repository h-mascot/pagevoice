const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { splitIntoSentences } = require("./lib/pv-utils.js");
const { countWords, wordOrdinalFromFraction } = require("./lib/pv-highlight.js");

const OFFSCREEN_SOURCE = fs.readFileSync(require.resolve("./offscreen.js"), "utf8");
let PV_STREAM_SOURCE;
function pvStreamSource() {
  return PV_STREAM_SOURCE ||= fs.readFileSync(require.resolve("./lib/pv-stream.js"), "utf8");
}

// These fakes deliberately model only the browser contracts used by the
// streaming path.  They are synchronous at the edges and use the host
// microtask queue, so a stalled socket can be tested without a real sleep.
function makeIssue33Runtime({ mediaSource = true, mediaSourceSupported = true, preloadStream = true,
  deferSourceBuffer = false } = {}) {
  const messages = [];
  const sockets = [];
  const mediaSources = [];
  const audios = [];
  const revokedUrls = [];
  const scripts = [];
  const objectValues = new Map();
  const pendingSourceUpdates = [];
  let objectSeq = 0;
  let onMessage = null;
  let context;

  const timers = new Map();
  let timerSeq = 0;
  let now = 0;
  const setFakeTimeout = (fn, ms = 0) => {
    const id = ++timerSeq;
    timers.set(id, { fn, due: now + Math.max(0, Number(ms) || 0), interval: 0 });
    return id;
  };
  const setFakeInterval = (fn, ms = 0) => {
    const id = ++timerSeq;
    timers.set(id, { fn, due: now + Math.max(0, Number(ms) || 0), interval: Math.max(1, Number(ms) || 1) });
    return id;
  };
  const clearFakeTimer = (id) => timers.delete(id);
  const advance = (ms) => {
    now += ms;
    let next;
    while ((next = [...timers.entries()]
      .filter(([, timer]) => timer.due <= now)
      .sort((a, b) => a[1].due - b[1].due)[0])) {
      const [id, timer] = next;
      if (timer.interval) timer.due += timer.interval;
      else timers.delete(id);
      timer.fn();
    }
  };

  class FakeSourceBuffer {
    constructor() {
      this.updating = false;
      this.appended = [];
      this.listeners = new Map();
      this.onupdateend = null;
    }
    addEventListener(name, fn) {
      if (!this.listeners.has(name)) this.listeners.set(name, []);
      this.listeners.get(name).push(fn);
    }
    removeEventListener(name, fn) {
      this.listeners.set(name, (this.listeners.get(name) || []).filter((entry) => entry !== fn));
    }
    appendBuffer(bytes) {
      assert.equal(this.updating, false, "append queue serializes SourceBuffer updates");
      this.appended.push(bytes);
      this.updating = true;
      const finish = () => {
        this.updating = false;
        this.onupdateend?.();
        for (const fn of this.listeners.get("updateend") || []) fn();
      };
      if (deferSourceBuffer) pendingSourceUpdates.push(finish);
      else Promise.resolve().then(finish);
    }
    get buffered() {
      const count = this.appended.length;
      return {
        length: count ? 1 : 0,
        start: () => 0,
        end: () => count * 1.25,
      };
    }
  }

  class FakeMediaSource {
    static isTypeSupported(type) {
      assert.equal(type, "audio/mpeg");
      return mediaSourceSupported;
    }
    constructor() {
      this.readyState = "closed";
      this.listeners = new Map();
      this.sourceBuffers = [];
      this.endCount = 0;
      mediaSources.push(this);
    }
    addEventListener(name, fn) {
      if (!this.listeners.has(name)) this.listeners.set(name, []);
      this.listeners.get(name).push(fn);
    }
    removeEventListener(name, fn) {
      this.listeners.set(name, (this.listeners.get(name) || []).filter((entry) => entry !== fn));
    }
    open() {
      if (this.readyState !== "closed") return;
      this.readyState = "open";
      for (const fn of this.listeners.get("sourceopen") || []) fn();
      this.onsourceopen?.();
    }
    addSourceBuffer(type) {
      assert.equal(this.readyState, "open", "SourceBuffer is added after MediaSource attaches");
      assert.equal(type, "audio/mpeg");
      const buffer = new FakeSourceBuffer();
      this.sourceBuffers.push(buffer);
      return buffer;
    }
    endOfStream() {
      this.endCount++;
      this.readyState = "ended";
      for (const audio of audios) {
        if (objectValues.get(audio.src) === this) audio.duration = 12;
      }
    }
  }

  class FakeAudio {
    constructor(src = "") {
      this.src = src;
      this.paused = true;
      this.loop = false;
      this.currentTime = 0;
      this.duration = 12;
      this.playbackRate = 1;
      this.defaultPlaybackRate = 1;
      this.playCount = 0;
      this.pauseCount = 0;
      this.listeners = new Map();
      this.onended = null;
      this.onerror = null;
      this.ontimeupdate = null;
      this.onwaiting = null;
      this.onplaying = null;
      this.onpause = null;
      this.oncanplay = null;
      audios.push(this);
      const value = objectValues.get(src);
      if (value instanceof FakeMediaSource) {
        this.duration = Infinity;
        queueMicrotask(() => value.open());
      }
    }
    addEventListener(name, fn) {
      if (!this.listeners.has(name)) this.listeners.set(name, []);
      this.listeners.get(name).push(fn);
    }
    removeEventListener(name, fn) {
      this.listeners.set(name, (this.listeners.get(name) || []).filter((entry) => entry !== fn));
    }
    emit(name, event = {}) {
      if (name === "ended" && Number.isFinite(this.duration) && this.duration > 0) {
        this.currentTime = this.duration;
      }
      if (name === "ended") this.paused = true;
      if (name === "pause") this.paused = true;
      if (name === "playing") this.paused = false;
      this[`on${name}`]?.(event);
      for (const fn of this.listeners.get(name) || []) fn(event);
    }
    play() {
      this.paused = false;
      this.playCount++;
      queueMicrotask(() => this.emit("playing"));
      return Promise.resolve();
    }
    pause() {
      const wasPlaying = !this.paused;
      this.paused = true;
      this.pauseCount++;
      if (wasPlaying) this.emit("pause");
    }
    load() {}
    get buffered() {
      const value = objectValues.get(this.src);
      return value?.sourceBuffers?.[0]?.buffered || { length: 0, start: () => 0, end: () => 0 };
    }
  }

  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.sent = [];
      this.binaryType = "";
      this.closed = false;
      this.readyState = 1;
      sockets.push(this);
    }
    send(frame) { this.sent.push(frame); }
    close() {
      if (this.closed) return;
      this.closed = true;
      this.readyState = 3;
      this.onclose?.();
    }
    open() { this.onopen?.(); }
    message(data) { this.onmessage?.({ data }); }
    error() { this.onerror?.(new Error("socket error")); }
  }

  const fakeURL = {
    createObjectURL(value) {
      const url = `blob:issue-33-${++objectSeq}`;
      objectValues.set(url, value);
      return url;
    },
    revokeObjectURL(url) {
      revokedUrls.push(url);
      objectValues.delete(url);
    },
  };

  const document = {
    head: {
      appendChild(element) {
        scripts.push(element.src);
        if (element.src.endsWith("lib/pv-stream.js")) {
          vm.runInContext(pvStreamSource(), context);
          element.onload?.();
        }
      },
    },
    createElement() { return {}; },
  };

  context = {
    window: {}, document,
    chrome: { runtime: {
      onMessage: { addListener: (listener) => { onMessage = listener; } },
      getURL: (path) => `chrome-extension://test/${path}`,
      sendMessage: async (message) => { messages.push(message); return {}; },
    } },
    WebSocket: FakeWebSocket,
    Audio: FakeAudio,
    Blob, URL: fakeURL,
    TextDecoder, DataView, TextEncoder, ArrayBuffer, Uint8Array,
    queueMicrotask,
    setTimeout: setFakeTimeout,
    clearTimeout: clearFakeTimer,
    setInterval: setFakeInterval,
    clearInterval: clearFakeTimer,
    Date: class extends Date { static now() { return now; } },
    console,
  };
  if (mediaSource) context.MediaSource = FakeMediaSource;
  vm.createContext(context);
  for (const file of ["lib/pv-utils.js", "lib/pv-highlight.js", "lib/pv-shortcuts.js",
                      "lib/pv-pdf.js", "lib/pv-kokoro.js", "lib/pv-transport.js"]) {
    vm.runInContext(fs.readFileSync(require.resolve("./" + file), "utf8"), context);
  }
  if (preloadStream) vm.runInContext(pvStreamSource(), context);
  vm.runInContext(OFFSCREEN_SOURCE, context);

  const flush = async (turns = 5) => {
    for (let i = 0; i < turns; i++) await Promise.resolve();
  };
  const send = (message) => onMessage({ target: "offscreen", ...message }, {}, () => {});
  const drainSourceBuffers = () => {
    for (const finish of pendingSourceUpdates.splice(0)) finish();
  };
  return {
    context, messages, sockets, mediaSources, audios, revokedUrls, scripts,
    timers, advance, flush, send, drainSourceBuffers,
    objectValue: (url) => objectValues.get(url),
    read: (expression) => vm.runInContext(expression, context),
    realAudios: () => audios.filter((audio) => !audio.loop),
    statePayloads: () => messages.filter((m) => m.type === "stateUpdate").map((m) => m.payload),
  };
}

function audioFrame(bytes = [1, 2, 3]) {
  const header = "X-RequestId:test\r\nPath:audio\r\nContent-Type:audio/mpeg\r\n\r\n";
  const headerBytes = new TextEncoder().encode(header);
  const body = new Uint8Array(bytes);
  const frame = new Uint8Array(2 + headerBytes.length + body.length);
  new DataView(frame.buffer).setUint16(0, headerBytes.length);
  frame.set(headerBytes, 2);
  frame.set(body, 2 + headerBytes.length);
  return frame.buffer;
}

function metadataFrame(events) {
  const body = JSON.stringify({ Metadata: events.map((event) => ({
    Type: "WordBoundary",
    Data: { Offset: event.offset, Duration: event.duration || 1, text: { Text: event.text } },
  })) });
  return `X-RequestId:test\r\nPath:audio.metadata\r\n\r\n${body}`;
}

function turnEndFrame() {
  return "X-RequestId:test\r\nPath:turn.end\r\n\r\n";
}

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

test("Edge TTS starts MSE playback on the first frame and ends it after turn.end", async () => {
  const h = makeIssue33Runtime();
  const playback = h.context.speakWithEdgeTTS("Hello world.", "voice", 1);
  await h.flush();
  assert.equal(h.sockets.length, 1);
  const ws = h.sockets[0];
  ws.open();
  ws.message(metadataFrame([{ offset: 0, text: "Hello" }]));
  ws.message(audioFrame());
  await h.flush();

  const real = h.realAudios()[0];
  assert.ok(real, "a real audio element was created");
  assert.equal(real.duration, Infinity, "live MSE duration is unknown until EOS");
  assert.equal(real.playCount, 1, "first audio frame starts playback");
  assert.equal(h.mediaSources[0].endCount, 0, "turn.end has not arrived yet");
  assert.ok(h.statePayloads().some((state) => /Playing/.test(state.statusText)));

  ws.message(turnEndFrame());
  await h.flush();
  assert.equal(h.mediaSources[0].endCount, 1, "EOS waits for turn.end and the append queue");
  assert.equal(real.duration, 12, "duration becomes finite after EOS");
  real.emit("ended");
  await playback;
  assert.equal(h.statePayloads().at(-1).statusText, "Finished ✓");
});

test("Edge TTS lazy-loads the stream policy before first MSE playback", async () => {
  const h = makeIssue33Runtime({ preloadStream: false });
  const playback = h.context.speakWithEdgeTTS("Hello world.", "voice", 1);
  await h.flush();
  const ws = h.sockets[0];
  ws.open();
  ws.message(audioFrame());
  await h.flush();
  const real = h.realAudios()[0];
  assert.ok(h.scripts.some((src) => src.endsWith("lib/pv-stream.js")), "classic stream script was loaded");
  assert.equal(real.playCount, 1, "first frame plays after the loader resolves");
  ws.message(turnEndFrame());
  await h.flush();
  real.emit("ended");
  await playback;
});

test("Edge TTS ends partial MSE audio after a 15-second stall and stays on Bing", async () => {
  const h = makeIssue33Runtime();
  h.context.buildEngineChunks = () => [
    { text: "First extra.", sentenceStart: 0 },
    { text: "Second.", sentenceStart: 1 },
  ];
  let googleCalls = 0;
  h.context.edgeTTSChunkViaGoogle = async () => { googleCalls++; return {}; };
  const playback = h.context.speakWithEdgeTTS("First. Second.", "voice", 1);
  await h.flush();
  const first = h.sockets[0];
  first.open();
  first.message(metadataFrame([{ offset: 0, text: "First" }]));
  first.message(audioFrame([1, 2]));
  await h.flush();
  const second = h.sockets[1];
  second.open();
  second.message(audioFrame([5, 6]));
  second.message(turnEndFrame());
  await h.flush();
  const firstAudio = h.realAudios()[0];
  assert.equal(firstAudio.playCount, 1);
  h.advance(14999);
  await h.flush();
  assert.equal(h.mediaSources[0].endCount, 0, "the watchdog is not early");
  h.advance(1);
  await h.flush();
  assert.equal(h.mediaSources[0].endCount, 1, "the partial stream is drained at the stall");
  assert.equal(googleCalls, 0, "a post-audio stall does not fall back");

  firstAudio.emit("ended");
  await h.flush();
  assert.equal(h.sockets.length, 3, "the prefetch and one stalled-remainder request are present");
  const remainder = h.sockets[2];
  remainder.open();
  remainder.message(audioFrame([3, 4]));
  remainder.message(turnEndFrame());
  await h.flush();
  const remainderAudio = h.realAudios()[1];
  assert.equal(remainderAudio.playCount, 1);
  remainderAudio.emit("ended");
  await h.flush();
  assert.equal(h.sockets.length, 3, "the next original part reuses its prefetch");
  const secondAudio = h.realAudios()[2];
  assert.equal(secondAudio.playCount, 1);
  secondAudio.emit("ended");
  await playback;
  assert.equal(googleCalls, 0);
  assert.equal(h.statePayloads().at(-1).statusText, "Finished ✓");
});

test("Edge TTS re-requests only the unmapped remainder after a Bing stall", async () => {
  const h = makeIssue33Runtime();
  h.context.buildEngineChunks = () => [{ text: "First second third.", sentenceStart: 4 }];
  const requests = [];
  const originalBing = h.context.edgeTTSChunkViaBing;
  h.context.edgeTTSChunkViaBing = (voice, text, speed) => {
    requests.push({ voice, text, speed });
    return originalBing(voice, text, speed);
  };
  const playback = h.context.speakWithEdgeTTS("First second third.", "voice", 1);
  await h.flush();
  const first = h.sockets[0];
  first.open();
  first.message(metadataFrame([
    { offset: 0, text: "First" },
    // This word starts before the finite EOS at 12 s but ends after it. The
    // retry must keep the partly spoken word in its suffix.
    { offset: 110_000_000, duration: 20_000_000, text: "second" },
  ]));
  first.message(audioFrame());
  await h.flush();
  const firstAudio = h.realAudios()[0];
  assert.equal(firstAudio.playCount, 1);
  h.advance(15000);
  await h.flush();
  firstAudio.emit("ended");
  await h.flush();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].text, "second third.");
  assert.equal(h.sockets.length, 2, "the remainder is requested once");

  const remainder = h.sockets[1];
  remainder.open();
  remainder.message(metadataFrame([{ offset: 0, text: "second" }]));
  remainder.message(audioFrame([8, 9]));
  await h.flush();
  const remainderAudio = h.realAudios()[1];
  assert.equal(remainderAudio.playCount, 1);
  remainderAudio.ontimeupdate();
  const remainderHighlight = h.messages.filter((message) => message.type === "highlightUpdate").at(-1);
  assert.equal(remainderHighlight.payload.sentence, 4, "remainder keeps the original sentence base");
  assert.equal(remainderHighlight.payload.word, 1, "remainder starts after the last spoken word");
  h.advance(15000);
  await h.flush();
  remainderAudio.emit("ended");
  await playback;
  assert.equal(requests.length, 2, "a stall inside the synthetic remainder does not recurse");
  assert.equal(h.statePayloads().at(-1).statusText, "Finished ✓");
});

test("Edge TTS re-requests the unheard remainder when Bing closes the socket before turn.end", async () => {
  // A clean server close fires only onclose (no onerror, no watchdog), so
  // nothing marked the part as stalled: the partial audio played to its end
  // and the loop advanced, silently dropping the rest of the part.
  const h = makeIssue33Runtime();
  h.context.buildEngineChunks = () => [{ text: "First second third.", sentenceStart: 4 }];
  const requests = [];
  const originalBing = h.context.edgeTTSChunkViaBing;
  h.context.edgeTTSChunkViaBing = (voice, text, speed, live) => {
    requests.push({ text, live });
    return originalBing(voice, text, speed, live);
  };
  let googleCalls = 0;
  h.context.edgeTTSChunkViaGoogle = async () => { googleCalls++; return {}; };
  const playback = h.context.speakWithEdgeTTS("First second third.", "voice", 1);
  await h.flush();
  const first = h.sockets[0];
  first.open();
  first.message(metadataFrame([
    { offset: 0, text: "First" },
    { offset: 110_000_000, duration: 20_000_000, text: "second" },
  ]));
  first.message(audioFrame([1, 2]));
  await h.flush();
  const firstAudio = h.realAudios()[0];
  assert.equal(firstAudio.playCount, 1);
  first.close();
  await h.flush();
  assert.equal(h.mediaSources[0].endCount, 1, "the partial stream is drained");
  firstAudio.emit("ended");
  await h.flush(10);
  assert.equal(requests.length, 2, "the unheard remainder is requested once");
  assert.equal(requests[1].text, "second third.");
  assert.equal(h.sockets.length, 2);
  assert.equal(googleCalls, 0, "a close after audio started does not fall back");

  const remainder = h.sockets[1];
  remainder.open();
  remainder.message(audioFrame([7, 8]));
  remainder.message(turnEndFrame());
  await h.flush();
  const remainderAudio = h.realAudios()[1];
  assert.equal(remainderAudio.playCount, 1);
  remainderAudio.emit("ended");
  await playback;
  assert.equal(requests.length, 2);
  assert.equal(googleCalls, 0);
  assert.equal(h.statePayloads().at(-1).statusText, "Finished ✓");
});

test("Edge TTS whole-file path: a close before turn.end is a stall, a close after turn.end is not", async () => {
  // Without MediaSource the stream finishes on close, after turn.end has
  // already arrived.  Only a close that beats turn.end is a partial part.
  const stalledRun = makeIssue33Runtime({ mediaSource: false });
  stalledRun.context.buildEngineChunks = () => [{ text: "First second.", sentenceStart: 0 }];
  let googleCalls = 0;
  const googleTexts = [];
  stalledRun.context.edgeTTSChunkViaGoogle = async (_voice, text) => { googleCalls++; googleTexts.push(text); return {}; };
  stalledRun.context.playAudioBlob = async () => {};
  const stalledPlayback = stalledRun.context.speakWithEdgeTTS("First second.", "voice", 1);
  await stalledRun.flush();
  const partial = stalledRun.sockets[0];
  partial.open();
  partial.message(metadataFrame([{ offset: 0, text: "First" }]));
  partial.message(audioFrame([1, 2]));
  await stalledRun.flush();
  partial.close();
  await stalledPlayback;
  assert.deepEqual(googleTexts, ["First second."],
    "no word boundary was reached at media time 0, so the whole part goes to Google instead of being skipped");

  const completeRun = makeIssue33Runtime({ mediaSource: false });
  completeRun.context.buildEngineChunks = () => [{ text: "First second.", sentenceStart: 0 }];
  let completeGoogle = 0;
  completeRun.context.edgeTTSChunkViaGoogle = async () => { completeGoogle++; return {}; };
  completeRun.context.playAudioBlob = async () => {};
  const completePlayback = completeRun.context.speakWithEdgeTTS("First second.", "voice", 1);
  await completeRun.flush();
  const whole = completeRun.sockets[0];
  whole.open();
  whole.message(audioFrame([1, 2]));
  whole.message(turnEndFrame());
  await completeRun.flush();
  whole.close();
  await completePlayback;
  assert.equal(completeRun.sockets.length, 1, "a normal completion is neither retried nor replayed");
  assert.equal(completeGoogle, 0);
  assert.equal(completeRun.statePayloads().at(-1).statusText, "Finished ✓");
});

test("Edge TTS switches to Google after 15 seconds with no first Bing audio", async () => {
  const h = makeIssue33Runtime();
  h.context.buildEngineChunks = () => [
    { text: "First.", sentenceStart: 0 },
    { text: "Second.", sentenceStart: 1 },
  ];
  let googleCalls = 0;
  let bingCalls = 0;
  const originalBing = h.context.edgeTTSChunkViaBing;
  h.context.edgeTTSChunkViaBing = (...args) => {
    bingCalls++;
    return originalBing(...args);
  };
  h.context.edgeTTSChunkViaGoogle = async () => { googleCalls++; return {}; };
  h.context.playAudioBlob = async () => {};
  const playback = h.context.speakWithEdgeTTS("First. Second.", "voice", 1);
  await h.flush();
  assert.equal(h.sockets.length, 1);
  h.sockets[0].open();
  h.advance(14999);
  await h.flush();
  assert.equal(googleCalls, 0);
  h.advance(1);
  await h.flush(10);
  assert.equal(bingCalls, 1);
  assert.equal(googleCalls, 2, "Google is sticky for this and later parts");
  await playback;
  assert.deepEqual(
    h.statePayloads().filter((state) => /backup voice/.test(state.statusText)).map((state) => state.provider),
    ["google", "google"]
  );
});

test("Edge TTS falls back to Google when a stalled part has no usable metadata cut", async () => {
  const h = makeIssue33Runtime();
  h.context.buildEngineChunks = () => [{ text: "First second.", sentenceStart: 0 }];
  let googleCalls = 0;
  h.context.edgeTTSChunkViaGoogle = async () => { googleCalls++; return {}; };
  h.context.playAudioBlob = async () => {};
  const playback = h.context.speakWithEdgeTTS("First second.", "voice", 1);
  await h.flush();
  const first = h.sockets[0];
  first.open();
  first.message(audioFrame());
  await h.flush();
  const firstAudio = h.realAudios()[0];
  h.advance(15000);
  await h.flush();
  firstAudio.emit("ended");
  await h.flush(10);
  assert.equal(googleCalls, 1);
  assert.ok(h.statePayloads().some((state) => /backup voice/.test(state.statusText)));
  await playback;
});

test("Edge TTS uses Google when the one Bing remainder retry has zero audio", async () => {
  const h = makeIssue33Runtime();
  h.context.buildEngineChunks = () => [
    { text: "First second.", sentenceStart: 0 },
    { text: "Next.", sentenceStart: 1 },
  ];
  let googleCalls = 0;
  const googleTexts = [];
  h.context.edgeTTSChunkViaGoogle = async (_voice, text) => {
    googleCalls++;
    googleTexts.push(text);
    return {};
  };
  h.context.playAudioBlob = async () => {};
  const playback = h.context.speakWithEdgeTTS("First second.", "voice", 1);
  await h.flush();
  const first = h.sockets[0];
  first.open();
  first.message(metadataFrame([{ offset: 0, text: "First" }]));
  first.message(audioFrame());
  await h.flush();
  const prefetch = h.sockets[1];
  prefetch.open();
  const firstAudio = h.realAudios()[0];
  h.advance(15000);
  await h.flush();
  firstAudio.emit("ended");
  await h.flush();
  assert.equal(h.sockets.length, 3);
  const remainder = h.sockets[2];
  remainder.open();
  remainder.error();
  await h.flush(10);
  assert.equal(prefetch.closed, true, "Google fallback cancels the open next-part prefetch");
  assert.equal(googleCalls, 2, "Google stays sticky for the next original part");
  assert.deepEqual(googleTexts, ["second.", "Next."]);
  assert.equal(h.sockets.length, 3, "the failed Bing remainder is not retried");
  await playback;
});

test("Edge TTS finishes a true end-of-text stall with no unspoken remainder", async () => {
  const h = makeIssue33Runtime();
  h.context.buildEngineChunks = () => [{ text: "First.", sentenceStart: 0 }];
  let googleCalls = 0;
  h.context.edgeTTSChunkViaGoogle = async () => { googleCalls++; return {}; };
  const playback = h.context.speakWithEdgeTTS("First.", "voice", 1);
  await h.flush();
  const first = h.sockets[0];
  first.open();
  first.message(metadataFrame([{ offset: 0, text: "First" }]));
  first.message(audioFrame());
  await h.flush();
  const firstAudio = h.realAudios()[0];
  h.advance(15000);
  await h.flush();
  firstAudio.emit("ended");
  await playback;
  assert.equal(googleCalls, 0);
  assert.equal(h.sockets.length, 1, "no remainder retry is created at true text end");
  assert.equal(h.statePayloads().at(-1).statusText, "Finished ✓");
});

test("Edge TTS zero-audio socket error uses Google before any Bing playback", async () => {
  const h = makeIssue33Runtime();
  h.context.buildEngineChunks = () => [{ text: "First.", sentenceStart: 0 }];
  let googleCalls = 0;
  h.context.edgeTTSChunkViaGoogle = async () => { googleCalls++; return {}; };
  h.context.playAudioBlob = async () => {};
  const playback = h.context.speakWithEdgeTTS("First.", "voice", 1);
  await h.flush();
  h.sockets[0].open();
  h.sockets[0].error();
  await h.flush(10);
  await playback;
  assert.equal(googleCalls, 1);
  assert.ok(h.statePayloads().some((state) => /backup voice/.test(state.statusText)));
});

test("Edge TTS zero-audio early close uses Google before any Bing playback", async () => {
  const h = makeIssue33Runtime();
  h.context.buildEngineChunks = () => [{ text: "First.", sentenceStart: 0 }];
  let googleCalls = 0;
  h.context.edgeTTSChunkViaGoogle = async () => { googleCalls++; return {}; };
  h.context.playAudioBlob = async () => {};
  const playback = h.context.speakWithEdgeTTS("First.", "voice", 1);
  await h.flush();
  h.sockets[0].open();
  h.sockets[0].close();
  await h.flush(10);
  await playback;
  assert.equal(googleCalls, 1);
  assert.ok(h.statePayloads().some((state) => /backup voice/.test(state.statusText)));
});

test("Edge TTS keeps connection-lost stop status after Bing has played", async () => {
  const h = makeIssue33Runtime();
  h.context.buildEngineChunks = () => [
    { text: "First.", sentenceStart: 0 },
    { text: "Second.", sentenceStart: 1 },
  ];
  let googleCalls = 0;
  h.context.edgeTTSChunkViaGoogle = async () => { googleCalls++; return {}; };
  const playback = h.context.speakWithEdgeTTS("First. Second.", "voice", 1);
  await h.flush();
  const first = h.sockets[0];
  first.open();
  first.message(audioFrame());
  first.message(turnEndFrame());
  await h.flush();
  const firstAudio = h.realAudios()[0];
  firstAudio.emit("ended");
  await h.flush();
  assert.equal(h.sockets.length, 2);
  h.sockets[1].open();
  h.sockets[1].error();
  await h.flush(10);
  assert.equal(googleCalls, 0, "a later Bing failure never changes provider");
  assert.equal(h.statePayloads().at(-1).statusText, "Edge TTS connection lost. Press play to retry.");
  await playback;
});

test("Edge TTS uses the whole-part Blob fallback without MediaSource", async () => {
  const h = makeIssue33Runtime({ mediaSource: false });
  const playback = h.context.speakWithEdgeTTS("Hello world.", "voice", 1);
  await h.flush();
  const ws = h.sockets[0];
  ws.open();
  ws.message(audioFrame());
  await h.flush();
  assert.equal(h.realAudios().length, 0, "Blob playback waits for the completed turn");
  ws.message(turnEndFrame());
  await h.flush();
  const real = h.realAudios()[0];
  assert.ok(real);
  assert.equal(real.playCount, 1);
  real.emit("ended");
  await playback;
});

test("Edge TTS uses the Blob fallback when audio/mpeg is unsupported", async () => {
  const h = makeIssue33Runtime({ mediaSourceSupported: false });
  const playback = h.context.speakWithEdgeTTS("Hello world.", "voice", 1);
  await h.flush();
  const ws = h.sockets[0];
  ws.open();
  ws.message(audioFrame());
  await h.flush();
  assert.equal(h.realAudios().length, 0);
  ws.message(turnEndFrame());
  await h.flush();
  const real = h.realAudios()[0];
  assert.ok(real);
  real.emit("ended");
  await playback;
});

test("Edge TTS stop closes the socket, pauses audio, and revokes the MSE URL", async () => {
  const h = makeIssue33Runtime();
  const playback = h.context.speakWithEdgeTTS("Hello world.", "voice", 1);
  await h.flush();
  const ws = h.sockets[0];
  ws.open();
  ws.message(audioFrame());
  await h.flush();
  const real = h.realAudios()[0];
  h.send({ type: "stop", payload: {} });
  await h.flush();
  assert.equal(ws.closed, true);
  assert.ok(real.pauseCount > 0);
  assert.ok(h.revokedUrls.length > 0, "the MSE object URL is revoked on stop");
  await playback;
});

test("Edge TTS stop cleans a completed stream with a pending SourceBuffer update", async () => {
  const h = makeIssue33Runtime({ deferSourceBuffer: true });
  const playback = h.context.speakWithEdgeTTS("Hello world.", "voice", 1);
  await h.flush();
  const ws = h.sockets[0];
  ws.open();
  ws.message(audioFrame());
  await h.flush();
  const real = h.realAudios()[0];
  const sourceBuffer = h.mediaSources[0].sourceBuffers[0];
  assert.equal(sourceBuffer.updating, true);
  ws.message(turnEndFrame());
  await h.flush();
  assert.equal(ws.closed, true, "the completed socket is no longer pending");
  h.send({ type: "stop", payload: {} });
  await h.flush(10);
  assert.ok(real.pauseCount > 0, "stop pauses the detached player");
  assert.equal(h.read("currentAudio"), null, "stop detaches the current player");
  assert.ok(h.revokedUrls.includes(real.src), "stop revokes the MediaSource URL");
  assert.equal(h.mediaSources[0].readyState, "ended");
  await playback;
});

test("Edge TTS pause/resume and setSpeed operate on the live element", async () => {
  const h = makeIssue33Runtime();
  const playback = h.context.speakWithEdgeTTS("Hello world.", "voice", 1);
  await h.flush();
  const ws = h.sockets[0];
  ws.open();
  ws.message(audioFrame());
  await h.flush();
  const real = h.realAudios()[0];
  h.send({ type: "pause", payload: {} });
  assert.equal(real.paused, true);
  h.send({ type: "resume", payload: {} });
  await h.flush();
  assert.equal(real.paused, false);
  h.send({ type: "setSpeed", payload: { speed: 2.5 } });
  assert.equal(real.playbackRate, 2.5);
  h.send({ type: "stop", payload: {} });
  await playback;
});

test("Edge TTS pause before the first frame keeps the newly attached player paused", async () => {
  const h = makeIssue33Runtime();
  const playback = h.context.speakWithEdgeTTS("Hello world.", "voice", 1);
  await h.flush();
  const ws = h.sockets[0];
  ws.open();
  h.send({ type: "pause", payload: {} });
  ws.message(audioFrame());
  await h.flush();
  const real = h.realAudios()[0];
  assert.ok(real);
  assert.equal(real.playCount, 0, "pause state applies before the first append");
  assert.equal(real.paused, true);
  h.send({ type: "resume", payload: {} });
  await h.flush();
  assert.equal(real.playCount, 1);
  assert.equal(real.paused, false);
  ws.message(turnEndFrame());
  await h.flush();
  real.emit("ended");
  await playback;
});

test("Edge TTS starts and stops keep-alive around a live buffering underrun", async () => {
  const h = makeIssue33Runtime();
  const playback = h.context.speakWithEdgeTTS("Hello world.", "voice", 1);
  await h.flush();
  const ws = h.sockets[0];
  ws.open();
  ws.message(audioFrame());
  await h.flush();
  const real = h.realAudios()[0];
  const keepAlive = h.audios.find((audio) => audio.loop);
  assert.ok(keepAlive);
  assert.equal(real.playbackRate, 1);
  assert.equal(real.playCount, 1);
  assert.equal(keepAlive.paused, true, "real playback owns audibility initially");

  // At 1× the first underrun threshold is 6 media seconds.
  real.emit("waiting");
  assert.equal(h.statePayloads().at(-1).statusText, "Buffering… 1/1");
  assert.equal(keepAlive.paused, false, "waiting makes the document audible");
  real.pause();
  assert.equal(keepAlive.paused, false, "the first hold survives a queued programmatic pause");
  for (let i = 0; i < 4; i++) ws.message(audioFrame([10 + i]));
  await h.flush(10);
  assert.ok(real.buffered.end(0) >= 6, "appends cross the first threshold");
  assert.equal(real.playCount, 2, "the first underrun resumes from policy threshold");
  assert.equal(real.paused, false);
  assert.equal(h.statePayloads().at(-1).statusText, "Playing… 1/1");

  // The second underrun waits for 10 media seconds at 1×.
  real.emit("waiting");
  assert.equal(h.statePayloads().at(-1).statusText, "Buffering… 1/1");
  real.emit("pause");
  assert.equal(keepAlive.paused, false, "the second-underrun hold stays audible across pause");
  ws.message(audioFrame([20]));
  ws.message(audioFrame([21]));
  await h.flush();
  assert.equal(real.buffered.end(0), 8.75, "the second underrun remains below 10 media seconds");
  assert.equal(real.playCount, 2, "the second underrun does not restart below threshold");
  ws.message(audioFrame([22]));
  await h.flush();
  assert.equal(real.buffered.end(0), 10, "the second-underrun buffer reaches 10 media seconds");
  assert.equal(real.playCount, 3, "the second underrun resumes at threshold");
  ws.message(turnEndFrame());
  await h.flush();
  assert.equal(h.statePayloads().at(-1).statusText, "Playing… 1/1");
  real.emit("ended");
  assert.equal(keepAlive.paused, true, "ended releases keep-alive");
  await playback;

  // A short second underrun still resumes as soon as the stream reaches EOS.
  const short = makeIssue33Runtime();
  const shortPlayback = short.context.speakWithEdgeTTS("Hello world.", "voice", 1);
  await short.flush();
  const shortWs = short.sockets[0];
  shortWs.open();
  shortWs.message(audioFrame());
  await short.flush();
  const shortAudio = short.realAudios()[0];
  assert.equal(shortAudio.playCount, 1);
  shortAudio.emit("waiting");
  for (let i = 0; i < 4; i++) shortWs.message(audioFrame([30 + i]));
  await short.flush(10);
  assert.equal(shortAudio.playCount, 2, "the first short-stream underrun reaches its threshold");
  shortAudio.emit("waiting");
  shortWs.message(turnEndFrame());
  await short.flush();
  assert.equal(shortAudio.buffered.end(0), 6.25, "the short stream remains below the 10-second threshold");
  assert.equal(shortAudio.playCount, 3, "EOS releases the second-underrun hold below threshold");
  shortAudio.emit("ended");
  await shortPlayback;
});

test("Edge highlighting lazily maps metadata and keeps proportional time gated", () => {
  const h = makeIssue33Runtime({ mediaSource: false });
  const events = [];
  const chunk = { text: "First. Second.", sentenceStart: 7 };
  const exact = h.context.makeHighlightTracker("edge", chunk, events);
  exact(0, Infinity);
  assert.equal(h.messages.filter((message) => message.type === "highlightUpdate").length, 0);
  events.push({ offset: 10_000_000, duration: 1, text: "Second" });
  exact(1, Infinity);
  const exactMessage = h.messages.find((message) => message.type === "highlightUpdate");
  assert.equal(exactMessage.payload.engine, "edge");
  assert.equal(exactMessage.payload.sentence, 8);
  assert.equal(exactMessage.payload.word, 0);

  const proportional = h.context.makeHighlightTracker("google", chunk, null);
  proportional(0.5, Infinity);
  assert.equal(h.messages.filter((message) => message.type === "highlightUpdate").length, 1);
  proportional(0.5, 1);
  assert.equal(h.messages.filter((message) => message.type === "highlightUpdate").length, 2);
});

test("Edge TTS prefetches the next part while the current part is playing", async () => {
  const h = makeIssue33Runtime();
  h.context.buildEngineChunks = () => [
    { text: "First.", sentenceStart: 0 },
    { text: "Second.", sentenceStart: 1 },
  ];
  const playback = h.context.speakWithEdgeTTS("First. Second.", "voice", 1);
  await h.flush();
  const first = h.sockets[0];
  first.open();
  first.message(audioFrame());
  await h.flush();
  assert.equal(h.realAudios()[0].playCount, 1);
  assert.equal(h.sockets.length, 2, "part i+1 starts as part i starts playing");

  const second = h.sockets[1];
  second.open();
  second.message(audioFrame([4, 5]));
  second.message(turnEndFrame());
  first.message(turnEndFrame());
  await h.flush();
  const firstAudio = h.realAudios()[0];
  firstAudio.emit("ended");
  await h.flush();
  const secondAudio = h.realAudios()[1];
  assert.ok(secondAudio, "completed prefetch is handed over as a Blob");
  assert.equal(h.mediaSources.length, 1, "a completed prefetch does not create a second MediaSource");
  const prefetchedBlob = h.objectValue(secondAudio.src);
  assert.ok(prefetchedBlob instanceof Blob, "the handoff source is a Blob URL");
  assert.deepEqual([...new Uint8Array(await prefetchedBlob.arrayBuffer())], [4, 5]);
  assert.equal(secondAudio.playCount, 1);
  secondAudio.emit("ended");
  await playback;
});

test("Edge TTS hands a live prefetched stream over without waiting for turn.end", async () => {
  const h = makeIssue33Runtime();
  h.context.buildEngineChunks = () => [
    { text: "First.", sentenceStart: 0 },
    { text: "Second.", sentenceStart: 1 },
  ];
  const playback = h.context.speakWithEdgeTTS("First. Second.", "voice", 1);
  await h.flush();
  const first = h.sockets[0];
  first.open();
  first.message(audioFrame());
  await h.flush();
  const second = h.sockets[1];
  second.open();
  second.message(audioFrame([6, 7]));
  await h.flush();
  assert.equal(h.realAudios().length, 1, "prefetched bytes wait for handover");
  const firstAudio = h.realAudios()[0];
  first.message(turnEndFrame());
  await h.flush();
  firstAudio.emit("ended");
  await h.flush();
  second.message(audioFrame([8, 9]));
  await h.flush();
  const secondAudio = h.realAudios()[1];
  assert.ok(secondAudio);
  assert.equal(secondAudio.playCount, 1, "the first live frame starts the handed-over part");
  const handedOverSource = h.mediaSources.at(-1).sourceBuffers[0];
  assert.deepEqual(handedOverSource.appended.map((bytes) => [...new Uint8Array(bytes)]), [[6, 7], [8, 9]],
    "handover appends frames received before and after attachment");
  second.message(turnEndFrame());
  await h.flush();
  secondAudio.emit("ended");
  await playback;
});

test("Edge TTS does not interrupt current playback when a prefetched socket fails", async () => {
  const h = makeIssue33Runtime();
  h.context.buildEngineChunks = () => [
    { text: "First.", sentenceStart: 0 },
    { text: "Second.", sentenceStart: 1 },
  ];
  const playback = h.context.speakWithEdgeTTS("First. Second.", "voice", 1);
  await h.flush();
  let googleCalls = 0;
  h.context.edgeTTSChunkViaGoogle = async () => { googleCalls++; return {}; };
  const first = h.sockets[0];
  first.open();
  first.message(audioFrame());
  await h.flush();
  const firstAudio = h.realAudios()[0];
  const second = h.sockets[1];
  second.error();
  await h.flush();
  assert.equal(firstAudio.paused, false, "the current part keeps playing");
  assert.ok(!h.statePayloads().some((state) => /connection lost/.test(state.statusText)));
  first.message(turnEndFrame());
  await h.flush();
  firstAudio.emit("ended");
  await h.flush();
  await playback;
  const states = h.statePayloads();
  assert.equal(states.at(-1).statusText, "Edge TTS connection lost. Press play to retry.");
  assert.ok(states.some((state) => state.chunk === 2 && /^Fetching audio/.test(state.statusText)),
    "the failed handoff reports the next part");
  assert.equal(googleCalls, 0, "a failed prefetch never changes to Google");
  assert.equal(h.sockets.length, 2, "the failed prefetch is not retried after the current part ends");
});

test("Edge TTS stop cancels an in-flight prefetched socket", async () => {
  const h = makeIssue33Runtime();
  h.context.buildEngineChunks = () => [
    { text: "First.", sentenceStart: 0 },
    { text: "Second.", sentenceStart: 1 },
  ];
  h.context.edgeTTSChunkViaGoogle = async () => ({});
  const playback = h.context.speakWithEdgeTTS("First. Second.", "voice", 1);
  await h.flush();
  const first = h.sockets[0];
  first.open();
  first.message(audioFrame());
  await h.flush();
  const second = h.sockets[1];
  h.send({ type: "stop", payload: {} });
  await h.flush();
  assert.equal(first.closed, true);
  assert.equal(second.closed, true);
  await playback;
});

// ─── Bring-your-own-key cloud engines: the request the code REALLY sends ────

// ElevenLabs removed `eleven_monolingual_v1` (and `eleven_multilingual_v1`) on
// 2026-07-09 — announced 2026-06-08, elevenlabs.io/docs/changelog/2026/6/8 —
// and v2.2.0–v2.2.8 still sent that model id on every request, under a green
// suite: nothing exercised the body. A dead request body is invisible to a
// unit suite unless a test reads the wire, so this drives the real
// speakWithElevenLabs through a recording fetch and reads what it sent.
test("ElevenLabs TTS sends a current model id with the provider's documented request shape", async () => {
  const states = [];
  const requests = [];
  const context = {
    window: {}, document: {},
    chrome: { runtime: {
      onMessage: { addListener() {} },
      sendMessage: async (message) => { states.push(message); return {}; },
    } },
    buildEngineChunks: () => [{ text: "Hello there.", sentenceStart: 0 }],
    clampStartIndex: (index) => index,
    splitIntoSentences,
    fetch: async (url, options) => {
      requests.push({ url, options });
      return {
        ok: false, status: 401, statusText: "Unauthorized",
        // The body the provider returns to an unauthenticated call
        // (read live on 2026-12-05).
        text: async () => JSON.stringify({
          detail: {
            type: "authentication_error", code: "unauthorized",
            message: "Neither authorization header nor xi-api-key received, please provide one.",
            status: "needs_authorization",
          },
        }),
      };
    },
  };
  vm.createContext(context);
  vm.runInContext(OFFSCREEN_SOURCE, context);
  context.startKeepAlive = () => {};
  context.makeHighlightTracker = () => () => {};

  await context.speakWithElevenLabs("Hello there.", "", 1, " sk-test-key ");

  assert.equal(requests.length, 1, "one request per chunk");
  const { url, options } = requests[0];
  assert.equal(url, "https://api.elevenlabs.io/v1/text-to-speech/21m00Tcm4TlvDq8ikWAM",
    "the default voice (Rachel) rides the path");
  assert.equal(options.method, "POST");
  assert.equal(options.headers["xi-api-key"], "sk-test-key", "the trimmed key rides the xi-api-key header");
  assert.equal(options.headers["Content-Type"], "application/json");
  assert.equal(options.headers["Accept"], "audio/mpeg");
  const body = JSON.parse(options.body);
  assert.equal(body.model_id, "eleven_multilingual_v2",
    "a model the provider still serves: eleven_monolingual_v1 was removed on 2026-07-09");
  assert.equal(body.text, "Hello there.");
  assert.deepEqual(body.voice_settings, { stability: 0.5, similarity_boost: 0.75 });
  // A BYO-key engine has no silent fallback: the provider's error must reach
  // the status line unchanged.
  assert.ok(states.some((message) => message.type === "stateUpdate"
    && message.payload.state === "stopped"
    && /ElevenLabs error: ElevenLabs API 401: needs_authorization: Neither authorization header/.test(
      message.payload.statusText)),
  states.filter((m) => m.type === "stateUpdate").map((m) => m.payload.statusText).join(" | "));
});
