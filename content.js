/**
 * content.js — PageVoice Content Script (v2)
 *
 * Responsibilities:
 *  1. Extract article text and page title on request.
 *  2. Inject / update / remove the floating mini-player.
 *  3. Anchor "read from here" (issue #6): record the right-clicked
 *     paragraph, and answer background's getReadFromHere with the chunk
 *     (in the active engine's chunking) the selection/paragraph points at.
 *
 * Wrapped in IIFE to prevent redeclaration errors when injected
 * both via manifest content_scripts and chrome.scripting.executeScript.
 */

if (!window.__pagevoice_loaded__) {
window.__pagevoice_loaded__ = true;

// ─── Article Extraction ───────────────────────────────────────────────────────

// Paragraph rows cannot come from <p> alone (issue #74): bible.com keeps its
// chapter text in inline verse spans grouped into paragraph-like blocks, so
// the rows are leaf blocks — block elements whose content is inline text
// only. Anything that itself contains a block element is a wrapper, and its
// innermost blocks become the rows instead. The ranked filtering in
// lib/pv-article.js applies to these rows exactly as it does to <p>.
// List items stay out: on list-bearing pages the article must keep reading
// exactly what it read before (the page rig pins sentence positions).
const PARAGRAPH_ROW_SELECTOR = "p, div, blockquote";

function paragraphRowCandidates() {
  const rows = [];
  for (const el of document.querySelectorAll(PARAGRAPH_ROW_SELECTOR)) {
    if (el.querySelector?.(PV_HIGHLIGHT_BLOCK_SELECTOR)) continue;
    rows.push(el);
  }
  return rows;
}

// A row's read text: exactly el.innerText after whitespace collapse, with
// ONE intended difference — a digit→letter junction across a text-node
// boundary becomes a space. Verse-style readers put the verse number in a
// sibling span right before the text span with no whitespace between them;
// without the junction rule the number glues onto the first word ("1In the
// beginning", issue #74). Opening quotation marks count as word starts so a
// verse beginning `26"I baptize` is not read glued either. The walk applies
// innerText's rules so speech and highlight alignment agree exactly:
// unrendered elements contribute nothing, <br> is a line break, and a
// block-level element child starts a line before and after itself.
function isRendered(el) {
  if (!el) return false;
  if (typeof el.checkVisibility === "function") {
    // Chrome answers true for a visibility:hidden element with no options
    // (probe: diag-20261222/checkvisibility-probe.log); innerText leaves
    // that text out, so ask explicitly (review round 2, F1). display:none
    // and the hidden attribute are checked either way.
    try { return el.checkVisibility({ visibilityProperty: true }); } catch (e) { /* fall through */ }
  }
  for (let n = el, i = 0; n && i < 50; i++, n = n.parentElement) {
    if (n.hidden === true ||
        (typeof n.getAttribute === "function" && n.getAttribute("hidden") !== null)) return false;
    const style = typeof window !== "undefined" && typeof window.getComputedStyle === "function"
      ? window.getComputedStyle(n) : null;
    if (style && (style.display === "none" || style.visibility === "hidden")) return false;
    const inline = typeof n.getAttribute === "function" ? (n.getAttribute("style") || "") : "";
    if (/display\s*:\s*none/i.test(inline) || /visibility\s*:\s*hidden/i.test(inline)) return false;
  }
  return true;
}

// Chrome resolves this from computed styles; hosts without getComputedStyle
// (unit fixtures) fall back to the default block tags. INLINE-LEVEL values
// are never boundaries (review round 2, F3): innerText puts no line break
// around inline-block / inline-flex / inline-grid / inline-table children,
// and display:contents boxes contribute no box of their own.
const INLINE_LEVEL_DISPLAYS = new Set([
  "inline", "contents", "inline-block", "inline-flex", "inline-grid", "inline-table",
]);

function isBlockLevelDisplay(el) {
  try {
    const style = typeof window !== "undefined" && typeof window.getComputedStyle === "function"
      ? window.getComputedStyle(el) : null;
    if (style && style.display) return !INLINE_LEVEL_DISPLAYS.has(style.display);
  } catch (e) { /* fall through */ }
  return /^(P|DIV|LI|UL|OL|SECTION|ARTICLE|ASIDE|HEADER|FOOTER|NAV|H[1-6]|BLOCKQUOTE|TABLE|THEAD|TBODY|TR|TD|TH|PRE|DL|DT|DD|FIGURE|FIGCAPTION|HR|FORM|MAIN|FIELDSET|DETAILS|SUMMARY)$/.test(el.tagName || "");
}

// A digit→letter junction across a text-node boundary is a glued verse
// number, never a word. An opening quotation mark starts a word too.
const OPENS_LIKE_WORD = /[\p{L}\u201c\u2018"']/u;

function rowText(el) {
  if (!isRendered(el)) return "";
  let text = "";
  const append = (value) => {
    if (text && /\d/.test(text.slice(-1))) {
      const first = (value.match(/\S/) || [""])[0];
      if (OPENS_LIKE_WORD.test(first)) text += " ";
    }
    text += value;
  };
  const visit = (node) => {
    for (const child of node.childNodes || node.children || []) {
      if (child.nodeType === 3) {
        if (!isRendered(child.parentElement)) continue;
        append(child.nodeValue);
      } else if (child.tagName === "BR") {
        text += "\n";
      } else if (child.nodeType === 1) {
        if (!isRendered(child)) continue;
        if (isBlockLevelDisplay(child)) text += "\n";
        visit(child);
        if (isBlockLevelDisplay(child)) text += "\n";
      }
    }
  };
  visit(el);
  if (!text) return (el.innerText || "").trim();
  return text.replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n").trim();
}

// Returns { text, title, elements }: `elements` are the DOM nodes the text
// was extracted from (paragraph list, matched container, or body) — the
// word-highlighting pass (issue #4) walks exactly these so its sentence
// segmentation matches what the TTS engines read.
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

// Keep the shared iOS extractor as the low-confidence fallback. Chrome
// uses the same ranked paragraphs for speech and highlight placement.
function pageArticleData() {
  if (typeof articleParagraphs !== "function") return extractArticleData();
  const title = document.querySelector("h1")?.innerText.trim() || document.title.trim();
  const paragraphs = paragraphRowCandidates();
  const descriptors = new Map();
  const rows = paragraphs.map(el => {
    const path = [];
    for (let node = el; node; node = node.parentElement) {
      if (!descriptors.has(node)) {
        const attr = name => node.getAttribute?.(name) || "";
        const style = window.getComputedStyle?.(node);
        descriptors.set(node, {
          key: descriptors.size, tag: node.tagName, role: attr("role"),
          name: [node.id, node.className, attr("itemprop")].join(" "),
          type: attr("itemtype"), prop: attr("itemprop"),
          hidden: node.hidden || attr("aria-hidden") === "true" ||
            style?.display === "none" || style?.visibility === "hidden",
        });
      }
      path.push(descriptors.get(node));
    }
    const text = rowText(el);
    const anchors = Array.from(el.querySelectorAll?.("a") || []);
    const links = anchors
      .reduce((n, link) => n + link.innerText.trim().length, 0);
    // Text of the row that lives OUTSIDE the anchors (link text excluded,
    // whatever the nesting). The breadcrumb rule in lib/pv-article.js
    // judges only this part: NPR text's slug line is two links whose only
    // other content is a ">" separator and source whitespace.
    let textOutsideLinks = "";
    const collectOutside = (node) => {
      for (const child of node.childNodes || node.children || []) {
        if (child.nodeType === 3) {
          textOutsideLinks += child.nodeValue || "";
        } else if (child.nodeType === 1 && child.tagName !== "A") {
          collectOutside(child);
        }
      }
    };
    collectOutside(el);
    return { el, text, path, links: Math.min(text.length, links),
      linkCount: anchors.length, textOutsideLinks };
  });
  const selected = articleParagraphs(rows);
  if (!selected?.length) return { ...extractArticleData(), title };
  return {
    title,
    text: selected.map(row => row.text).join("\n\n"),
    elements: selected.map(row => row.el),
  };
}

// ─── Read From Here anchor (issue #6) ────────────────────────────────────────
//
// The contextmenu event is recorded (capture phase) so the menu click can
// ask which paragraph was right-clicked; a non-collapsed selection always
// takes priority over the paragraph. background → content getReadFromHere
// is answered with { ok, text, title, startChunk }: the chunk — in the
// ACTIVE engine's chunking (lib/pv-shortcuts.js buildEngineChunks, the same
// source offscreen.js plays with) — covering the sentence the anchor points
// at. Keep the same DOM roots and sentence numbering for highlighting.
let lastContextMenuTarget = null;
let readingSource = null;

document.addEventListener("contextmenu", (e) => {
  lastContextMenuTarget = e.target;
}, true);

function readingAnchor() {
  const sel = window.getSelection();
  const range = sel?.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0) : null;
  const node = range?.startContainer;
  const target = node ? (node.nodeType === 3 ? node.parentElement : node) : lastContextMenuTarget;
  lastContextMenuTarget = null;
  const block = target?.closest?.(PV_HIGHLIGHT_BLOCK_SELECTOR) || target;
  if (!block || block.closest?.("#__pagevoice_player__")) return {};
  return { block, prefix: (range ? sel.toString() : block.innerText).trim() };
}

function sectionFrom(block) {
  const elements = [];
  const section = block.closest?.("section,article,main,aside,nav") || block.parentElement;
  for (let node = block; node && node !== section; node = node.parentElement) {
    for (let el = node === block ? block : node.nextElementSibling; el; el = el.nextElementSibling) {
      if (el.innerText?.trim() && !el.id?.startsWith("__pagevoice_") && !el.hidden) elements.push(el);
    }
  }
  if (!elements.length) elements.push(block);
  return { elements, text: elements.map(el => el.innerText.trim()).join("\n\n") };
}

async function getReadFromHereResponse() {
  if (typeof buildEngineChunks !== "function") return { needsScripts: true };
  const { block, prefix } = readingAnchor();
  const data = pageArticleData();
  clearHighlight();
  readingSource = null;
  let source = data;
  let sentences = splitIntoSentences(data.text);
  const index = data.elements.indexOf(block);
  let si = -1;
  if (prefix && index >= 0) {
    // Restrict repeated selections to the actual paragraph.
    const before = data.elements.slice(0, index).map(el => el.innerText.trim()).join(" ");
    const offset = normalizeForMatch(before).length + (index ? 1 : 0);
    const start = sentenceIndexAtOffset(sentenceStartOffsets(sentences), offset);
    const relative = sentenceIndexByPrefix(sentences.slice(start), prefix);
    if (relative >= 0) si = start + relative;
  } else if (prefix && data.elements.some(el => el.contains?.(block))) {
    si = sentenceIndexByPrefix(sentences, prefix);
  }
  if (si < 0 && block && prefix) {
    source = sectionFrom(block);
    sentences = splitIntoSentences(source.text);
    si = Math.max(0, sentenceIndexByPrefix(sentences, prefix));
  }
  if (!source.text || si < 0) {
    pageToast("Select some text to read from here.", true);
    return { ok: false, error: "no-selection" };
  }
  const { engine = "edge" } = await chrome.storage.sync.get(["engine"]).catch(() => ({}));
  const chunks = buildEngineChunks(source.text, engine);
  const start = chunkIndexForSentence(chunks, si);
  // A grouped voice can start only at a chunk boundary. Give it a new
  // first chunk and translate its highlight events back to page indices.
  const trim = chunks[start]?.sentenceStart !== si;
  readingSource = { ...source, sentenceBase: trim ? si : 0 };
  return { ok: true, title: data.title, text: trim ? sentences.slice(si).join(" ") : source.text,
    startChunk: trim ? 0 : start };
}

// ─── Message Listener ─────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "getArticleData") {
    const data = pageArticleData();
    sendResponse({ text: data.text, title: data.title });
    return true;
  }

  if (request.action === "getArticleText") {
    const { text } = pageArticleData();
    sendResponse({ text });
    return true;
  }

  if (request.target === "content" && request.type === "getReadFromHere") {
    getReadFromHereResponse()
      .then((response) => sendResponse(response))
      .catch(() => sendResponse({ ok: false, error: "read-from-here failed" }));
    return true; // async sendResponse
  }

  if (request.target === "content" && request.type === "playerUpdate") {
    handlePlayerUpdate(request.payload);
    return true;
  }

  if (request.target === "content" && request.type === "highlightUpdate") {
    applyHighlight(request.payload);
    return true;
  }
});

