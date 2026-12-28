// Core highlighting engine. No chrome.* calls here - pure DOM logic,
// so it can be reused by the PDF viewer page too.

if (window.__huemarkHighlighterLoaded) {
  throw new Error("huemark-highlighter-already-loaded"); // stop this duplicate injection cold
}
window.__huemarkHighlighterLoaded = true;

const { regexSourceOf, isValidTerm, termKey } = globalThis.__huemarkShared; // shared.js

const HUEMARK_CLASS = "huemark-highlight";
const HUEMARK_ATTR = "data-huemark-term";
const HUEMARK_CONT_ATTR = "data-huemark-cont"; // 2nd, 3rd... <mark> of one match split by inline markup
const SKIP_TAGS = new Set([
  "SCRIPT", "STYLE", "TEXTAREA", "INPUT", "NOSCRIPT",
  "IFRAME", "SVG", "CANVAS", "SELECT", "OPTION"
]);

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Terms/options rarely change between highlight passes (mutation batches can
// fire many times per second while nothing the user configured is different),
// so the last built regex is cached and reused rather than rebuilt from
// scratch every time.
let lastMatcherKey = null;
let lastMatcher = null;

// What a wildcard "*" / "?" stands for: any run of letters/digits/marks/_ in
// any script - not "\S", which would swallow trailing punctuation ("test*"
// on "testing," must not highlight the comma).
const WORD_CHAR = "[\\p{L}\\p{N}\\p{M}_]";

// Plain terms: "*" = any run of word characters, "?" = exactly one word
// character, a space = any run of whitespace (page source wraps and indents
// lines, and uses non-breaking spaces, where the reader just sees a space),
// and a backslash makes the next character literal ("\*", "\?", "\\", "\/").
// Everything else is matched literally.
function wildcardToSource(term) {
  let out = "";
  for (let i = 0; i < term.length; i++) {
    const ch = term[i];
    if (ch === "\\" && i + 1 < term.length) {
      out += escapeRegExp(term[++i]);
    } else if (ch === "*") {
      // Runs of stars are one star, and a star spans at most 64 characters: an unbounded
      // star retries from every position in a long unbroken string (quadratic), and several
      // stars in one term multiply that.
      while (term[i + 1] === "*") i++;
      out += `${WORD_CHAR}{0,64}`;
    } else if (ch === "?") {
      out += WORD_CHAR;
    } else if (/\s/.test(ch)) {
      while (i + 1 < term.length && /\s/.test(term[i + 1])) i++;
      out += "\\s+";
    } else {
      out += escapeRegExp(ch);
    }
  }
  return out;
}

// Accent folding. Only scripts where diacritics are optional decoration get
// folded - Latin and Greek letters are decomposed (NFD) and their combining
// marks dropped (café -> cafe, Ελλάδα -> Ελλαδα), and Arabic/Hebrew vowel
// points are dropped. Everywhere else the marks carry meaning (Devanagari
// matras, Japanese dakuten, Hangul jamo, Cyrillic й/ё), so those characters
// are left exactly as they are.
const FOLDABLE_LETTER = /[\p{Script=Latin}\p{Script=Greek}]/u;
const OPTIONAL_POINTS = /[ؐ-ًؚ-ٰٟۖ-ְۭ-ׇֽֿׁׂׅׄ]/u;
const COMBINING_MARKS = /\p{M}/gu;

// Latin letters Unicode doesn't decompose, so NFD can't fold them. Mapped to
// the plain spelling a keyboard without them would use (straße -> strasse,
// Łódź -> Lodz, cœur -> coeur). Both query and page text go through this, and
// matching is case-insensitive, so one case each is enough for the capitals.
const FOLD_MAP = {
  "ß": "ss", "ẞ": "SS",
  "ł": "l", "Ł": "L",
  "đ": "d", "Đ": "D", "ð": "d", "Ð": "D",
  "ø": "o", "Ø": "O",
  "œ": "oe", "Œ": "OE", "æ": "ae", "Æ": "AE",
  "ħ": "h", "Ħ": "H", "ŧ": "t", "Ŧ": "T",
  "ı": "i",
};

// Typographic quotes read the same as the straight ones a keyboard types, and
// pages mix both (don't / don’t). U+02BC is not here: it is a letter in some
// languages (Ukrainian, Breton), not punctuation.
const QUOTE_MAP = { "‘": "'", "’": "'", "‛": "'", "“": '"', "”": '"', "„": '"', "‟": '"' };

const SINGLE_MARK = /^\p{M}$/u;

// afterFoldable: the previous character was a foldable letter, so a stray
// combining mark (decomposed input like e + U+0301) belongs to it and goes too.
function foldChar(ch, afterFoldable) {
  if (ch < "\u0080") return ch;
  if (QUOTE_MAP[ch]) return QUOTE_MAP[ch];
  if (OPTIONAL_POINTS.test(ch)) return "";
  if (afterFoldable && SINGLE_MARK.test(ch)) return "";
  if (!FOLDABLE_LETTER.test(ch)) return ch;
  if (FOLD_MAP[ch]) return FOLD_MAP[ch];
  return ch.normalize("NFD").replace(COMBINING_MARKS, "");
}

function foldAccents(str) {
  return foldWithIndexes(str).text;
}

// Folded text plus, for each UTF-16 unit of it, the index it came from in
// the original (so a match found in the folded text can be mapped back).
function foldWithIndexes(text) {
  let out = "";
  const indexes = [];
  let i = 0;
  let afterFoldable = false;
  for (const ch of text) {
    const f = foldChar(ch, afterFoldable);
    for (let k = 0; k < f.length; k++) indexes.push(i);
    out += f;
    i += ch.length;
    afterFoldable = afterFoldable && SINGLE_MARK.test(ch) ? true : FOLDABLE_LETTER.test(ch);
  }
  return { text: out, indexes };
}

// Whether a regex only makes sense on the text as written. Folding turns é
// into e, so inside a [class] it would change the meaning of a range
// (/[à-ÿ]/ would become /[a-y]/), and a \u00e9 or \xe9 escape could never match
// folded text. Accents elsewhere in a regex are folded like in any other term.
function needsExactText(source) {
  if (/\\[ux]/.test(source)) return true;
  const classes = source.replace(/\\./gsu, "").match(/\[[^\]]*\]/g) || [];
  return classes.some((c) => foldAccents(c) !== c);
}

