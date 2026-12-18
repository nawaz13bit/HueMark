setTimeout(() => { console.error("suite timeout"); process.exit(3); }, 480000).unref();
// Cookie-consent banners (highlighted on the page, but kept out of exports) and pages behind a sign-in
// (cookie session, redirect after POST, client-side login that renders content later, password fields).
const http = require("http");
const { createRunner, waitFor, launch, setStorage, mkTerms, markCount } = require("./lib");

const BODY = `<main><h1>Heron field notes</h1><p>The heron stands in the shallows. A second heron watches from the reeds.</p></main>`;
const page = (title, inner) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${inner}</body></html>`;

const PAGES = {
  // text-pattern banner (no role), fixed overlay
  "/banner-plain": page("Banner plain", `${BODY}<div id="cb" style="position:fixed;bottom:0;left:0;right:0;background:#eee"><p>We use cookies so the heron tracker works. <button>Accept all cookies</button></p></div>`),
  // role=dialog banner
  "/banner-dialog": page("Banner dialog", `${BODY}<div role="dialog" aria-label="Cookie settings"><p>Cookie preferences: heron analytics are optional.</p><button>Manage cookies</button></div>`),
  // aria-modal overlay
  "/banner-modal": page("Banner modal", `${BODY}<div aria-modal="true" class="overlay"><p>Your heron privacy choices. Manage your cookies below.</p></div>`),
  // banner inside an open shadow root (typical consent managers)
  "/banner-shadow": page("Banner shadow", `${BODY}<div id="host"></div><script>
    const r = document.getElementById("host").attachShadow({ mode: "open" });
    r.innerHTML = '<div role="dialog"><p>We use cookies. The heron consent tool needs you to accept all cookies.</p></div>';</script>`),
  // banner that is injected late by script
  "/banner-late": page("Banner late", `${BODY}<script>setTimeout(() => { const d = document.createElement("div"); d.setAttribute("role", "dialog"); d.innerHTML = "<p>We use cookies for heron stats. Accept all cookies.</p>"; document.body.appendChild(d); }, 600);</script>`),
  // article prose that merely mentions cookies must be kept (also inside <article>, so a dialog wrapper is not enough to drop it)
  "/prose": page("Cookie prose", `<article><p>The cookie policy of the heron reserve was rewritten in 2024.</p></article>`),
  // ---- sign-in
  "/login": page("Sign in", `<h1>Sign in to the heron portal</h1>
    <form method="POST" action="/login"><label>Heron username <input name="u" value="heron-user" placeholder="heron"></label>
    <label>Password <input type="password" name="p" value="heron-secret"></label><textarea name="n">heron note</textarea><button>Sign in</button></form>`),
  "/spa-login": page("SPA sign in", `<div id="app"><h1>Welcome</h1><form id="f"><input name="u" placeholder="user"><input type="password" name="p"><button>Sign in</button></form></div>
    <script>document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault();
      setTimeout(() => { document.getElementById("app").innerHTML = "<h2>Dashboard</h2><p>Your heron sightings: one heron today.</p>"; }, 400); });</script>`),
};

(async () => {
  const t = createRunner("13-cookie-signin");
  // Tiny server with a cookie session for /account.
  const server = http.createServer((req, res) => {
    const p = req.url.split("?")[0];
    const loggedIn = /(?:^|;\s*)sid=ok/.test(req.headers.cookie || "");
    if (p === "/login" && req.method === "POST") {
      req.resume();
      res.writeHead(302, { "set-cookie": "sid=ok; Path=/; HttpOnly", location: "/account" });
      res.end();
      return;
    }
    if (p === "/account") {
      if (!loggedIn) { res.writeHead(302, { location: "/login" }); res.end(); return; }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(page("Account", `<h1>Account</h1><p>Member-only heron records: the heron count is 12.</p>`));
      return;
    }
    const body = PAGES[p];
    if (body === undefined) { res.writeHead(404); res.end("nf"); return; }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(body);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const ext = await launch();
  try {
    await setStorage(ext, { huemark_terms: mkTerms("heron"), huemark_options: { wholeWord: false } });
    const probe = await ext.ctx.newPage();
    await probe.goto(ext.popupUrl);
    await probe.goto("about:blank"); // popup.js would clear none/failed export states; read from the service worker
    const sw = ext.ctx.serviceWorkers()[0];

    const exportRows = async (page) => {
      const tabId = await require("./lib").tabIdOf(ext, page);
      await sw.evaluate(async (id) => {
        await chrome.storage.session.remove("huemark_export");
        chrome.tabs.sendMessage(id, { type: "huemark:export", names: ["heron"] }, { frameId: 0 }, () => { void chrome.runtime.lastError; });
      }, tabId);
      const s = await waitFor(async () => {
        const x = await sw.evaluate(async () => (await chrome.storage.session.get("huemark_export")).huemark_export || null);
        return x && x.state !== "running" ? x : null;
      }, { timeout: 20000, interval: 200 });
      const data = s && s.data;
      const all = data ? [...data.rows, ...(data.frames || []).flatMap((f) => f.rows)].filter((r) => !r.aux) : [];
      return { state: s && s.state, text: all.map((r) => `${r.before || ""}${r.hit || ""}${r.after || ""}`).join(" | "), n: all.length };
    };

    // ---- cookie banners
    const banners = [
      ["plain text banner", "/banner-plain", /use cookies|Accept all cookies/i],
      ["role=dialog banner", "/banner-dialog", /Cookie preferences|Manage cookies/i],
      ["aria-modal overlay", "/banner-modal", /privacy choices|Manage your cookies/i],
      ["banner in a shadow root", "/banner-shadow", /consent tool|accept all cookies/i],
      ["late-injected banner", "/banner-late", /for heron stats|Accept all cookies/i],
    ];
    for (const [name, route, bannerRe] of banners) {
      const p = await ext.ctx.newPage();
      await p.goto(base + route);
      if (route === "/banner-late") await new Promise((r) => setTimeout(r, 1200));
      await waitFor(() => markCount(p, "heron"), { timeout: 8000 });
      const onPage = await markCount(p, "heron");
      const out = await exportRows(p);
      await t.check(`${name}: export is ready and keeps the article's own heron text`, async () => out.state === "ready" && /shallows|reeds/.test(out.text));
      await t.check(`${name}: banner text is NOT exported`, async () => !bannerRe.test(out.text));
      if (route !== "/banner-shadow") await t.check(`${name}: page still highlights (banner marks included) - ${onPage} marks`, async () => onPage >= 2);
      await p.close();
    }
    const pr = await ext.ctx.newPage();
    await pr.goto(base + "/prose");
    await waitFor(() => markCount(pr, "heron"));
    const prose = await exportRows(pr);
    await t.check("prose mentioning a cookie policy inside <article> is kept", async () => prose.state === "ready" && /cookie policy of the heron reserve/.test(prose.text));
    await pr.close();

    // ---- sign-in
    const lp = await ext.ctx.newPage();
    await lp.goto(base + "/login");
    await waitFor(() => markCount(lp, "heron"));
    await t.check("login page: heading and label text highlighted", async () => (await markCount(lp, "heron")) >= 2);
    await t.check("login page: nothing highlighted inside inputs, password field or textarea", async () =>
      (await lp.evaluate(() => document.querySelectorAll("form input mark, form textarea mark, form mark.huemark-highlight input").length)) === 0 &&
      (await lp.evaluate(() => document.querySelector("input[type=password]").value)) === "heron-secret" &&
      (await lp.evaluate(() => document.querySelector("input[name=u]").value)) === "heron-user");
    await t.check("login page: form still submits normally (marks do not break the label/input)", async () => {
      await lp.locator("form button").click();
      await lp.waitForURL("**/account", { timeout: 8000 });
      return true;
    });
    await t.check("after sign-in redirect the member-only page is highlighted (tab stays on)", async () =>
      !!(await waitFor(async () => (await markCount(lp, "heron")) >= 2, { timeout: 8000 })));
    const acct = await exportRows(lp);
    await t.check("member-only page exports its content", async () => acct.state === "ready" && /heron count is 12/.test(acct.text));
    await t.check("session cookie never reaches extension storage", async () => {
      const dump = await sw.evaluate(async () => JSON.stringify({ l: await chrome.storage.local.get(null), s: await chrome.storage.session.get(null) }));
      return !/sid=ok|heron-secret/.test(dump);
    });
    await lp.close();

    const sp = await ext.ctx.newPage();
    await sp.goto(base + "/spa-login");
    await sp.waitForLoadState("load");
    await sp.locator("input[name=u]").fill("someone");
    await sp.locator("input[type=password]").fill("heron");
    await t.check("SPA sign-in: typing the term into a password field is not highlighted", async () =>
      (await sp.evaluate(() => document.querySelectorAll("input mark").length)) === 0);
    await sp.locator("form button").click();
    await t.check("SPA sign-in: content rendered after login is highlighted (2 marks)", async () =>
      !!(await waitFor(async () => (await markCount(sp, "heron")) === 2, { timeout: 8000 })));
    const spa = await exportRows(sp);
    await t.check("SPA sign-in: dashboard text exports", async () => spa.state === "ready" && /one heron today/.test(spa.text));
    await sp.close();
  } finally {
    await ext.close();
    await new Promise((r) => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); });
  }
  process.exit(t.summary() ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