// Turning highlighting off mid-playback clears it immediately. Only an
// explicit false is an off signal (issue #70): the key is missing on a fresh
// install, meaning on, and storage.onChanged never fires for a missing key.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "sync") return;
  if (changes.highlightEnabled && changes.highlightEnabled.newValue === false) clearHighlight();
  if (changes.speed) updatePlayerSpeed(changes.speed.newValue);
});

// ─── Read-from-here hint bubble (issue #16) ──────────────────────────────────
//
// "Read from here" was reachable only through the right-click context menu —
// invisible unless you already knew it. Now a small bubble appears under an
// active selection. It shows the current Chrome shortcut and is clickable, so
// both paths stay discoverable. The bubble itself is never an anchor
// (readFromHerePrefix prefers the selection, which is still active when the
// bubble is clicked; a click on the bubble is a plain mouse event, not a
// selection change).

const READ_HINT_ID     = "__pagevoice_read_hint__";
const READ_HINT_HIDE_MS = 8000;

let readHintEl       = null;
let readHintTimer    = null;
let readHintHideTimer = null;

function hideReadHint() {
  if (readHintTimer) { clearTimeout(readHintTimer); readHintTimer = null; }
  if (readHintHideTimer) { clearTimeout(readHintHideTimer); readHintHideTimer = null; }
  if (readHintEl && readHintEl.parentNode) readHintEl.parentNode.removeChild(readHintEl);
  readHintEl = null;
}