const NO_SPACE_SCRIPT = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]$/u;

// Returns { keys, parts }, or null when there is nothing to look for. keys[i]
// is the termKey of term i, longest term first. Each part is one regex to run:
// - all plain terms together, term i as the named group t<i>. Which group is
//   defined on a match says which term produced it, so the color/grouping
//   doesn't depend on the matched text equalling the term (wildcards match
//   text that differs from the term itself);
// - every /regex/ term on its own and unwrapped, so its backreferences (\1),
//   group names and mistakes can't affect the other terms.
// folded says whether the part runs on accent-folded text.
function buildMatcher(terms, wholeWord, accentInsensitive = true) {
  // terms: [{ term, color }]
  const key = `${wholeWord}|${accentInsensitive}|${JSON.stringify(terms.map(t => t.term))}`;
  if (key === lastMatcherKey) return lastMatcher;

  // Plain \b only recognizes ASCII [a-zA-Z0-9_] as "word" characters, so it
  // misplaces boundaries around accented Latin (café, naïve) and non-Latin
  // scripts (Cyrillic, Arabic, Hebrew), and is meaningless for CJK text
  // (no spaces between words). Unicode property lookaround treats any
  // letter/number/mark in any script as a word character instead.
  const wordEdges = new Map(); // termIdx -> the ends that must not touch a letter (whole word only)
  const before = wholeWord ? "(?<![\\p{L}\\p{N}\\p{M}])" : "";
  const after = wholeWord ? "(?![\\p{L}\\p{N}\\p{M}])" : "";

  const seen = new Set();
  const candidates = [];
  for (const t of terms) {
    const trimmed = (t.term || "").trim();
    if (!trimmed || seen.has(termKey(trimmed))) continue; // duplicate keys: first one wins
    if (!isValidTerm(trimmed)) continue; // broken regex: skip it, keep the rest working
    seen.add(termKey(trimmed));
    candidates.push({ key: termKey(trimmed), term: trimmed });
  }
  candidates.sort((a, b) => b.term.length - a.term.length); // longest match first

  const plain = { sources: [], termIdxs: [] };
  const parts = [];
  candidates.forEach(({ term }, i) => {
    const reSrc = regexSourceOf(term);
    if (reSrc !== null) {
      const folded = accentInsensitive && !needsExactText(reSrc);
      try {
        // regex terms control their own boundaries
        parts.push({ regex: new RegExp(folded ? foldAccents(reSrc) : reSrc, "giu"), termIdxs: [i], folded });
      } catch { /* only its folded form is broken: skip it rather than throw in a MutationObserver callback */ }
      return;
    }
    // The page text is folded when accentInsensitive, so the term has to be too.
    const pattern = accentInsensitive ? foldAccents(term) : term;
    if (!pattern) return; // nothing but optional vowel points
    // Scripts written without spaces have no word edges to respect: a boundary there would make a
    // whole-word term inside running Chinese/Japanese/Thai text almost never match.
    const chars = Array.from(pattern);
    const b = NO_SPACE_SCRIPT.test(chars[0]) ? "" : before;
    const a = NO_SPACE_SCRIPT.test(chars[chars.length - 1]) ? "" : after;
    plain.sources.push(`(?<t${i}>${b}${wildcardToSource(pattern)}${a})`);
    plain.termIdxs.push(i);
    if (a || b) wordEdges.set(i, { before: !!b, after: !!a });
  });
  if (plain.sources.length > 0) {
    parts.push({ regex: new RegExp(plain.sources.join("|"), "giu"), termIdxs: plain.termIdxs, folded: accentInsensitive });
  }

  lastMatcherKey = key;
  lastMatcher = parts.length > 0 ? { keys: candidates.map((c) => c.key), parts, wordEdges } : null;
  return lastMatcher;
}

