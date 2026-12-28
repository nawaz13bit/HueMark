# HueMark 0.2.1

Covers everything since 0.2.0.

**Upgrading from 0.2.0:** one new permission, `webRequest`. The redundant `activeTab` permission was removed. `webRequest` is used only to recognise PDFs served without ".pdf" in the address (it reads the Content-Type header; nothing is stored or sent), so the browser may ask you to approve the update. The PDF setting now defaults to **Ask me**, so PDF links no longer open in HueMark by themselves unless you pick "Open in HueMark" in the popup.

## New
- **Ask before opening PDFs.** The PDF setting has a third choice, "Ask me" (the new default). A PDF that opens in the browser's own viewer shows a small dismissable "Open in HueMark?" pill instead of being redirected. "Open in HueMark" keeps the automatic behaviour; "Leave alone" does nothing.
- **PDFs embedded in a page** (`<iframe>`, `<embed>`, `<object>`) are highlighted too. While HueMark is on for the tab they are swapped for HueMark's viewer, and restored when you switch off. Counts, next/previous and Copy matches include them. Chrome and Edge only: Firefox's built-in PDF viewer is closed to add-ons, so on Firefox an embedded PDF is left as it is (not highlighted).
- **HueMark's PDF viewer opens switched on**, so words highlight right away. A toolbar "Open" button opens a PDF from inside the viewer.
- **Firefox and PDFs.** Firefox's own PDF viewer is closed to add-ons, so:
  - Online PDFs: use the "Open in HueMark" banner in the extension popup.
  - Local PDFs: click "Open PDF viewer" in the popup. The viewer then offers "Choose a PDF, or drop one here", and a field to paste a link to a PDF. Password-protected files still ask for their password.
- **Whole-PDF match counts and arrows.** The popup's "n/m" counter and the next/previous arrows now cover the whole PDF, including pages that have not been drawn yet. See Bug fixes for the old behaviour.
- **Regex warning.** A pattern that is not a valid regular expression, or that repeats a repeated item such as `/(a+)+$/` (which can freeze a page), gets a red border and a tooltip in the popup and is not used.

## Updates
- **PDF.js** updated from 6.4.299 to 6.5.438.
- **PDFs are read in full.** HueMark scans the text of every page of a PDF for counts and navigation, so a match on page 80 is counted and reachable without scrolling there first.
- **Whole word now works for Chinese, Japanese, Thai, Lao, Khmer and Myanmar.** These scripts have no spaces between words, so the word-boundary check is skipped at the edges of such terms.
- **Floating bar after closing the popup** comes back only if the tab is switched on.
- **Popup layout in Firefox.** The popup no longer scrolls sideways when Firefox shows a vertical scrollbar in the panel.
- **Help text** for PDFs (opening, dropping, pasting a link, whole-document counts) and for pages that only draw what is on screen, in all 13 interface languages. The new translations are machine-written and have not been reviewed by native speakers.
- **Docs:** README and store listing updated.
- **Test suites** extended to 490 checks in 19 Chromium suites plus 43 Firefox checks.

## Security and privacy fixes
- **The PDF viewer can no longer be framed by a web page on a URL of its choosing.** A viewer embedded in a page now needs a one-time token that only HueMark issues. Only http, https, file and blob addresses are accepted. PDF JavaScript actions are off. The per-install Firefox address is no longer written into pages.
- **Only the popup can name a tab** when switching HueMark on or off; a content script now always means its own tab.
- **Wildcards:** repeated `*` are merged and one `*` spans at most 64 characters, so terms like `*ing` no longer freeze a tab on very long unbroken text.
- **Privacy policy** now says that highlights carry your terms in the page's markup (`data-huemark-term`), which the site's own scripts can read.
- **Firefox:** the add-on now requires Firefox 140 or newer, which has the storage and permission features HueMark uses.

## Bug fixes
- **PDF word count.** The popup counter in a PDF could stay at the number of pages already drawn and not update after typing a term, and the arrows could not reach matches on pages that had not been drawn. Both now use the whole-document scan, and typing refreshes them straight away.
- **Whole-word toggle in a PDF** now restarts the arrows from the new match set instead of keeping stale positions.
- **Failed PDF scan.** A page that fails to load no longer leaves the count stuck; the scan resets and retries.
- **Paste-a-link failure.** A link that cannot be opened now shows an error under the field, keeps what you typed and lets you try again. Before, the viewer was left on a broken page.
- **Keyboard shortcuts firing twice** on Chrome (a shortcut could move two matches at once).
- **Colour-only edit** of a term keeps the current match position instead of jumping back to the first match.
- **Background worker sleep.** The browser can stop the extension's background worker at any time. The viewer frames list, the dismissed state of the pill and a running export now survive that.
- **Stale tooltip** that could stay on screen after its control changed.
- **Redundant updates** for `file://` PDFs are no longer sent.
- **Broken regexes** used to be skipped silently. They are now flagged in the popup (see New).