function showReadHint(rect) {
  hideReadHint();
  readHintEl = document.createElement("div");
  readHintEl.id = READ_HINT_ID;
  readHintEl.innerHTML = `▶ Read from here <span class="pv-hint-key">Not set</span>`;
  readHintEl.addEventListener("mousedown", (e) => {
    e.preventDefault(); // keep the selection alive for the anchor
    e.stopPropagation();
  });
  readHintEl.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    chrome.runtime.sendMessage(
      { target: "background", type: "readFromHereShortcut" },
      () => { /* background reports failures through the player state */ void chrome.runtime.lastError; }
    );
    hideReadHint();
  });
  document.body.appendChild(readHintEl);

  const hint = readHintEl;
  function positionHint() {
    // Position: under the selection, clamped into the viewport.
    const hintRect = hint.getBoundingClientRect();
    let x = rect.left + rect.width / 2 - hintRect.width / 2;
    let y = rect.bottom + 6;
    x = Math.max(8, Math.min(x, window.innerWidth - hintRect.width - 8));
    if (y + hintRect.height > window.innerHeight - 8) y = rect.top - hintRect.height - 6;
    hint.style.left = `${Math.round(x)}px`;
    hint.style.top  = `${Math.round(y)}px`;
  }
  positionHint();
  chrome.runtime.sendMessage({ target: "background", type: "getCommands" }, response => {
    if (chrome.runtime.lastError || hint !== readHintEl || !response?.ok) return;
    const command = response.commands.find(item => item.name === "read-from-here");
    hint.querySelector(".pv-hint-key").textContent = command?.shortcut || "Not set";
    positionHint();
  });

  readHintHideTimer = setTimeout(hideReadHint, READ_HINT_HIDE_MS);
}

