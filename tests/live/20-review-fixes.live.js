setTimeout(() => { console.error("suite timeout"); process.exit(3); }, 480000).unref();
// Review fixes: matches split by inline markup (both engines, export), revealed and dynamic text,
// whitespace/quote folding, popup save-on-close and colour assignment, floating bar host while off,
// Bluebook case citation, readable text on highlights.
const { createRunner, waitFor, startServer, launch, setStorage, getStorage, mkTerms, markCount, setTabOn } = require("./lib");

const doc = (body, head = "", title = "Review fixes") =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${head}</head><body>${body}</body></html>`;

const PAGES = {
  "/whole-word": doc(`<p id="after"><b>cat</b>egory</p><p id="before">bob<b>cat</b></p><p id="alone">a <b>cat</b>, here</p>
    <p id="box"><span style="display:inline-block">cat</span>egory</p>`),
  "/busy": doc(`<p id="first">a cat</p><p id="late"></p><div id="spin">x</div>
    <script>window.ticks = 0; setInterval(() => { document.getElementById("spin").style.transform = "rotate(" + (window.ticks++) + "deg)"; }, 50);</script>`),
  // one split match, one plain match, and two look-alikes that must not join across blocks / <br>
  "/split": doc(`<p id="a"><b>annual</b> report</p>
<div>annual</div><div>report</div>
<p>annual<br>report</p>
<p id="b">The annual report again.</p>`),
  // framework hint: two removed marks are enough to switch to the CSS engine
  "/css": doc(`<div data-reactroot><p id="a">The <b>annual</b> report is out.</p><div>annual</div><div>report</div></div>`),
  "/export": doc(`<p>The <b>annual</b> report is out.</p>`),
  "/reveal": doc(`<p>zebra visible</p><p id="byClass" class="off">zebra by class</p><p id="byStyle" style="display:none">zebra by style</p>`,
    "<style>.off{display:none}</style>"),
  "/space": doc(`<p id="nl">annual
report</p><p id="sp">annual     report</p><p id="nbsp">annual&nbsp;report</p>
<p id="dq">She said &ldquo;hello&rdquo; loudly.</p><p id="sq">We don&rsquo;t know.</p>`),
  "/dyn": doc(`<p>zebra first</p><div id="box"></div>`),
  "/case": doc(`<h1>Brown v. Board of Education</h1><p>347 U.S. 483 (1954)</p>
