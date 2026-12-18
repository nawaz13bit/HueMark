setTimeout(() => { console.error("suite timeout"); process.exit(3); }, 480000).unref();
// Automates the parts of the manual TASKLIST items that can run headless:
//   B7  scanned (image-only) PDF -> data.scanned + "scanned" note in the Markdown
//   B14 PDF paragraph mode with realistic, uneven line spacing (the >1.65x line-gap rule)
//   B12 turning the tab OFF while a PDF export runs must not break it; turning ON restores marks
const { createRunner, waitFor, startServer, launch, setStorage, mkTerms, makePdf, tabIdOf, setTabOn, getTabOn } = require("./lib");

// PDF with explicit baselines: lines = [{ y, text }] on one page, 14pt Helvetica.
function makePdfAt(lines) {
  const stream = "BT /F1 14 Tf " + lines.map((l) => `1 0 0 1 60 ${l.y} Tm (${l.text.replace(/[()\\]/g, "\\$&")}) Tj`).join(" ") + " ET";
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [5 0 R] /Count 1 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 3 0 R >> >> >>",
  ];
  let out = "%PDF-1.4\n";
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("") +
    `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, "latin1");
}

// Para A: 3 lines at 20pt pitch. Gap of 30pt (1.5x, below the 1.65x threshold) before para B's first
// line? No: B1/B2 are one paragraph (30pt pitch = still same paragraph). Gap of 50pt (2.5x) starts para C.
const PARAS = makePdfAt([
  { y: 740, text: "Alpha opens the first paragraph here." },
  { y: 720, text: "The heron stands at the water edge." },
  { y: 700, text: "Alpha closes the first paragraph now." },
  { y: 650, text: "Bravo starts a second paragraph after a wide gap." },
  { y: 630, text: "Bravo carries on with ordinary spacing." },
  { y: 608, text: "Charlie sits at a 1.6x pitch, same paragraph as Bravo." }, // gap/line-height 22/14 < 1.65
  { y: 540, text: "Delta is a third paragraph far below." },
]);
const SCANNED = makePdf([[], []]); // two pages, no text objects
const LONG = makePdf(Array.from({ length: 8 }, (_, i) => [`Page ${i + 1} about the heron and its habitat.`, "Filler line of ordinary text."]));

(async () => {
  const t = createRunner("12-manual-gaps");
  const srv = await startServer({
    "/paras.pdf": { type: "application/pdf", body: PARAS },
    "/scanned.pdf": { type: "application/pdf", body: SCANNED },
    "/long.pdf": { type: "application/pdf", body: LONG },
  });
  const ext = await launch();
  try {
    await setStorage(ext, { huemark_terms: mkTerms("heron"), huemark_options: { wholeWord: false } });
    const probe = await ext.ctx.newPage();
    await probe.goto(ext.popupUrl);

    const openPdf = async (route) => {
      const p = await ext.ctx.newPage();
      await p.goto(srv.url(route));
      await waitFor(() => p.url().includes("/vendor/pdfjs/web/viewer.html"), { timeout: 10000 });
      await waitFor(() => p.evaluate(() => document.querySelectorAll("#viewer .textLayer").length >= 1 || !!window.PDFViewerApplication?.pagesCount), { timeout: 15000 });
      await p.bringToFront(); // hidden PDF tabs fail fast while rendering
      return p;
    };
    const runExport = async (page, names) => {
      const id = await tabIdOf(ext, page);
      await probe.evaluate(async (a) => {
        await chrome.storage.session.remove("huemark_export");
        chrome.tabs.sendMessage(a.id, { type: "huemark:export", names: a.names }, { frameId: 0 }, () => { void chrome.runtime.lastError; });
      }, { id, names });
      // 'none'/'failed' are cleared by popup.js on sight; the probe is the popup page, so read quickly.
      return waitFor(async () => {
        const s = (await probe.evaluate(() => chrome.storage.session.get("huemark_export"))).huemark_export;
        return s && s.state !== "running" ? s : null;
      }, { timeout: 40000, interval: 250 });
    };
    const render = (data, names, opts) => probe.evaluate(({ data, names, opts }) => {
      const m = (k) => chrome.i18n.getMessage(k) || "";
      const labels = { title: m("exportMdTitle"), source: m("exportMdSource"), exported: m("exportMdExported"), terms: m("exportMdTerms"),
        matches: m("exportMdMatches"), page: m("exportMdPage"), line: m("exportMdLine"), scanned: m("exportMdScanned"),
        unreadable: m("exportMdUnreadable"), none: m("exportMdNoMatches"), more: m("exportMdMore") };
      return window.__huemarkExport.toMarkdown(data, names, labels, opts);
    }, { data, names, opts });

    // ---- B14: paragraph mode on uneven spacing
    const paras = await openPdf("/paras.pdf");
    await waitFor(() => paras.evaluate(() => document.querySelectorAll("#viewer .textLayer mark.huemark-highlight").length >= 1), { timeout: 15000 });
    const r14 = await runExport(paras, ["heron"]);
    await t.check("B14: export ready with one heron row", async () => r14?.state === "ready" && r14.data.rows.length === 1);
    const para = r14?.data ? await render(r14.data, ["heron"], { mode: "paragraph", club: true }) : "";
    await t.check("B14: paragraph holds the whole first paragraph (lines above and below the hit)", async () =>
      /Alpha\s+opens/.test(para) && /heron/.test(para) && /Alpha closes/.test(para));
    await t.check("B14: paragraph stops at the wide gap (no Bravo/Delta text)", async () => !/Bravo|Delta/.test(para));
    await setStorage(ext, { huemark_terms: mkTerms("bravo") });
    await paras.reload();
    await waitFor(() => paras.url().includes("viewer.html"), { timeout: 10000 });
    await waitFor(() => paras.evaluate(() => document.querySelectorAll("#viewer .textLayer mark.huemark-highlight, #viewer .textLayer span").length >= 1), { timeout: 15000 });
    await setTabOn(ext, paras, true);
    await paras.bringToFront();
    const rb = await runExport(paras, ["bravo"]);
    const parab = rb?.data ? await render(rb.data, ["bravo"], { mode: "paragraph", club: true }) : "";
    if (!/Charlie sits/.test(parab)) console.log("      B14 debug:", JSON.stringify(parab).slice(0, 400));
    await t.check("B14: a 1.5x line pitch stays inside the same paragraph (Charlie joins Bravo)", async () =>
      /Bravo\**\s+starts/.test(parab) && /Charlie sits/.test(parab));
    await t.check("B14: ...but not the paragraph above or below (no Alpha/Delta)", async () => !/Alpha|Delta/.test(parab));
    await paras.close();

    // ---- B7: scanned PDF
    await setStorage(ext, { huemark_terms: mkTerms("heron") });
    const scan = await openPdf("/scanned.pdf");
    await new Promise((r) => setTimeout(r, 1500));
    const r7 = await runExport(scan, ["heron"]);
    await t.check("B7: scanned PDF export is 'ready' (not 'none') with data.scanned=true and no rows", async () =>
      r7?.state === "ready" && r7.data.scanned === true && r7.data.rows.length === 0);
    const md7 = r7?.data ? await render(r7.data, ["heron"], { mode: "snippet", club: false }) : "";
    const scannedMsg = await probe.evaluate(() => chrome.i18n.getMessage("exportMdScanned"));
    await t.check("B7: Markdown carries the localized 'scanned' note", async () => !!scannedMsg && md7.includes(scannedMsg));
    await scan.close();

    // ---- B12: tab OFF mid-export
    await setStorage(ext, { huemark_terms: mkTerms("heron") });
    const long = await openPdf("/long.pdf");
    await waitFor(() => long.evaluate(() => document.querySelectorAll("#viewer .textLayer mark.huemark-highlight").length >= 1), { timeout: 15000 });
    const id = await tabIdOf(ext, long);
    // popup.js (the probe page) clears 'none'/'failed' on sight: park it and drive B12 from the service worker.
    await probe.goto("about:blank");
    const sw = ext.ctx.serviceWorkers()[0];
    await sw.evaluate(async (tid) => {
      await chrome.storage.session.remove("huemark_export");
      chrome.tabs.sendMessage(tid, { type: "huemark:export", names: ["heron"] }, { frameId: 0 }, () => { void chrome.runtime.lastError; });
    }, id);
    const readState = () => sw.evaluate(async () => (await chrome.storage.session.get("huemark_export")).huemark_export || null);
    const running = await waitFor(async () => (await readState())?.state === "running", { timeout: 5000, interval: 50 });
    if (!process.env.CONTROL) await setTabOn(ext, long, false); // CONTROL=1: same flow without the switch-off
    await long.bringToFront();
    const end = await waitFor(async () => {
      const s = await readState();
      return s && s.state !== "running" ? s : null;
    }, { timeout: 40000, interval: 100 });
    if (!end || end.state !== "ready") console.log("      B12 final state:", JSON.stringify(end && { state: end.state, rows: end.data && end.data.rows.length }));
    await t.check("B12: export was running when the tab was switched off", async () => !!running);
    await t.check("B12: export finishes (not stuck 'running') after switching off", async () => !!end);
    await t.check("B12: export result still 'ready' with 8 pages' rows", async () => end?.state === "ready" && end.data.rows.length === 8);
    await t.check("B12: tab reports OFF afterwards", async () => (await getTabOn(ext, long)) === false);
    await setTabOn(ext, long, true);
    await t.check("B12: switching back on restores highlights", async () =>
      !!(await waitFor(() => long.evaluate(() => document.querySelectorAll("#viewer .textLayer mark.huemark-highlight").length >= 1), { timeout: 15000 })));
    await t.check("B12: badge is cleared or a tick (not left on a running state)", async () => {
      const b = await sw.evaluate(() => chrome.action.getBadgeText({}));
      return b === "" || b === "✓";
    });
  } finally {
    await ext.close();
    await srv.close();
  }
  process.exit(t.summary() ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
