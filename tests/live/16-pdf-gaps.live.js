setTimeout(() => { console.error("suite timeout"); process.exit(3); }, 480000).unref();
// Gap-filling PDF viewer tests: whole-document arrows over UNEVEN per-page counts (exact page and exact
// within-page mark), multi-word terms, in-viewer document swaps, colour-only vs word/whole-word edits,
// the ?open=1 chooser overlay (paste-a-link, choose-file), and the shortcut messages.
const { createRunner, waitFor, startServer, launch, setStorage, mkTerms, makePdf, tabIdOf } = require("./lib");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// spec: { term: { pageNumber: matchesOnThatPage } }. One match per line (PDF.js text item), so a mark's
// within-page index equals its line order. Filler text never contains a term.
function fixture(nPages, spec) {
  const pages = [];
  for (let p = 1; p <= nPages; p++) {
    const lines = [`Page ${p} body text`];
    for (const [term, perPage] of Object.entries(spec)) for (let k = 0; k < (perPage[p] || 0); k++) lines.push(`line with ${term} here`);
    lines.push("closing filler line");
    pages.push(lines);
  }
  return makePdf(pages);
}
const expectedList = (perPage, nPages) => {
  const out = [];
  for (let p = 1; p <= nPages; p++) for (let k = 0; k < (perPage[p] || 0); k++) out.push([p, k]);
  return out;
};

// Doc A: 40 pages, zebra on 2(3) 5(1) 7(2) 11(4) 21(1) 33(2) 40(1) = 14, empty pages in between and a match on the last page.
const A_COUNTS = { 2: 3, 5: 1, 7: 2, 11: 4, 21: 1, 33: 2, 40: 1 };
const A_TOTAL = 14;
// Doc W: red fox (phrase) and owl with different totals.
const FOX = { 1: 1, 3: 2, 6: 1 };            // 4
const OWL = { 2: 1, 3: 1, 5: 3 };            // 5
// Doc B/C for swaps.
const SW1 = { 1: 2, 3: 1, 5: 3 };            // 6 on 5 pages
const SW2 = { 2: 1, 3: 1 };                  // 2 on 3 pages
// Doc S: shortcuts, three words.
const S_ZEBRA = { 1: 2, 4: 1 }, S_LION = { 2: 1, 5: 2 }, S_OTTER = { 3: 1 };

async function startViewer(ext, srv, route) {
  const p = await ext.ctx.newPage();
  await p.goto(`chrome-extension://${ext.extId}/vendor/pdfjs/web/viewer.html?file=${encodeURIComponent(srv.url(route))}`);
  await waitFor(() => p.evaluate(() => !!window.PDFViewerApplication?.pdfDocument), { timeout: 20000 });
  return p;
}

// Handle for sending content-script messages from an extension page, the way background.js / popup.js do.
async function handle(ext, viewer) {
  const probe = await ext.ctx.newPage();
  await probe.goto(ext.popupUrl);
  const tabId = await tabIdOf(ext, viewer);
  const send = async (msg) => {
    await viewer.bringToFront(); // hidden tabs don't render pages
    return probe.evaluate(({ tabId, msg }) => Promise.race([
      new Promise((res) => chrome.tabs.sendMessage(tabId, msg, { frameId: 0 }, (r) => res({ r: r === undefined ? null : r, err: chrome.runtime.lastError ? chrome.runtime.lastError.message : null }))),
      new Promise((res) => setTimeout(() => res({ r: null, err: "timeout" }), 15000)),
    ]), { tabId, msg });
  };
  return {
    viewer, probe, tabId, send,
    press: async (term, direction) => (await send({ type: "huemark:jump", term, direction })).r,
    counts: async (...terms) => (await send({ type: "huemark:getCounts", terms })).r || {},
  };
}

// The single outlined (current) mark: its page, its index among that term's marks on that page, its term.
const outlined = (viewer) => viewer.evaluate(() => {
  const cur = [...document.querySelectorAll("#viewer .textLayer mark.huemark-highlight")].filter((m) => m.style.outline);
  if (cur.length !== 1) return { n: cur.length, page: 0, within: -1, term: "" };
  const m = cur[0];
  const pg = m.closest(".page");
  const term = (m.getAttribute("data-huemark-term") || "").toLowerCase();
  const same = [...pg.querySelectorAll("mark.huemark-highlight")].filter((x) => (x.getAttribute("data-huemark-term") || "").toLowerCase() === term);
  return { n: 1, page: Number(pg.getAttribute("data-page-number")), within: same.indexOf(m), term };
});

