"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "extract-article.js"), "utf8");
const extension = fs.readFileSync(path.join(__dirname, "../../content.js"), "utf8");
const extractor = (text) => text.match(/function extractArticleData\(\) \{[\s\S]*?\n\}\n/)[0];

function share(paragraphs, selection = "") {
  const nodes = paragraphs.map((innerText) => ({ innerText }));
  const document = {
    URL: "https://example.com/story",
    title: " A story ",
    body: { innerText: paragraphs.join("\n") },
    querySelectorAll: () => nodes,
    querySelector: () => null,
  };
  const context = vm.createContext({ document, window: { getSelection: () => selection } });
  vm.runInContext(source, context);
  let result;
  context.ExtensionPreprocessingJS.run({ completionFunction: (value) => { result = value; } });
  return JSON.parse(JSON.stringify(result));
}

test("the iPhone app finds articles with the extension's own rules", () => {
  assert.strictEqual(extractor(source), extractor(extension));
});

test("sharing a page hands over its paragraphs, title and address", () => {
  const long = ["First", "Second", "Third"].map((word) => `${word} paragraph, long enough to count as prose.`);
  assert.deepStrictEqual(share([...long, "Menu"]), { title: "A story", text: long.join("\n\n"), url: "https://example.com/story" });
});

test("a selection is shared instead of the whole page", () => {
  assert.strictEqual(share(["x".repeat(300)], "Just this.").text, "Just this.");
});

test("a page with no article shares empty text", () => {
  assert.strictEqual(share(["Menu"]).text, "");
});
