setTimeout(() => { console.error("suite timeout"); process.exit(3); }, 240000).unref();
// PDFs embedded in a page with the browser's own viewer (<iframe>/<embed>/<object>) have no text to
// highlight. While the tab is on, HueMark swaps in its bundled viewer; switching the tab off puts the
// original element back. Native-PDF frames report themselves (contentType application/pdf).
const { createRunner, waitFor, startServer, launch, setStorage, mkTerms, makePdf, setTabOn } = require("./lib");

const PDF = makePdf([["The heron stands here. Another heron flies."]]);
const page = (inner) => `<!doctype html><body><h1>Page text with a heron</h1>${inner}</body>`;

(async () => {
  const t = createRunner("14-embedded-pdf");
  const srv = await startServer({
    "/a.bin": { type: "application/pdf", body: PDF }, // suffix-less on purpose
    "/b.pdf": { type: "application/pdf", body: PDF },
    "/all": page(`<iframe id="i" src="/a.bin" width="500" height="300"></iframe>
      <embed id="e" type="application/pdf" src="/b.pdf" width="500" height="300">
      <object id="o" type="application/pdf" data="/a.bin?x=1" width="500" height="300"></object>`),
    "/none": page(`<p>No embeds, heron only.</p>`),
  });
  const ext = await launch();
  try {
    await setStorage(ext, { huemark_terms: mkTerms("heron"), huemark_options: { wholeWord: false } });

    // Tab OFF: nothing is touched.
    ext.autoOn = false;
    const p = await ext.ctx.newPage();
    await p.goto(srv.url("/all"));
    await new Promise((r) => setTimeout(r, 3000));
    await t.check("tab OFF: no swapped viewer frames", async () => (await p.locator("iframe[data-huemark-swap]").count()) === 0);
    await t.check("tab OFF: original embeds still visible", async () =>
      p.evaluate(() => ["i", "e", "o"].every((id) => getComputedStyle(document.getElementById(id)).display !== "none")));

    // Switch ON: all three get a bundled viewer.
    await setTabOn(ext, p, true);
    await t.check("tab ON: iframe, embed and object are each swapped", async () =>
      waitFor(async () => (await p.locator("iframe[data-huemark-swap]").count()) === 3, { timeout: 15000 }));
    // The swapped iframes carry no src attribute (the page must not read the extension address);
    // HueMark navigates them, so the viewer URL is visible only to Playwright's frame list.
    await t.check("swapped frames use the bundled viewer", async () => {
      const viewers = () => p.frames().filter((f) => f.url().includes("/vendor/pdfjs/web/viewer.html?file="));
      return (await waitFor(async () => viewers().length === 3, { timeout: 15000 })) &&
        await p.evaluate(() => [...document.querySelectorAll("iframe[data-huemark-swap]")].every((f) => !(f.getAttribute("src") || "").includes("-extension://")));
    });
    await t.check("originals are hidden and swap keeps their size", async () =>
      p.evaluate(() => ["i", "e", "o"].every((id) => getComputedStyle(document.getElementById(id)).display === "none") &&
        // a plain <iframe> carries a 2px default border, so its footprint is 504x304
        [...document.querySelectorAll("iframe[data-huemark-swap]")].every((f) => { const r = f.getBoundingClientRect(); return [500, 504].includes(Math.round(r.width)) && [300, 304].includes(Math.round(r.height)); })));
    await t.check("text inside the embedded PDFs is highlighted", async () =>
      waitFor(async () => {
        const vf = p.frames().filter((f) => f.url().includes("viewer.html"));
        if (vf.length !== 3) return false;
        const counts = await Promise.all(vf.map((f) => f.evaluate(() => document.querySelectorAll("mark.huemark-highlight").length).catch(() => 0)));
        return counts.every((n) => n === 2);
      }, { timeout: 20000, interval: 500 }));

    // Switch OFF: originals come back, swapped frames go.
    await setTabOn(ext, p, false);
    await t.check("tab OFF again: swapped frames removed", async () =>
      waitFor(async () => (await p.locator("iframe[data-huemark-swap]").count()) === 0, { timeout: 8000 }));
    await t.check("tab OFF again: originals visible again", async () =>
      p.evaluate(() => ["i", "e", "o"].every((id) => getComputedStyle(document.getElementById(id)).display !== "none")));

    // And ON once more.
    await setTabOn(ext, p, true);
    await t.check("tab ON again: swapped again", async () =>
      waitFor(async () => (await p.locator("iframe[data-huemark-swap]").count()) === 3, { timeout: 15000 }));

    // Counts and export reach into the swapped viewers (they are ordinary subframes of the page).
    await waitFor(async () => {
      const vf = p.frames().filter((f) => f.url().includes("viewer.html"));
      if (vf.length !== 3) return false;
      const c = await Promise.all(vf.map((f) => f.evaluate(() => document.querySelectorAll("mark.huemark-highlight").length).catch(() => 0)));
      return c.every((n) => n === 2);
    }, { timeout: 20000, interval: 500 });
    const sw = ext.ctx.serviceWorkers()[0];
    const tabId = await require("./lib").tabIdOf(ext, p);
    await t.check("match count for 'heron' includes the embedded PDFs (1 on page + 3x2)", async () =>
      waitFor(async () => {
        const c = await sw.evaluate((id) => new Promise((r) => chrome.tabs.sendMessage(id, { type: "huemark:getCounts", terms: ["heron"] }, { frameId: 0 }, (x) => r(chrome.runtime.lastError ? null : x))), tabId);
        const n = c && c.heron && (c.heron.count ?? c.heron);
        return n === 7;
      }, { timeout: 15000, interval: 500 }));
    await sw.evaluate(async (id) => {
      await chrome.storage.session.remove("huemark_export");
      chrome.tabs.sendMessage(id, { type: "huemark:export", names: ["heron"] }, { frameId: 0 }, () => { void chrome.runtime.lastError; });
    }, tabId);
    const ex = await waitFor(async () => {
      const x = await sw.evaluate(async () => (await chrome.storage.session.get("huemark_export")).huemark_export || null);
      return x && x.state !== "running" ? x : null;
    }, { timeout: 40000, interval: 300 });
    const fr = ex && ex.data ? (ex.data.frames || []) : [];
    if (process.env.DEBUG14) console.log(JSON.stringify(fr.map((f) => ({ url: f.url, n: f.rows.length, hits: f.rows.map((r) => r.hit) }))));
    await t.check("export of the page is ready", async () => ex && ex.state === "ready");
    await t.check("export includes the page's own heron row", async () => ex.data.rows.length === 1);
    await t.check("export includes both heron rows from each of the 3 embedded PDFs", async () =>
      fr.length === 3 && fr.every((f) => f.rows.length === 2));
    await t.check("embedded PDF rows carry the PDF text", async () =>
      fr.every((f) => f.rows.every((r) => /heron/i.test(`${r.before || ""}${r.hit || ""}${r.after || ""}`))));

    // A page without embeds is untouched.
    const q = await ext.ctx.newPage();
    ext.autoOn = true;
    await q.goto(srv.url("/none"));
    await new Promise((r) => setTimeout(r, 1500));
    await t.check("page without embeds: no swapped frames", async () => (await q.locator("iframe[data-huemark-swap]").count()) === 0);
  } finally {
    await ext.close();
    await srv.close();
  }
  process.exit(t.summary() ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
