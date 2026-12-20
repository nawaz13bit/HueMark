setTimeout(() => { console.error("suite timeout"); process.exit(3); }, 240000).unref();
// Paste-a-link retry on the ?open=1 overlay, popup regex flag (badregex), risky/broken regex on a page,
// and whole-word CJK boundaries.
const { createRunner, waitFor, startServer, launch, setStorage, mkTerms, markCount, makePdf } = require("./lib");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PAGE_RX = `<!doctype html><html><body><p>aaaa!</p></body></html>`;
const PAGE_CJK = `<!doctype html><html><body><p>私は東京に住んでいます</p><p>concatenate cat</p></body></html>`;

(async () => {
  const t = createRunner("18-link-retry-regex");
  const srv = await startServer({
    "/ok.pdf": { type: "application/pdf", body: makePdf([["Page one body"], ["Page two body"]]) },
    "/notpdf.pdf": "<html><body>this is not a pdf</body></html>",
    "/rx": PAGE_RX,
    "/cjk": PAGE_CJK,
  });
  const ext = await launch();
  try {
    // ---------- A. paste-a-link retry ----------
    const openUrl = `chrome-extension://${ext.extId}/vendor/pdfjs/web/viewer.html?open=1`;
    const vo = await ext.ctx.newPage();
    await vo.goto(openUrl);
    await vo.locator("#huemarkChooseBox").waitFor({ timeout: 10000 });
    await waitFor(() => vo.evaluate(() => !!window.PDFViewerApplication?.initialized), { timeout: 10000 });
    // PDF.js may show its own error dialog on a failed load; close it so it can't block clicks.
    const dismissPdfjsDialog = async () => {
      await vo.evaluate(() => {
        for (const id of ["errorClose", "passwordCancel"]) document.getElementById(id)?.click();
        document.querySelectorAll("dialog[open]").forEach((d) => { try { d.close(); } catch (_) {} });
      }).catch(() => {});
    };
    const errVisible = () => vo.evaluate(() => {
      const e = document.getElementById("huemarkLinkError");
      return !!e && getComputedStyle(e).display !== "none" && e.textContent.trim().length > 0;
    });
    const submit = async (link) => {
      await dismissPdfjsDialog();
      await vo.fill("#huemarkOpenLink input", link);
      await vo.press("#huemarkOpenLink input", "Enter");
    };

    await t.check("link a11y: input and submit button have a non-empty aria-label", async () => {
      const l = await vo.evaluate(() => [
        document.querySelector("#huemarkOpenLink input")?.getAttribute("aria-label") || "",
        document.querySelector("#huemarkOpenLink button")?.getAttribute("aria-label") || "",
      ]);
      return l[0].trim().length > 0 && l[1].trim().length > 0;
    });
    await t.check("link error element is role=alert and hidden before any failure", async () => {
      const r = await vo.evaluate(() => {
        const e = document.getElementById("huemarkLinkError");
        return e && [e.getAttribute("role"), getComputedStyle(e).display];
      });
      return !!r && r[0] === "alert" && r[1] === "none";
    });

    const missing = srv.url("/missing.pdf");
    await submit(missing);
    await t.check("404 link: error appears (role=alert, non-empty text)", async () =>
      !!(await waitFor(errVisible, { timeout: 15000, interval: 200 })));
    await dismissPdfjsDialog();
    await t.check("404 link: overlay stays, typed link kept, URL unchanged (no ?file=), input focused", async () => {
      const s = await vo.evaluate(() => ({
        box: !!document.getElementById("huemarkChooseBox"),
        val: document.querySelector("#huemarkOpenLink input").value,
        focused: document.activeElement === document.querySelector("#huemarkOpenLink input"),
      }));
      return s.box && s.val === missing && s.focused && vo.url() === openUrl;
    });

    const good = srv.url("/ok.pdf");
    await submit(good);
    await t.check("retry with a valid PDF: loads (2 pages), overlay gone, ?file= set", async () =>
      !!(await waitFor(async () => {
        if (!vo.url().includes("file=" + encodeURIComponent(good))) return false;
        const pc = await vo.evaluate(() => window.PDFViewerApplication?.pagesCount || 0).catch(() => 0);
        return pc === 2 && (await vo.locator("#huemarkChooseBox").count()) === 0;
      }, { timeout: 20000, interval: 300 })));
    await t.check("retry success: link error is no longer shown", async () => !(await errVisible()));
    await vo.close();

    const vn = await ext.ctx.newPage();
    await vn.goto(openUrl);
    await vn.locator("#huemarkChooseBox").waitFor({ timeout: 10000 });
    await waitFor(() => vn.evaluate(() => !!window.PDFViewerApplication?.initialized), { timeout: 10000 });
    const notPdf = srv.url("/notpdf.pdf");
    await vn.fill("#huemarkOpenLink input", notPdf);
    await vn.press("#huemarkOpenLink input", "Enter");
    await t.check("non-PDF bytes link: error visible, overlay stays, URL has no ?file=", async () => {
      const shown = await waitFor(() => vn.evaluate(() => {
        const e = document.getElementById("huemarkLinkError");
        return !!e && getComputedStyle(e).display !== "none" && e.textContent.trim().length > 0;
      }), { timeout: 15000, interval: 200 });
      return !!shown && (await vn.locator("#huemarkChooseBox").count()) === 1 && vn.url() === openUrl;
    });
    await vn.close();

    // ---------- B. popup regex flag ----------
    const popup = await ext.ctx.newPage();
    await popup.goto(ext.popupUrl);
    const box = popup.locator(".term-box").first();
    const input = box.locator("input[type=text]");
    const flagged = async (text) => {
      await input.fill(text);
      return popup.evaluate(() => {
        const b = document.querySelector(".term-box");
        return { bad: b.classList.contains("badregex"), title: b.querySelector("input[type=text]").title };
      });
    };
    for (const risky of ["/(a+)+$/", "/(.*)*/", "/([a-z]+)*/", "/(\\w+)+/", "/(unclosed/"]) {
      await t.check(`popup: '${risky}' is flagged badregex with a non-empty title`, async () => {
        const f = await flagged(risky);
        return f.bad && f.title.trim().length > 0;
      });
    }
    for (const fine of ["/(\\w+ )+/", "/(ab)+/", "/colou?r/", "plain", "foo*"]) {
      await t.check(`popup: '${fine}' is NOT flagged`, async () => {
        const f = await flagged(fine);
        return !f.bad && f.title === "";
      });
    }
    await t.check("popup: fixing the text removes the flag and title", async () => {
      const a = await flagged("/(unclosed/");
      const b = await flagged("/(unclosed)/");
      return a.bad && !b.bad && b.title === "";
    });
    await t.check("popup: clearing the text removes the flag and title", async () => {
      const a = await flagged("/(a+)+$/");
      const b = await flagged("");
      return a.bad && !b.bad && b.title === "";
    });
    await input.fill("");
    await sleep(600);
    await popup.close();

    // ---------- B2. risky / broken regex on a page ----------
    await setStorage(ext, { huemark_terms: [], huemark_options: { enabled: true, wholeWord: false } });
    const page = await ext.ctx.newPage();
    await page.goto(srv.url("/rx"));
    await setStorage(ext, { huemark_terms: mkTerms("/(a+)+$/", "aaaa"), huemark_options: { enabled: true, wholeWord: false } });
    const t0 = Date.now();
    await t.check("risky '/(a+)+$/' with a valid 'aaaa' alongside: 'aaaa' highlights quickly, page responsive", async () => {
      const ok = await waitFor(async () => (await markCount(page, "aaaa")) >= 1, { timeout: 5000, interval: 100 });
      const alive = await Promise.race([page.evaluate(() => 1 + 1), sleep(3000).then(() => 0)]);
      return !!ok && alive === 2 && Date.now() - t0 < 8000;
    });
    await t.check("risky '/(a+)+$/' itself highlights nothing", async () => (await markCount(page, "/(a+)+$/")) === 0);
    await setStorage(ext, { huemark_terms: mkTerms("/(unclosed/", "aaaa") });
    await t.check("broken '/(unclosed/' does not stop 'aaaa' from highlighting", async () => {
      const ok = await waitFor(async () => (await markCount(page, "aaaa")) >= 1, { timeout: 5000, interval: 100 });
      return !!ok && (await markCount(page, "/(unclosed/")) === 0;
    });
    await page.close();

    // ---------- C. whole-word CJK ----------
    await setStorage(ext, { huemark_terms: mkTerms("東京", "cat"), huemark_options: { enabled: true, wholeWord: true } });
    const cjk = await ext.ctx.newPage();
    await cjk.goto(srv.url("/cjk"));
    await t.check("whole word + CJK: '東京' inside a sentence highlights exactly 1", async () =>
      !!(await waitFor(async () => (await markCount(cjk, "東京")) === 1, { timeout: 8000 })));
    await t.check("whole word: 'cat' highlights exactly 1 (the standalone one, not 'concatenate')", async () => {
      await sleep(300);
      return (await markCount(cjk, "cat")) === 1;
    });
    await cjk.close();
  } finally {
    await ext.close();
    await srv.close();
  }
  process.exit(t.summary() ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