<p>Separate educational facilities are inherently unequal.</p>`, "", "Brown v. Board of Education"),
  "/color": doc(`<p>darkword and lightword</p>`, "<style>body{color:#777} mark{color:#c00}</style>"),
};

async function sendToContentTab(probe, message) {
  return probe.evaluate(async ({ message }) => {
    const self = (await chrome.tabs.getCurrent())?.id;
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (tab.id === self) continue;
      const r = await new Promise((res) => chrome.tabs.sendMessage(tab.id, message, { frameId: 0 }, (x) => res(chrome.runtime.lastError ? undefined : x)));
      if (r !== undefined && r !== null) return { tabId: tab.id, r };
    }
    return null;
  }, { message });
}

async function collectData(probe, names) {
  await probe.evaluate(() => chrome.storage.session.remove("huemark_export"));
  await sendToContentTab(probe, { type: "huemark:export", names });
  const s = await waitFor(async () => {
    const x = (await probe.evaluate(() => chrome.storage.session.get("huemark_export"))).huemark_export;
    return x && x.state !== "running" ? x : null;
  }, { timeout: 30000, interval: 300 });
  return s?.state === "ready" ? s.data : null;
}

function toPlain(probe, data, names, opts) {
  return probe.evaluate(({ data, names, opts }) => {
    const l = new Proxy({}, { get: (_, k) => String(k) }); // label = its own key name
    return {
      plain: window.__huemarkExport.toPlain(data, names, l, opts),
      html: window.__huemarkExport.toHtml(data, names, l, opts),
    };
  }, { data, names, opts });
}

const count = (s, sub) => s.split(sub).length - 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const marksIn = (page, sel) => page.evaluate((s) => [...document.querySelectorAll(`${s} mark.huemark-highlight`)].map((m) => m.textContent), sel);
const rangeTexts = (page) => page.evaluate(() => {
  const out = [];
  for (const [name, h] of CSS.highlights) if (name.startsWith("huemark-t")) for (const r of h) out.push(r.toString());
  return out;
});
const terms = (...names) => ({ huemark_terms: mkTerms(...names), huemark_options: { wholeWord: false } });
const storedTerms = async (ext) => (await getStorage(ext, "huemark_terms")).huemark_terms || [];

(async () => {
  const t = createRunner("20-review-fixes");
  const srv = await startServer(PAGES);
  const ext = await launch();
  try {
    const probe = await ext.ctx.newPage();
    await probe.goto(ext.popupUrl);
    const open = async (route) => {
      const p = await ext.ctx.newPage();
      await p.goto(srv.url(route));
      return p;
    };
    const countOf = async (term) => (await sendToContentTab(probe, { type: "huemark:getCounts", terms: [term] }))?.r?.[term]?.count;
    const jump = async (direction) => (await sendToContentTab(probe, { type: "huemark:jump", term: "annual report", direction }))?.r;

    // ---- 1. split match, <mark> engine
    await setStorage(ext, { huemark_terms: [] });
    const split = await open("/split");
    const original = await split.evaluate(() => document.body.innerHTML);
    await setStorage(ext, terms("annual report"));
    await waitFor(async () => (await marksIn(split, "#b")).length > 0);

    await t.check("split match is painted as several marks covering the whole phrase", async () => {
      const m = await marksIn(split, "#a");
      return m.length === 2 && m.join("") === "annual report";
    });
    await t.check("only continuation marks carry data-huemark-cont", async () =>
      split.evaluate(() => {
        const m = [...document.querySelectorAll("#a mark.huemark-highlight")];
        return m.length === 2 && !m[0].hasAttribute("data-huemark-cont") && m[1].hasAttribute("data-huemark-cont");
      }));
    await t.check("text in separate blocks or across <br> does not join", async () =>
      (await split.evaluate(() => document.querySelectorAll("mark.huemark-highlight").length)) === 3);
    await t.check("split match is counted once (2 matches from 3 marks)", async () => (await countOf("annual report")) === 2);
    await t.check("next/previous treat the split match as one match", async () => {
      const seq = [await jump("next"), await jump("next"), await jump("next"), await jump("prev")];
      const got = seq.map((r) => `${r?.current}/${r?.count}`).join(" ");
      if (got !== "1/2 2/2 1/2 2/2") console.log("   got:", got);
      return got === "1/2 2/2 1/2 2/2";
    });
    await t.check("current-match outline covers every part of the split match", async () => {
      await jump("next"); // back to the first (split) match
      return split.evaluate(() => {
        const m = [...document.querySelectorAll("#a mark.huemark-highlight")];
        return m.length === 2 && m.every((x) => x.style.outlineStyle === "solid") &&
          document.querySelector("#b mark").style.outlineStyle !== "solid";
      });
    });
    await setStorage(ext, { huemark_terms: [] });
    await t.check("clearing restores the original markup and leaves no marks", async () =>
      !!(await waitFor(() => split.evaluate((o) => !document.querySelector("mark.huemark-highlight") && document.body.innerHTML === o, original))));
    await split.close();

    // ---- 2. split match, CSS Custom Highlight engine
    await setStorage(ext, terms("annual report"));
    const css = await open("/css");
    await waitFor(() => markCount(css, "annual report"));
    await css.evaluate(() => {
      for (const m of document.querySelectorAll("mark.huemark-highlight")) m.replaceWith(m.textContent);
    });
    const switched = await waitFor(async () => (await rangeTexts(css)).length > 0 && (await markCount(css)) === 0, { timeout: 8000 });
    await t.check("CSS engine: switched over after the page removed the marks", async () => !!switched);
    await t.check("CSS engine: the split phrase is one highlighted match", async () => {
      const r = await rangeTexts(css);
      if (r.length !== 1) console.log("   ranges:", JSON.stringify(r));
      return r.length === 1 && r[0] === "annual report";
    });
    await t.check("CSS engine: split match is counted once", async () => (await countOf("annual report")) === 1);
    await t.check("CSS engine: export bolds the whole phrase once", async () => {
      const data = await collectData(probe, ["annual report"]);
      const out = await toPlain(probe, data, ["annual report"], { mode: "sentence", preset: "matches" });
      return data.rows.length === 1 && count(out.html, "<b>annual report</b>") === 1 && !out.html.includes("<b>annual</b>");
    });
    await css.close();

    // ---- 3. revealed text
    await setStorage(ext, terms("zebra"));
    const reveal = await open("/reveal");
    await waitFor(() => markCount(reveal, "zebra"));
    await t.check("hidden text is not highlighted before it is shown", async () =>
      (await marksIn(reveal, "#byClass")).length === 0 && (await marksIn(reveal, "#byStyle")).length === 0);
    await reveal.evaluate(() => document.getElementById("byClass").classList.remove("off"));
    await t.check("text revealed by a class change gets highlighted", async () =>
      !!(await waitFor(async () => (await marksIn(reveal, "#byClass")).length === 1)));
    await reveal.evaluate(() => { document.getElementById("byStyle").style.display = "block"; });
    await t.check("text revealed by a style change gets highlighted", async () =>
      !!(await waitFor(async () => (await marksIn(reveal, "#byStyle")).length === 1)));
    await reveal.close();

    // ---- 4. whitespace and curly quotes
    await setStorage(ext, terms("annual report", '"hello"', "don't"));
    const space = await open("/space");
    await waitFor(() => markCount(space));
    for (const [id, what] of [["nl", "a newline"], ["sp", "several spaces"], ["nbsp", "a non-breaking space"]]) {
      await t.check(`phrase matches across ${what}`, async () => {
        const m = await marksIn(space, "#" + id);
        return m.length === 1 && /^annual\s+report$/.test(m[0]);
      });
    }
    await t.check("straight double-quote term matches curly quotes", async () =>
      (await marksIn(space, "#dq")).join("|") === "\u201Chello\u201D");
    await t.check("straight apostrophe term matches a curly apostrophe", async () =>
      (await marksIn(space, "#sq")).join("|") === "don\u2019t");
    await space.close();

    // ---- 7. switched-off tab has no bar host
    ext.autoOn = false;
    await setStorage(ext, terms("zebra"));
    const offTab = await open("/dyn");
    await waitFor(async () => (await countOf("zebra")) !== undefined); // content script is listening
    await sleep(500); // its storage read and first apply are done
    const hasHost = () => offTab.evaluate(() => !!document.getElementById("huemark-float-bar-host"));
    await t.check("switched-off tab has no floating-bar host element", async () => !(await hasHost()));
    await setTabOn(ext, offTab, true);
    await t.check("switching on creates the floating-bar host when terms exist", async () => !!(await waitFor(hasHost)));
    ext.autoOn = true;

    // ---- 8. dynamic text, on then off
    const add = (id) => offTab.evaluate((i) => {
      const p = document.createElement("p");
      p.id = i;
      p.textContent = "zebra added later";
      document.getElementById("box").append(p);
    }, id);
    await waitFor(() => markCount(offTab, "zebra"));
    await add("whileOn");
    await t.check("text added while on is highlighted", async () =>
      !!(await waitFor(async () => (await marksIn(offTab, "#whileOn")).length === 1)));
    await setTabOn(ext, offTab, false);
    await waitFor(async () => (await markCount(offTab)) === 0);
    await add("whileOff");
    await sleep(800); // several times the 150 ms mutation debounce
    await t.check("text added after switching off is not highlighted", async () => (await markCount(offTab)) === 0);
    await offTab.close();

    // ---- 9. export
    await setStorage(ext, terms("annual report"));
    const exp = await open("/export");
    await waitFor(() => markCount(exp, "annual report"));
    const names = ["annual report"];
    const data = await collectData(probe, names);
    await t.check("export of a split match yields one row", async () => data?.rows.length === 1);
    await t.check("export bolds the whole split phrase once", async () => {
      const out = await toPlain(probe, data, names, { mode: "sentence", preset: "matches" });
      return count(out.html, "<b>annual report</b>") === 1 && !out.html.includes("<b>annual</b>") &&
        count(out.plain, "The annual report is out.") === 1;
    });
    await exp.close();

    await setStorage(ext, terms("unequal"));
    const kase = await open("/case");
    await waitFor(() => markCount(kase, "unequal"));
    const cdata = await collectData(probe, ["unequal"]);
    const reference = async (opts) => (await toPlain(probe, cdata, ["unequal"], opts)).plain.split("citeReference")[1] || "";
    await t.check("Bluebook export of a case page gives the case citation", async () => {
      const ref = await reference({ preset: "legal", style: "bluebook" });
      const ok = ref.includes("Brown v. Bd. of Educ., 347 U.S. 483 (1954).");
      if (!ok) console.log("   ref:", ref.trim());
      return ok;
    });
    await t.check("APA export of the same page gives a normal web reference", async () => {
      const ref = await reference({ preset: "citation", style: "apa" });
      const ok = ref.includes("Brown v. Board of Education. (n.d.).") && ref.includes(srv.url("/case")) && !ref.includes("347 U.S.");
      if (!ok) console.log("   ref:", ref.trim());
      return ok;
    });
    await kase.close();

    // ---- 10. readable text colour
    await setStorage(ext, {
      huemark_terms: [{ term: "darkword", color: "#1a237e" }, { term: "lightword", color: "#ffeb3b" }],
      huemark_options: { wholeWord: false },
    });
    const color = await open("/color");
    await waitFor(async () => (await markCount(color)) === 2);
    const brightness = (term) => color.evaluate((k) => {
      const [r, g, b] = getComputedStyle(document.querySelector(`mark[data-huemark-term="${k}"]`)).color.match(/\d+/g).map(Number);
      return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    }, term);
    await t.check("dark highlight gets light text", async () => (await brightness("darkword")) > 0.8);
    await t.check("light highlight gets dark text", async () => (await brightness("lightword")) < 0.2);
    await color.close();

    // ---- 5. popup closed inside the save debounce
    await setStorage(ext, { huemark_terms: [] });
    const quick = await ext.ctx.newPage();
    await quick.goto(ext.popupUrl);
    await quick.locator(".term-box input[type=text]").first().waitFor();
    // Freeze new timers so the 250 ms debounce can never fire: only the close-time flush can save.
    await quick.evaluate(() => { window.setTimeout = () => 0; });
    await quick.locator(".term-box input[type=text]").first().fill("quickterm");
    const before = await storedTerms(ext);
    const closed = quick.waitForEvent("close");
    await quick.close({ runBeforeUnload: true });
    await closed;
    await t.check("term typed just before the popup closes is saved", async () => {
      const after = await waitFor(async () => {
        const s = await storedTerms(ext);
        return s.some((x) => x.term === "quickterm") ? s : null;
      }, { timeout: 3000 });
      return before.length === 0 && !!after;
    });

    // ---- 6. popup colours and regex terms
    const palette = ["#ffeb3b", "#8bc34a", "#4fc3f7"];
    await setStorage(ext, { huemark_terms: ["alpha", "beta", "gamma"].map((term, i) => ({ term, color: palette[i] })) });
    const popup = await ext.ctx.newPage();
    await popup.goto(ext.popupUrl);
    const input = (i) => popup.locator(".term-box input[type=text]").nth(i);
    await waitFor(async () => (await popup.locator(".term-box").count()) === 4);
    await popup.locator(".remove-btn").first().click(); // drop alpha
    await input(2).fill("delta");
    await popup.locator(".add-btn").nth(2).click();
    await input(3).fill("epsilon");
    await t.check("removing then adding terms never gives two terms one colour", async () => {
      const s = await waitFor(async () => {
        const x = await storedTerms(ext);
        return x.length === 4 && x[3].term === "epsilon" ? x : null;
      });
      const colors = s ? s.map((x) => x.color) : [];
      if (new Set(colors).size !== 4) console.log("   stored:", JSON.stringify(s));
      return new Set(colors).size === 4;
    });
    await popup.locator("#clearAllBtn").click();
    await input(0).fill("/\\d+/");
    await popup.locator(".add-btn").nth(0).click();
    await input(1).fill("/\\D+/");
    await t.check("/\\d+/ and /\\D+/ can both be added", async () => {
      const s = await waitFor(async () => {
        const x = await storedTerms(ext);
        return x.length === 2 && x[1].term === "/\\D+/" ? x : null;
      });
      return !!s && s[0].term === "/\\d+/" && (await popup.locator(".term-box.duplicate, .term-box.badregex").count()) === 0;
    });
    await popup.close();

    // ---- whole word next to inline markup; pages that never stop changing ----
    await setStorage(ext, { huemark_terms: mkTerms("cat"), huemark_options: { wholeWord: true } });
    const ww = await ext.ctx.newPage();
    await ww.goto(srv.url("/whole-word"));
    await waitFor(async () => (await marksIn(ww, "#alone")).length === 1);
    await t.check("whole word: not matched where the word runs on across markup", async () =>
      (await marksIn(ww, "#after")).length === 0 && (await marksIn(ww, "#before")).length === 0);
    await t.check("whole word: matched when styled, or next to a separate box", async () =>
      (await marksIn(ww, "#alone")).join() === "cat" && (await marksIn(ww, "#box")).join() === "cat");
    await ww.close();

    const busy = await ext.ctx.newPage();
    await busy.goto(srv.url("/busy"));
    await waitFor(async () => (await marksIn(busy, "#first")).length === 1);
    await busy.evaluate(() => { document.getElementById("late").textContent = "a late cat"; });
    await t.check("new text is highlighted on a page that never stops changing", async () =>
      !!(await waitFor(async () => (await marksIn(busy, "#late")).length === 1, { timeout: 3000 })));
    await t.check("the page really was still changing", async () => {
      const n = await busy.evaluate(() => window.ticks);
      await sleep(300);
      return (await busy.evaluate(() => window.ticks)) > n;
    });
    await busy.close();
  } finally {
    await ext.close();
    await srv.close();
  }
  process.exit(t.summary() ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
