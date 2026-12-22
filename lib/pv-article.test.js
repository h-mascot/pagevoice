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

// Issue #74, verified against the owner's saved copy of the real page
// (bible.com/bible/111/JHN.1.NIV, saved "Webpage, HTML only"). Structure that
// matters (class prefixes like cat7xG_ are build hashes and must not be
// keyed on): a div[chapter-content] reader holds a chapter div[data-usfm]
// whose children in order are a chapter-number label, section headings
// (div, short title) and paragraph blocks (div) each holding verse elements:
// an INLINE span[data-usfm] with a verse-number label span followed by the
// text content span, with no whitespace between them. The page has exactly
// 8 <p> elements: the first three in document order are the version
// copyright block (inside a wrapper whose class names it), and five are
// 10-12 character "Verses 1-5"-style labels in section>ul>li>p.
// Wording here is public-domain (KJV) and the copyright lines are
// paraphrased; the repo must not carry protected verse or licence text.
function versePage() {
  const verse = (n, text) =>
    `<span data-usfm="JHN.1.${n}" id="JHN.1.${n}" class="hash_verse"><span class="hash_label">${n}</span><span class="hash_content">${text}</span></span>`;
  return `<title>John 1 | Bible</title><body>
<header><nav><p>Bible reading plans and daily verses for everyone.</p></nav></header>
<nav class="menu-list"><p>Home</p><p>Bible</p><p>Verse of the Day</p><p>Videos</p><p>Plans</p></nav>
<aside class="reading-plan"><section><ul><li><p>Verses 1-5</p></li><li><p>Verses 6-12</p></li></ul></section></aside>
<aside class="plans-panel"><p>More reading plans and devotionals for every week.</p></aside>
<main id="main"><h1>John 1</h1>
<div class="hash_version-copyright"><div>
<p>The Holy Bible, a Modern Language Version(r) NIV(r)</p>
<p>Copyright (c) 1973, 1978, 1984, 2011 by a Bible Society(r)</p>
<p>Used by Permission of a Bible Society(r) All rights reserved worldwide.</p>
</div></div>
<div chapter-content><div class="hash_book"><div class="hash_chapter" data-usfm="JHN.1">
<div class="hash_label">1</div>
<div class="hash_s1">The Word Became Flesh</div>
<div class="hash_p"> ${verse(1, "In the beginning was the Word, and the Word was with God, and the Word was God.")} ${verse(2, "The same was in the beginning with God.")} </div>
<div class="hash_s1">John Testifies About the Light</div>
<div class="hash_p"> ${verse(3, "All things were made by him; and without him was not any thing made that was made.")} ${verse(4, "In him was life; and the life was the light of men.")} </div>
</div></div></div></main>
<footer><p>These are our contact details and privacy terms.</p></footer></body>`;
}
pages["verse"] = versePage();
pages["div-paras"] = `<title>Orchard</title><body><article><h1>Orchard notes</h1>
<div>Alder trees lined the orchard fence at the foot of the hill.</div>
<div>Bees worked the blossom through the warm afternoon light.</div>
<div>Ladders leaned against the oldest rows when harvest began.</div></article></body>`;

