# HueMark

A browser extension that searches for and highlights multiple words or phrases
at once, each in its own color, across:

- **Static pages** — highlighted as soon as you switch HueMark on for the tab
  (every new tab starts switched off; the PDF viewer starts switched on).
- **Dynamically generated pages (SPAs)** — a `MutationObserver` watches for new
  content and highlights it as it appears, so infinite-scroll feeds, chat
  apps, etc. stay highlighted without a manual re-run.
- **Iframes and shadow DOM** — matches inside embedded frames and shadow roots
  are highlighted too, and a tick on the scroll bar marks each match.
- **Reload persistence** — your term list is saved via `chrome.storage.local`,
  so the same highlights apply again when you reload a tab that is switched
  on, until you clear them.
- **Saved term lists** — save up to 10 named lists and switch between them in
  the popup.
- **Matching** — wildcards (`*`, `?`) and regular expressions (`/pattern/`).
  Accent folding is always on, with no toggle (e.g. ß, ł, đ, œ), and it also
  applies inside a `/regex/` (so `[à-ÿ]` is treated as `[a-y]`). Whole-word
  matching ignores the edge of a term that ends in Chinese, Japanese or Thai
  text, which has no spaces. A regex that doesn't compile, or that repeats a
  repeated item such as `/(a+)+$/` (which can freeze a page), is not used:
  its box in the popup gets a red border and a tooltip. Other heavily
  backtracking regexes are still allowed and can slow a page down.
- **Right-click add** — add a selected word as a term from the context menu.
- **PDFs** — a bundled PDF.js viewer highlights matches in both local and
  http(s) PDFs. The popup has an "Open PDF viewer" button.
- **Copy matches** — collect matches with the text around them, then copy them
  as rich text and plain text. Formats: Matches, Citation, Legal, Research and
  Resume. Modes: Snippet, Sentence or Paragraph. Citation styles: APA, MLA,
  Chicago, Harvard, IEEE, Vancouver, AMA and Plain. Web quotes get
  scroll-to-text links; PDF quotes get page numbers. The export options and
  the button live in the popup's collapsed "Advanced: export & citations"
  section, which stays open or closed as you left it.
