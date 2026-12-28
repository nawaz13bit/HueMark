// Values and small helpers every part of HueMark has to agree on. Loaded first
// everywhere: content scripts, popup, background and the PDF viewer page.
// May run more than once in the same page (re-injection), so it must be idempotent.

(() => {
  if (globalThis.__huemarkShared) return;

  const MAX_TERMS = 6;
  const STANDARD_PALETTE = ["#ffeb3b", "#8bc34a", "#4fc3f7", "#f48fb1", "#ffab40", "#ce93d8"];
  // Okabe-Ito: stays distinguishable with the common forms of color blindness.
  const COLORBLIND_PALETTE = ["#E69F00", "#56B4E9", "#009E73", "#F0E442", "#D55E00", "#CC79A7"];

  // A repeated group that is itself just one repeated item, like (a+)+ , (.*)* or ([a-z]+)* : the
  // classic way to make a regex backtrack for minutes and freeze the page. Rejected up front, because a
  // running regex can't be interrupted.
  const RISKY_REPEAT = /\((?:\?:)?(?:\\.|\[(?:[^\]\\]|\\.)*\]|[^()\\|[])(?:[+*]|\{\d+,\d*\})\??\)(?:[+*]|\{\d+,\d*\})/;

  // A term written as /pattern/ is a regular expression (case-insensitive,
  // like every other term). Returns the pattern source, or null if the term
  // isn't in that form.
  function regexSourceOf(term) {
    const m = /^\/(.+)\/$/.exec(term);
    return m ? m[1] : null;
  }

  // Whether a term compiles - lets the popup flag a broken /regex/ instead of
  // it silently never matching.
  function isValidTerm(term) {
    const src = regexSourceOf((term || "").trim());
    if (src === null) return true;
    if (RISKY_REPEAT.test(src)) return false;
    try {
      new RegExp(src, "u");
      return true;
    } catch {
      return false;
    }
  }

  // What identifies a term: two terms with the same key are duplicates, and a
  // highlight carries the key of the term that made it. Plain terms ignore
  // case; a regex keeps it, because /\d+/ and /\D+/ are opposites.
  function termKey(term) {
    const trimmed = (term || "").trim();
    return regexSourceOf(trimmed) === null ? trimmed.toLowerCase() : trimmed;
  }

  // The first palette color no entry ({ color }) uses yet, so removing a term
  // and adding another never gives two terms the same color. Once every color
  // is taken it cycles.
  function firstUnusedColor(palette, entries) {
    const used = new Set(entries.map((e) => (e.color || "").toLowerCase()));
    return palette.find((c) => !used.has(c.toLowerCase())) || palette[entries.length % palette.length];
  }

  globalThis.__huemarkShared = {
    MAX_TERMS, STANDARD_PALETTE, COLORBLIND_PALETTE, RISKY_REPEAT,
    regexSourceOf, isValidTerm, termKey, firstUnusedColor
  };
})();
