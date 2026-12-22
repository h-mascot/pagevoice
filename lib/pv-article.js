// Rank paragraph groups without touching the DOM. Each paragraph carries
// its ancestors from the nearest container out, keyed by stable identity.
function articleParagraphs(rows) {
  const groups = new Map();
  const clean = [];
  for (const row of rows) {
    // A row without a single letter (a bare chapter-number label) is never
    // prose and must not become a sentence of its own (issue #74).
    if (!row.text || !/\p{L}/u.test(row.text) || row.path.some(isArticleClutter)) continue;
    clean.push(row);
  }
  // Copyright and licence notices are boilerplate only at the EDGES of the
  // row list (issue #74 + review): a copyright phrase inside a content
  // paragraph is article text ("Copyright in a photograph lasts...",
  // "...licensed under a standing agreement"). Drop the leading and trailing
  // notice runs; a page that consists only of notices still reads them.
  const isNotice = row => isCopyrightNotice(row.text);
  let head = 0;
  while (head < clean.length && isNotice(clean[head])) head += 1;
  let tail = clean.length;
  while (tail > head && isNotice(clean[tail - 1])) tail -= 1;
  const kept = tail > head ? clean.slice(head, tail) : clean;
  for (const row of kept) {
    for (const part of row.path.slice(1)) {
      const weight = articleWeight(part);
      if (!weight && !["DIV", "SECTION", "BODY"].includes(part.tag)) continue;
      if (!groups.has(part.key)) groups.set(part.key, { weight, rows: [], length: 0, links: 0 });
      const group = groups.get(part.key);
      group.rows.push(row);
      group.length += row.text.length;
      group.links += row.links;
    }
  }

  let best = null;
  let bestScore = 0;
  let bestMarked = false;
  for (const group of groups.values()) {
    const { rows, length, links, weight } = group;
    // Unmarked blocks need at least 100 characters of prose — one leaf block
    // can be the whole article on verse-style pages (issue #74). A marked
    // article can be a short dispatch. Discounts keep link lists from winning.
    if (!weight && length < 100) continue;
    const score = (length + rows.length * 40) * (weight || 1) * (1 - links / length) ** 2;
    // A whole-page wrapper inherits the article's score plus unrelated
    // prose. Prefer explicit article markup once it has enough original text.
    const marked = weight >= 1.5 && rows.length >= 2 && length - links >= 100;
    if (links >= length * 0.6) continue;
    if (marked !== bestMarked ? marked : score > bestScore) {
      bestMarked = marked;
      best = rows;
      bestScore = score;
    }
  }
  if (best) return best.filter(row => row.links < row.text.length * 0.8);
  const long = kept.filter(row => row.text.length > 30);
  return long.length >= 3 ? long : null;
}

// Copyright and licence notices are boilerplate ONLY as whole rows at the
// edges of the article (see dropNotices). A notice START anchors anywhere in
// the row; the in-row licence phrases only count in short rows, so a content
// paragraph that merely mentions licensing is never dropped ("Copyright in a
// photograph lasts for seventy years..." is article text, issue #74 review).
const NOTICE_ANCHORS = [
  /^©/i,
  /^Copyright (?:©|\(c\))/i,
  /^Copyright \d{4}/i,
  /^All rights reserved/i,
  /^Used by permission/i,
  /^Licensed under/i,
  /^This work is licensed/i,
  /^Creative Commons/i,
];
const NOTICE_PHRASES = [
  /all rights reserved/i,
  /used by permission/i,
  /licensed under/i,
  /creative commons/i,
];

function isCopyrightNotice(text) {
  if (!text) return false;
  if (NOTICE_ANCHORS.some(re => re.test(text))) return true;
  if (text.length <= 200) return NOTICE_PHRASES.some(re => re.test(text));
  return false;
}

function articleWeight(part) {
  if (part.prop === "articleBody") return 2;
  if (part.tag === "ARTICLE" || part.role === "article" || /article/i.test(part.type)) return 1.7;
  if (/(?:article|post|entry|story|content)[-_]?(?:content|body|text)/i.test(part.name)) return 1.5;
  return part.tag === "MAIN" || part.role === "main" ? 1.1 : 0;
}

function isArticleClutter(part) {
  return part.hidden || /^(NAV|HEADER|FOOTER|ASIDE|FORM|BUTTON|DIALOG)$/.test(part.tag) ||
    /^(navigation|dialog|alert|banner|contentinfo)$/.test(part.role) ||
    /(?:^|[\s_-])(?:cookies?|consent|sign[-_]?up|newsletter|subscribe|share|sharing|related|comments?|author|byline|social|copyright)(?:$|[\s_-])/i.test(part.name);
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { articleParagraphs, isArticleClutter, isCopyrightNotice };
}
