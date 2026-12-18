setTimeout(() => { console.error("suite timeout"); process.exit(3); }, 240000).unref();
// PDF mode setting: "ask" (default) shows a dismissable "Open in HueMark?" pill on a PDF the browser's own
// viewer shows and redirects nothing; "auto" redirects to the bundled viewer; "never" leaves PDFs alone.
const { createRunner, waitFor, startServer, launch, setStorage } = require("./lib");

const { makePdf } = require("./lib");
const PDF = makePdf([["The heron stands here."]]);
const VIEWER = "/vendor/pdfjs/web/viewer.html";

(async () => {
  const t = createRunner("15-pdf-mode");
  const srv = await startServer({
    "/doc.pdf": { type: "application/pdf", body: PDF },
    "/get": { type: "application/pdf", body: PDF }, // suffix-less
  });
  const ext = await launch({ pdfMode: "ask" });
  const pill = (p) => p.locator("#huemark-pdf-pill");
  try {
    ext.autoOn = false;

    // ASK: no redirect, a pill appears.
    const p = await ext.ctx.newPage();
    await p.goto(srv.url("/doc.pdf")).catch(() => {});
    await t.check("ask: the pill is offered on the PDF page", async () => waitFor(async () => (await pill(p).count()) === 1, { timeout: 15000 }));
    await t.check("ask: the PDF is not redirected", async () => !p.url().includes(VIEWER));
    await t.check("ask: pill has an Open button and a dismiss button", async () =>
      (await p.locator("#huemark-pdf-pill button.open").count()) === 1 && (await p.locator("#huemark-pdf-pill button.no").count()) === 1);

    // Dismiss removes it, and a reload of the same tab doesn't bring it back.
    await p.locator("#huemark-pdf-pill button.no").click();
    await t.check("ask: dismissing removes the pill", async () => (await pill(p).count()) === 0);
    await p.reload().catch(() => {});
    await new Promise((r) => setTimeout(r, 3000));
    await t.check("ask: a dismissed tab does not get the pill again", async () => (await pill(p).count()) === 0);

    // Open sends the tab to the bundled viewer.
    const p2 = await ext.ctx.newPage();
    await p2.goto(srv.url("/get")).catch(() => {});
    await waitFor(async () => (await pill(p2).count()) === 1, { timeout: 15000 });
    await p2.locator("#huemark-pdf-pill button.open").click();
    await t.check("ask: Open in HueMark loads the bundled viewer", async () =>
      waitFor(() => p2.url().includes(VIEWER) && p2.url().includes("file="), { timeout: 15000 }));

    // NEVER: no pill, no redirect.
    await setStorage(ext, { huemark_pdf_mode: "never" });
    await new Promise((r) => setTimeout(r, 800));
    const p3 = await ext.ctx.newPage();
    await p3.goto(srv.url("/doc.pdf")).catch(() => {});
    await new Promise((r) => setTimeout(r, 3000));
    await t.check("never: no pill and no redirect", async () => (await pill(p3).count()) === 0 && !p3.url().includes(VIEWER));

    // AUTO: redirected straight to the viewer, no pill.
    await setStorage(ext, { huemark_pdf_mode: "auto" });
    await new Promise((r) => setTimeout(r, 800));
    const p4 = await ext.ctx.newPage();
    await p4.goto(srv.url("/doc.pdf")).catch(() => {});
    await t.check("auto: .pdf link is redirected to the bundled viewer", async () => waitFor(() => p4.url().includes(VIEWER), { timeout: 15000 }));
    const p5 = await ext.ctx.newPage();
    await p5.goto(srv.url("/get")).catch(() => {});
    await t.check("auto: suffix-less PDF (by Content-Type) is redirected too", async () => waitFor(() => p5.url().includes(VIEWER), { timeout: 15000 }));

    // A tab that lands on the HueMark viewer starts switched ON; a later switch-off sticks.
    await t.check("viewer tab starts ON without any manual switch", async () =>
      waitFor(async () => (await require("./lib").getTabOn(ext, p4)) === true, { timeout: 10000 }));
    await require("./lib").setTabOn(ext, p4, false);
    await new Promise((r) => setTimeout(r, 1500));
    await t.check("switching that viewer tab off sticks", async () => (await require("./lib").getTabOn(ext, p4)) === false);

    // Back to ASK at runtime: the redirect rules are removed again.
    await setStorage(ext, { huemark_pdf_mode: "ask" });
    await new Promise((r) => setTimeout(r, 800));
    const p6 = await ext.ctx.newPage();
    await p6.goto(srv.url("/doc.pdf")).catch(() => {});
    await new Promise((r) => setTimeout(r, 3000));
    await t.check("switching back to ask stops the redirect", async () => !p6.url().includes(VIEWER));

    // Popup: unset mode shows "ask"; changing the select saves it.
    const sw = ext.ctx.serviceWorkers()[0];
    await sw.evaluate(() => chrome.storage.local.remove("huemark_pdf_mode"));
    const pop = await ext.ctx.newPage();
    await pop.goto(ext.popupUrl);
    await t.check("popup: default PDF mode is Ask", async () => (await pop.locator("#pdfModeSelect").inputValue()) === "ask");
    await t.check("popup: the PDF setting sits in the collapsed PDF help (no extra height)", async () => !(await pop.locator("#pdfModeSelect").isVisible()));
    await pop.locator("details.pdf-help").first().locator("summary").click();
    await pop.locator("#pdfModeSelect").selectOption("auto");
    await t.check("popup: choosing a mode saves it", async () =>
      waitFor(async () => (await sw.evaluate(() => chrome.storage.local.get("huemark_pdf_mode"))).huemark_pdf_mode === "auto", { timeout: 5000 }));
  } finally {
    await ext.close();
    await srv.close();
  }
  process.exit(t.summary() ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