- **Legal citations** — a Legal format with 22 jurisdiction options. See
  [Legal citations](#legal-citations).
- **Keyboard navigation** — jump between matches and cycle terms without
  touching the mouse (`Alt+Shift+Up/Down/Left/Right`, `Ctrl+Shift+,/./Y/U` on Mac),
  with a persistent current-match outline so you never lose your place.
- **Per-tab on/off** — HueMark is off in every tab until you switch it on for
  that tab (popup switch, or the ⏻ button on the floating bar). Switching off
  clears that tab's highlights; your terms are kept. Only a list of tab
  numbers is remembered, in memory, so nothing about the sites you visit is
  stored. ✕ on the bar just hides the bar.
- **Colorblind-friendly palette** — toggle an alternate palette tuned for
  colorblind accessibility.

## Demo

On a web page:

![HueMark highlighting terms on a web page](docs/media/demo-web.gif)

In a PDF:

![HueMark highlighting terms in a PDF](docs/media/demo-pdf.gif)

## Install

- [Chrome Web Store](https://chromewebstore.google.com/detail/huemark-multi-word-highli/fjdhpkmgpfpdaadlennclaecfbeomelf)
- [Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/huemark-multiword-high/kgfekpgoffpafdpopoeelmcnjdpgiakc)
- [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/huemark-multi-word-highlighter)

## Status

Works on any page whose text lives in the real DOM (the vast majority of the
web), and on PDFs through the bundled viewer. Counts on pages that render
only what is on screen reflect what is currently in the page.

## Known limitation: pages that only render what is on screen

Some sites draw only the part of the page you can see: long feeds, big tables,
chat logs and many web apps add and remove content as you scroll (virtualized
lists). HueMark highlights and counts what is in the page right now, so words
in content the page has not drawn yet are not highlighted, not counted, and
cannot be jumped to. As you scroll, newly drawn content is highlighted, and
the count and the next/previous arrows follow what the page has drawn so far.
PDFs are different: HueMark reads the whole document, so the count covers every
page and the arrows reach pages that are not on screen yet.

## Known limitation: canvas-rendered apps (Google Docs, Google Sheets)

Google Docs and Sheets don't render their content as DOM text — the document
body is a `<canvas>` that Google draws glyphs onto directly, with an
invisible, largely decorative text layer for accessibility/copy-paste. **No
browser extension can inject visual highlights into canvas pixels the way it
can wrap DOM text in a `<mark>`.** This isn't a HueMark gap to fix later, it's
a platform constraint every text-highlighting extension hits (Grammarly, web
clippers, etc. all have the same hole for Docs/Sheets).

Realistic paths forward, if this is still wanted later:
1. **Docs/Sheets Editor Add-on** (separate project, built with Apps Script /
   Google Workspace Editor Add-ons API) — this runs *inside* Docs/Sheets with
   real access to the document model and can apply actual text background
   colors. Different extension surface, different codebase.
2. A "jump to match" experience using each app's native Find (Ctrl+F) driven
   by simulated keystrokes, without true persistent highlighting.

Excel *files* opened locally, and Word documents opened as local files,
aren't reachable by a content script at all (browsers don't run extensions
against `file://` Office documents unless converted to HTML/PDF first).
Whether Excel/Word opened through Office Online exposes accessible DOM text
(vs. canvas rendering, like Docs/Sheets) is unverified — needs investigation
before promising support either way.

## PDF support

Chrome's built-in PDF viewer is itself a separate, sandboxed extension —
third-party content scripts cannot be injected into it, and the API that
would let an extension act as the PDF handler (`mimeHandlerPrivate`) is
Chrome-internal only, not available to third-party extensions. HueMark works
around this by:
- Bundling PDF.js as its own viewer page (`vendor/pdfjs`, shipped in the
  extension and listed in `web_accessible_resources`).
- Getting you into that viewer. On Chrome and Edge the PDF mode setting
  decides how: **ask** (the default) shows an "Open in HueMark" pill on the
  browser's own PDF page, **auto** redirects PDF navigations to the viewer with
  a `declarativeNetRequest` rule, **never** leaves PDFs alone.
- Letting PDF.js render a real text-layer DOM over the canvas, which
  `highlighter.js`'s existing `highlight()`/`clearHighlights()` targets
  directly with no changes.

The match count and the next/previous arrows cover the whole PDF, including
pages that are not drawn yet.

Works for http(s) and local (`file://`) PDFs on Chrome and Edge. Firefox's own
PDF viewer blocks extensions, so there the popup shows an "Open in HueMark"
banner for online PDFs, and local PDFs go through the viewer's "Choose a PDF"
box (choose, drop, or paste a link).

## Citation details

The Citation, Research and Legal formats build a reference for the page or
PDF you collected from:

- **Where the details come from:** scholarly `<meta>` tags first (Highwire
  `citation_*`, Dublin Core, PRISM), then OpenGraph/Twitter tags, then
  JSON-LD. Fields used: title, authors, date, journal, volume, issue, pages,
  publisher and DOI. Organisation authors are kept as one name.
- **Styles:** APA, MLA, Chicago, Harvard, IEEE, Vancouver, AMA and Plain. Pages
  with a journal and DOI get a journal-article reference (DOI link preferred);
  everything else gets a web-page reference with the URL and access date.
- **After each quote:** an in-text citation in the chosen style (APA, MLA and
  so on). Legal styles put the case citation in the reference instead.
- **Web quotes** link back to the exact passage with a scroll-to-text link.
  **PDF quotes** carry page numbers, and a title is guessed when the PDF has
  none.
- **Research format** adds author, year, source and section to each passage.
- Missing details are left out rather than invented. Check the output against
  your style guide before submitting.

Verification status of the general styles (checked 2026-11-08):

- **Checked against the official guide:** APA 7, Vancouver (NLM) and IEEE.
- **Checked against a university guide or other secondary source only:** MLA 9.
- **Checked against public university guides or real published articles, not
  the official manual:** Chicago (author-date), Harvard (Cite Them Right) and
  AMA. Harvard has no single standard, so it follows Cite Them Right.
- Plain is a simple format with no style guide.

## Legal citations

The **Legal** format in Copy matches formats a case citation in one of 22
options, such as Bluebook (US), OSCOLA (UK), McGill (Canada) and AGLC
(Australia). Anything not recognised as a case falls back to the generic
web-page citation.

Status as of 2026-11-08 (from `tests/live/TASKLIST.md`, sections C, C2 and D):

- **Checked against the official guide:** OSCOLA (UK). AGLC4 (Australia) rules
  were taken from a library copy of AGLC4, but not checked on a real page.
- **Checked against a public guide only:** US Bluebook (case-name word table vs
  Cornell LII's Bluebook-based guide; U.S. Supreme Court opinions only). The
  official Bluebook is paywalled and was not used.
- **Checked on real pages (no guide check):** France, India, Portugal, UK, Germany,
  Switzerland, Austria, Spain, Colombia, Korea, Japan, Russia, Canada (McGill),
  Italy, US (Bluebook), and China (guiding cases only).
- **Built and tested on fixtures only, no real page checked yet:** EU,
  Australia (AGLC), Mexico, Brazil, Argentina, Arabic courts, and ordinary
  China judgment pages.
- **Not built:** every jurisdiction outside the 22 options, for example Ireland,
  the Netherlands, Chile, South Africa, New Zealand, Singapore, Israel, Turkey,
  Poland, the Nordic countries, Greece and Peru. These fall back to the generic
  web-page citation.

Caveats:

- Apart from OSCOLA and AGLC4 (rules from a library copy), the legal formats
  follow common practice and have not been checked against their official style
  guides (the McGill guide included). Bluebook is covered above.
- The extra Bluebook case-name omission rules (for example dropping "State of"
  or "City of") are not applied.
- Non-English translations are not reviewed by native speakers.

On Firefox, local PDFs are opened from the popup's banner or its "Open PDF
viewer" button, which open the bundled viewer with a "Choose a PDF" box.
Firefox tears down the extension popup the instant a native file picker
opens, so the popup's own in-popup file picker (used on Chrome/Edge) doesn't
work there.

## Browser support

| Browser | Status |
|---|---|
| Chrome / Edge | Fully working |
| Firefox | Fully working |
| Safari | Not yet ported |

## Project layout

```
HueMark/
  manifest.json         MV3 manifest
  src/                    background, highlighter, content script, popup,
                          exporter, court citations, shared constants and
                          PDF viewer wiring
  vendor/pdfjs/           bundled PDF.js viewer (see vendor/pdfjs/LICENSE)
  _locales/               13 translations
  icons/                  toolbar icons
  scripts/package.ps1     builds the Chrome/Edge and Firefox zips
  tests/*.test.js         unit tests (plain node)
  tests/live/             real-browser test suites (Chromium)
  tests/firefox/          real-browser test suite (Firefox)
  docs/media/             README demo GIFs
```

## Next implementation steps

- [x] Per-term match counts (`current/total`) with next/prev navigation.
- [ ] Overall match total across all terms.
- [x] Saved term lists: save the current terms under a name and load them back from a dropdown in the popup.
- [ ] Import/export of term lists (JSON/CSV) and bulk paste of terms.
- [x] Right-click "add selection to HueMark".
- [x] Scrollbar match markers, colored per term.
- [x] Wildcard support (`*`, `?`, `\` escape) and optional regex (`/pattern/`).
- [ ] Highlight inside input/textarea fields.
- [x] Accent-insensitive matching, always on (Latin and Greek letters, Arabic/Hebrew points; scripts where marks carry meaning are left alone).
- [x] Shadow DOM (open and closed roots) and iframe coverage; counts and next/prev run across the page and its iframes.
- [ ] Performance guardrails for many terms and heavy pages (including a lazy-start option). Deferred: benchmarks show normal pages are fast, and time-slicing makes huge pages slower overall.
- [x] Persistence checks: highlights survive tab switches, idle, popup close, a stopped service worker, reload and back navigation (verified in real Chromium with the unpacked extension).
- [x] Dark mode for the popup (follows the system theme).
- [x] Storage quota check: everything lives in `storage.local` (10 MB), not `storage.sync`; terms are capped at 6 per list, so ~7,500 worst-case saved lists fit. Moving to `storage.sync` would not work as-is (8 KB per item, 100 KB total).
- [x] Export matches with surrounding context: "Copy matches" in the popup copies rich text (bold hits) plus clean plain text, so it pastes into Word, Outlook, Docs or Notepad. One section per term, each match with its surrounding text, the page title and URL. PDFs add page and approximate line numbers; scanned PDFs (no selectable text) say so instead of exporting nothing; output is capped at 500 matches per term. Nothing is saved or sent anywhere, the text goes to your clipboard.
- [ ] Safari port.
- [ ] Consider rewriting the highlight engine on the [CSS Custom Highlight
      API](https://developer.mozilla.org/en-US/docs/Web/API/CSS_Custom_Highlight_API)
      (`CSS.highlights` + `Highlight` + `Range`, Chrome 105+). It paints
      highlights without touching the DOM at all, which sidesteps the
      current approach's main risk on heavily-reactive sites: wrapping text
      in `<mark>` can conflict with React/Vue's own re-rendering of that
      same DOM (reverted highlights, or errors when the framework tries to
      remove a text node HueMark has replaced).

## License

MIT — see [LICENSE](LICENSE). The bundled PDF.js (`vendor/pdfjs`) is
Apache-2.0 licensed by Mozilla; see `vendor/pdfjs/LICENSE`.