// term key -> color, first term wins on duplicate keys (matches buildMatcher).
function colorsByKey(terms) {
  const map = new Map();
  for (const t of terms) {
    const k = termKey(t.term || "");
    if (k && !map.has(k)) map.set(k, t.color);
  }
  return map;
}

// WCAG-style relative luminance -> pick black or white text so it stays
// readable no matter how dark/light the user's chosen highlight color is.
function textColorFor(hexColor) {
  const hex = hexColor.replace("#", "");
  const r = parseInt(hex.substring(0, 2), 16) / 255;
  const g = parseInt(hex.substring(2, 4), 16) / 255;
  const b = parseInt(hex.substring(4, 6), 16) / 255;
  const toLinear = (c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const luminance = 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
  // Above 0.19 the dark text has the higher contrast ratio, below it the white one.
  return luminance > 0.19 ? "#111111" : "#ffffff";
}

// Many sites keep text nodes in the DOM that are never actually rendered -
// a closed dropdown/menu, a mobile-vs-desktop nav variant hidden by CSS,
// sr-only accessibility text, or a hidden "measurement" clone used for
// layout math. Matching inside those makes it look like a highlight
// exists for text the user can never see on the page.
function isHidden(el) {
  if (typeof el.checkVisibility === "function") {
    return !el.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true });
  }
  let node = el;
  while (node && node.nodeType === 1) {
    const style = window.getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden") return true;
    node = node.parentElement;
  }
  return false;
}

// Elements whose text was passed over because it was hidden. When something on
// the page changes a class or style, only these can have text left to highlight.
const hiddenParents = new Set();

// The ones that have become visible since; each is reported once.
function takeRevealed() {
  const revealed = [];
  for (const el of hiddenParents) {
    if (el.isConnected && isHidden(el)) continue;
    hiddenParents.delete(el);
    if (el.isConnected) revealed.push(el);
  }
  return revealed;
}

function shouldSkipElement(el) {
  if (!el) return true;
  if (SKIP_TAGS.has(el.tagName.toUpperCase())) return true;
  if (el.isContentEditable) return true;
  // el.closest() checks el itself then walks its ancestors, so this alone
  // also covers "is this text already inside an existing highlight" -
  // no separate ancestor walk needed for that.
  if (el.closest && el.closest(`.${HUEMARK_CLASS}`)) return true;
  if (isHidden(el)) {
    hiddenParents.add(el);
    return true;
  }
  return false;
}

// A text node sitting directly in a shadow root has no parentElement; its
// host is the nearest element for visibility purposes.
function parentElementOf(node) {
  return node.parentElement || node.parentNode?.host || null;
}

function isHighlightable(node) {
  if (!node.nodeValue || !node.nodeValue.trim()) return false;
  if (shouldSkipElement(parentElementOf(node))) return false;
  return true;
}

// ---------------------------------------------------------------------
// Shadow DOM. A TreeWalker and querySelectorAll stop at a shadow boundary, so
// every shadow root met while walking is remembered here: collectTextNodes
// descends into them, clearHighlights/queryMarks look inside them, and
// content.js is told about each new one (to observe it for mutations).
// Closed roots are reachable too - extensions get a special accessor.
// ---------------------------------------------------------------------

const OWN_HOST_IDS = new Set(["huemark-float-bar-host", "huemark-markers-host"]);
const shadowRoots = new Set();
let shadowRootListener = null;

function shadowRootOf(el) {
  if (OWN_HOST_IDS.has(el.id)) return null;
  if (el.shadowRoot) return el.shadowRoot;
  try {
    if (typeof chrome !== "undefined" && chrome.dom?.openOrClosedShadowRoot) {
      return chrome.dom.openOrClosedShadowRoot(el);
    }
    return el.openOrClosedShadowRoot || null; // Firefox
  } catch {
    return null;
  }
}

