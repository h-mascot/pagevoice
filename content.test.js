const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

function loadContent() {
  const context = {
    window: { addEventListener() {} },
    document: {
      addEventListener() {},
      createElement() { return new Element(); },
    },
    chrome: {
      runtime: { onMessage: { addListener() {} } },
      storage: { onChanged: { addListener() {} } },
    },
    console: { log() {} },
  };
  vm.createContext(context);
  for (const file of require("./manifest.json").content_scripts[0].js) {
    vm.runInContext(fs.readFileSync(require.resolve("./" + file), "utf8"), context);
  }
  return context;
}

test("later sentences in one text node keep their original offsets", () => {
  const context = loadContent();

  const text = "First sentence. Second sentence. Third sentence.";
  const parent = new Element();
  const node = new Text(text);
  parent.appendChild(node);
  const walk = { map: Array.from(text, (_, offset) => ({ node, offset })) };
  const spans = new Map();
  const cursors = new Map();
  const parts = ["First sentence.", "Second sentence.", "Third sentence."];
  let start = 0;
  parts.forEach((part, index) => {
    context.wrapWalkRange(walk, start, start + part.length, index, spans, cursors);
    start += part.length + 1;
  });

  assert.deepEqual(parts.map((_, i) => spans.get(i)?.map((span) => span.textContent).join("")), parts);
  assert.equal(parent.textContent, text);
});

test("rebuilding highlights after Stop preserves every sentence boundary", async () => {
  const context = loadContent();
  const parts = ["We crossed the bridge.", "Then the mist lifted.", "Finally we reached home."];
  const paragraph = new Element();
  paragraph.appendChild(new Text(parts.join(" ")));
  paragraph.innerText = paragraph.textContent;
  context.chrome.storage.sync = { get: async () => ({ highlightEnabled: true }) };
  context.document.title = "Article";
  context.document.querySelector = () => null;
  context.document.querySelectorAll = () => [paragraph];
  context.articleParagraphs = rows => rows;
  context.NodeFilter = { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 };
  function descendants(root) {
    return root.children.flatMap(child =>
      child instanceof Text ? [child] : [child, ...descendants(child)]);
  }
  context.document.createTreeWalker = (root, _, filter) => {
    const nodes = descendants(root).filter(child =>
      child instanceof Text && filter.acceptNode(child) === context.NodeFilter.FILTER_ACCEPT);
    return { nextNode: () => nodes.shift() };
  };

  context.document.getElementById = () => ({
    querySelector: () => ({}), classList: { add() {}, remove() {} }, remove() {},
  });
  context.document.removeEventListener = () => {};

  async function build({ replay = false } = {}) {
    context.handlePlayerUpdate({ state: "playing" });
    // A chunk update can arrive while the initial settings read is pending.
    if (replay) context.handlePlayerUpdate({ state: "playing", chunk: 1 });
    await new Promise(resolve => setImmediate(resolve));
    return descendants(paragraph).filter(child => child instanceof Element)
      .map(span => [Number(span.dataset.pvSi), span.textContent]);
  }

  const first = await build();
  assert.deepEqual(first, Array.from(parts.entries()));
  context.handlePlayerUpdate({ state: "stopped" });
  assert.equal(paragraph.textContent, parts.join(" "));
  assert.ok(paragraph.children.every(child => child instanceof Text));
  const nodes = context.collectHighlightNodes([paragraph]);
  assert.equal(context.buildWalkMap(nodes).text, parts.join(" "));
  assert.deepEqual(await build({ replay: true }), first);
});

// Issue #70 regression test: highlighting must be ON by default (a fresh
// install, no stored highlightEnabled key) and off only when the stored value
// is exactly false. On the pre-#70 code (fix/stopped-window-67) the missing
// key read as off, so the first test fails there and passes here.
test("highlighting defaults to on when the highlightEnabled key is missing (issue #70)", async () => {
  const context = loadContent();
  const parts = ["First sentence.", "Second sentence."];
  const paragraph = stubArticle(context, parts);
  context.chrome.storage.sync = { get: async () => ({}) }; // fresh install: nothing stored

  context.handlePlayerUpdate({ state: "playing" });
  await new Promise(resolve => setImmediate(resolve));

  const spans = descendants(paragraph).filter(child => child instanceof Element);
  assert.deepEqual(
    spans.map(span => [Number(span.dataset.pvSi), span.textContent]),
    Array.from(parts.entries()));
});

