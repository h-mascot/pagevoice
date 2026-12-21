const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

// ─── (a) popup.html guard: the hint under the highlight switch ────────────────

test("the hint under the highlighting switch says On by default", () => {
  const html = fs.readFileSync(require.resolve("./popup.html"), "utf8");
  const toggleAt = html.indexOf('id="highlightToggle"');
  assert.notEqual(toggleAt, -1, "popup.html must contain #highlightToggle");

  const groupAt = html.lastIndexOf('<div class="setting-group">', toggleAt);
  assert.notEqual(groupAt, -1, "#highlightToggle must sit in a setting-group");
  // The hint div holds no nested elements, so the slice up to the next
  // setting-group is safely matched with a non-greedy regex.
  const windowEnd = html.indexOf('<div class="setting-group">', toggleAt);
  const scope = html.slice(groupAt, windowEnd === -1 ? html.length : windowEnd);
  const hint = scope.match(/<div class="setting-hint">([\s\S]*?)<\/div>/);
  assert.ok(hint, "the highlight setting-group must contain a setting-hint");

  assert.ok(hint[1].includes("On by default"), `hint must say "On by default": ${hint[1]}`);
  assert.ok(!hint[1].includes("Off by default"), `hint must not say "Off by default": ${hint[1]}`);
});

// ─── (b) popup.js harness: the toggle honours the stored default ──────────────
//
// Smallest honest harness: it loads the REAL popup.js in a vm context whose
// stub DOM hands every getElementById a shared per-id stub element, so the
// top-level chrome.storage.sync.get callback runs and we can read the
// `checked` state it wrote to #highlightToggle. It covers exactly the
// default-initialisation line (data.highlightEnabled !== false) — not the
// change listener, not the rest of the popup wiring.

function makeElement() {
  return {
    addEventListener() {},
    appendChild() {},
    remove() {},
    click() {},
    closest() { return null; },
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    dataset: {},
    style: {},
    files: null,
    disabled: false,
    hidden: false,
    checked: false,
    value: "",
    textContent: "",
    innerHTML: "",
    className: "",
  };
}

function loadPopupHighlightToggle(storageData) {
  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, makeElement());
    return elements.get(id);
  };
  const context = {
    document: {
      getElementById: getEl,
      querySelectorAll: () => [],
      querySelector: () => null,
      createElement: () => makeElement(),
      addEventListener() {},
    },
    chrome: {
      runtime: {
        onMessage: { addListener() {} },
        lastError: undefined,
        sendMessage: (_msg, cb) => { if (cb) cb({ ok: false }); },
      },
      storage: {
        sync: {
          get: (_keys, cb) => cb({ ...storageData }),
          set: (_obj, cb) => { if (cb) cb(); },
        },
      },
      tabs: {
        query: async () => [{ id: 1 }],
        create: async () => ({}),
        sendMessage: () => {},
      },
      commands: { getAll: async () => [] },
      scripting: { executeScript: () => {} },
    },
    console: { log() {} },
    setTimeout,
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(require.resolve("./popup.js"), "utf8"), context);
  return getEl("highlightToggle");
}

test("highlight toggle reads checked when no stored setting exists (default on)", () => {
  const toggle = loadPopupHighlightToggle({});
  assert.equal(toggle.checked, true);
});

test("highlight toggle reads unchecked when highlightEnabled is stored false", () => {
  const toggle = loadPopupHighlightToggle({ highlightEnabled: false });
  assert.equal(toggle.checked, false);
});