// Debounced selectionchange: show the hint only for a real, non-trivial
// selection on an extractable page. Collapsed/empty selections hide it.
document.addEventListener("selectionchange", () => {
  if (readHintTimer) clearTimeout(readHintTimer);
  readHintTimer = setTimeout(() => {
    readHintTimer = null;
    let rect = null;
    let text = "";
    try {
      const sel = window.getSelection();
      text = sel ? (sel.toString() || "").trim() : "";
      if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
        rect = sel.getRangeAt(0).getBoundingClientRect();
      }
    } catch (_) { /* selection unavailable */ }
    // Same minimum as the read-from-here anchor itself (4 chars).
    if (!rect || text.length < 4 || (rect.width === 0 && rect.height === 0)) {
      hideReadHint();
      return;
    }
    showReadHint(rect);
  }, 250);
});

// Any click outside the bubble (or starting playback) dismisses it.
document.addEventListener("mousedown", (e) => {
  if (readHintEl && e.target && e.target.closest && !e.target.closest(`#${READ_HINT_ID}`)) {
    hideReadHint();
  }
}, true);
window.addEventListener("scroll", hideReadHint, { passive: true, capture: true });
window.addEventListener("resize", hideReadHint, { passive: true });

// ─── Page-level PDF drop target (issue #17) ─────────────────────────────────
//
// PDF drag-drop previously worked only on the popup's queue view — on the
// page itself the browser just navigated to the file. Now a full-viewport
// overlay appears while a file is dragged over the page; dropping a PDF
// sends it through the SAME chunked background import pipeline
// (sendPdfImportViaChannel → pdfImportBegin/Chunk/End, lib/pv-transport.js)
// the popup uses, so extraction, validation and queueing behave identically.
// An ArrayBuffer payload does not survive the JSON-serializing message hop
// (issue #20, round 2) — that killed both entry paths in v2.2.1.
// The overlay is pointer-events: none, so the drag events keep targeting
// the page and the enter/leave counter stays stable.

const PDF_DROP_ID  = "__pagevoice_pdf_drop__";
const PDF_TOAST_ID = "__pagevoice_toast__";
const PDF_MAX_BYTES_CONTENT = 50 * 1024 * 1024; // mirrors lib/pv-pdf.js (authoritative guard is background-side)

let pdfDropDepth = 0;
let pdfDropEl    = null;

function hidePdfDropOverlay() {
  if (pdfDropEl && pdfDropEl.parentNode) pdfDropEl.parentNode.removeChild(pdfDropEl);
  pdfDropEl = null;
  pdfDropDepth = 0;
}

function showPdfDropOverlay() {
  if (!pdfDropEl) {
    pdfDropEl = document.createElement("div");
    pdfDropEl.id = PDF_DROP_ID;
    pdfDropEl.innerHTML = `<div class="pv-drop-card">📄<br><strong>Drop to add this PDF to your listening queue</strong><br><span>PageVoice extracts the text and queues it for playback</span></div>`;
    document.body.appendChild(pdfDropEl);
  }
}

function dragHasFiles(e) {
  const types = e.dataTransfer && e.dataTransfer.types;
  return !!(types && Array.from(types).includes("Files"));
}

document.addEventListener("dragenter", (e) => {
  if (!dragHasFiles(e)) return;
  pdfDropDepth += 1;
  showPdfDropOverlay();
});
document.addEventListener("dragover", (e) => {
  if (!dragHasFiles(e)) return;
  e.preventDefault(); // required for the drop to fire
  showPdfDropOverlay();
});
document.addEventListener("dragleave", (e) => {
  if (!dragHasFiles(e)) return;
  pdfDropDepth -= 1;
  if (pdfDropDepth <= 0) hidePdfDropOverlay();
});
document.addEventListener("dragend", hidePdfDropOverlay);
document.addEventListener("drop", (e) => {
  if (!dragHasFiles(e)) return;
  e.preventDefault();
  hidePdfDropOverlay();
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) importDroppedPdf(file);
});

function importDroppedPdf(file) {
  const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name || "");
  if (!isPdf) {
    pageToast("Only PDF files can be imported.", true);
    return;
  }
  if (file.size > PDF_MAX_BYTES_CONTENT) {
    pageToast("PDF is larger than 50 MB — please use a smaller file.", true);
    return;
  }
  pageToast(`Reading “${file.name}”…`);
  (async () => {
    try {
      // Real channel semantics: a null response means the channel itself
      // died (extension reload) — the driver maps that to an honest error.
      const send = async (message) => {
        try {
          return await chrome.runtime.sendMessage(message);
        } catch (_) {
          return null;
        }
      };
      const res = await sendPdfImportViaChannel(file, send);
      if (!res || !res.ok) {
        pageToast(
          (res && res.error) || "Import failed — the extension did not respond. Try again.",
          true
        );
        return;
      }
      const pages = res.pages || "?";
      pageToast(`Added “${res.item.title}” (${pages} page${pages === 1 ? "" : "s"}) to the queue ✓`);
    } catch (_) {
      pageToast("Could not read the file — try again.", true);
    }
  })();
}

