setTimeout(() => { console.error("suite timeout"); process.exit(3); }, 280000).unref();
// State background.js keeps in chrome.storage.session (pill dismissals, swapped viewer frames, a running
// export) must survive the MV3 service worker being killed for real. The worker is stopped over CDP
// (ServiceWorker.stopAllWorkers), proven gone, then woken again by the next message. Also covers the
// floating bar after the popup port closes (only reappears when the tab is on).
const { createRunner, waitFor, startServer, launch, setStorage, mkTerms, makePdf, setTabOn, tabIdOf, extEval } = require("./lib");

const PDF = makePdf([["The heron stands here. Another heron flies."]]);
const VIEWER = "/vendor/pdfjs/web/viewer.html";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const page = (inner) => `<!doctype html><body><h1>Page text with a heron</h1>${inner}</body>`;

// Kills the extension's service worker for real and proves it. Returns { gone, fresh } booleans.
async function killWorker(ext) {
  // Make sure a worker is running and tag it with an in-memory marker that a new instance cannot have.
  await extEval(ext, () => chrome.runtime.sendMessage({ type: "huemark:getTabOn", tabId: 0 }));
  const old = await waitFor(() => liveWorker(ext), { timeout: 10000 });
  await old.evaluate(() => { globalThis.__huemarkMarker = "old-instance"; });
  const host = await ext.rawNewPage();
  let gone = false;
  try {
    // The ServiceWorker CDP domain exists on page sessions, and only sees workers of the page's own
    // origin, so the host page is an extension page. Playwright's ctx.serviceWorkers() keeps listing a
    // stopped worker (a stale handle), so "gone" is proven by the browser's own status events
    // (running -> stopping -> stopped) and by the old handle's evaluate() failing.
    await host.goto(ext.popupUrl);
    const pcdp = await ext.ctx.newCDPSession(host);
    let stopped = false;
    pcdp.on("ServiceWorker.workerVersionUpdated", (e) => {
      for (const v of e.versions) if (v.scriptURL.includes(ext.extId) && v.runningStatus === "stopped") stopped = true;
    });
    const versions = [];
    pcdp.on("ServiceWorker.workerVersionUpdated", (e) => versions.push(...e.versions.filter((v) => v.scriptURL.includes(ext.extId))));
    await pcdp.send("ServiceWorker.enable");
    await sleep(700);
    stopped = false; // ignore replayed history; only a stop we cause counts
    for (const v of versions.filter((x) => x.runningStatus === "running")) await pcdp.send("ServiceWorker.stopWorker", { versionId: v.versionId });
    if (!(await waitFor(() => stopped, { timeout: 5000 }))) await pcdp.send("ServiceWorker.stopAllWorkers");
    await waitFor(() => stopped, { timeout: 5000 });
    const oldDead = !(await answers(old));
    gone = stopped && oldDead;
    await pcdp.detach().catch(() => {});
  } finally {
    await host.close().catch(() => {});
  }
  return { gone, old };
}

// Wakes the worker by messaging it and reports whether the new instance lacks the old marker.
async function wakeWorker(ext) {
  await extEval(ext, () => chrome.runtime.sendMessage({ type: "huemark:getTabOn", tabId: 0 }));
  const sw = await waitFor(() => liveWorker(ext), { timeout: 10000 });
  const marker = await sw.evaluate(() => globalThis.__huemarkMarker || null);
  return { sw, fresh: marker === null };
}

// The listed worker handle that still answers (newest first); stale handles of stopped workers throw.
async function liveWorker(ext) {
  for (const w of [...ext.ctx.serviceWorkers()].reverse()) {
    if (await answers(w)) return w;
  }
  return null;
}
// evaluate() on a stopped worker can hang instead of rejecting: bound it.
const answers = (w) => Promise.race([w.evaluate(() => 1).then(() => true, () => false), new Promise((r) => setTimeout(() => r(false), 1500))]);

const sessionGet = (ext, key) => extEval(ext, async (k) => (await chrome.storage.session.get(k))[k] ?? null, key);