// Review-round regressions on ordinary pages (fixtures also live in
// scripts/fixtures/ for the real-browser extraction rig).
pages["copyright-mid"] = `<title>The photograph register</title><body>
<main><article><div class="article-body">
<p>The library keeps a register of every photograph it is allowed to reproduce. Each entry names the owner, the date and the terms of use.</p>
<p>Most items arrive with clear paperwork. A few come from estate sales, where the paper trail stops at an auction catalogue.</p>
<p>Copyright in a photograph lasts for seventy years after the photographer's death in most of Europe. That single rule settles most of the uncertain cases on the register.</p>
<p>The remainder are images the library itself has licensed under a standing agreement with the collecting society, renewed every spring.</p>
<p>Work on the register continues through the winter. Two volunteers check a hundred entries a week.</p>
</div></article></main></body>`;
pages["notice-trailing"] = `<title>Archive desk</title><body>
<main><article><p>The reading room opens at nine and closes when the last reader has left the building.</p>
<p>Requests are collected from the front desk twice a day, once at noon and once at four.</p>
<p>© 2026 The Archive Desk. All rights reserved.</p></article></main></body>`;
pages["notice-leading"] = `<title>Archive desk</title><body>
<main><article><p>© 2026 The Archive Desk. All rights reserved.</p>
<p>The reading room opens at nine and closes when the last reader has left the building.</p>
<p>Requests are collected from the front desk twice a day, once at noon and once at four.</p></article></main></body>`;
pages["notice-only"] = `<title>Archive desk</title><body>
<main><article><p>© 2026 The Archive Desk. All rights reserved.</p>
<p>Used by permission of the archive society for research purposes only.</p></article></main></body>`;
pages["br-lines"] = `<title>Two old addresses</title><body>
<main><article><div class="body">
<p>The first address is written on the back of a photograph. It reads as follows, with each part on its own line.<br>14 Harbour Row<br>Porthleven<br>Cornwall</p>
<p>The second is typed on a card that was kept in a drawer for forty years. Nobody in the house remembers who wrote it.</p>
</div></article></main></body>`;
pages["hidden-inline"] = `<title>Prices</title><body>
<main><article><div class="body">
<p>Day tickets cost <span style="display:none">nothing at all because this sentence is hidden, </span>twelve pounds for adults.</p>
<p>Children under twelve come in free.</p>
</div></article></main></body>`;
// Review round 2: visibility:hidden is rendered as far as Chrome's
// checkVisibility() with no options is concerned, so the read must skip it
// through the { visibilityProperty: true } option instead.
pages["hidden-visibility"] = `<title>Visibility fixture</title><body>
<main><article>
<p>Day tickets cost <span style="visibility:hidden">nothing at all because this sentence is only hidden, </span>twelve pounds for adults.</p>
<p>The winter timetable lists <span class="vh">nine, ten and eleven, </span>two sailings a day, and the office keeps <span>notes <span class="vh">that nobody can see, </span>in a drawer</span> by the door.</p>
<p>A third paragraph is here so that the article has enough ordinary rows to be read from the first sentence to the last one without any trouble.</p>
</article></main></body>`;
// Review round 2: inline-block and inline-flex are inline-level and must not
// become line-break boundaries.
pages["inline-block"] = `<title>Inline block fixture</title><body>
<main><article>
<p>Glued letters: a<span style="display:inline-block">b</span>c and a pill <span style="display:inline-flex">pill</span> here.</p>
<p>Second paragraph: the ferry leaves at nine and returns before the afternoon tide uncovers the slipway.</p>
<p>Third paragraph: tickets are sold at the kiosk beside the fish market until half past eight in the evening.</p>
</article></main></body>`;

// Only the balanced tags and simple attributes in the fixtures are needed.
// Parent references and layout details stay out of the serialized reply.
// Text tokens become real text nodes (nodeValue) as well, so rowText's
// node-boundary rule and the highlight walk see the same tree a browser
// would (issue #74: glued verse numbers live across two sibling spans).
// Computed style for the fake DOM: reads the element's style attribute
// (display, visibility) plus the fixture stylesheet's .vh class, standing in
// for the CSS cascade. visibility is the element's own value; ancestor
// visibility is handled by walking the parent chain.
// Fixtures may use HTML entities for characters the rules care about — the
// NPR slug line's separator arrives as &gt; in the live page source. A real
// browser's parser decodes them; the fake DOM must too or the fixture tests
// a different character stream than the browser rig does.
function decodeEntities(text) {
  return String(text).replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, name) => ({
    amp: "&", lt: "<", gt: ">", quot: "\"", "#39": "'", nbsp: "\u00a0",
  }[name]));
}

function styleOf(el) {
  const style = String(el.style || "");
  const read = name => {
    const m = style.match(new RegExp(name + "\\s*:\\s*([^;]+)", "i"));
    return m ? m[1].trim() : "";
  };
  const out = { display: read("display"), visibility: read("visibility") };
  if (/\bvh\b/.test(el.className || "")) out.visibility = out.visibility || "hidden";
  return out;
}