// Small in-page toast (bottom-right), used for import feedback.
let pageToastTimer = null;
function pageToast(text, isError = false) {
  let el = document.getElementById(PDF_TOAST_ID);
  if (!el) {
    el = document.createElement("div");
    el.id = PDF_TOAST_ID;
    document.body.appendChild(el);
  }
  el.textContent = text;
  el.className = isError ? "pv-toast-error" : "";
  if (pageToastTimer) clearTimeout(pageToastTimer);
  pageToastTimer = setTimeout(() => {
    if (el && el.parentNode) el.parentNode.removeChild(el);
    pageToastTimer = null;
  }, isError ? 6000 : 4000);
}


// ─── Word Highlighting (issue #4) ────────────────────────────────────────────
//
// Sentences of the page are wrapped in <span class="pv-s" data-pv-si="N">
// at TEXT-NODE granularity — text nodes are split with splitText() and the
// fragment is wrapped in a span; no element is ever restructured, so page
// layout is untouched. N is the GLOBAL sentence index (the same
// splitIntoSentences stream the TTS engines chunk), which is what makes
// offscreen's highlight events land on the right sentence.
//
// The active sentence additionally re-wraps its text into
// <span class="pv-w" data-pv-wi="M"> word spans; the original text is kept
// on the fragment span (dataset.pvText) and restored on deactivation.

let highlight = null;         // { spansBySentence, activeSentence, activeWord, wordSpans }
let highlightPending = null;  // last highlightUpdate awaiting setup

const PV_HIGHLIGHT_BLOCK_SELECTOR =
  "p,div,li,section,article,aside,blockquote,h1,h2,h3,h4,h5,h6,td,th,pre,dt,dd,figcaption";

async function setupHighlight() {
  if (highlight) return; // already active for this page
  // Guard: pure modules must be loaded (they precede content.js in the
  // manifest content_scripts list; older programmatic injections without
  // them simply skip highlighting).
  if (typeof splitIntoSentences !== "function" ||
      typeof normalizeWhitespace !== "function" ||
      typeof alignCharStreams !== "function" ||
      typeof sentenceStartOffsets !== "function" ||
      typeof sentenceIndexAtOffset !== "function") {
    return;
  }

  try {
    const settings = await chrome.storage.sync.get(["highlightEnabled"]).catch(() => ({}));
    if (settings && settings.highlightEnabled === false) return; // off only when explicitly disabled (issue #70); missing = on
    // Another playing update may have built the spans while settings loaded.
    if (highlight) return;

    const data = readingSource || pageArticleData();
    if (!data || !data.text || !Array.isArray(data.elements) || data.elements.length === 0) return;

    const session = buildHighlightSession(data.text, data.elements);
    if (!session) return;
    highlight = session;

    if (highlightPending) {
      const pending = highlightPending;
      highlightPending = null;
      applyHighlight(pending);
    }
  } catch (_) { /* highlighting must never break playback */ }
}

// Build the walk text (normalized concatenation of the extracted elements'
// text nodes) with a per-char → { node, offset } map, then align it against
// the extracted text and wrap each walk-sentence fragment in spans tagged
// with its global sentence index.
function buildHighlightSession(text, elements) {
  const sentences = splitIntoSentences(text);
  if (sentences.length === 0) return null;
  const source = normalizeWhitespace(text);
  if (!source) return null;

  const nodes = collectHighlightNodes(elements);
  if (nodes.length === 0) return null;
  const walk = buildWalkMap(nodes);
  if (walk.text.length < 10) return null;

  const alignment = alignCharStreams(source, walk.text);
  const spansBySentence = new Map();
  const starts = sentenceStartOffsets(sentences);
  const cursors = new Map();

  // Char ranges of walk sentences within walk.text (walk.text is the
  // normalized stream, so sentences joined with " " reproduce it exactly).
  const ranges = [];
  let pos = 0;
  for (const s of splitIntoSentences(walk.text)) {
    const start = pos === 0 ? 0 : pos + 1;
    ranges.push([start, start + s.length]);
    pos = start + s.length;
  }

  for (const [start, end] of ranges) {
    if (start >= end) continue;
    // A walk sentence whose start maps to the source is tagged directly.
    // When it does not (hidden DOM text, post-divergence freeze), the OLD
    // unbounded fallback borrowed the LAST aligned source position — after
    // an unrecoverable divergence that piled every later span onto the
    // last good sentence (spansBySentence lists grew without bound and the
    // highlight jumped across the page, issue #19 round 2). Now the
    // fallback is bounded to the same-sentence edge case: a nearby aligned
    // char within 32 positions. Otherwise the range gets NO span — the
    // highlight freezes gracefully instead of borrowing a distant
    // sentence's identity.
    const srcPos = alignment[start] >= 0
      ? alignment[start]
      : nearestAlignedBefore(alignment, start, 32);
    if (srcPos < 0) continue;
    const si = sentenceIndexAtOffset(starts, srcPos);
    if (si < 0) continue;
    wrapWalkRange(walk, start, end, si, spansBySentence, cursors);
  }

  return { spansBySentence, activeSentence: -1, activeWord: -1, wordSpans: [] };
}

