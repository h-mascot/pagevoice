/**
 * background.test.js — playback resume across Chrome's offscreen lifetime.
 *
 * Run: `npm test` (node --test). Drives the REAL background.js message router
 * in a vm context with the chrome API faked as in-memory stores. Per
 * TESTING.md only the logic is under test: no browser, no network.
 *
 * Why this file exists (real-browser test, 2026-11-29): Chrome closes the
 * AUDIO_PLAYBACK offscreen document 30 s after it goes inaudible. A pause
 * longer than that used to leave "resume" with no receiver — the popup sat on
 * "Paused" with the controls claiming playback — and reopening the popup
 * flipped the player to "stopped", losing the reader's place.
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = __dirname;

function loadBackground({ hasDocument = false } = {}) {
  const session = {};
  const local = {};
  const sync = {};
  const sent = [];        // every chrome.runtime.sendMessage the background sends
  const tabMessages = []; // every chrome.tabs.sendMessage
  const created = [];     // offscreen.createDocument calls
  const scripted = [];    // scripting.executeScript calls
  const log = [];         // create/send events in the order they happen
  const world = { onMessage: null, documentExists: hasDocument, contexts: null };

  const store = (map) => ({
    get: async (keys) => {
      const wanted = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const key of wanted) if (key in map) out[key] = map[key];
      return out;
    },
    set: async (values) => { Object.assign(map, values); },
    remove: async (keys) => { for (const key of [].concat(keys)) delete map[key]; },
  });

  const chrome = {
    runtime: {
      getURL: (file) => "chrome-extension://test/" + file,
      onMessage: { addListener: (listener) => { world.onMessage = listener; } },
      onInstalled: { addListener() {} },
      lastError: null,
      sendMessage: async (message) => {
        const copy = JSON.parse(JSON.stringify(message));
        sent.push(copy);
        log.push(["send", copy]);
        return {};
      },
      getContexts: async () => (world.contexts ? world.contexts()
        : world.documentExists ? [{ documentUrl: "chrome-extension://test/offscreen.html" }] : []),
    },
    storage: { session: store(session), local: store(local), sync: store(sync), onChanged: { addListener() {} } },
    offscreen: {
      createDocument: async (options) => { created.push(options); log.push(["create", options]); world.documentExists = true; },
      closeDocument: async () => { world.documentExists = false; },
    },
    contextMenus: { removeAll: async () => {}, create() {}, onClicked: { addListener() {} } },
    commands: { onCommand: { addListener() {} } },
    tabs: {
      query: async () => [{ id: 7, url: "https://example.test/article" }],
      sendMessage: async (tabId, message, callback) => {
        tabMessages.push([tabId, message]);
        // The content script answers the article-extraction request.
        if (typeof callback === "function") callback({ title: "Article", text: "extracted text" });
        return {};
      },
      get: async () => ({ id: 7, url: "https://example.test/article" }),
    },
    scripting: { executeScript: async (...args) => { scripted.push(args); return [{ result: "extracted text" }]; } },
  };

  // background.js sleeps 150–250 ms around offscreen lifecycle calls. Keep the
  // ordering (a real macrotask, never a microtask) without the wall time.
  const context = { chrome, console, setTimeout: (fn) => setTimeout(fn, 0), clearTimeout, URL, JSON };
  vm.createContext(context);
  // importScripts loads into the same classic-script realm, as in a service worker.
  context.importScripts = (file) => {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), "utf8"), context, { filename: file });
  };
  vm.runInContext(fs.readFileSync(path.join(ROOT, "background.js"), "utf8"), context, { filename: "background.js" });

  const send = (message) => new Promise((resolve) => {
    // Real router semantics: the listener answers through sendResponse.
    world.onMessage(message, {}, resolve);
  });
  const run = (expr) => vm.runInContext(expr, context);

  return { chrome, world, session, local, sent, tabMessages, created, scripted, log, send, run, context };
}

const ARTICLE = { text: "First sentence. Second sentence.", engine: "edge", voice: "v", speed: 1, tabId: 7 };

test("viewer classification checks only the final PDF path suffix", async () => {
  const bg = loadBackground();
  const wire = value => JSON.parse(JSON.stringify(value));
  for (const [url, code] of [
    ["file:///a.PDF#page=2", "pdf-viewer"],
    ["https://example.test/a.pDf?dl#p", "pdf-viewer"],
    ["https://pdf.example.test/pdf?q=a.pdf#x.pdf", "no-text"],
    ["https://example.test/a.pdf/notes", "no-text"],
    ["https://example.test/a.pdf.html", "no-text"],
    ["invalid.pdf", "no-text"], [null, "no-text"],
  ]) {
    const request = { target: "background", type: "extractionFailure", payload: { url } };
    const result = wire(await bg.send(wire(request)));
    assert.equal(result.code, code, url);
  }
});

test("stateUpdate forwards stopped to the page once before the offscreen close delay", async () => {
  const bg = loadBackground({ hasDocument: true });
  bg.session.activeTabId = 7;
  const events = [];
  bg.chrome.tabs.sendMessage = async (tabId, message) => {
    events.push([tabId, message.type, message.payload.state]);
  };
  bg.context.setTimeout = (fn, ms) => {
    events.push(["delay", ms]);
    return setTimeout(fn, 0);
  };
  bg.chrome.offscreen.closeDocument = async () => { events.push(["close"]); };

  await bg.send({
    target: "background", type: "stateUpdate",
    payload: { state: "stopped", statusText: "Finished ✓" },
  });

  assert.deepEqual(events, [[7, "playerUpdate", "stopped"], ["delay", 100], ["close"]]);
  const updates = bg.sent.filter(m => m.target === "popup" && m.type === "stateUpdate");
  assert.deepEqual(updates.map(m => m.payload.state), ["stopped"]);
});

async function playThenPauseAtChunk(bg, chunk) {
  await bg.send({ target: "background", type: "play", payload: ARTICLE });
  await bg.send({
    target: "background", type: "stateUpdate",
    payload: { state: "playing", statusText: `Playing… ${chunk}/6`, chunk, totalChunks: 6, engine: "edge" },
  });
  await bg.send({ target: "background", type: "pause" });
  assert.equal(bg.session.playbackState.state, "paused");
  assert.equal(bg.session.playbackState.chunk, chunk);
}

const playMessages = (bg) => bg.sent.filter((m) => m.target === "offscreen" && m.type === "play");
const lastTabMessage = (bg) => JSON.parse(JSON.stringify(bg.tabMessages.at(-1)[1]));
const state = (bg) => JSON.parse(JSON.stringify(bg.session.playbackState));

const QUEUE_ITEM = { id: "item-1", title: "Saved article", url: "https://example.test/saved", text: "Saved article text.", position: 0, added_at: 1 };
const seedQueue = (bg, item) => { bg.local.pvQueue = { schema: 1, items: [item] }; };

test("resume after Chrome closed the offscreen document restarts the chunk that was playing", async () => {
  const bg = loadBackground({ hasDocument: true });
  await playThenPauseAtChunk(bg, 3);
  const documentClosed = bg.sent.length; // Chrome tears the document down 30 s after the pause
  bg.world.documentExists = false;

  await bg.send({ target: "background", type: "resume" });

  const restart = playMessages(bg).at(-1);
  assert.equal(playMessages(bg).length, 2, "a fresh play, not a resume into a document that is gone");
  assert.equal(restart.payload.startChunk, 2, "0-based index of the chunk that was playing (3rd of 6)");
  assert.equal(restart.payload.text, ARTICLE.text, "the same article");
  assert.equal(restart.payload.engine, "edge", "the same engine");
  assert.equal(restart.payload.tabId, 7);
  const afterClose = bg.sent.slice(documentClosed);
  assert.ok(!afterClose.some((m) => m.target === "offscreen" && m.type === "resume"),
    "no resume message is sent to a document that no longer exists");
  assert.equal(bg.created.length, 1, "the document is recreated before the play message");
  const firstCreate = bg.log.findIndex(([kind]) => kind === "create");
  const restartPlay = bg.log.findIndex(([kind, m]) => kind === "send" && m.target === "offscreen" && m.type === "play" && m.payload.startChunk === 2);
  assert.ok(firstCreate !== -1 && firstCreate < restartPlay, "create first, then play");
  assert.equal(bg.session.playbackState.state, "playing");
  assert.equal(bg.session.playbackState.chunk, 3, "the reported chunk is kept until the new document reports");
  assert.deepEqual(lastTabMessage(bg), {
    target: "content", type: "playerUpdate", payload: { state: "playing", chunk: 3, totalChunks: 6 },
  }, "the mini-player is told playback resumed");
});

test("resume with a live offscreen document still resumes in place", async () => {
  const bg = loadBackground({ hasDocument: true });
  await playThenPauseAtChunk(bg, 2);

  await bg.send({ target: "background", type: "resume" });

  assert.equal(playMessages(bg).length, 1, "no restart");
  assert.deepEqual(bg.sent.filter((m) => m.target === "offscreen" && m.type === "resume").length, 1);
  assert.equal(bg.created.length, 0, "the live document is reused");
  assert.equal(bg.session.playbackState.state, "playing");
});

test("a queue item resumed after teardown keeps its id and cursor so auto-advance continues", async () => {
  // Queue playback bypasses startPlayback(): the real path is queuePlay.
  const bg = loadBackground({ hasDocument: false });
  seedQueue(bg, QUEUE_ITEM);
  const started = await bg.send({ target: "background", type: "queuePlay", payload: { id: "item-1" } });
  assert.equal(started.ok, true, "queuePlay starts the item: " + JSON.stringify(started));
  await bg.send({ target: "background", type: "stateUpdate", payload: { state: "playing", statusText: "Playing… 1/4", chunk: 1, totalChunks: 4, engine: "edge" } });
  await bg.send({ target: "background", type: "pause" });
  bg.world.documentExists = false;

  await bg.send({ target: "background", type: "resume" });

  const restart = playMessages(bg).at(-1);
  assert.equal(playMessages(bg).length, 2, "a fresh play: the old code sent nothing and this read the original message");
  assert.ok(!bg.sent.some((m) => m.target === "offscreen" && m.type === "resume"),
    "no resume message into a document that is gone");
  assert.equal(restart.payload.queueItemId, "item-1", "the item itself, not whatever page played last");
  assert.equal(restart.payload.text, QUEUE_ITEM.text);
  assert.equal(restart.payload.startChunk, 0, "paused in the first chunk → restart that chunk");
  assert.equal(bg.session.queueCurrentId, "item-1", "the queue cursor survives");
});

test("a queue item saved at a later part resumes there when no chunk was ever reported", async () => {
  const bg = loadBackground({ hasDocument: false });
  seedQueue(bg, { ...QUEUE_ITEM, position: 5 });
  await bg.send({ target: "background", type: "queuePlay", payload: { id: "item-1" } });
  assert.equal(playMessages(bg).at(-1).payload.startChunk, 5, "starts at the saved part");
  await bg.send({ target: "background", type: "pause" }); // before the document reported anything
  bg.world.documentExists = false;

  await bg.send({ target: "background", type: "resume" });

  assert.equal(playMessages(bg).length, 2, "a fresh play for the restart, not the original message read again");
  assert.equal(playMessages(bg).at(-1).payload.startChunk, 5, "the saved start is kept, not reset to the top");
});

test("resume with no document and nothing to resume lands on an honest stopped state", async () => {
  const bg = loadBackground({ hasDocument: true });
  await playThenPauseAtChunk(bg, 2);
  bg.world.documentExists = false;
  bg.session.lastPlayPayload = null; // e.g. a state persisted by an older version

  const before = bg.sent.length;
  await bg.send({ target: "background", type: "resume" });

  assert.deepEqual(state(bg), { state: "stopped", statusText: "", chunk: 0, totalChunks: 0, engine: "edge" });
  assert.equal(bg.created.length, 0, "no document is created for nothing");
  assert.equal(bg.sent.slice(before).filter((m) => m.target === "offscreen").length, 0, "no message to a document");
  assert.equal(lastTabMessage(bg).payload.state, "stopped", "the mini-player is told it stopped");
});

test("reopening the popup keeps a long-paused player paused instead of resetting it", async () => {
  const bg = loadBackground({ hasDocument: true });
  await playThenPauseAtChunk(bg, 4);
  bg.world.documentExists = false;

  const reply = await bg.send({ target: "background", type: "getState" });

  assert.equal(reply.payload.state, "paused", "Play will send resume, not a fresh play");
  assert.equal(reply.payload.chunk, 4);
  assert.equal(bg.session.playbackState.chunk, 4, "the position is not zeroed");
});

test("a stale PLAYING state with no document is still reported as stopped", async () => {
  const bg = loadBackground({ hasDocument: true });
  await bg.send({ target: "background", type: "play", payload: ARTICLE });
  await bg.send({ target: "background", type: "stateUpdate", payload: { state: "playing", statusText: "Fetching audio… 1/6", chunk: 1, totalChunks: 6, engine: "edge" } });
  bg.world.documentExists = false;

  const reply = await bg.send({ target: "background", type: "getState" });

  assert.equal(reply.payload.state, "stopped");
});

test("the play-pause hotkey resumes a long-paused player at its chunk instead of restarting the page", async () => {
  const bg = loadBackground({ hasDocument: true });
  await playThenPauseAtChunk(bg, 5);
  bg.world.documentExists = false;

  await bg.run("handlePlayPauseCommand()");

  const restart = playMessages(bg).at(-1);
  assert.equal(restart.payload.startChunk, 4, "5th chunk reported → 0-based 4");
  assert.equal(restart.payload.text, ARTICLE.text);
  assert.equal(bg.scripted.length, 0, "the page was not re-extracted from the top");
  assert.equal(bg.session.playbackState.state, "playing");
});

test("the play-pause hotkey still pauses and still restarts a stale playing state", async () => {
  const bg = loadBackground({ hasDocument: true });
  await bg.send({ target: "background", type: "play", payload: ARTICLE });
  await bg.send({ target: "background", type: "stateUpdate", payload: { state: "playing", statusText: "Playing… 1/6", chunk: 1, totalChunks: 6, engine: "edge" } });

  await bg.run("handlePlayPauseCommand()");
  assert.equal(bg.session.playbackState.state, "paused", "live document → pause");

  bg.world.documentExists = false;
  await bg.send({ target: "background", type: "resume" }); // resume restarts (covered above)
  await bg.send({ target: "background", type: "stateUpdate", payload: { state: "playing", statusText: "Playing… 2/6", chunk: 2, totalChunks: 6, engine: "edge" } });
  bg.world.documentExists = false; // stale playing, no document
  const playsBefore = playMessages(bg).length;
  await bg.run("handlePlayPauseCommand()");
  assert.equal(bg.session.playbackState.state, "playing", "stale playing → treated as stopped → starts the current tab");
  assert.equal(bg.scripted.length, 1, "the current tab is read through the scripting API");
  assert.equal(playMessages(bg).length, playsBefore + 1);
});

test("a saved reading without playback state can resume until stopped or finished", async () => {
  const bg = loadBackground();
  const wire = value => JSON.parse(JSON.stringify(value));
  const send = async (type, payload) => wire(await bg.send(wire({ target: "background", type, payload })));
  bg.session.lastPlayPayload = { ...ARTICLE, title: "Alder", url: "https://a.test/", startChunk: 2 };
  const restored = (await send("getState")).payload;
  assert.equal(restored.state, "paused");
  assert.deepEqual(restored.resumeItem, { title: "Alder", url: "https://a.test/", tabId: 7 });
  await send("resume");
  assert.equal(playMessages(bg).at(-1).payload.startChunk, 2);
  await send("stateUpdate", { state: "stopped", statusText: "Finished ✓" });
  const finished = (await send("getState")).payload;
  assert.equal(finished.state, "stopped");
  assert.equal(finished.resumeItem, undefined);
});

test("popup state identifies paused queue PDFs through teardown and clears the offer on Stop", async () => {
  const bg = loadBackground();
  const wire = value => JSON.parse(JSON.stringify(value));
  const send = async (type, payload) => wire(await bg.send(wire({ target: "background", type, payload })));
  seedQueue(bg, { ...QUEUE_ITEM, url: "pdf:guide.pdf", title: "Guide" });
  await send("queuePlay", { id: QUEUE_ITEM.id });
  await send("pause");
  bg.world.documentExists = false;
  const expected = { title: "Guide", url: "pdf:guide.pdf" };
  assert.deepEqual((await send("getState")).payload.resumeItem, expected);
  await send("stateUpdate", { state: "paused", statusText: "Paused" });
  assert.deepEqual(bg.sent.findLast(m => m.type === "stateUpdate").payload.resumeItem, expected);
  await send("stop");
  assert.equal((await send("getState")).payload.resumeItem, undefined);
});

// Run the extension's installed scripts in a separate tab realm. Chrome
// serializes requests AND replies before delivering them across contexts.
function readingTab({ engine = "local", stale = false, item = false, selection } = {}) {
  const bg = loadBackground({ hasDocument: true });
  const wire = value => JSON.parse(JSON.stringify(value));
  bg.chrome.commands.getAll = async () => [];
  const manifest = require("./manifest.json");
  bg.chrome.runtime.getManifest = () => wire(manifest);
  bg.chrome.storage.sync.get = async () => ({ engine });
  const paragraphs = [
    "An early train left the station before the sunrise.",
    "Passengers bought newspapers on the platform.",
    "Three boats passed under the silver bridge. Then the mist cleared.",
  ].map(innerText => ({ innerText, tagName: "P" }));
  const tail = { innerText: "Later they walked home." };
  const block = item ? { innerText: "Copper lamps lined the pavement.", tagName: "LI", nextElementSibling: tail } : paragraphs[2];
  const section = {};
  if (item) block.parentElement = { innerText: block.innerText + " " + tail.innerText, parentElement: section };
  block.closest = selector => selector.startsWith("p,") ? block : selector.startsWith("section,") ? section : null;
  const selected = selection ?? block.innerText;
  const events = {};
  const hintKey = {};
  const body = { appendChild(el) { body.last = el; } };
  const document = {
    body, title: "Travel", querySelectorAll: () => paragraphs, querySelector: () => null,
    getElementById: () => null, addEventListener() {},
    createElement: () => ({ style: {}, addEventListener(k, fn) { events[k] = fn; },
      getBoundingClientRect: () => ({ width: 80, height: 20 }), querySelector: () => hintKey }),
  };
  let listener, reply;
  const runtime = {
    onMessage: { addListener(fn) { listener = fn; } },
    sendMessage(message, callback) {
      reply = new Promise(resolve => bg.world.onMessage(wire(message), { tab: { id: 7 } }, result => {
        callback?.(wire(result));
        resolve(wire(result));
      }));
      return reply;
    },
  };
  const page = vm.createContext({
    document, chrome: { runtime, storage: bg.chrome.storage },
    window: { addEventListener() {}, getSelection: () => ({
      rangeCount: 1, isCollapsed: !selected, toString: () => selected,
      getRangeAt: () => ({ startContainer: { nodeType: 3, parentElement: block }, startOffset: 0 }),
    }) },
    setTimeout: () => 1, clearTimeout() {}, console,
  });
  function inject(files) {
    for (const file of files) vm.runInContext(fs.readFileSync(path.join(ROOT, file), "utf8"), page);
  }
  if (!stale) inject(manifest.content_scripts[0].js);
  bg.chrome.scripting.executeScript = async ({ files }) => {
    if (!files) return [{ result: !!listener }];
    bg.scripted.push(wire(files));
    if (!listener) inject(files);
  };
  bg.chrome.scripting.insertCSS = async () => {};
  bg.chrome.tabs.sendMessage = async (_, message, callback) => {
    if (message.type !== "getReadFromHere") return {};
    if (!listener) {
      if (!callback) throw new Error("No receiver");
      bg.chrome.runtime.lastError = { message: "No receiver" };
      callback();
      bg.chrome.runtime.lastError = null;
      return;
    }
    const result = await new Promise(resolve => listener(wire(message), {}, value => resolve(wire(value))));
    callback?.(result);
    return result;
  };
  async function click() {
    page.showReadHint({ left: 10, bottom: 80, width: 120 });
    events.click({ preventDefault() {}, stopPropagation() {} });
    await reply;
    return playMessages(bg)[0]?.payload;
  }
  return { bg, page, document, click, runtime, hintKey, response: () => reply };
}

test("stale tab injects the manifest chain and starts on the selected sentence", async () => {
  const { bg } = readingTab({ stale: true });
  await bg.run("handleReadFromHere({id:7})");
  assert.deepEqual(bg.scripted[0], require("./manifest.json").content_scripts[0].js);
  assert.equal(playMessages(bg)[0].payload.startChunk, 2);
});

test("bubble to worker to content to play keeps a cross-sentence anchor", async () => {
  const payload = await readingTab({ selection: "silver bridge. Then the mist" }).click();
  assert.equal(payload.startChunk, 2);
});

test("a selected list item reads through the end of its section", async () => {
  const payload = await readingTab({ item: true }).click();
  assert.equal(payload.text, "Copper lamps lined the pavement.\n\nLater they walked home.");
});

test("grouped engines start inside the first chunk at the selected sentence", async () => {
  for (const engine of ["edge", "openai", "elevenlabs"]) {
    const payload = await readingTab({ engine }).click();
    assert.match(payload.text, /^Three boats/);
    assert.equal(payload.startChunk, 0);
  }
});

test("missing selection shows a visible notice instead of silently restarting", async () => {
  const tab = readingTab({ selection: "" });
  await tab.click();
  assert.match(tab.document.body.last.textContent, /select/i);
});
test("getCommands returns only names and shortcuts over the JSON channel", async () => {
  const tab = readingTab();
  tab.bg.chrome.commands.getAll = async () => [
    { name: "play-pause", description: "Pause", shortcut: "Ctrl+Shift+P" },
    { name: "read-from-here", shortcut: "" },
  ];
  const reply = await tab.runtime.sendMessage({ target: "background", type: "getCommands" });
  assert.deepEqual(reply, { ok: true, commands: [
    { name: "play-pause", shortcut: "Ctrl+Shift+P" },
    { name: "read-from-here", shortcut: "" },
  ] });
});

for (const shortcut of ["", "Ctrl+Shift+Y"]) {
  test("selection bubble shows " + (shortcut || "Not set") + " and remains clickable", async () => {
    const tab = readingTab();
    tab.bg.chrome.commands.getAll = async () => [
      { name: "play-pause", shortcut: "Ctrl+Shift+P" },
      { name: "read-from-here", shortcut },
    ];
    tab.page.showReadHint({ left: 10, bottom: 80, width: 120 });
    await tab.response();
    assert.equal(tab.hintKey.textContent, shortcut || "Not set");
    assert.equal((await tab.click()).startChunk, 2);
  });
}