function registerShadowRoot(sr) {
  if (shadowRoots.has(sr)) return;
  shadowRoots.add(sr);
  if (typeof adoptSheet === "function") adoptSheet(sr);
  if (shadowRootListener) shadowRootListener(sr);
}

// Calls fn for every shadow root seen so far (and for each new one later).
function onShadowRoot(fn) {
  shadowRootListener = fn;
  shadowRoots.forEach((sr) => fn(sr));
}

// Drops roots whose host has left the document so the set can't grow forever.
function liveShadowRoots() {
  for (const sr of shadowRoots) {
    if (!sr.host.isConnected) shadowRoots.delete(sr);
  }
  return shadowRoots;
}

// Tags that only style a stretch of text, so words can run on across them.
// Everything else (blocks, <br>, images, form controls, custom elements, and
// <sup>/<sub>, whose footnote numbers are no part of the word before) ends the run.
const INLINE_TAGS = new Set([
  "A", "ABBR", "ACRONYM", "B", "BDI", "BDO", "BIG", "CITE", "CODE", "DATA", "DEL", "DFN", "EM", "FONT", "I",
  "INS", "KBD", "MARK", "Q", "S", "SAMP", "SMALL", "SPAN", "STRIKE", "STRONG", "TIME", "TT", "U", "VAR", "WBR"
]);

// The nearest ancestor that isn't inline markup (or the shadow root).
function flowContainerOf(node, cache) {
  const parent = node.parentNode;
  if (cache.has(parent)) return cache.get(parent);
  let box = parent;
  while (box && box.nodeType === Node.ELEMENT_NODE && INLINE_TAGS.has(box.tagName.toUpperCase()) && box.parentNode) {
    box = box.parentNode;
  }
  cache.set(parent, box);
  return box;
}

// The highlightable text nodes under root, grouped into runs that read as one
// piece of text: <b>key</b>word is one group of two nodes. Blank nodes are kept
// inside a group because they are the spaces between its words.
function collectTextGroups(root) {
  const groups = [];
  const queue = [root];
  const containers = new Map();
  let run = null; // the group still being extended
  let runBox = null;

  const enterShadow = (el) => {
    const sr = shadowRootOf(el);
    if (!sr) return;
    registerShadowRoot(sr);
    queue.push(sr);
  };
  if (root.nodeType === Node.ELEMENT_NODE) enterShadow(root); // the walker never visits its own root

  while (queue.length > 0) {
    run = null;
    const walker = document.createTreeWalker(queue.pop(), NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        enterShadow(node);
        if (!INLINE_TAGS.has(node.tagName.toUpperCase())) run = null;
        continue;
      }
      if (!node.nodeValue) continue;
      const blank = !node.nodeValue.trim();
      if (blank ? !run : !isHighlightable(node)) {
        run = null;
        continue;
      }
      const box = flowContainerOf(node, containers);
      if (run && box === runBox) {
        run.push(node);
      } else if (blank) {
        run = null;
      } else {
        run = [node];
        runBox = box;
        groups.push(run);
      }
    }
  }
  return groups;
}

// How far to move past an empty match: a whole character, as a "u" regex
// started in the middle of a surrogate pair steps back to its beginning.
function stepOver(text, index) {
  return index + (text.codePointAt(index) > 0xffff ? 2 : 1);
}

// Every match of the matcher in text, in order and never overlapping, as
// [{ start, end, termIdx }] offsets into the original text (shared by both
// engines). Where several terms match at one spot, the longest term wins.
function findMatches(text, matcher) {
  // With accent-insensitive matching most terms run over a folded copy of the
  // text; indexes[i] is where folded char i came from in the real text, so
  // matches can be cut out of (and the marks wrap) the original, accented text.
  let folded = null;
  const scans = [];
  for (const part of matcher.parts) {
    if (part.folded && !folded) folded = foldWithIndexes(text);
    const map = part.folded ? folded.indexes : null; // null: offsets are already the real ones
    const scan = { part, haystack: part.folded ? folded.text : text, map, pos: 0, next: null };
    advanceScan(scan, text, 0);
    if (scan.next) scans.push(scan);
  }

  const found = [];
  while (scans.length > 0) {
    let best = scans[0];
    for (const s of scans) {
      if (s.next.start < best.next.start ||
          (s.next.start === best.next.start && s.next.termIdx < best.next.termIdx)) best = s;
    }
    const taken = best.next;
    found.push(taken);
    for (let i = scans.length - 1; i >= 0; i--) {
      if (scans[i].next.start < taken.end) advanceScan(scans[i], text, taken.end);
      if (!scans[i].next) scans.splice(i, 1);
    }
  }
  return found;
}

