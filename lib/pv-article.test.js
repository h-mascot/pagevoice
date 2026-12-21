const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

// Local HTML snapshots are also the inputs to the unpacked browser smoke.
const pages = {
  "news": `<title>Field guide</title><body><nav><p>Browse all the latest reports in the navigation menu.</p></nav>
<div class="cookie-consent"><p>Accept cookies before continuing to read this story.</p></div>
<article><h1>River notes</h1>
<div class="author-box"><p>By the editor who travelled to the village last year.</p></div>
<p>Alder trees shaded the path beside the river.</p>
<p>Two otters played in the shallows by the bank.</p>
<p>The path continued past a row of white cottages.</p>
<div class="related"><p>See other stories about nature in the countryside.</p></div>
<section id="comments"><p>Readers may leave a message below the article.</p></section></article></body>`,
  "schema": `<title>Marsh news</title><body><header><p>Get our weekly updates delivered to your inbox today.</p></header>
<main><div itemtype="https://schema.org/NewsArticle"><h1>Marsh walks</h1>
<div itemprop="articleBody"><p>Alder seeds float.</p><p>A heron watched from the far side of the water.</p>
<p>Small fish darted among the roots in the sunshine.</p><p hidden>Hidden text must never be included here.</p>
<div role="dialog"><p>Subscribe now for more stories and discounts.</p></div></div></div></main></body>`,
  "dense": `<title>Hill report</title><body><div><p><a href="#">Find more long distance walks around the country today.</a></p></div>
<div><p>Alder woods cover the hill above the town.</p><p>Down below a stream flows into a quiet pool.</p>
<div class="newsletter"><p>Subscribe for daily updates about the town.</p></div>
<p>Swallows skimmed over the water as the sun set.</p></div>
<footer><p>These are our contact details and privacy terms.</p></footer></body>`,
  "plain": `<title>Simple</title><body><p>Alder trees shaded the path beside the river.</p>
<p>Two otters played in the shallows by the bank.</p>
<p>The path continued past a row of white cottages.</p>
</body>`,
  "short": `<title>Brief</title><body><article><h1>Short</h1><p>Alder leaves fell.</p><p>Winter came.</p></article></body>`,
  "no-p": `<title>Diary</title><body><main><div>Alder trees grew beside the old stone bridge. Alder trees grew beside the old stone bridge. Alder trees grew beside the old stone bridge. Alder trees grew beside the old stone bridge. Alder trees grew beside the old stone bridge. Alder trees grew beside the old stone bridge. </div></main></body>`,
};

// Only the balanced tags and simple attributes in the fixtures are needed.
// Parent references and layout details stay out of the serialized reply.
function fixture(html) {
  const nodes = [];
  let parent = null;
  for (const token of html.match(/<[^>]+>|[^<]+/g)) {
    if (token.startsWith("</")) { parent = parent.parentElement; continue; }
    if (!token.startsWith("<")) {
      for (let el = parent; el; el = el.parentElement) el.innerText += token;
      continue;
    }
    const attrs = Object.fromEntries([...token.matchAll(/\s([\w-]+)(?:="([^"]*)")?/g)]
      .map(([, name, value]) => [name, value || ""]));
    const node = {
      tagName: token.match(/^<(\w+)/)[1].toUpperCase(), innerText: "",
      id: attrs.id, className: attrs.class, hidden: "hidden" in attrs,
      getAttribute: name => attrs[name] ?? null,
      querySelectorAll: tag => nodes.filter(n => n.tagName === tag.toUpperCase() && node.contains(n)),
      contains(child) {
        while (child && child !== node) child = child.parentElement;
        return !!child;
      },
    };
    Object.defineProperty(node, "parentElement", { value: parent });
    nodes.push(node);
    parent = node;
  }
  const querySelectorAll = tag => nodes.filter(n => n.tagName === tag.toUpperCase());
  const querySelector = tag => querySelectorAll(tag.split(", ").at(-1))[0];
  return { querySelectorAll, querySelector, title: querySelector("title").innerText,
    body: querySelector("body"), addEventListener() {} };
}

function extract(html) {
  const document = fixture(html);
  let receive;
  const context = vm.createContext({
    chrome: { runtime: { onMessage: { addListener(fn) { receive = fn; } } },
      storage: { onChanged: { addListener() {} } } },
    document, window: { addEventListener() {} }, console,
  });
  for (const file of require("../manifest.json").content_scripts[0].js) {
    vm.runInContext(fs.readFileSync(require.resolve("../" + file), "utf8"), context);
  }
  const wire = value => JSON.parse(JSON.stringify(value));
  return new Promise(resolve => receive(wire({ action: "getArticleData" }), {}, data => resolve(wire(data))));
}

const plain = "Alder trees shaded the path beside the river.\n\nTwo otters played in the shallows by the bank.\n\nThe path continued past a row of white cottages.";
const expected = {
  news: ["River notes", plain],
  schema: ["Marsh walks", "Alder seeds float.\n\nA heron watched from the far side of the water.\n\nSmall fish darted among the roots in the sunshine."],
  dense: ["Hill report", "Alder woods cover the hill above the town.\n\nDown below a stream flows into a quiet pool.\n\nSwallows skimmed over the water as the sun set."],
  plain: ["Simple", plain],
  short: ["Short", "Alder leaves fell.\n\nWinter came."],
  "no-p": ["Diary", "Alder trees grew beside the old stone bridge. ".repeat(6).trim()],
};
for (const [name, [title, text]] of Object.entries(expected)) {
  test("article through the JSON channel - " + name, async () => {
    const result = await extract(pages[name]);
    assert.equal(result.text, text);
    assert.equal(result.title, title);
  });
}
test("an article beats a competing page-wide introduction", async () => {
  const intro = "See the rest of our coverage from across the region. ".repeat(7);
  const html = pages.news.replace("<article>", `<p>${intro}</p><article>`);
  assert.equal((await extract(html)).text, plain);
});