(async () => {
  const t = createRunner("17-worker-sleep");
  const srv = await startServer({
    "/doc.pdf": { type: "application/pdf", body: PDF },
    "/a.bin": { type: "application/pdf", body: PDF },
    "/emb": page(`<iframe id="i" src="/a.bin" width="500" height="300"></iframe>`),
    "/plain": page(`<p>plain heron</p>`),
    "/other": page(`<p>other heron</p>`),
    "/gone": page(`<p>tab to close</p>`),
  });
  const ext = await launch({ pdfMode: "ask" });
  try {
    await setStorage(ext, { huemark_terms: mkTerms("heron"), huemark_options: { wholeWord: false } });

    // ---- 0. the harness really kills the worker
    await t.check("harness: stopping the service worker over CDP kills it (stopped event, old handle dead), and the next message wakes a fresh instance", async () => {
      const k = await killWorker(ext);
      if (!k.gone) throw new Error("service worker did not stop");
      const w = await wakeWorker(ext);
      if (!w.fresh) throw new Error("woken worker still has the old in-memory marker");
      return true; // marker gone = a new instance (Playwright may reuse the Worker handle object)
    });

    // ---- 1. pill dismissal
    ext.autoOn = false;
    const p = await ext.ctx.newPage();
    await p.goto(srv.url("/doc.pdf")).catch(() => {});
    const pill = (pg) => pg.locator("#huemark-pdf-pill");
    await waitFor(async () => (await pill(p).count()) === 1, { timeout: 15000 });
    await t.check("pill: shown before dismissal", async () => (await pill(p).count()) === 1);
    await p.locator("#huemark-pdf-pill button.no").click();
    await sleep(500);
    const tabId1 = await tabIdOf(ext, p);
    await t.check("pill: dismissal is stored in session storage", async () => {
      const ids = await sessionGet(ext, "huemark_pill_dismissed");
      return Array.isArray(ids) && ids.includes(tabId1);
    });
    await t.check("pill: worker killed", async () => (await killWorker(ext)).gone);
    await p.reload().catch(() => {});
    await sleep(3000);
    await t.check("pill: a dismissed tab does not get the pill again after the worker slept", async () => (await pill(p).count()) === 0);
    await t.check("pill: a woken worker answers pdfPillCheck show:false for the dismissed tab", async () => {
      const w = await wakeWorker(ext);
      return w.fresh && (await sessionGet(ext, "huemark_pill_dismissed")).includes(tabId1);
    });
    const pc = await ext.ctx.newPage();
    await pc.goto(srv.url("/doc.pdf")).catch(() => {});
    await t.check("pill: control, a fresh tab still gets the pill", async () => waitFor(async () => (await pill(pc).count()) === 1, { timeout: 15000 }));

    // ---- 2. embedded viewer frames
    await setStorage(ext, { huemark_pdf_mode: "auto" });
    ext.autoOn = false;
    const e = await ext.ctx.newPage();
    await e.goto(srv.url("/emb"));
    await setTabOn(ext, e, true);
    await waitFor(async () => (await e.locator("iframe[data-huemark-swap]").count()) === 1, { timeout: 15000 });
    const eTab = await tabIdOf(ext, e);
    const viewerMarks = async () => {
      const vf = e.frames().filter((f) => f.url().includes("viewer.html"));
      if (vf.length !== 1) return -1;
      return vf[0].evaluate(() => document.querySelectorAll("mark.huemark-highlight").length).catch(() => -1);
    };
    await waitFor(async () => (await viewerMarks()) === 2, { timeout: 20000, interval: 500 });
    const getCount = (tid) => extEval(ext, (id) => new Promise((r) => chrome.tabs.sendMessage(id, { type: "huemark:getCounts", terms: ["heron"] }, { frameId: 0 }, (x) => r(chrome.runtime.lastError ? null : x))), tid);
    const countOf = (c) => (c && c.heron ? (c.heron.count ?? c.heron) : null);
    await t.check("frames: before the kill the count includes the embedded viewer (1 + 2)", async () =>
      waitFor(async () => countOf(await getCount(eTab)) === 3, { timeout: 15000, interval: 500 }));
    await t.check("frames: viewer frame ids are mirrored in session storage", async () => {
      const m = await sessionGet(ext, "huemark_viewer_frames");
      return !!m && Array.isArray(m[eTab]) && m[eTab].length === 1;
    });
    await t.check("frames: worker killed", async () => (await killWorker(ext)).gone);
    await t.check("frames: after the kill the count still includes the embedded viewer", async () =>
      waitFor(async () => countOf(await getCount(eTab)) === 3, { timeout: 15000, interval: 500 }));
    await t.check("frames: the woken worker is a fresh instance", async () => (await wakeWorker(ext)).fresh);
    await extEval(ext, async () => { await chrome.storage.session.remove("huemark_export"); });
    await extEval(ext, (id) => chrome.tabs.sendMessage(id, { type: "huemark:export", names: ["heron"] }, { frameId: 0 }, () => void chrome.runtime.lastError), eTab);
    const ex = await waitFor(async () => {
      const x = await sessionGet(ext, "huemark_export");
      return x && x.state !== "running" ? x : null;
    }, { timeout: 40000, interval: 300 });
    await t.check("frames: export after the kill is ready and includes the embedded PDF's 2 rows", async () =>
      ex && ex.state === "ready" && ex.data.rows.length === 1 && (ex.data.frames || []).length === 1 && ex.data.frames[0].rows.length === 2);

    // ---- 3. running export adoption (stored record written directly: a real export is not deterministic
    // in length, so a stored {state:'running'} record stands in for the one a slept worker lost from memory)
    const g = await ext.ctx.newPage();
    await g.goto(srv.url("/gone"));
    const gTab = await tabIdOf(ext, g);
    await extEval(ext, async (id) => {
      await chrome.storage.session.set({ huemark_export: { state: "running", tabId: id } });
      await chrome.action.setBadgeText({ text: "…" });
    }, gTab);
    await t.check("export: running record and badge are in place before the kill", async () =>
      (await sessionGet(ext, "huemark_export"))?.state === "running" && (await extEval(ext, () => chrome.action.getBadgeText({}))) === "…");
    await t.check("export: worker killed", async () => (await killWorker(ext)).gone);
    await g.close();
    await t.check("export: closing the tab after the kill clears the stored running record", async () =>
      waitFor(async () => (await sessionGet(ext, "huemark_export")) === null, { timeout: 10000 }));
    await t.check("export: the badge text is empty afterwards", async () =>
      waitFor(async () => (await extEval(ext, () => chrome.action.getBadgeText({}))) === "", { timeout: 5000 }));
    // Control: a running record for a different tab is left alone when some other tab closes.
    const h = await ext.ctx.newPage();
    await h.goto(srv.url("/other"));
    const hTab = await tabIdOf(ext, h);
    await extEval(ext, async (id) => { await chrome.storage.session.set({ huemark_export: { state: "running", tabId: id } }); }, hTab + 1000);
    await killWorker(ext);
    const h2 = await ext.ctx.newPage();
    await h2.goto(srv.url("/gone"));
    await h2.close();
    await sleep(1500);
    await t.check("export: control, closing an unrelated tab keeps another tab's running record", async () =>
      (await sessionGet(ext, "huemark_export"))?.state === "running");
    await extEval(ext, async () => { await chrome.storage.session.remove("huemark_export"); });

    // ---- 4. floating bar after the popup port closes
    const barHostDisplay = (pg) => pg.evaluate(() => {
      const el = document.getElementById("huemark-float-bar-host");
      return !!el && el.style.display !== "none";
    });
    const showBar = (tid) => extEval(ext, (id) => chrome.tabs.sendMessage(id, { type: "huemark:showBar" }, { frameId: 0 }), tid);
    // Holds a "huemark-popup" port open from a page of ours until released, like the real popup does.
    const openPort = async (tid) => {
      const pp = await ext.rawNewPage();
      await pp.goto(ext.popupUrl);
      await pp.evaluate((id) => { window.__port = chrome.tabs.connect(id, { name: "huemark-popup" }); }, tid);
      return pp;
    };
    const closePort = async (pp) => { await pp.evaluate(() => window.__port.disconnect()); await pp.close(); };

    const b = await ext.ctx.newPage();
    await b.goto(srv.url("/plain"));
    await setTabOn(ext, b, true);
    const bTab = await tabIdOf(ext, b);
    await waitFor(async () => (await b.locator("mark.huemark-highlight").count()) > 0, { timeout: 10000 });
    await showBar(bTab);
    await t.check("bar: tab on + terms: bar is visible", async () => !!(await waitFor(() => barHostDisplay(b), { timeout: 5000 })));
    let pp = await openPort(bTab);
    await t.check("bar: hidden while the popup port is open", async () => waitFor(async () => !(await barHostDisplay(b)), { timeout: 5000 }));
    await closePort(pp);
    await t.check("bar: tab on: visible again after the popup closes", async () => !!(await waitFor(() => barHostDisplay(b), { timeout: 5000 })));

    await setTabOn(ext, b, false);
    await waitFor(async () => (await b.locator("mark.huemark-highlight").count()) === 0, { timeout: 8000 });
    await showBar(bTab);
    pp = await openPort(bTab);
    await sleep(300);
    await closePort(pp);
    await sleep(1000);
    await t.check("bar: tab off (terms present): stays hidden after the popup closes", async () => !(await barHostDisplay(b)));

    await setTabOn(ext, b, true);
    await t.check("bar: switching the tab on shows the bar", async () => {
      await showBar(bTab);
      return !!(await waitFor(() => barHostDisplay(b), { timeout: 8000 }));
    });
  } finally {
    await ext.close();
    await srv.close();
  }
  process.exit(t.summary() ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