// Moves a scan to its first match starting at or after offset "from" of the real text.
function advanceScan(scan, text, from) {
  const { part: { regex, termIdxs }, haystack, map } = scan;
  if (map) {
    while (scan.pos < haystack.length && map[scan.pos] < from) scan.pos++;
  } else {
    scan.pos = from;
  }
  regex.lastIndex = scan.pos;
  scan.next = null;
  let match;
  while ((match = regex.exec(haystack)) !== null) {
    if (match[0].length === 0) { // e.g. /x*/ - nothing to highlight, just advance
      regex.lastIndex = stepOver(haystack, match.index);
      continue;
    }
    let start = match.index;
    let end = match.index + match[0].length;
    if (map) {
      // A match ending inside an expanded letter (the first "s" of ß -> "ss")
      // still has to cover that whole original letter.
      while (end < haystack.length && map[end] === map[end - 1]) end++;
      start = map[start];
      end = end >= haystack.length ? text.length : map[end];
    }
    let termIdx = termIdxs[0];
    if (termIdxs.length > 1) termIdx = termIdxs.find((i) => match.groups[`t${i}`] !== undefined);
    scan.next = { start, end, termIdx };
    return;
  }
}

function createMark(text, key, bg) {
  const mark = document.createElement("mark");
  mark.className = HUEMARK_CLASS;
  mark.setAttribute(HUEMARK_ATTR, key);
  // Dark-mode extensions (Dark Reader, etc.) repaint page colors, often
  // via injected stylesheet rules or a page-wide invert filter. !important
  // wins over an injected stylesheet rule targeting `mark`, and forced-
  // color-adjust/color-scheme tell the browser's own native dark theming
  // (and extensions that respect it) to leave this element's colors alone.
  // A filter-based invert on the whole page can still shift the hue -
  // that's a platform limitation, not something an element style can stop.
  mark.style.cssText =
    `background-color: ${bg} !important;` +
    `color: ${textColorFor(bg)} !important;` +
    `forced-color-adjust: none;` +
    `color-scheme: light;`;
  mark.textContent = text;
  return mark;
}

const markParts = new WeakMap(); // first <mark> of a split match -> all of its <mark>s

// Wraps the matches of a group in <mark>s. A match that crosses inline markup
// needs one <mark> per text node; all but the first are flagged as
// continuations, so it still counts and navigates as one highlight.
function markGroup(nodes, matches, matcher, colors) {
  const byNode = new Map();
  for (const { termIdx, pieces } of matches) {
    const key = matcher.keys[termIdx];
    const bg = colors.get(key) || "#ffff00";
    const marks = pieces.map(({ node, start, end }, i) => {
      const mark = createMark(node.nodeValue.slice(start, end), key, bg);
      if (i > 0) mark.setAttribute(HUEMARK_CONT_ATTR, "");
      if (!byNode.has(node)) byNode.set(node, []);
      byNode.get(node).push({ start, end, mark });
      return mark;
    });
    if (marks.length > 1) markParts.set(marks[0], marks);
  }

  for (const node of nodes) {
    const pieces = byNode.get(node);
    if (!pieces || !node.parentNode) continue;
    pieces.sort((a, b) => a.start - b.start);
    const text = node.nodeValue;
    const frag = document.createDocumentFragment();
    let lastIndex = 0;
    for (const { start, end, mark } of pieces) {
      if (start > lastIndex) frag.appendChild(document.createTextNode(text.slice(lastIndex, start)));
      frag.appendChild(mark);
      lastIndex = end;
    }
    if (lastIndex < text.length) frag.appendChild(document.createTextNode(text.slice(lastIndex)));
    node.parentNode.replaceChild(frag, node);
  }
}

// ---------------------------------------------------------------------
// CSS Custom Highlight engine. The default engine wraps every match in a
// <mark>, which edits the page's DOM - and frameworks that keep references
// to their text nodes (React, Vue, ...) can break when those nodes are split
// or replaced. This engine leaves the DOM alone: each match is a Range painted
// through CSS.highlights and ::highlight(). content.js switches to it for
// pages where <mark>s don't survive (see setEngine). Limits: ::highlight can
// only paint colors/underlines, so the current match gets a thick underline
// instead of the <mark> engine's outline.
// ---------------------------------------------------------------------

let engine = "mark";
const cssSupported = typeof Highlight === "function" && typeof CSS !== "undefined" &&
  !!CSS.highlights && typeof CSSStyleSheet !== "undefined" && typeof Document !== "undefined" && "adoptedStyleSheets" in Document.prototype;

