const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const commands = [
  { name: "stop", shortcut: "Ctrl+Period" },
  { name: "_execute_action", shortcut: "Alt+Y" },
  { name: "play-pause", shortcut: "" },
  { name: "save-to-queue", shortcut: "⌥⇧Q" },
  { name: "read-from-here", shortcut: "  " },
];

test("shortcut rows preserve custom bindings and ignore unrelated commands", () => {
  const { shortcutRows } = require("./pv-popup.js");
  assert.deepEqual(shortcutRows(commands).map(row => row.key),
    ["Not set", "Not set", "Ctrl+Period", "⌥⇧Q"]);
});

test("missing commands never imply a default binding", () => {
  const { shortcutRows } = require("./pv-popup.js");
  for (const value of [null, [], [{ name: "stop" }]]) {
    assert.deepEqual(shortcutRows(value).map(row => row.key), Array(4).fill("Not set"));
  }
});

// Execute the shipped popup scripts and worker. Only the Chrome APIs and
// element event targets are doubles. Chrome serializes both message directions.
const wire = value => JSON.parse(JSON.stringify(value));
const source = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

const tick = () => new Promise(resolve => setImmediate(resolve));

async function popup(bindings = commands) {
  const session = {};
  const storage = {
    get: async keys => Object.fromEntries([].concat(keys).map(k => [k, session[k]])),
    set: async values => Object.assign(session, values),
  };
  const listener = { addListener() {} };
  let route;
  const chrome = {
    storage: { local: storage, session: storage, sync: storage, onChanged: listener },
    runtime: {
      getURL: file => "chrome-extension://test/" + file,
      onMessage: { addListener(fn) { route = fn; } },
      onInstalled: listener, sendMessage: async () => ({}), getContexts: async () => [],
    },
    commands: { onCommand: listener, getAll: async () => bindings },
    contextMenus: { onClicked: listener },
    tabs: { create: async ({ url }) => { session.opened = url; } },
  };
  const immediate = fn => setImmediate(fn);
  const worker = vm.createContext({ chrome, URL, console, setTimeout: immediate, clearTimeout });
  worker.importScripts = file => vm.runInContext(source(file), worker);
  worker.importScripts("background.js");
  const replies = {};
  const sendMessage = (message, callback) => new Promise(resolve => {
    route(wire(message), {}, response => {
      replies[message.type] = wire(response);
      callback?.(replies[message.type]);
      resolve(replies[message.type]);
    });
  });
  const element = () => ({
    children: [], value: "", style: {}, classList: { toggle() {}, add() {}, remove() {} },
    addEventListener(type, fn) { this[type] = fn; },
    appendChild(child) { this.children.push(child); },
  });
  const nodes = {};
  const get = id => nodes[id] ??= element();
  const context = vm.createContext({
    document: { getElementById: get, createElement: element, querySelectorAll: () => [] },
    chrome: { ...chrome, runtime: { onMessage: listener, sendMessage } },
    URL, console, setTimeout: immediate, clearTimeout,
  });
  for (const [, file] of source("popup.html").matchAll(/<script src="([^"]+)"/g)) {
    vm.runInContext(source(file), context, { filename: file });
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(replies.getState.payload.state, "stopped");
  assert.deepEqual(replies.queueGet.payload.queue.items, []);
  return { get, chrome, session, replies };
}

test("popup startup displays unassigned keys and opens shortcut settings", async () => {
  const { get, session } = await popup();
  assert.deepEqual(get("shortcutRows").children.map(row => row.children[0].textContent),
    ["Not set", "Not set", "Ctrl+Period", "⌥⇧Q"]);
  assert.equal(get("setShortcuts").hidden, false);
  await get("setShortcuts").click();
  assert.equal(session.opened, "chrome://extensions/shortcuts");
});

test("popup hides setup when all four keys are assigned", async () => {
  const { get } = await popup(commands.map(c => ({ ...c, shortcut: "Ctrl+K" })));
  assert.equal(get("setShortcuts").hidden, true);
});

test("viewer guidance names both import routes and preserves other errors", () => {
  const { extractionMessage } = require("./pv-popup.js");
  assert.match(extractionMessage({ code: "pdf-viewer" }), /viewer.*Import PDF.*drag/i);
  assert.equal(extractionMessage({ error: "No tab" }), "No tab");
  assert.match(extractionMessage(null), /refreshing/);
});

test("Play and Save offer PDF import after empty extraction through the worker", async () => {
  for (const id of ["playBtn", "saveQueueBtn"]) {
    const { get, chrome, replies } = await popup();
    const tab = { id: 8, url: "file:///docs/Guide.PDF?x=1#page=2" };
    chrome.tabs.query = async () => [tab];
    chrome.tabs.get = async () => tab;
    chrome.tabs.sendMessage = async (_, message, cb) => cb({ text: "" });
    await get(id).click();
    await tick();
    await tick();
    assert.equal(replies[id === "playBtn" ? "extractionFailure" : "queueAddCurrent"]?.code, "pdf-viewer");
    assert.match(get("status").textContent, /Import PDF/);
    assert.equal(get("viewerImport").hidden, false);
    let picked = false;
    get("pdfFileInput").click = () => { picked = true; };
    get("viewerImport").click();
    assert.equal(picked, true);
  }
});
