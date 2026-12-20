setTimeout(() => { console.error("suite timeout"); process.exit(3); }, 280000).unref();
// The bundled PDF viewer is web-accessible, so a web page can frame it. It must only run embedded when
// HueMark itself framed it (one-time token), only load http/https/file/blob addresses, and keep its
// address out of the page DOM. Also: star wildcards are bounded, and a message sender that has a tab
// can only switch its OWN tab on/off (it cannot name another tab).
const { createRunner, waitFor, startServer, launch, setStorage, mkTerms, makePdf, setTabOn, getTabOn, tabIdOf, markCount, extEval } = require("./lib");

const PDF = makePdf([["The heron stands here. Another heron flies."]]);
const VIEWER = "/vendor/pdfjs/web/viewer.html";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const page = (inner) => `<!doctype html><body><h1>Page text with a heron</h1>${inner}</body>`;

(async () => {
  const runner = createRunner("19-viewer-gate");
  // The shared runner counts an undefined result as a pass; here only a truthy result is one.
  const t = { check: (label, fn) => runner.check(label, async () => !!(await fn())), summary: () => runner.summary() };
  let extId = "";
  const hits = []; // every request for the test PDF
  const viewerUrl = (srv, q) => `chrome-extension://${extId}${VIEWER}?${q}`;
  const pdfQ = (srv) => `file=${encodeURIComponent(srv.url("/t.bin"))}`;
  const wc = {}; // wildcard pages, filled below
  const srv = await startServer({
    "/t.bin": (req) => { hits.push(req.url); return { type: "application/pdf", body: PDF }; },
    "/a.bin": { type: "application/pdf", body: PDF },
    "/emb": page(`<iframe id="i" src="/a.bin" width="500" height="300"></iframe>`),
    "/plain": page(`<p>plain page</p>`),
    "/wc-ing": `<!doctype html><body><p>${"a".repeat(100000)} ing</p></body>`,
    "/wc-dbl": `<!doctype html><body><p>axxb</p><p>ab</p></body>`,
    "/wc-lit": `<!doctype html><body><p>a*b</p><p>axb</p></body>`,
    "/wc-60": `<!doctype html><body><p>x${"m".repeat(60)}y</p></body>`,
    "/wc-100": `<!doctype html><body><p>x${"m".repeat(100)}y</p></body>`,
    "/frame-none": () => page(`<iframe id="f" src="${viewerUrl(srv, pdfQ(srv))}" width="500" height="300"></iframe>`),
    "/frame-bogus": () => page(`<iframe id="f" src="${viewerUrl(srv, pdfQ(srv) + "&hm=abc")}" width="500" height="300"></iframe>`),
  });
  const ext = await launch();
  extId = ext.extId;
  ext.autoOn = false;
  try {
    await setStorage(ext, { huemark_terms: mkTerms("heron"), huemark_options: { wholeWord: false } });

    const isBlank = (f) => f.evaluate(() => document.documentElement.childElementCount === 0 && !document.querySelector(".page")).catch(() => false);
    const pageCount = (f) => f.evaluate(() => document.querySelectorAll(".page").length).catch(() => 0);
    const viewerFrame = (p) => p.frames().find((f) => f !== p.mainFrame() && f.url().startsWith(`chrome-extension://${extId}${VIEWER}`));

    // ---- 1. framed by a web page: refused
    for (const [route, label] of [["/frame-none", "no token"], ["/frame-bogus", "bogus hm=abc"]]) {
      hits.length = 0;
      const p = await ext.ctx.newPage();
      await p.goto(srv.url(route));
      await t.check(`web page frames the viewer (${label}): the viewer document is blanked`, async () =>
        waitFor(async () => { const f = viewerFrame(p); return f && (await isBlank(f)); }, { timeout: 10000, interval: 300 }));
      await sleep(3000);
      await t.check(`web page frames the viewer (${label}): no page is rendered`, async () => (await pageCount(viewerFrame(p))) === 0);
      await t.check(`web page frames the viewer (${label}): the PDF is never fetched`, async () => hits.length === 0);
      await p.close();
    }

    // ---- 2. top level still works
    hits.length = 0;
    const top = await ext.ctx.newPage();
    await top.goto(viewerUrl(srv, pdfQ(srv)));
    await t.check("top-level viewer with ?file= renders a .page", async () =>
      waitFor(async () => (await pageCount(top)) > 0, { timeout: 20000, interval: 300 }));
    await t.check("top-level viewer fetched the PDF", async () => hits.length > 0);
    await top.close();

    const open = await ext.ctx.newPage();
    await open.goto(viewerUrl(srv, "open=1"));
    await t.check("top-level viewer ?open=1 shows the choose-a-PDF overlay", async () =>
      waitFor(async () => (await open.locator("#huemarkChoosePdf").count()) === 1 && await open.locator("#huemarkChoosePdf").isVisible(), { timeout: 10000 }));
    await open.close();

    // ---- 3. scheme allowlist at top level
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "ftp://x/y.pdf"]) {
      const b = await ext.ctx.newPage();
      let dialog = false;
      b.on("dialog", (d) => { dialog = true; d.dismiss().catch(() => {}); });
      await b.goto(viewerUrl(srv, `file=${encodeURIComponent(bad)}`));
      await sleep(3000);
      await t.check(`top-level viewer refuses file=${bad}`, async () => (await pageCount(b)) === 0 && !dialog);
      await b.close();
    }
    // control: the same viewer accepts file:, blob: and https: schemes only by allowlist; a plain http PDF loaded above.

    // ---- 4. the real swap path
    hits.length = 0;
    const e = await ext.ctx.newPage();
    await e.goto(srv.url("/emb"));
    await setTabOn(ext, e, true);
    await t.check("native PDF frame is swapped for the HueMark viewer", async () =>
      waitFor(async () => (await e.locator("iframe[data-huemark-swap]").count()) === 1, { timeout: 15000 }));
    await t.check("swapped viewer highlights the PDF text", async () =>
      waitFor(async () => { const f = viewerFrame(e); return f && (await f.evaluate(() => document.querySelectorAll("mark.huemark-highlight").length).catch(() => 0)) === 2; }, { timeout: 25000, interval: 500 }));
    await t.check("swapped iframe has no src attribute exposing the extension id", async () =>
      e.evaluate(() => { const s = document.querySelector("iframe[data-huemark-swap]").getAttribute("src"); return s === null || !s.includes("chrome-extension://"); }));
    const vf = viewerFrame(e);
    const swappedUrl = vf ? vf.url() : "";
    const token = new URL(swappedUrl || "http://x/").searchParams.get("hm");
    await t.check("swapped viewer's navigated URL carries a token", async () => !!token);
    await e.evaluate((u) => {
      const f = document.createElement("iframe");
      f.id = "reuse"; f.width = 500; f.height = 300; f.src = u;
      document.body.appendChild(f);
    }, swappedUrl.split("#")[0]);
    const reuseFrame = async () => (await e.locator("#reuse").elementHandle()).contentFrame();
    await t.check("reusing the same hm token in a second iframe: viewer is blanked", async () =>
      waitFor(async () => { const f = await reuseFrame(); return f && f.url().includes("hm=") && (await isBlank(f)); }, { timeout: 10000, interval: 300 }));
    await t.check("the original swapped viewer is still rendered after the reuse attempt", async () => (await pageCount(viewerFrame(e))) > 0 || (await viewerFrame(e).evaluate(() => document.documentElement.childElementCount)) > 0);
    await e.close();

    // ---- 5. wildcards
    const probe = async (route, term) => {
      await setStorage(ext, { huemark_terms: mkTerms(term), huemark_options: { wholeWord: false } });
      const p = await ext.ctx.newPage();
      await p.goto(srv.url(route));
      await setTabOn(ext, p, true);
      const t0 = Date.now();
      const n = await waitFor(async () => (await markCount(p, "")) || 0, { timeout: 6000, interval: 200 });
      const ms = Date.now() - t0;
      await sleep(800); // let a late over-match show up
      const total = await markCount(p, "");
      const alive = await Promise.race([p.evaluate(() => 1), sleep(3000).then(() => 0)]);
      await p.close();
      return { n: total, first: n, ms, alive };
    };
    const ing = await probe("/wc-ing", "*ing");
    await t.check("'*ing' on a 100000-letter run + ' ing': finishes in a few seconds, page stays responsive", async () => ing.alive === 1 && ing.ms < 6000);
    await t.check("'*ing' matches the trailing 'ing'", async () => ing.n >= 1);
    const dbl = await probe("/wc-dbl", "a**b");
    await t.check("'a**b' matches both 'axxb' and 'ab' (like 'a*b')", async () => dbl.n === 2);
    const single = await probe("/wc-dbl", "a*b");
    await t.check("'a*b' gives the same count as 'a**b'", async () => single.n === dbl.n);
    const lit = await probe("/wc-lit", "a\\*b");
    await t.check("'a\\*b' matches the literal star only", async () => lit.n === 1);
    const s60 = await probe("/wc-60", "x*y");
    await t.check("'x*y' matches x + 60 letters + y", async () => s60.n === 1);
    const s100 = await probe("/wc-100", "x*y");
    await t.check("'x*y' does not match x + 100 letters + y (a star spans at most 64)", async () => s100.n === 0);

    // ---- 6. a sender with a tab cannot name another tab
    await setStorage(ext, { huemark_terms: mkTerms("heron"), huemark_options: { wholeWord: false } });
    const a = await ext.ctx.newPage();
    await a.goto(srv.url("/plain"));
    const aId = (await setTabOn(ext, a, true)).tabId;
    await t.check("tab A starts on", async () => await getTabOn(ext, aId));
    // The HueMark viewer opened as a tab stands in for a content script: its messages carry sender.tab
    // and a sender.url that is not the popup. (The popup page itself may name a tab; see lib.js.)
    const sender = await ext.rawNewPage();
    await sender.goto(viewerUrl(srv, "open=1"));
    const r1 = await sender.evaluate((id) => chrome.runtime.sendMessage({ type: "huemark:setTabOn", tabId: id, on: false }), aId);
    const sId = await sender.evaluate(async () => (await chrome.tabs.getCurrent()).id);
    await t.check("setTabOn naming tab A from another tab leaves tab A on", async () => await getTabOn(ext, aId));
    await t.check("the reply refers to the sender's own tab, not tab A", async () => r1 && r1.tabId === sId && r1.tabId !== aId);
    const r2 = await sender.evaluate((id) => chrome.runtime.sendMessage({ type: "huemark:setTabOn", tabId: id, on: true }), aId);
    await t.check("setTabOn(on:true) naming tab A switches the sender's own tab on", async () => r2 && r2.tabId === sId && r2.on === true && (await getTabOn(ext, sId)));
    await t.check("...and tab A is still on", async () => await getTabOn(ext, aId));
    await sender.evaluate((id) => chrome.runtime.sendMessage({ type: "huemark:setTabOn", tabId: id, on: false }), aId);
    await t.check("then on:false from the sender switches only the sender's tab off", async () => !(await getTabOn(ext, sId)) && (await getTabOn(ext, aId)));
    await sender.close();
  } finally {
    await ext.close();
    await srv.close();
  }
  process.exit(t.summary() ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