function fixture(html) {
  const nodes = [];
  let parent = null;
  // Selectors arrive as comma-separated tag lists (issue #74's block
  // detection passes PV_HIGHLIGHT_BLOCK_SELECTOR). Parts that name
  // attributes or ancestors simply match no node, as before.
  const select = selector =>
    nodes.filter(n => selector.split(",")
      .map(tag => tag.trim().toUpperCase())
      .includes(n.tagName));
  for (const token of html.match(/<[^>]+>|[^<]+/g)) {
    if (token.startsWith("</")) { parent = parent.parentElement; continue; }
    if (/^<!doctype/i.test(token)) continue;
    if (token.startsWith("<!--")) {
      parent.children.push({ nodeType: 8, nodeValue: token.slice(4, -3), parentElement: parent });
      continue;
    }
    if (!token.startsWith("<")) {
      const decoded = decodeEntities(token);
      for (let el = parent; el; el = el.parentElement) el.innerText += decoded;
      if (parent) {
        const text = { nodeType: 3, nodeValue: decoded };
        Object.defineProperty(text, "parentElement", { value: parent });
        nodes.push(text);
        parent.children.push(text);
      }
      continue;
    }
    const attrs = Object.fromEntries([...token.matchAll(/\s([\w-]+)(?:="([^"]*)")?/g)]
      .map(([, name, value]) => [name, value || ""]));
    const node = {
      nodeType: 1, tagName: token.match(/^<(\w+)/)[1].toUpperCase(), innerText: "", children: [],
      id: attrs.id, className: attrs.class, hidden: "hidden" in attrs,
      style: attrs.style || "",
      getAttribute: name => attrs[name] ?? null,
      // Fakes Element.checkVisibility() for rowText's rendered-text rule.
      // Chrome's real answers (diag-20261222/checkvisibility-probe.log):
      // display:none and the hidden attribute hide either way; a
      // visibility:hidden element answers TRUE with no options and false
      // only when the caller asks { visibilityProperty: true }.
      checkVisibility(options) {
        for (let n = this; n; n = n.parentElement) {
          if (typeof n.getAttribute === "function" && n.getAttribute("hidden") !== null) return false;
          const style = styleOf(n);
          if (style.display === "none") return false;
          if (style.visibility === "hidden" && options && options.visibilityProperty) return false;
        }
        return true;
      },
      querySelector: selector => node.querySelectorAll(selector)[0],
      // Real querySelectorAll never reports the element itself; contains() does.
      querySelectorAll: selector => select(selector).filter(n => n !== node && node.contains(n)),
      contains(child) {
        while (child && child !== node) child = child.parentElement;
        return !!child;
      },
    };
    Object.defineProperty(node, "parentElement", { value: parent });
    nodes.push(node);
    if (parent) parent.children.push(node);
    // Void elements take no children in a real DOM; text after <br> belongs
    // to the paragraph (rowText emits the line break from the <br> itself).
    if (!/^(BR|IMG|HR|INPUT|META|LINK)$/.test(node.tagName)) parent = node;
  }
  const querySelectorAll = selector => select(selector);
  const querySelector = selector => select(selector)[0];
  return { querySelectorAll, querySelector, title: querySelector("title").innerText,
    body: querySelector("body"), addEventListener() {} };
}

function extract(html) {
  const document = fixture(html);
  let receive;
  const context = vm.createContext({
    chrome: { runtime: { onMessage: { addListener(fn) { receive = fn; } } },
      storage: { onChanged: { addListener() {} } } },
    document,
    // getComputedStyle reads the style attribute (plus the fixture .vh rule)
    // so isBlockLevelDisplay runs the Chrome path in tests, review round 2.
    window: { addEventListener() {}, getComputedStyle: el => styleOf(el) },
    console,
  });
  for (const file of require("../manifest.json").content_scripts[0].js) {
    vm.runInContext(fs.readFileSync(require.resolve("../" + file), "utf8"), context);
  }
  const wire = value => JSON.parse(JSON.stringify(value));
  return new Promise(resolve => receive(wire({ action: "getArticleData" }), {}, data => resolve(wire(data))));
}

const plain = "Alder trees shaded the path beside the river.\n\nTwo otters played in the shallows by the bank.\n\nThe path continued past a row of white cottages.";
for (const [name, paragraphs] of Object.entries(require("../scripts/fixtures/article-rows.json"))) {
  test("article rows through the JSON channel - " + name, async () => {
    const html = fs.readFileSync(require.resolve(`../scripts/fixtures/${name}.html`), "utf8");
    assert.equal((await extract(html)).text, paragraphs.join("\n\n"));
  });
}

// Issue #77: a breadcrumb row — links whose only other content is separator
// characters — is dropped before ranking whatever its tag (the live NPR text
// page carries it as p.slug-line; a div crumb row passes the link-density
// filter and only this rule drops it), while prose carrying an inline link
// keeps its place in the article.
test("breadcrumb rows are dropped, prose with a link is kept (issue #77)", async () => {
  const html = `<title>Slug</title><body><article>
<p class="slug-line"> <a href="/">NPR</a> &gt; <a href="/g-s1-139391">Only on NPR</a> </p>
<div class="crumbs"><a href="/">Home</a> » <a href="/news">News</a></div>
<p>By Jess Lane</p>
<p>The ferry <a href="/timetable">timetable</a> changed after the storm.</p>
<p>The first boat left the island just before dawn and reached the harbour at sunrise.</p>
<p>By midday the crew had carried all the supplies up the hill to the village.</p>
</article></body>`;
  const result = await extract(html);
  assert.ok(result.text.startsWith("By Jess Lane"), `started with: ${result.text.slice(0, 80)}`);
  assert.ok(!result.text.includes("Only on NPR"), `breadcrumb p row read: ${result.text.slice(0, 120)}`);
  assert.ok(!result.text.includes("Home"), `breadcrumb div row read: ${result.text.slice(0, 120)}`);
  assert.ok(result.text.includes("The ferry timetable changed after the storm."),
    "prose paragraph with an inline link was dropped");
});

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

// Issue #74 regression: on a verse-style page the extracted article must
// start at the chapter content and must never start with (or contain) the
// version copyright block, which on the real page is the first content in
// document order and, before this fix, was the only qualifying row set.
test("verse-style pages start at the chapter, not the copyright block (issue #74)", async () => {
  const result = await extract(pages.verse);
  assert.equal(result.title, "John 1");
  assert.ok(result.text.startsWith("The Word Became Flesh"),
    `started with: ${result.text.slice(0, 120)}`);
  assert.ok(result.text.includes("1 In the beginning was the Word"),
    `verse 1 missing: ${result.text.slice(0, 200)}`);
  assert.ok(!/Biblica|All rights reserved|Copyright \(c\)/i.test(result.text),
    `copyright block read as article text: ${result.text.slice(0, 120)}`);
});

// The verse number lives in a sibling span before the text span with no
// whitespace between them: the read text must not glue it onto the first
// word ("1In"), must keep it inside the verse sentence, and a bare
// chapter-number label must never become a sentence of its own.
test("verse numbers are separated and never read as their own sentence (issue #74)", async () => {
  const result = await extract(pages.verse);
  assert.ok(!/\d[A-Za-z]/.test(result.text),
    `verse number glued to verse text: ${result.text.slice(0, 120)}`);
  assert.ok(result.text.includes(". 2 The same was in the beginning with God."),
    "verse 2 number must stay inside its verse sentence");
  for (const line of result.text.split("\n\n")) {
    assert.ok(!/^\d+$/.test(line.trim()), `bare number row read: ${line}`);
  }
});

test("div paragraphs are article rows exactly like p paragraphs (issue #74)", async () => {
  const result = await extract(pages["div-paras"]);
  assert.equal(result.title, "Orchard notes");
  assert.equal(result.text,
    "Alder trees lined the orchard fence at the foot of the hill.\n\n" +
    "Bees worked the blossom through the warm afternoon light.\n\n" +
    "Ladders leaned against the oldest rows when harvest began.");
});

const { isCopyrightNotice } = require("../lib/pv-article.js");
test("copyright/licence notice detection (issue #74)", () => {
  assert.ok(isCopyrightNotice("Copyright (c) 1973, 1978, 1984, 2011 by a Bible Society(r)"));
  assert.ok(isCopyrightNotice("Used by Permission of a Bible Society(r) All rights reserved worldwide."));
  assert.ok(isCopyrightNotice("© 2026 by the author. All rights reserved."));
  assert.ok(isCopyrightNotice("This page is licensed under Creative Commons BY 4.0."));
  assert.ok(!isCopyrightNotice("Alder trees shaded the path beside the river."));
  assert.ok(!isCopyrightNotice("In the beginning was the Word, and the Word was with God."));
});

// Review round: a copyright phrase inside a content paragraph is article
// text. Notices are dropped only in the leading and trailing runs of the row
// list, and "Copyright" alone (without ©, (c) or a year) is not an anchor.
test("a notice phrase inside an article is content (issue #74 review)", async () => {
  const result = await extract(pages["copyright-mid"]);
  assert.ok(result.text.startsWith("The library keeps a register"),
    `started with: ${result.text.slice(0, 120)}`);
  assert.ok(result.text.includes("Copyright in a photograph lasts for seventy years"),
    "mid-article paragraph starting with Copyright was dropped");
  assert.ok(result.text.includes("licensed under a standing agreement"),
    "mid-article paragraph mentioning licensing was dropped");
  assert.ok(result.text.endsWith("Two volunteers check a hundred entries a week."));
});

test("trailing and leading notice rows are dropped (issue #74 review)", async () => {
  const trailing = await extract(pages["notice-trailing"]);
  assert.ok(!trailing.text.includes("All rights reserved"),
    `trailing notice read: ${trailing.text.slice(-100)}`);
  assert.ok(trailing.text.startsWith("The reading room opens at nine"));
  const leading = await extract(pages["notice-leading"]);
  assert.ok(!leading.text.includes("All rights reserved"),
    `leading notice read: ${leading.text.slice(0, 100)}`);
  assert.ok(leading.text.startsWith("The reading room opens at nine"));
});

test("a page made only of notices still reads them (issue #74 review)", async () => {
  const result = await extract(pages["notice-only"]);
  assert.ok(result.text.includes("© 2026 The Archive Desk. All rights reserved."));
  assert.ok(result.text.includes("Used by permission of the archive society"));
});

test("line breaks inside a paragraph stay line breaks (issue #74 review)", async () => {
  const result = await extract(pages["br-lines"]);
  assert.equal(result.text,
    "The first address is written on the back of a photograph. It reads as follows, " +
    "with each part on its own line.\n14 Harbour Row\nPorthleven\nCornwall\n\n" +
    "The second is typed on a card that was kept in a drawer for forty years. " +
    "Nobody in the house remembers who wrote it.");
});

test("hidden inline text is not read (issue #74 review)", async () => {
  const result = await extract(pages["hidden-inline"]);
  assert.equal(result.text, "Day tickets cost twelve pounds for adults.\n\nChildren under twelve come in free.");
});

// Review round 2 (F1): visibility:hidden text is inside innerText's rules —
// it must be skipped via checkVisibility({ visibilityProperty: true }).
test("text hidden with visibility:hidden is not read (review round 2)", async () => {
  const result = await extract(pages["hidden-visibility"]);
  assert.equal(result.text,
    "Day tickets cost twelve pounds for adults.\n\n" +
    "The winter timetable lists two sailings a day, and the office keeps notes in a drawer by the door.\n\n" +
    "A third paragraph is here so that the article has enough ordinary rows to be read from the first " +
    "sentence to the last one without any trouble.");
});

// Review round 2 (F3): inline-level displays are not line-break boundaries.
test("inline-block and inline-flex children stay inline (review round 2)", async () => {
  const result = await extract(pages["inline-block"]);
  assert.equal(result.text,
    "Glued letters: abc and a pill pill here.\n\n" +
    "Second paragraph: the ferry leaves at nine and returns before the afternoon tide uncovers the slipway.\n\n" +
    "Third paragraph: tickets are sold at the kiosk beside the fish market until half past eight in the evening.");
});