// Presses once, waits for the outlined mark to settle on the expected spot, returns {r, st, ok}.
async function stepExpect(h, term, direction, pos, expectCurrent, expectCount) {
  const r = await h.press(term, direction);
  let st = await outlined(h.viewer);
  const hit = () => st.n === 1 && st.page === pos[0] && st.within === pos[1] && st.term === term.toLowerCase();
  const end = Date.now() + 3000;
  while (!hit() && Date.now() < end) { await sleep(100); st = await outlined(h.viewer); }
  const ok = !!r && r.current === expectCurrent && r.count === expectCount && hit();
  return { r, st, ok };
}

(async () => {
  const t = createRunner("16-pdf-gaps");
  const FILES = {
    "/a.pdf": { type: "application/pdf", body: fixture(40, { zebra: A_COUNTS }) },
    "/words.pdf": { type: "application/pdf", body: fixture(8, { "red fox": FOX, owl: OWL }) },
    "/sw1.pdf": { type: "application/pdf", body: fixture(5, { zebra: SW1 }) },
    "/sw2.pdf": { type: "application/pdf", body: fixture(3, { zebra: SW2 }) },
    "/short.pdf": { type: "application/pdf", body: fixture(6, { zebra: S_ZEBRA, lion: S_LION, otter: S_OTTER }) },
    "/ov.pdf": { type: "application/pdf", body: fixture(2, { zebra: { 1: 1, 2: 1 } }) },
  };
  const srv = await startServer(FILES);
  const ext = await launch();
  try {
    // ---------- 1. whole-document arrows with uneven counts ----------
    await setStorage(ext, { huemark_terms: mkTerms("zebra"), huemark_options: { enabled: true, wholeWord: false } });
    const va = await startViewer(ext, srv, "/a.pdf");
    const ha = await handle(ext, va);
    const exp = expectedList(A_COUNTS, 40);
    await t.check(`uneven doc: counter reaches the whole-document total ${A_TOTAL} with nothing visited (current 0)`, async () => {
      const c = await waitFor(async () => { const x = (await ha.counts("zebra")).zebra; return x && x.count === A_TOTAL ? x : null; }, { timeout: 15000, interval: 300 });
      return !!c && c.current === 0;
    });
    await t.check("uneven doc: expected list sanity (14 matches, first on page 2, last on page 40)", async () =>
      exp.length === A_TOTAL && exp[0][0] === 2 && exp[exp.length - 1][0] === 40);

    const bad = [];
    for (let i = 0; i < exp.length; i++) {
      const s = await stepExpect(ha, "zebra", "next", exp[i], i + 1, A_TOTAL);
      if (!s.ok) bad.push({ press: i + 1, want: exp[i], got: s.st, reply: s.r });
    }
    await t.check("uneven doc: 14 'next' presses land on exactly page/within-page of every match (crossing empty pages)", async () => {
      if (bad.length) console.log("  mismatches:", JSON.stringify(bad.slice(0, 3)));
      return bad.length === 0;
    });
    const wrapNext = await stepExpect(ha, "zebra", "next", exp[0], 1, A_TOTAL);
    await t.check("uneven doc: 'next' from the last match wraps to match 1 (page 2, first mark)", async () => {
      if (!wrapNext.ok) console.log("  got:", JSON.stringify(wrapNext));
      return wrapNext.ok;
    });
    const wrapPrev = await stepExpect(ha, "zebra", "prev", exp[A_TOTAL - 1], A_TOTAL, A_TOTAL);
    await t.check("uneven doc: 'prev' from match 1 wraps to match 14 (page 40)", async () => {
      if (!wrapPrev.ok) console.log("  got:", JSON.stringify(wrapPrev));
      return wrapPrev.ok;
    });
    const badPrev = [];
    for (let i = A_TOTAL - 2; i >= 0; i--) {
      const s = await stepExpect(ha, "zebra", "prev", exp[i], i + 1, A_TOTAL);
      if (!s.ok) badPrev.push({ target: i + 1, want: exp[i], got: s.st, reply: s.r });
    }
    await t.check("uneven doc: 13 'prev' presses walk back to match 1 on exactly the right pages/marks", async () => {
      if (badPrev.length) console.log("  mismatches:", JSON.stringify(badPrev.slice(0, 3)));
      return badPrev.length === 0;
    });
    await ha.probe.close();
    await va.close();

    // ---------- 2. multi-word terms ----------
    await setStorage(ext, { huemark_terms: mkTerms("red fox", "owl"), huemark_options: { enabled: true, wholeWord: false } });
    const vw = await startViewer(ext, srv, "/words.pdf");
    const hw = await handle(ext, vw);
    const foxL = expectedList(FOX, 8), owlL = expectedList(OWL, 8);
    await t.check("multi-word: independent totals (red fox 4, owl 5)", async () => !!(await waitFor(async () => {
      const c = await hw.counts("red fox", "owl");
      return c["red fox"] && c.owl && c["red fox"].count === 4 && c.owl.count === 5;
    }, { timeout: 15000, interval: 300 })));
    const badFox = [];
    for (let i = 0; i < foxL.length; i++) { const s = await stepExpect(hw, "red fox", "next", foxL[i], i + 1, 4); if (!s.ok) badFox.push({ press: i + 1, want: foxL[i], got: s.st, reply: s.r }); }
    await t.check("multi-word: arrows on the phrase step through its 4 matches exactly (pages 1,3,3,6)", async () => {
      if (badFox.length) console.log("  mismatches:", JSON.stringify(badFox));
      return badFox.length === 0;
    });
    const cMid = await hw.counts("red fox", "owl");
    await t.check("multi-word: the other term's cursor is untouched by the phrase's presses (owl current 0)", async () => cMid.owl.current === 0 && cMid["red fox"].current === 4);
    const badOwl = [];
    for (let i = 0; i < owlL.length; i++) { const s = await stepExpect(hw, "owl", "next", owlL[i], i + 1, 5); if (!s.ok) badOwl.push({ press: i + 1, want: owlL[i], got: s.st, reply: s.r }); }
    await t.check("multi-word: arrows on 'owl' step through its 5 matches exactly (pages 2,3,5,5,5)", async () => {
      if (badOwl.length) console.log("  mismatches:", JSON.stringify(badOwl));
      return badOwl.length === 0;
    });
    const wrapFox = await stepExpect(hw, "red fox", "next", foxL[0], 1, 4);
    await t.check("multi-word: phrase wraps 4 -> 1 independently of owl being at 5", async () => {
      if (!wrapFox.ok) console.log("  got:", JSON.stringify(wrapFox));
      const c = await hw.counts("owl");
      return wrapFox.ok && c.owl.current === 5;
    });
    await hw.probe.close();
    await vw.close();

    // ---------- 3. document swap in the same viewer tab ----------
    await setStorage(ext, { huemark_terms: mkTerms("zebra"), huemark_options: { enabled: true, wholeWord: false } });
    const vs = await startViewer(ext, srv, "/sw1.pdf");
    const hs = await handle(ext, vs);
    const l1 = expectedList(SW1, 5), l2 = expectedList(SW2, 3);
    await waitFor(async () => ((await hs.counts("zebra")).zebra || {}).count === 6, { timeout: 15000, interval: 300 });
    for (let i = 0; i < 3; i++) await hs.press("zebra", "next");
    await t.check("swap: first doc stepped to match 3 of 6", async () => { const c = (await hs.counts("zebra")).zebra; return c.count === 6 && c.current === 3; });
    await vs.evaluate((u) => window.PDFViewerApplication.open({ url: u }), srv.url("/sw2.pdf"));
    await t.check("swap (in place): counts reset to the new document's total (2), cursor back to 0", async () => {
      const c = await waitFor(async () => { const x = (await hs.counts("zebra")).zebra; return x && x.count === 2 ? x : null; }, { timeout: 15000, interval: 300 });
      return !!c && c.current === 0;
    });
    const sw1 = await stepExpect(hs, "zebra", "next", l2[0], 1, 2);
    await t.check("swap (in place): first 'next' is match 1 of 2 on the new document's page 2", async () => {
      if (!sw1.ok) console.log("  got:", JSON.stringify(sw1));
      return sw1.ok;
    });
    await t.check("swap (in place): 3 presses do not run past the new total (1,2,1 wrap)", async () => {
      const a = await stepExpect(hs, "zebra", "next", l2[1], 2, 2);
      const b = await stepExpect(hs, "zebra", "next", l2[0], 1, 2);
      return a.ok && b.ok;
    });
    // Navigating the same tab to another ?file= (full reload) also restarts cleanly.
    await vs.goto(`chrome-extension://${ext.extId}/vendor/pdfjs/web/viewer.html?file=${encodeURIComponent(srv.url("/sw1.pdf"))}`);
    await waitFor(() => vs.evaluate(() => !!window.PDFViewerApplication?.pdfDocument), { timeout: 20000 });
    await t.check("swap (?file= navigation): totals follow the newly loaded document (6) and cursor is 0", async () => {
      const c = await waitFor(async () => { const x = (await hs.counts("zebra")).zebra; return x && x.count === 6 ? x : null; }, { timeout: 15000, interval: 300 });
      return !!c && c.current === 0;
    });
    const sw3 = await stepExpect(hs, "zebra", "next", l1[0], 1, 6);
    await t.check("swap (?file= navigation): first 'next' is match 1 of 6 (page 1, first mark)", async () => {
      if (!sw3.ok) console.log("  got:", JSON.stringify(sw3));
      return sw3.ok;
    });
    await hs.probe.close();
    await vs.close();

    // ---------- 4. colour-only edit keeps the arrow position; word / whole-word edits restart ----------
    await setStorage(ext, { huemark_terms: mkTerms("zebra"), huemark_options: { enabled: true, wholeWord: false } });
    const vc = await startViewer(ext, srv, "/a.pdf");
    const hc = await handle(ext, vc);
    await waitFor(async () => ((await hc.counts("zebra")).zebra || {}).count === A_TOTAL, { timeout: 15000, interval: 300 });
    for (let i = 0; i < 3; i++) await stepExpect(hc, "zebra", "next", exp[i], i + 1, A_TOTAL);
    await setStorage(ext, { huemark_terms: [{ term: "zebra", color: "#81d4fa" }] }); // popup path: storage write
    await t.check("colour edit: highlights are re-applied with the new colour", async () => !!(await waitFor(() => vc.evaluate(() => {
      const m = document.querySelector("#viewer .textLayer mark.huemark-highlight");
      return !!m && /129,\s*212,\s*250|81d4fa/i.test(getComputedStyle(m).backgroundColor + m.style.cssText);
    }), { timeout: 8000, interval: 200 })));
    const afterColour = (await hc.counts("zebra")).zebra;
    await t.check("colour edit: counter still shows 3 of 14 (position kept)", async () => afterColour.current === 3 && afterColour.count === A_TOTAL);
    const cont = await stepExpect(hc, "zebra", "next", exp[3], 4, A_TOTAL);
    await t.check("colour edit: next press continues at match 4 (page 5), not restarts", async () => {
      if (!cont.ok) console.log("  got:", JSON.stringify(cont));
      return cont.ok;
    });
    await setStorage(ext, { huemark_options: { enabled: true, wholeWord: true } });
    await sleep(1500);
    const counterAfterWW = (await hc.counts("zebra")).zebra;
    const restartWW =await stepExpect(hc, "zebra", "next", exp[0], 1, A_TOTAL);
    await t.check("whole-word toggle: next press restarts at match 1 (page 2), not 5", async () => {
      if (!restartWW.ok) console.log("  counter right after toggle:", JSON.stringify(counterAfterWW), "press result:", JSON.stringify(restartWW));
      return restartWW.ok;
    });
    await stepExpect(hc, "zebra", "next", exp[1], 2, A_TOTAL);
    await setStorage(ext, { huemark_terms: [{ term: "zebr", color: "#81d4fa" }], huemark_options: { enabled: true, wholeWord: false } });
    await waitFor(async () => ((await hc.counts("zebr")).zebr || {}).count === A_TOTAL, { timeout: 15000, interval: 300 });
    const restartWord = await stepExpect(hc, "zebr", "next", exp[0], 1, A_TOTAL);
    await t.check("word edit: next press restarts at match 1 (page 2) under the new word", async () => {
      if (!restartWord.ok) console.log("  got:", JSON.stringify(restartWord));
      return restartWord.ok;
    });
    await hc.probe.close();
    await vc.close();

    // ---------- 5. ?open=1 overlay ----------
    const openUrl = `chrome-extension://${ext.extId}/vendor/pdfjs/web/viewer.html?open=1`;
    const vo = await ext.ctx.newPage();
    await vo.goto(openUrl);
    await t.check("overlay: ?open=1 shows #huemarkChooseBox with the choose button and the link form", async () => !!(await waitFor(async () =>
      (await vo.locator("#huemarkChooseBox").count()) === 1 && (await vo.locator("#huemarkChoosePdf").count()) === 1 &&
      (await vo.locator("#huemarkOpenLink input[type=url]").count()) === 1, { timeout: 10000 })));
    const pagesBefore = ext.ctx.pages().length;
    for (const bad of ["javascript:window.__huemarkPwned=1", "file:///C:/Windows/win.ini", "data:application/pdf;base64,JVBERi0="]) {
      await vo.fill("#huemarkOpenLink input", bad);
      await vo.press("#huemarkOpenLink input", "Enter");
      await sleep(1200);
      await t.check(`overlay: '${bad.split(":")[0]}:' link is rejected (no navigation, overlay stays, nothing loaded)`, async () =>
        vo.url() === openUrl && (await vo.locator("#huemarkChooseBox").count()) === 1 && ext.ctx.pages().length === pagesBefore &&
        !(await vo.evaluate(() => window.__huemarkPwned || !!window.PDFViewerApplication?.pdfDocument)));
    }
    await vo.fill("#huemarkOpenLink input", srv.url("/ov.pdf"));
    await vo.press("#huemarkOpenLink input", "Enter");
    await t.check("overlay: an http link to a PDF loads it in the viewer (?file= set, 2 pages) and the overlay disappears", async () =>
      !!(await waitFor(async () => {
        if (!vo.url().includes("file=" + encodeURIComponent(srv.url("/ov.pdf")))) return false;
        const pc = await vo.evaluate(() => window.PDFViewerApplication?.pagesCount || 0).catch(() => 0);
        return pc === 2 && (await vo.locator("#huemarkChooseBox").count()) === 0;
      }, { timeout: 20000, interval: 300 })));
    await vo.close();

    const vf = await ext.ctx.newPage();
    await vf.goto(openUrl);
    await vf.locator("#huemarkChooseBox").waitFor({ timeout: 10000 });
    await vf.setInputFiles("#fileInput", { name: "chosen.pdf", mimeType: "application/pdf", buffer: FILES["/ov.pdf"].body });
    await t.check("overlay: choosing a file (hidden #fileInput) loads the PDF (2 pages) and the overlay disappears", async () =>
      !!(await waitFor(async () => {
        const pc = await vf.evaluate(() => window.PDFViewerApplication?.pagesCount || 0).catch(() => 0);
        return pc === 2 && (await vf.locator("#huemarkChooseBox").count()) === 0;
      }, { timeout: 20000, interval: 300 })));
    await vf.close();

    // ---------- 6. shortcut command messages ----------
    await setStorage(ext, { huemark_terms: mkTerms("zebra", "lion", "otter"), huemark_options: { enabled: true, wholeWord: false } });
    const vk = await startViewer(ext, srv, "/short.pdf");
    const hk = await handle(ext, vk);
    await waitFor(async () => { const c = await hk.counts("zebra", "lion", "otter"); return c.zebra?.count === 3 && c.lion?.count === 3 && c.otter?.count === 1; }, { timeout: 15000, interval: 300 });
    const cur = async () => { const c = await hk.counts("zebra", "lion", "otter"); return [c.zebra.current, c.lion.current, c.otter.current]; };
    const settled = async (want) => { // converge, then wait to catch a late second application
      await waitFor(async () => JSON.stringify(await cur()) === JSON.stringify(want), { timeout: 8000, interval: 150 });
      await sleep(900);
      return JSON.stringify(await cur()) === JSON.stringify(want);
    };
    const j1 = await hk.send({ type: "huemark:jumpActive", direction: "next" });
    await t.check("jumpActive: callback gets {ok:true} and no lastError", async () => j1.err === null && j1.r && j1.r.ok === true);
    await t.check("jumpActive next moves exactly one match on the active word (zebra 1/3, others untouched)", async () => settled([1, 0, 0]));
    await hk.send({ type: "huemark:jumpActive", direction: "next" });
    await t.check("jumpActive next again: zebra 2 (not 3 - no double apply)", async () => settled([2, 0, 0]));
    await hk.send({ type: "huemark:jumpActive", direction: "prev" });
    await t.check("jumpActive prev moves exactly one back: zebra 1", async () => settled([1, 0, 0]));
    const c1 = await hk.send({ type: "huemark:cycleWord", direction: "next" });
    await t.check("cycleWord: callback gets a response with no lastError", async () => c1.err === null && c1.r && c1.r.ok === true);
    await hk.send({ type: "huemark:jumpActive", direction: "next" });
    await t.check("cycleWord next moved exactly one word: the following jump hits 'lion' (1/3), not 'otter'", async () => settled([1, 1, 0]));
    const c2 = await hk.send({ type: "huemark:cycleWord", direction: "prev" });
    await t.check("cycleWord prev: response ok, no lastError", async () => c2.err === null && c2.r && c2.r.ok === true);
    await hk.send({ type: "huemark:jumpActive", direction: "next" });
    await t.check("cycleWord prev moved exactly one word back: the jump advances 'zebra' to 2, lion stays 1", async () => settled([2, 1, 0]));
    await hk.probe.close();
    await vk.close();
  } finally {
    await ext.close();
    await srv.close();
  }
  process.exit(t.summary() ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
