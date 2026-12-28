// Checks of term matching, term identity and colors. Pure logic, no browser:
// loads src/shared.js and src/highlighter.js into a vm sandbox.
// Run: node tests/matching.test.js

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const sandbox = { window: {}, document: {}, console };
vm.createContext(sandbox);
for (const file of ["shared.js", "highlighter.js"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "src", file), "utf8"), sandbox);
}
const shared = sandbox.__huemarkShared;

// Matches as "text" for one term, or "key:text" for several.
function find(terms, text, wholeWord = false) {
  const list = Array.isArray(terms) ? terms : [terms];
  const matcher = sandbox.buildMatcher(list.map((term) => ({ term, color: "#ff0" })), wholeWord);
  if (!matcher) return [];
  return Array.from(sandbox.findMatches(text, matcher), ({ start, end, termIdx }) =>
    (Array.isArray(terms) ? `${matcher.keys[termIdx]}:` : "") + text.slice(start, end));
}

const tests = {
  "a space in a phrase matches any run of whitespace"() {
    assert.deepStrictEqual(find("climate change", "climate\n      change"), ["climate\n      change"]);
    assert.deepStrictEqual(find("climate change", "climate\u00a0change"), ["climate\u00a0change"]);
    assert.deepStrictEqual(find("climate  change", "climate change"), ["climate change"]);
    assert.deepStrictEqual(find("climate change", "climatechange"), []);
    assert.deepStrictEqual(find("climate change", "climate\nchange", true), ["climate\nchange"]);
  },
  "straight and curly quotes match each other"() {
    assert.deepStrictEqual(find("don't", "don’t don't"), ["don’t", "don't"]);
    assert.deepStrictEqual(find("don’t", "don’t don't"), ["don’t", "don't"]);
    assert.deepStrictEqual(find('"so called"', "a “so called” b"), ["“so called”"]);
    assert.deepStrictEqual(find("м'ята", "мʼята"), []); // U+02BC is a letter, not a quote
  },
  "backreferences count the user's own groups"() {
    assert.deepStrictEqual(find("/(\\w)\\1/", "book cat"), ["oo"]);
    assert.deepStrictEqual(find("/\\b(\\w+) \\1\\b/", "the the cat sat"), ["the the"]);
    assert.deepStrictEqual(find(["cat", "/(\\w)\\1/"], "book cat"), ["/(\\w)\\1/:oo", "cat:cat"]);
  },
  "two regexes may use the same group name"() {
    assert.deepStrictEqual(find(["/(?<x>a)b/", "/(?<x>c)d/"], "ab cd"), ["/(?<x>a)b/:ab", "/(?<x>c)d/:cd"]);
  },
  "accented character classes keep their meaning"() {
    assert.deepStrictEqual(find("/[à-ÿ]/", "cafe zoo é"), ["é"]);
    assert.deepStrictEqual(find("/[z-é]/", "abc z é"), ["z", "é"]);
    assert.deepStrictEqual(find("/\\u00e9/", "e é"), ["é"]);
    assert.deepStrictEqual(find("/caf[eé]s/", "cafés cafes"), ["cafés", "cafes"]);
  },
  "accents elsewhere in a regex are still optional"() {
    assert.deepStrictEqual(find("/café?s/", "cafés cafes"), ["cafés", "cafes"]);
    assert.deepStrictEqual(find("/cafes?/", "un café"), ["café"]);
  },
  "a broken regex doesn't stop the other terms"() {
    assert.deepStrictEqual(find(["/(/", "/(a+)+/", "cat"], "aaa cat"), ["cat:cat"]);
  },
  "the earliest match wins, then the longest term, without overlaps"() {
    assert.deepStrictEqual(find(["key", "keyword"], "keyword key"), ["keyword:keyword", "key:key"]);
    assert.deepStrictEqual(find(["/\\d+/", "a1"], "a1 22 a1"), ["a1:a1", "/\\d+/:22", "a1:a1"]);
    assert.deepStrictEqual(find(["ab", "/b\\w/"], "abcbd"), ["ab:ab", "/b\\w/:bd"]);
  },
  "an empty match never hangs, even on characters outside the BMP"() {
    assert.deepStrictEqual(find("/x*/", "😀😀x😀"), ["x"]);
  },
  "term keys ignore case for plain terms but not for regexes"() {
    assert.strictEqual(shared.termKey(" Cat "), "cat");
    assert.notStrictEqual(shared.termKey("/\\d+/"), shared.termKey("/\\D+/"));
    assert.deepStrictEqual(find(["/\\d/", "/[^\\d]/"], "1a"), ["/\\d/:1", "/[^\\d]/:a"]);
    assert.deepStrictEqual(find(["/\\d+/", "/\\D+/"], "12ab"), ["/\\d+/:12", "/\\D+/:ab"]);
  },
  "a new term gets a color no other term uses"() {
    const p = shared.STANDARD_PALETTE;
    const used = [{ color: p[0] }, { color: p[2].toUpperCase() }];
    assert.strictEqual(shared.firstUnusedColor(p, used), p[1]);
    assert.ok(p.includes(shared.firstUnusedColor(p, p.map((color) => ({ color })))));
  },
  "every palette color gets readable text"() {
    const lum = (hex) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
    for (const bg of [...shared.STANDARD_PALETTE, ...shared.COLORBLIND_PALETTE]) {
      const ratio = contrast(bg, sandbox.textColorFor(bg));
      assert.ok(ratio >= 4.5, `${bg}: ${ratio.toFixed(2)}`); // WCAG AA
    }
    assert.strictEqual(sandbox.textColorFor("#000080"), "#ffffff");
  },
};

let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${e.message}`);
  }
}
console.log(`\n${Object.keys(tests).length - failed}/${Object.keys(tests).length} passed`);
process.exit(failed ? 1 : 0);
