// Finds the article on a page. Safari runs this when you share; the app runs it on saved links.

// An exact copy of the function in content.js, kept in step by extract-article.test.js.
function extractArticleData() {
  const paragraphPairs = Array.from(document.querySelectorAll("p"))
    .map((p) => ({ el: p, text: p.innerText.trim() }))
    .filter(({ text }) => text.length > 30);

  const paragraphs = paragraphPairs.map(({ text }) => text);
  let text = null;
  let elements = [];

  if (paragraphs.length >= 3) {
    text = paragraphs.join("\n\n");
    elements = paragraphPairs.map(({ el }) => el);
  } else {
    const selectors = [
      "article",
      '[role="article"]',
      ".article-content",
      ".post-content",
      ".entry-content",
      ".post-body",
      ".content-body",
      "main",
    ];

    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el) {
        const t = el.innerText.trim();
        if (t.length > 200) { text = t; elements = [el]; break; }
      }
    }

    if (!text) {
      const body = document.body.innerText;
      if (body.length > 200) {
        text = body.substring(0, 50000);
        elements = [document.body];
      }
    }
  }

  let title = "";
  const ogTitle = document.querySelector('meta[property="og:title"]');
  if (ogTitle) {
    title = ogTitle.content.trim();
  } else {
    const h1 = document.querySelector("article h1, main h1, h1");
    title = h1 ? h1.innerText.trim() : document.title.trim();
  }

  return { text, title, elements };
}

function pageVoiceArticle() {
  const { title, text } = extractArticleData();
  const selection = String(window.getSelection() || "").trim();
  return { title, text: selection || text || "", url: document.URL };
}

// Safari looks for this name.
var ExtensionPreprocessingJS = {
  run(args) {
    args.completionFunction(pageVoiceArticle());
  },
};