test("an explicit highlightEnabled:false keeps highlighting off (issue #70)", async () => {
  const context = loadContent();
  const parts = ["First sentence.", "Second sentence."];
  const paragraph = stubArticle(context, parts);
  context.chrome.storage.sync = { get: async () => ({ highlightEnabled: false }) }; // switched off

  context.handlePlayerUpdate({ state: "playing" });
  await new Promise(resolve => setImmediate(resolve));

  const spans = descendants(paragraph).filter(child => child instanceof Element);
  assert.deepEqual(spans.map(span => span.textContent), []); // no highlight spans
});

function stubArticle(context, parts) {
  const paragraph = new Element();
  paragraph.appendChild(new Text(parts.join(" ")));
  paragraph.innerText = paragraph.textContent;
  context.chrome.storage.onChanged = { addListener() {} };
  context.document.title = "Article";
  context.document.querySelector = () => null;
  context.document.querySelectorAll = () => [paragraph];
  context.articleParagraphs = rows => rows;
  context.NodeFilter = { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 };
  context.document.createTreeWalker = (root, _, filter) => {
    const nodes = descendants(root).filter(child =>
      child instanceof Text && filter.acceptNode(child) === context.NodeFilter.FILTER_ACCEPT);
    return { nextNode: () => nodes.shift() };
  };
  context.document.getElementById = () => ({
    querySelector: () => ({}), classList: { add() {}, remove() {} }, remove() {},
  });
  context.document.removeEventListener = () => {};
  return paragraph;
}

function descendants(root) {
  return root.children.flatMap(child =>
    child instanceof Text ? [child] : [child, ...descendants(child)]);
}

class Element {
  get firstChild() { return this.children[0] || null; }
  closest() { return null; }
  normalize() {
    // This fixture has only text children after unwrapping.
    const text = this.textContent;
    while (this.firstChild) this.removeChild(this.firstChild);
    if (text) this.appendChild(new Text(text));
  }
  constructor() { this.children = []; this.dataset = {}; }
  get textContent() { return this.children.map((child) => child.textContent).join(""); }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    this.children.push(child);
    child.parentNode = this;
  }
  insertBefore(child, next) {
    if (child.parentNode) child.parentNode.removeChild(child);
    this.children.splice(this.children.indexOf(next), 0, child);
    child.parentNode = this;
  }
  removeChild(child) {
    this.children.splice(this.children.indexOf(child), 1);
    child.parentNode = null;
  }
}

test("comments inside words contribute neither speech nor highlight boundaries", () => {
  const context = loadContent();
  const paragraph = new Element();
  paragraph.appendChild(new Text("The har"));
  paragraph.appendChild({ nodeType: 8, nodeValue: "lit-part", childNodes: [], parentElement: paragraph });
  paragraph.appendChild(new Text("bour opened."));
  assert.equal(context.rowText(paragraph), "The harbour opened.");
  const nodes = context.collectHighlightNodes([paragraph]);
  assert.equal(context.buildWalkMap(nodes).text, "The harbour opened.");
});

class Text {
  get nodeType() { return 3; }
  get nodeValue() { return this.value; }
  get parentElement() { return this.parentNode; }
  constructor(value) { this.value = value; this.parentNode = null; }
  get textContent() { return this.value; }
  splitText(offset) {
    if (offset < 0 || offset > this.value.length) throw new Error("bad offset");
    const tail = new Text(this.value.slice(offset));
    this.value = this.value.slice(0, offset);
    const parent = this.parentNode;
    parent.children.splice(parent.children.indexOf(this) + 1, 0, tail);
    tail.parentNode = parent;
    return tail;
  }
}

// Review round 2 (F2): the collector's player guard must be an ID selector.
// A type selector ("__pagevoice_player__") never matches the player element,
// which carries that string as its id — Chrome's own answer
// (diag-20261222/checkvisibility-probe.log: playerMatchesTypeSelector false,
// playerMatchesIdSelector true). main shipped the id selector.
test("collectHighlightNodes guards the player with the id selector (review round 2)", () => {
  const src = fs.readFileSync(require.resolve("./content.js"), "utf8");
  const fn = src.match(/function collectHighlightNodes[\s\S]*?\n}/)[0];
  assert.ok(fn.includes("#__pagevoice_player__"),
    "collectHighlightNodes must skip #__pagevoice_player__ by id selector");
});