// What content.js uses in place of a <mark> element: same surface (attribute,
// rect, scroll, closest, ...) over a Range, usually inside one text node.
class RangeMatch {
  constructor(nodes, range, key, color, name) {
    this.nodes = nodes; // every text node the match touches
    this.node = nodes[0]; // where it starts, stable even after the range collapses
    this.range = range;
    this.key = key;
    this.color = color;
    this.name = name;
    this.style = { backgroundColor: color };
  }
  get isConnected() { return this.nodes.every((n) => n.isConnected) && !this.range.collapsed; }
  get textContent() { return this.range.toString(); }
  get parentElement() { return parentElementOf(this.node); }
  closest(selector) { return this.parentElement?.closest(selector) || null; }
  getAttribute(name) { return name === HUEMARK_ATTR ? this.key : null; }
  getBoundingClientRect() { return this.range.getBoundingClientRect(); }
  scrollIntoView(opts = {}) { scrollRangeToCenter(this.range, opts.behavior || "auto"); }
  setCurrent(on) {
    const h = highlightFor("huemark-current", 10);
    if (on) h.add(this.range); else h.delete(this.range);
  }
}

const cssHighlights = new Map(); // name -> Highlight
const allMatches = new Set(); // every live RangeMatch
const nodeMatches = new WeakMap(); // text node -> its RangeMatch[]
let highlightSheet = null;
let sheetSignature = "";

function highlightFor(name, priority = 0) {
  let h = cssHighlights.get(name);
  if (!h) {
    h = new Highlight();
    h.priority = priority;
    cssHighlights.set(name, h);
    CSS.highlights.set(name, h);
  }
  return h;
}

// ::highlight() rules only apply in the tree scope of the stylesheet, so the
// one constructed sheet is adopted by the document and by every shadow root.
function adoptSheet(root) {
  if (!highlightSheet || root.adoptedStyleSheets.includes(highlightSheet)) return;
  root.adoptedStyleSheets = [...root.adoptedStyleSheets, highlightSheet];
}

function syncHighlightStyles(keys, colors) {
  const sig = keys.map((k) => `${k}=${colors.get(k)}`).join("|");
  if (highlightSheet && sig === sheetSignature) {
    // Pages that reassign adoptedStyleSheets drop our sheet; re-adopt it (cheap no-op when still present).
    adoptSheet(document);
    shadowRoots.forEach(adoptSheet);
    return;
  }
  sheetSignature = sig;
  const rules = keys.map((k, i) => {
    const bg = colors.get(k) || "#ffff00";
    return `::highlight(huemark-t${i}) { background-color: ${bg}; color: ${textColorFor(bg)}; }`;
  });
  rules.push("::highlight(huemark-current) { text-decoration: underline; text-decoration-thickness: 3px; text-decoration-color: #1a73e8; }");
  if (!highlightSheet) highlightSheet = new CSSStyleSheet();
  highlightSheet.replaceSync(rules.join("\n"));
  adoptSheet(document);
  shadowRoots.forEach(adoptSheet);
}

function removeMatch(m) {
  cssHighlights.get(m.name)?.delete(m.range);
  cssHighlights.get("huemark-current")?.delete(m.range);
  allMatches.delete(m);
  for (const node of m.nodes) {
    const list = nodeMatches.get(node);
    if (!list) continue;
    const i = list.indexOf(m);
    if (i !== -1) list.splice(i, 1);
    if (list.length === 0) nodeMatches.delete(node);
  }
}

// Matches whose text was removed from the page collapse to nothing; forget them.
function pruneMatches() {
  for (const m of [...allMatches]) {
    if (!m.isConnected) removeMatch(m);
  }
}

function paintGroup(nodes, matches, matcher, colors) {
  // rescan replaces, never stacks
  for (const node of nodes) (nodeMatches.get(node) || []).slice().forEach(removeMatch);
  for (const { termIdx, pieces } of matches) {
    const last = pieces[pieces.length - 1];
    const range = document.createRange();
    range.setStart(pieces[0].node, pieces[0].start);
    range.setEnd(last.node, last.end);
    const key = matcher.keys[termIdx];
    const name = `huemark-t${termIdx}`;
    const m = new RangeMatch(pieces.map((p) => p.node), range, key, colors.get(key) || "#ffff00", name);
    highlightFor(name).add(range);
    allMatches.add(m);
    for (const node of m.nodes) {
      if (!nodeMatches.has(node)) nodeMatches.set(node, []);
      nodeMatches.get(node).push(m);
    }
  }
}