// Nearest aligned walk position at or before idx, within `maxBack` chars.
// Unbounded fallback was the issue #19 round-2 span-pileup mechanism.
function nearestAlignedBefore(alignment, idx, maxBack) {
  const floor = Math.max(0, idx - Math.max(0, maxBack));
  for (let k = idx; k >= floor; k--) {
    if (alignment[k] >= 0) return alignment[k];
  }
  return -1;
}

// Visible text nodes under the extraction roots, in document order.
// Collected in document order with the same innerText rules rowText applies,
// so the walk text equals the read text (issue #74 review): text inside
// unrendered elements is skipped, and a <br> or a block-level element child
// marks a boundary — the next text node carries __pvBoundary and buildWalkMap
// emits the block separator for it.
function collectHighlightNodes(elements) {
  const nodes = [];
  const seen = new Set();

  const isBoundaryElement = (el) =>
    el.tagName === "BR" || isBlockLevelDisplay(el);

  for (const root of elements) {
    if (!root) continue;
    let boundary = false;
    const visit = (el) => {
      if (el.closest?.("#__pagevoice_player__")) return;
      const tag = el.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "TEMPLATE" ||
          tag === "NOSCRIPT" || tag === "TEXTAREA") return;
      for (const child of el.childNodes || el.children || []) {
        if (child.nodeType === 3) {
          if (!child.nodeValue || !child.nodeValue.trim()) continue;
          if (!isRendered(child.parentElement)) continue;
          if (!seen.has(child)) {
            seen.add(child);
            child.__pvBoundary = boundary;
            nodes.push(child);
          }
          boundary = false;
        } else if (child.nodeType === 1) {
          if (isBoundaryElement(child)) boundary = true;
          visit(child);
          if (isBoundaryElement(child)) boundary = true;
        }
      }
    };
    visit(root);
  }

  return nodes;
}

// Normalized walk text + per-char map. A separator is inserted between text
// nodes whose closest block-level ancestors differ (paragraph and inline
// element boundaries); whitespace runs collapse to a single space.
function buildWalkMap(nodes) {
  let text = "";
  const map = [];
  let prevBlock = null;

  const emit = (ch, node, offset) => {
    map.push({ node, offset });
    text += ch;
  };

  for (const node of nodes) {
    const parent = node.parentElement;
    const blockKey = parent
      ? (parent.closest(PV_HIGHLIGHT_BLOCK_SELECTOR) || parent)
      : null;

    if (prevBlock && blockKey && blockKey !== prevBlock &&
        !/\s/.test(text.slice(-1))) {
      emit(" ", null, -1);
    } else if (prevBlock && blockKey && blockKey === prevBlock) {
      if (node.__pvBoundary && !/\s/.test(text.slice(-1))) {
        // A <br> or a block-level child sat between the two nodes: the same
        // separator as between blocks, matching rowText's line break (the
        // alignment source collapses it to a space), issue #74 review.
        emit(" ", null, -1);
      } else if (/\d/.test(text.slice(-1))) {
        // Same rule as rowText(): a digit→letter junction across a text-node
        // boundary is a glued verse number, never a word ("1In", issue #74).
        const first = (node.nodeValue.match(/\S/) || [""])[0];
        if (OPENS_LIKE_WORD.test(first)) emit(" ", null, -1);
      }
    }
    prevBlock = blockKey;

    const value = node.nodeValue;
    let inSpace = /\s/.test(text.slice(-1));
    for (let k = 0; k < value.length; k++) {
      const ch = value[k];
      if (/\s/.test(ch)) {
        if (!inSpace) { emit(" ", node, k); inSpace = true; }
      } else {
        emit(ch, node, k);
        inSpace = false;
      }
    }
  }

  // Trim leading separators.
  while (text.length > 0 && text[0] === " ") {
    text = text.slice(1);
    map.shift();
  }

  return { text, map };
}

// Wrap walk-text chars [start, end) in sentence spans tagged with si.
// Groups consecutive chars by text node and splits each node with
// splitText() — layout-safe by construction.
function wrapWalkRange(walk, start, end, si, spansBySentence, cursors) {
  const groups = [];
  for (let k = start; k < end; k++) {
    const entry = walk.map[k];
    if (!entry || !entry.node) continue; // separator chars
    const last = groups[groups.length - 1];
    if (last && last.node === entry.node && entry.offset === last.offset + last.len) {
      last.len += 1;
    } else {
      groups.push({ node: entry.node, offset: entry.offset, len: 1 });
    }
  }

  // Cursors live for the whole session: later sentences can share the
  // original text node after an earlier sentence split it.
  const wrapped = [];

  for (const g of groups) {
    try {
      let cursor = cursors.get(g.node);
      if (!cursor) {
        cursor = { node: g.node, base: 0 };
        cursors.set(g.node, cursor);
      }

      const localOffset = g.offset - cursor.base;
      const tail = cursor.node.splitText(localOffset);
      const rest = tail.splitText(g.len);

      const span = document.createElement("span");
      span.className = "pv-s";
      span.dataset.pvSi = String(si);
      const parent = tail.parentNode;
      if (!parent) continue;
      parent.insertBefore(span, tail);
      span.appendChild(tail);

      cursor.node = rest;
      cursor.base = g.offset + g.len;
      wrapped.push(span);
    } catch (_) { /* layout-safe: skip fragment on error */ }
  }

  if (wrapped.length > 0) {
    const list = spansBySentence.get(si) || [];
    list.push(...wrapped);
    spansBySentence.set(si, list);
  }
}