## Limitations (no workaround)
These come from how the browser or the page works. HueMark cannot fix them.
- **Pages that only draw what is on screen.** Long feeds, big tables, chat logs and many web apps add and remove content as you scroll (virtualized lists, render-on-scroll). HueMark highlights and counts only what the page has drawn so far. Words in content that is not drawn yet are not highlighted, not counted and cannot be jumped to. New content is highlighted as the page draws it. PDFs are not affected: they are read in full.
- **Canvas-rendered apps** (Google Docs, Google Sheets) draw text to a canvas, so no extension can highlight it.
- **Firefox's built-in PDF viewer** cannot be reached by add-ons. On a PDF open in it, the popup counters read 0/0. Use "Open in HueMark" (online) or "Open PDF viewer" (local).
- **Download links to PDFs in auto mode.** A link that the server sends as a download (Content-Disposition) cannot be told apart from a viewable PDF by the redirect rule, so it may open in HueMark instead of downloading. Use "Ask me" or "Leave alone" if that matters.
- **Safari** is not supported.

## Known issues (open, may be fixed later)
- Very large PDFs: if the scan takes more than about 3 seconds, the popup count can stay partial until the next keystroke.
- The "Open in HueMark?" pill can show on pages with unsupported addresses such as `blob:`, and a `#page=N` in the address is lost when the PDF opens in HueMark's viewer.
- Sub- and superscripts can run together in some exported equations (for example "CO 2carbondioxide").
- Hidden-tab PDF export has not been verified.
- Citation styles: APA 7, Vancouver (NLM) and IEEE were checked against their official guides, MLA 9 against secondary sources, and Chicago, Harvard and AMA against public university guides and real articles (not the official manuals).
- Legal citation formats: OSCOLA was checked against its official guide and AGLC4 rules come from a library copy; Bluebook was checked only against a public guide; the rest follow common practice. Non-English translations have not been reviewed by native speakers. Anything not recognised as a case falls back to a web-page citation.
- A regex that backtracks heavily without a nested repeat can still slow a page.

## Planned for the next revision (not in 0.2.1)
- **Firefox minimum version raised from 140 to 144.** The bundled PDF.js uses a JavaScript feature that Firefox has only from 144, so PDFs could fail to open on older versions. This also covers Firefox for Android, which only understands the "no data collected" declaration (`data_collection_permissions`) from 142. The manifest already carries the change on `main`; 0.2.1 as published still says 140.
- **Chrome and Edge minimum version is now 145.** The bundled PDF.js uses a JavaScript feature older versions don't have, so PDFs could fail to open there.
- **Phrases are found more reliably.** A phrase now matches across line breaks and repeated or non-breaking spaces, and when part of it is bold, linked or otherwise styled (`<b>annual</b> report`); it still counts as one match. Straight and curly quotes match each other.
- **Regex terms** run separately, so backreferences such as `/(\w)\1/` work with other terms present. Accented letters inside character classes are respected. `/\d+/` and `/\D+/` are no longer treated as the same term.
- **Readable text on highlights.** The text colour is picked for better contrast with the highlight colour.
- **Popup:** closing it right after typing no longer loses the last term, and a new term gets the first unused colour instead of repeating one.
- **Mac shortcuts changed** to `Ctrl+Shift+Y` (cycle term), `Ctrl+Shift+,` (previous), `Ctrl+Shift+.` (next) and `Ctrl+Shift+U` (floating bar). The old `Cmd+Shift+arrow` keys are the system's text-selection keys. Shortcuts you set yourself are kept.
- **Pages that never stop changing** (animations, live feeds, streaming chats) now get new text highlighted within about half a second. Before, constant changes could put it off for ever.
- **Whole word** no longer matches part of a word whose styling changes midway, such as "cat" in `<b>cat</b>egory`.
- **Less work in the background.** Tabs that are switched off are no longer watched for changes and get no floating bar.
- **Known limit:** when a page changes part of a phrase after loading, a phrase that spans the changed and unchanged parts may not be highlighted until the next full scan.