// Scrolls every scrollable ancestor (hopping out of shadow trees) and then the
// window so the range sits in the middle - Range has no scrollIntoView.
function scrollRangeToCenter(range, behavior) {
  const rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return;
  const chain = [];
  let el = parentElementOf(range.startContainer);
  while (el) {
    if (el !== document.documentElement && el !== document.body && el.scrollHeight > el.clientHeight &&
        /auto|scroll|overlay/.test(getComputedStyle(el).overflowY)) {
      chain.push(el);
    }
    el = el.parentElement || (el.getRootNode() instanceof ShadowRoot ? el.getRootNode().host : null);
  }
  let centerY = rect.top + rect.height / 2;
  chain.forEach((c, i) => {
    const box = c.getBoundingClientRect();
    // only the outermost scroller animates; inner ones must settle first
    c.scrollBy({ top: centerY - (box.top + box.height / 2), behavior: i === chain.length - 1 ? behavior : "instant" });
    centerY = box.top + box.height / 2;
  });
  window.scrollBy({ top: centerY - window.innerHeight / 2, behavior });
}

// Switches the highlighting engine, dropping the old engine's highlights
// first. The caller re-highlights afterwards. false = engine unavailable.
function setEngine(name) {
  if (name === engine) return true;
  if (name === "css" && !cssSupported) return false;
  clearHighlights(document.body);
  engine = name;
  return true;
}

const getEngine = () => engine;

// Highlights a run of text nodes that read as one piece of text (see
// collectTextGroups). A match may start in one node and end in another, as
// "keyword" does in <b>key</b>word. Returns how many matches were highlighted.
function highlightGroup(nodes, matcher, colors) {
  const matches = matchesInGroup(nodes, matcher);
  if (engine === "css") paintGroup(nodes, matches, matcher, colors);
  else markGroup(nodes, matches, matcher, colors);
  return matches.length;
}

// The matches in a group as [{ termIdx, pieces: [{ node, start, end }] }], one
// piece per text node the match touches.
function matchesInGroup(nodes, matcher) {
  const spanning = nodes.length > 1 ? spanningMatches(nodes, matcher) : [];
  const taken = new Map(); // node -> pieces already claimed by a spanning match
  for (const m of spanning) {
    for (const p of m.pieces) {
      if (!taken.has(p.node)) taken.set(p.node, []);
      taken.get(p.node).push(p);
    }
  }
  const matches = spanning;
  for (const [i, node] of nodes.entries()) {
    if (!node.nodeValue.trim()) continue; // spacing between words, only there for spanning matches
    const claimed = taken.get(node) || [];
    for (const { start, end, termIdx } of findMatches(node.nodeValue, matcher)) {
      if (claimed.some((p) => start < p.end && end > p.start)) continue;
      const edges = matcher.wordEdges.get(termIdx);
      if (edges && ((edges.before && start === 0 && wordContinues(nodes[i - 1], node)) ||
          (edges.after && end === node.nodeValue.length && wordContinues(node, nodes[i + 1])))) continue;
      matches.push({ termIdx, pieces: [{ node, start, end }] });
    }
  }
  return matches;
}

// Whether a word runs on from one text node into the next, as in <b>cat</b>egory:
// "cat" is no whole word there, although it fills its own node.
function wordContinues(left, right) {
  return !!left && !!right && /[\p{L}\p{N}\p{M}]$/u.test(left.nodeValue) &&
    /^[\p{L}\p{N}\p{M}]/u.test(right.nodeValue) && flowsInline([left, right]);
}

// Only the matches in the group's joined text that cross a node boundary.
function spanningMatches(nodes, matcher) {
  const offsets = [];
  let joined = "";
  for (const node of nodes) {
    offsets.push(joined.length);
    joined += node.nodeValue;
  }
  const out = [];
  let i = 0; // matches come in order, so the node index only moves forward
  for (const { start, end, termIdx } of findMatches(joined, matcher)) {
    while (i + 1 < nodes.length && offsets[i + 1] <= start) i++;
    if (end <= offsets[i] + nodes[i].nodeValue.length) continue; // inside one node
    const pieces = [];
    for (let j = i; j < nodes.length && offsets[j] < end; j++) {
      const from = Math.max(start - offsets[j], 0);
      const to = Math.min(end - offsets[j], nodes[j].nodeValue.length);
      if (to > from) pieces.push({ node: nodes[j], start: from, end: to });
    }
    if (pieces.length > 1 && flowsInline(pieces.map((p) => p.node))) out.push({ termIdx, pieces });
  }
  return out;
}

// The groups are made from tag names alone, but CSS can turn a <span> into a
// box of its own (block, inline-block, absolutely positioned, flex item, ...),
// and text in separate boxes doesn't read as one word. Checked only for
// matches that would cross elements, as computed styles are slow to look up.
function flowsInline(nodes) {
  const range = document.createRange();
  range.setStart(nodes[0], 0);
  range.setEnd(nodes[nodes.length - 1], 0);
  const common = range.commonAncestorContainer;
  const checked = new Set();
  for (const node of nodes) {
    for (let el = node.parentNode; el && el !== common && !checked.has(el); el = el.parentNode) {
      const { display } = getComputedStyle(el);
      if (display !== "inline" && display !== "contents") return false;
      checked.add(el);
    }
  }
  return true;
}