// ─── Highlight application ────────────────────────────────────────────────────

function applyHighlight(payload) {
  if (!highlight) {
    highlightPending = payload || null;
    return;
  }
  if (!payload || typeof payload.sentence !== "number") return;

  const si = payload.sentence + (readingSource?.sentenceBase || 0);
  const wi = Math.max(0, Math.floor(payload.word || 0));

  if (si === highlight.activeSentence && wi === highlight.activeWord) return;

  if (si !== highlight.activeSentence) {
    deactivateSentence(highlight);
    activateSentence(highlight, si);
  }
  if (highlight.activeSentence === si) {
    setWordHighlight(highlight, wi);
  }
}

function activateSentence(h, si) {
  const spans = h.spansBySentence.get(si);

  if (!spans || spans.length === 0) {
    h.activeSentence = si;
    h.activeWord = -1;
    h.wordSpans = [];
    return;
  }

  // Re-wrap the sentence's fragments into word spans (word index counted
  // across the whole sentence, matching offscreen's word ordinal).
  const wordSpans = [];
  for (const span of spans) {
    const original = span.textContent;
    span.dataset.pvText = original;
    span.textContent = "";
    for (const part of original.split(/(\s+)/)) {
      if (!part) continue;
      if (/^\s+$/.test(part)) {
        span.appendChild(document.createTextNode(part));
        continue;
      }
      const w = document.createElement("span");
      w.className = "pv-w";
      w.dataset.pvWi = String(wordSpans.length);
      w.textContent = part;
      span.appendChild(w);
      wordSpans.push(w);
    }
    span.classList.add("pv-active");
  }

  h.activeSentence = si;
  h.activeWord = -1;
  h.wordSpans = wordSpans;
  scrollSentenceIntoView(spans);
}

function deactivateSentence(h) {
  if (h.activeSentence < 0) return;
  const spans = h.spansBySentence.get(h.activeSentence) || [];
  for (const span of spans) {
    span.classList.remove("pv-active");
    if (span.dataset.pvText !== undefined) {
      span.textContent = span.dataset.pvText;
      delete span.dataset.pvText;
    }
  }
  h.activeSentence = -1;
  h.activeWord = -1;
  h.wordSpans = [];
}

function setWordHighlight(h, wi) {
  if (!h.wordSpans || h.wordSpans.length === 0) return;
  const idx = Math.min(wi, h.wordSpans.length - 1);
  if (idx === h.activeWord) return;
  if (h.activeWord >= 0 && h.wordSpans[h.activeWord]) {
    h.wordSpans[h.activeWord].classList.remove("pv-word-active");
  }
  const span = h.wordSpans[idx];
  if (span) span.classList.add("pv-word-active");
  h.activeWord = idx;
}

// Scroll margin: the sentence is brought into the comfortable reading band
// only when it is outside it (scroll-margin in content-player.css keeps the
// mini-player clear of the target).
function scrollSentenceIntoView(spans) {
  const first = spans[0];
  if (!first || typeof first.getBoundingClientRect !== "function") return;
  const rect = first.getBoundingClientRect();
  const vh = window.innerHeight || 800;
  if (rect.top < vh * 0.15 || rect.bottom > vh * 0.85) {
    try { first.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (_) {}
  }
}

// Full teardown: deactivate, then unwrap every sentence span so the DOM
// returns to its pre-highlight shape.
function clearHighlight() {
  highlightPending = null;
  if (!highlight) return;

  deactivateSentence(highlight);

  const all = new Set();
  const parents = new Set();
  highlight.spansBySentence.forEach((list) => list.forEach((s) => all.add(s)));
  for (const span of all) {
    const parent = span.parentNode;
    if (!parent) continue;
    while (span.firstChild) parent.insertBefore(span.firstChild, span);
    parent.removeChild(span);
    parents.add(parent);
  }
  // Merge sentence gaps back into the text so the next walk keeps the spaces.
  parents.forEach((parent) => parent.normalize());

  highlight = null;
}

// ─── Floating Mini-Player ─────────────────────────────────────────────────────

let playerEl      = null;
let isDragging    = false;
let dragOffsetX   = 0;
let dragOffsetY   = 0;
let playerVisible = false;

const PLAYER_ID = "__pagevoice_player__";

function handlePlayerUpdate({ state, chunk, totalChunks }) {
  if (state === "stopped") {
    removePlayer();
    readingSource = null;
    clearHighlight();
    return;
  }
  if (!playerVisible) {
    injectPlayer();
  }
  if (state === "playing" && !highlight) {
    setupHighlight(); // fire-and-forget; events buffer until the session is ready
  }
  updatePlayer(state, chunk, totalChunks);
}

function injectPlayer() {
  if (document.getElementById(PLAYER_ID)) {
    playerEl      = document.getElementById(PLAYER_ID);
    playerVisible = true;
    return;
  }

  playerEl = document.createElement("div");
  playerEl.id = PLAYER_ID;
  playerEl.innerHTML = `
    <div class="pv-drag-handle" title="Drag to move"></div>
    <div class="pv-body">
      <div class="pv-progress"></div>
      <div class="pv-controls">
        <button class="pv-btn pv-play" title="Play/Pause">▶</button>
        <button class="pv-btn pv-stop" title="Stop">⏹</button>
        <button class="pv-btn pv-speed" title="Increase reading speed">1×</button>
        <button class="pv-btn pv-queue" title="Save to queue">＋</button>
        <button class="pv-btn pv-close" title="Close">✕</button>
      </div>
    </div>
  `;

  document.body.appendChild(playerEl);
  playerVisible = true;
  chrome.storage.sync.get("speed").then((saved) => updatePlayerSpeed(saved.speed)).catch(() => {});

  playerEl.querySelector(".pv-speed").addEventListener("click", (e) => {
    e.stopPropagation();
    const current = Number(playerEl.querySelector(".pv-speed").dataset.speed) || 1;
    const choices = [1, 1.25, 1.5, 1.75, 2, 2.5, 3];
    const next = choices.find((rate) => rate > current + 0.01) || choices[0];
    updatePlayerSpeed(next);
    chrome.runtime.sendMessage({ target: "background", type: "setSpeed", payload: { speed: next } }).catch(() => {});
  });

  playerEl.querySelector(".pv-stop").addEventListener("click", (e) => {
    e.stopPropagation();
    chrome.runtime.sendMessage({ target: "background", type: "stop" });
    removePlayer();
  });

  playerEl.querySelector(".pv-queue").addEventListener("click", (e) => {
    e.stopPropagation();
    const btn = playerEl.querySelector(".pv-queue");
    btn.textContent = "…";
    chrome.runtime.sendMessage({ target: "background", type: "queueAddCurrent" }, (res) => {
      if (chrome.runtime.lastError) { resetQueueBtn(btn); return; }
      if (res?.ok) {
        btn.textContent = "✓";
        btn.title = "Saved to queue";
      } else {
        btn.textContent = "✕";
        btn.title = res?.error || "Could not save";
      }
      setTimeout(() => resetQueueBtn(btn), 2000);
    });
  });

  playerEl.querySelector(".pv-close").addEventListener("click", (e) => {
    e.stopPropagation();
    removePlayer();
  });

  playerEl.addEventListener("mousedown", onDragStart);
  document.addEventListener("mousemove", onDragMove);
  document.addEventListener("mouseup",   onDragEnd);
}

function updatePlayerSpeed(speed) {
  if (!playerEl) return;
  const button = playerEl.querySelector(".pv-speed");
  if (!button) return;
  const rate = Number(speed) || 1;
  button.dataset.speed = String(rate);
  button.textContent = `${rate}×`;
  button.title = `Reading speed ${rate}× — click to increase`;
}

function updatePlayer(state, chunk, totalChunks) {
  if (!playerEl) return;

  const playBtn    = playerEl.querySelector(".pv-play");
  const progressEl = playerEl.querySelector(".pv-progress");

  if (state === "paused") {
    playBtn.textContent = "▶";
    playBtn.title       = "Resume";
    playerEl.classList.add("pv-paused");
    playerEl.classList.remove("pv-playing");
    playBtn.onclick = (e) => {
      e.stopPropagation();
      chrome.runtime.sendMessage({ target: "background", type: "resume" });
    };
  } else {
    playBtn.textContent = "⏸";
    playBtn.title       = "Pause";
    playerEl.classList.add("pv-playing");
    playerEl.classList.remove("pv-paused");
    playBtn.onclick = (e) => {
      e.stopPropagation();
      chrome.runtime.sendMessage({ target: "background", type: "pause" });
    };
  }

  if (totalChunks > 1) {
    progressEl.textContent = `${chunk} / ${totalChunks}`;
  } else {
    progressEl.textContent = state === "playing" ? "▶ Reading…" : "⏸ Paused";
  }
}

function removePlayer() {
  if (playerEl) {
    document.removeEventListener("mousemove", onDragMove);
    document.removeEventListener("mouseup",   onDragEnd);
    playerEl.remove();
    playerEl      = null;
    playerVisible = false;
  }
}

function resetQueueBtn(btn) {
  if (!btn) return;
  btn.textContent = "＋";
  btn.title = "Save to queue";
}

// ─── Drag Logic ───────────────────────────────────────────────────────────────

function onDragStart(e) {
  if (e.target.classList.contains("pv-btn")) return;
  isDragging  = true;
  const rect  = playerEl.getBoundingClientRect();
  dragOffsetX = e.clientX - rect.left;
  dragOffsetY = e.clientY - rect.top;
  playerEl.style.transition = "none";
  e.preventDefault();
}

function onDragMove(e) {
  if (!isDragging || !playerEl) return;
  const x = e.clientX - dragOffsetX;
  const y = e.clientY - dragOffsetY;

  const maxX = window.innerWidth  - playerEl.offsetWidth;
  const maxY = window.innerHeight - playerEl.offsetHeight;

  playerEl.style.left   = Math.max(0, Math.min(x, maxX)) + "px";
  playerEl.style.top    = Math.max(0, Math.min(y, maxY)) + "px";
  playerEl.style.right  = "auto";
  playerEl.style.bottom = "auto";
}

function onDragEnd() {
  isDragging = false;
  if (playerEl) playerEl.style.transition = "";
}

console.log("PageVoice content script loaded");

} // end guard