function highlight(root, terms, options = {}) {
  const matcher = buildMatcher(terms, !!options.wholeWord);
  if (!matcher) return 0;
  const colors = colorsByKey(terms);
  if (engine === "css") syncHighlightStyles(matcher.keys, colors);

  let count = 0;
  for (const nodes of collectTextGroups(root)) count += highlightGroup(nodes, matcher, colors);
  return count;
}

// Highlights a specific set of already-known text nodes directly, skipping
// the TreeWalker over their containing subtree - used when the caller
// already knows exactly which nodes changed (e.g. a characterData mutation)
// rather than having to rescan a whole subtree to find them.
function highlightNodes(textNodes, terms, options = {}) {
  const matcher = buildMatcher(terms, !!options.wholeWord);
  if (!matcher) return 0;
  const colors = colorsByKey(terms);
  if (engine === "css") syncHighlightStyles(matcher.keys, colors);

  let count = 0;
  for (const node of textNodes) {
    if (!node.parentNode || !node.isConnected) continue;
    if (!isHighlightable(node)) continue;
    count += highlightGroup([node], matcher, colors);
  }
  return count;
}

// Whether node is root or sits somewhere under it, hopping out of shadow trees
// through their hosts (root.contains() alone stops at the shadow boundary).
function isWithin(node, root) {
  while (node) {
    if (root.contains(node)) return true;
    const top = node.getRootNode();
    node = top.nodeType === Node.DOCUMENT_FRAGMENT_NODE ? top.host : null;
  }
  return false;
}

// <mark>s this script took out itself, so content.js can tell them apart from
// ones the page removed (a sign the page fights the <mark> engine).
const ownRemovals = new WeakSet();
const wasRemovedByUs = (node) => ownRemovals.has(node);

function clearHighlights(root) {
  if (root === document.body) hiddenParents.clear(); // a full rescan follows, and records them again
  if (engine === "css") {
    for (const m of [...allMatches]) {
      if (!m.node.isConnected || isWithin(m.node, root)) removeMatch(m);
    }
    return;
  }
  const trees = [root];
  for (const sr of liveShadowRoots()) {
    if (isWithin(sr.host, root)) trees.push(sr);
  }
  const parents = new Set();
  for (const tree of trees) {
    for (const mark of tree.querySelectorAll(`.${HUEMARK_CLASS}`)) {
      const parent = mark.parentNode;
      if (!parent) continue;
      ownRemovals.add(mark);
      parent.replaceChild(document.createTextNode(mark.textContent), mark);
      parents.add(parent);
    }
  }
  // normalize() merges adjacent text nodes back together - only needs to run
  // once per parent even if it had several marks removed from it.
  parents.forEach((parent) => parent.normalize());
}

// Every element making up one highlight, in reading order: just the <mark>
// itself, except for a match that inline markup splits (see highlightGroup).
function partsOf(mark) {
  return markParts.get(mark) || [mark];
}

// Every <mark> HueMark made under root (default: the document), shadow trees
// included, in reading order: a shadow tree's marks sit where its host is.
function queryMarks(root = document) {
  let own;
  if (engine === "css") {
    if (root === document) pruneMatches();
    own = [...allMatches].filter((m) => m.node.getRootNode() === root);
    own.sort((a, b) => a.range.compareBoundaryPoints(Range.START_TO_START, b.range));
  } else {
    own = [...root.querySelectorAll(`.${HUEMARK_CLASS}:not([${HUEMARK_CONT_ATTR}])`)];
  }
  const groups = [];
  for (const sr of liveShadowRoots()) {
    if (sr.host.getRootNode() !== root) continue;
    const inner = queryMarks(sr);
    if (inner.length > 0) groups.push({ at: sr.host, marks: inner });
  }
  if (groups.length === 0) return own;
  const items = own.map((mark) => ({ at: mark.node || mark, marks: [mark] })).concat(groups);
  items.sort((a, b) => {
    if (a.at === b.at) return 0; // several matches in one text node keep their order
    return a.at.compareDocumentPosition(b.at) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
  });
  return items.flatMap((item) => item.marks);
}

// Exposed for content.js
window.__huemark = {
  highlight, highlightNodes, clearHighlights, queryMarks, onShadowRoot, isValidTerm, termKey, HUEMARK_CLASS, buildMatcher, findMatches,
  setEngine, getEngine, cssSupported, wasRemovedByUs, takeRevealed, partsOf
};
