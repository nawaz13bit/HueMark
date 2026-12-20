chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.local.get(["huemark_terms", "huemark_options"]);
  if (!existing.huemark_terms) {
    await chrome.storage.local.set({
      huemark_terms: [],
      huemark_options: { wholeWord: false }
    });
  }
});

// Per-tab on/off. Every tab starts OFF; the set of tab ids switched on lives only in session storage
// (memory, never disk) and holds no URLs, hostnames or titles. If session storage is missing the set
// is kept in this worker's memory only - it is never written to chrome.storage.local.
const TABS_ON_KEY = "huemark_tabs_on";
const tabsStore = chrome.storage.session || null;
let tabsOnMemory = [];
let tabsOnQueue = Promise.resolve();

async function readTabsOn() {
  if (!tabsStore) return tabsOnMemory;
  const v = (await tabsStore.get(TABS_ON_KEY))[TABS_ON_KEY];
  return Array.isArray(v) ? v : [];
}

// Serialised read-modify-write so two quick changes can't overwrite each other.
function updateTabsOn(fn) {
  const run = tabsOnQueue.then(async () => {
    const next = fn(await readTabsOn());
    if (tabsStore) await tabsStore.set({ [TABS_ON_KEY]: next });
    else tabsOnMemory = next;
    return next;
  });
  tabsOnQueue = run.catch(() => {});
  return run;
}

async function isTabOn(tabId) {
  await tabsOnQueue;
  return (await readTabsOn()).includes(tabId);
}

async function setTabOn(tabId, on) {
  if (typeof tabId !== "number") return false;
  await updateTabsOn((list) => {
    const has = list.includes(tabId);
    if (on && !has) return [...list, tabId];
    if (!on && has) return list.filter((id) => id !== tabId);
    return list;
  });
  updateTabTitle(tabId, on);
  // Every frame in the tab (iframes, the PDF viewer) re-applies its own highlights.
  chrome.tabs.sendMessage(tabId, { type: "huemark:tabOn", on }, () => void chrome.runtime.lastError);
  return on;
}

// Chrome drops tab-specific action properties when a tab navigates, so a tab that is still switched
// on would fall back to the "off" tooltip. Put the "on" one back once the new page starts loading.
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status !== "loading") return;
  isTabOn(tabId).then((on) => { if (on) updateTabTitle(tabId, true); }, () => {});
});

function updateTabTitle(tabId, on) {
  try {
    chrome.action.setTitle({
      tabId,
      title: chrome.i18n.getMessage(on ? "actionTitleOn" : "actionTitle")
    }, () => void chrome.runtime.lastError);
  } catch (e) { /* tab already gone */ }
}

// Right-click "add selection to HueMark". Mirrors popup.js's palettes and
// 6-term cap; the new term gets the first palette color no term uses yet.
const CONTEXT_MENU_ID = "huemark-add-selection";
const MAX_TERMS = 6;
const MAX_SELECTION_LENGTH = 200;
const STANDARD_PALETTE = ["#ffeb3b", "#8bc34a", "#4fc3f7", "#f48fb1", "#ffab40", "#ce93d8"];
const COLORBLIND_PALETTE = ["#E69F00", "#56B4E9", "#009E73", "#F0E442", "#D55E00", "#CC79A7"];

function createContextMenu() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: CONTEXT_MENU_ID,
      title: chrome.i18n.getMessage("contextMenuAdd"),
      contexts: ["selection"]
    });
  });
}

chrome.runtime.onInstalled.addListener(createContextMenu);
chrome.runtime.onStartup.addListener(createContextMenu);

// Terms treat * ? \ and a /.../ wrapper as syntax, so a selection containing
// them must be escaped to stay the literal text the user selected.
function selectionToTerm(raw) {
  const text = raw.trim().replace(/\s+/g, " ").slice(0, MAX_SELECTION_LENGTH).trim();
  if (!text) return "";
  return text.replace(/[\\*?]/g, "\\$&").replace(/^\/(.+)\/$/, "\\/$1\\/");
}

let badgeHandle = null;
function flashBadge(text) {
  chrome.action.setBadgeText({ text });
  clearTimeout(badgeHandle);
  badgeHandle = setTimeout(() => chrome.action.setBadgeText({ text: "" }), 2500);
}

// A running or finished export outlives the popup that started it: the popup
// reads this on open and offers the copy (a clipboard write needs a click).
// Session storage keeps the match text off disk where the browser has it.
const EXPORT_KEY = "huemark_export";
const exportStore = chrome.storage.session || chrome.storage.local;
function setExportBadge(text, color) {
  clearTimeout(badgeHandle);
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setBadgeText({ text });
}

// Tabs with an export in flight. Updated synchronously on begin/done so the async storage read in the
// handlers below can't delete a result that finished while they were awaiting (check-then-act race).
const runningExports = new Set();
// If the worker slept mid-export the Set is empty although storage still says "running". Until this
// worker itself starts an export, the stored record is the truth, so adopt it.
let exportStartedThisLife = false;
async function adoptStoredExport(tabId) {
  if (runningExports.has(tabId) || exportStartedThisLife) return;
  const stored = (await exportStore.get(EXPORT_KEY))[EXPORT_KEY];
  if (stored?.state === "running" && stored.tabId === tabId && !exportStartedThisLife) runningExports.add(tabId);
}

async function abandonExport(tabId) {
  await adoptStoredExport(tabId);
  if (!runningExports.has(tabId)) return;
  const stored = (await exportStore.get(EXPORT_KEY))[EXPORT_KEY];
  if (!runningExports.has(tabId)) return; // finished while we were reading
  if (stored?.state === "running" && stored.tabId === tabId) {
    runningExports.delete(tabId);
    exportStore.remove(EXPORT_KEY);
    chrome.action.setBadgeText({ text: "" });
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  abandonExport(tabId);
  updateTabsOn((list) => (list.includes(tabId) ? list.filter((id) => id !== tabId) : list)).catch(() => {});
});

// A reload or navigation kills the collecting page script: don't leave the popup on "Working".
chrome.tabs.onUpdated.addListener(async (tabId, change) => {
  if (change.status !== "loading") return;
  await adoptStoredExport(tabId);
  if (!runningExports.has(tabId)) return;
  // PDF.js sets location.hash on every page step, which fires "loading" without reloading the page.
  // Give a real navigation time to replace the page script, then ask whether the collector is still alive.
  setTimeout(() => {
    if (!runningExports.has(tabId)) return;
    chrome.tabs.sendMessage(tabId, { type: "huemark:exportAlive" }, { frameId: 0 }, (r) => {
      void chrome.runtime.lastError;
      if (!r || !r.running) abandonExport(tabId);
    });
  }, 1200);
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== CONTEXT_MENU_ID || !info.selectionText) return;
  const term = selectionToTerm(info.selectionText);
  if (!term) return;
  // Adding a term from a page means the user wants it highlighted there.
  if (tab?.id != null) await setTabOn(tab.id, true);

  const data = await chrome.storage.local.get(["huemark_terms", "huemark_options"]);
  const terms = data.huemark_terms || [];
  const filled = terms.filter((t) => t.term && t.term.trim());
  if (filled.some((t) => t.term.trim().toLowerCase() === term.toLowerCase())) return; // already highlighted
  if (filled.length >= MAX_TERMS) {
    flashBadge("!");
    return;
  }

  const palette = data.huemark_options?.colorblind ? COLORBLIND_PALETTE : STANDARD_PALETTE;
  const used = new Set(filled.map((t) => t.color.toLowerCase()));
  const color = palette.find((c) => !used.has(c.toLowerCase())) || palette[filled.length % palette.length];
  await chrome.storage.local.set({ huemark_terms: [...filled, { term, color }] });
});

// Redirect top-level navigation to a .pdf URL into HueMark's own bundled
// PDF.js viewer instead of the browser's built-in one, so highlighter.js/
// content.js can run against a real text layer we control. The browser's
// native viewer lives at an origin no third-party extension can inject
// into, so redirecting to an extension-owned viewer page is the only
// architecture that works (same approach pdf.js's own Chrome extension
// uses). The extension id isn't known until runtime (no "key" pinned in
// manifest.json), so the rule is registered dynamically rather than
// shipped as a static declarative_net_request ruleset. Firefox supports
// the same regexSubstitution dynamic-rule redirect syntax as Chrome, so
// this runs on both.
const PDF_REDIRECT_RULE_ID = 1;
// arXiv serves PDFs at /pdf/<id> with no .pdf suffix, which the generic rule can't see.
const ARXIV_PDF_RULE_ID = 2;

// What happens when a PDF opens in the browser's own viewer: "ask" (default) shows a dismissable
// "Open in HueMark?" pill on the PDF page, "auto" sends it straight to the HueMark viewer, "never"
// leaves PDFs alone. Only the redirects below depend on it; the popup's own viewer picker always works.
const PDF_MODE_KEY = "huemark_pdf_mode";
// Dismissed tab ids live in storage.session so a sleeping background worker doesn't bring the pill back.
const PILL_DISMISSED_KEY = "huemark_pill_dismissed";
async function pillDismissedIds() {
  try { return (await chrome.storage.session.get(PILL_DISMISSED_KEY))[PILL_DISMISSED_KEY] || []; } catch { return []; }
}
async function dismissPill(tabId) {
  const ids = await pillDismissedIds();
  if (!ids.includes(tabId)) await chrome.storage.session.set({ [PILL_DISMISSED_KEY]: [...ids, tabId] }).catch(() => {});
}
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const ids = await pillDismissedIds();
  if (ids.includes(tabId)) await chrome.storage.session.set({ [PILL_DISMISSED_KEY]: ids.filter((i) => i !== tabId) }).catch(() => {});
});
async function getPdfMode() {
  try {
    const d = await chrome.storage.local.get(PDF_MODE_KEY);
    return ["auto", "ask", "never"].includes(d[PDF_MODE_KEY]) ? d[PDF_MODE_KEY] : "ask";
  } catch (_) {
    return "ask";
  }
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[PDF_MODE_KEY]) setupPdfRedirect();
});

async function setupPdfRedirect() {
  const viewerUrl = chrome.runtime.getURL("vendor/pdfjs/web/viewer.html");
  try {
    if ((await getPdfMode()) !== "auto") {
      await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [PDF_REDIRECT_RULE_ID, ARXIV_PDF_RULE_ID] });
      return;
    }
    await registerPdfRedirectRule(viewerUrl);
  } catch (err) {
    // Chrome rejects a bad regexSubstitution/condition at registration time -
    // surface it instead of letting the redirect silently never happen.
    console.error("HueMark: failed to register PDF redirect rule", err);
  }
}

async function registerPdfRedirectRule(viewerUrl) {
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [PDF_REDIRECT_RULE_ID, ARXIV_PDF_RULE_ID],
    addRules: [
      {
        id: ARXIV_PDF_RULE_ID,
        priority: 1,
        action: { type: "redirect", redirect: { regexSubstitution: `${viewerUrl}?file=\\0` } },
        condition: {
          // new-style (2101.00001, 2101.00001v2) and old-style (hep-th/9901001) ids
          regexFilter: "^https://(www\\.)?arxiv\\.org/pdf/[A-Za-z.\\-]*/?[0-9]{4,7}(\\.[0-9]{4,5})?(v[0-9]+)?(\\?[^#]*)?(#.*)?$",
          resourceTypes: ["main_frame"]
        }
      },
      {
        id: PDF_REDIRECT_RULE_ID,
        priority: 1,
        action: {
          type: "redirect",
          // \0 = the entire matched (original) URL, per DNR's regexSubstitution
          // syntax - not URL-encoded, so a PDF URL containing its own "&" or
          // "#" in the query string can confuse the viewer's ?file= parsing.
          // Same known limitation as pdf.js's own extension; not worth a
          // background round-trip through tabs.update just to encodeURIComponent it.
          redirect: { regexSubstitution: `${viewerUrl}?file=\\0` }
        },
        condition: {
          // file:// is deliberately excluded here - declarativeNetRequest has
          // a known bug/limitation where redirect rules don't fire for
          // file:// requests (they have no "origin" for DNR's matcher), even
          // with "Allow access to file URLs" granted. Local PDFs are handled
          // separately below via chrome.tabs.onUpdated + chrome.tabs.update,
          // which works because it operates on the tab, not the request.
          regexFilter: "^https?://.*\\.pdf(\\?[^#]*)?(#.*)?$",
          resourceTypes: ["main_frame"]
        }
      }
    ]
  });
}

chrome.runtime.onInstalled.addListener(setupPdfRedirect);
chrome.runtime.onStartup.addListener(setupPdfRedirect);
// Also re-register whenever the worker spins up (idempotent: remove + add). An unpacked
// reload, a cleared rule store or a missed onInstalled would otherwise leave PDFs opening
// in the browser's own viewer until the next browser restart.
setupPdfRedirect();

// The rules above only see the URL, so a PDF served without a .pdf suffix
// (/download?id=5, /files/abc) would open in the browser's own viewer. Catch
// those by what the server says it is: once the response headers of a top-level
// navigation arrive, a Content-Type of application/pdf sends the tab to the
// HueMark viewer. Non-blocking (works the same on Chrome and Firefox); the
// navigation is cancelled by the tabs.update, so the native viewer never renders.
// Attachments (Content-Disposition: attachment) are real downloads - leave them.
chrome.webRequest.onHeadersReceived.addListener(
  async (details) => {
    if (details.frameId !== 0 || details.tabId < 0 || details.statusCode >= 300) return;
    if (details.method && details.method !== "GET") return;
    let type = "";
    let disposition = "";
    for (const h of details.responseHeaders || []) {
      const name = h.name.toLowerCase();
      if (name === "content-type") type = (h.value || "").toLowerCase();
      else if (name === "content-disposition") disposition = (h.value || "").toLowerCase();
    }
    if (!/^application\/(x-)?pdf\b/.test(type) || /^\s*attachment/.test(disposition)) return;
    if ((await getPdfMode()) !== "auto") return;
    const viewerUrl = chrome.runtime.getURL("vendor/pdfjs/web/viewer.html");
    chrome.tabs.update(details.tabId, { url: `${viewerUrl}?file=${encodeURIComponent(details.url)}` });
  },
  { urls: ["http://*/*", "https://*/*"], types: ["main_frame"] },
  ["responseHeaders"]
);

// declarativeNetRequest can't redirect file:// navigations (see comment
// above), so local PDFs are caught here instead: watch for a tab finishing
// navigation to a local .pdf, then redirect it with the tabs API. Only fires
// once "Allow access to file URLs" is granted for HueMark, since that's what
// lets tab.url actually be populated with a file:// value at all.
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  // act once per navigation (the URL change or the start of loading), not on every later status event
  if (!changeInfo.url && changeInfo.status !== "loading") return;
  const url = changeInfo.url || tab.url;
  if (!url || !/^file:\/\/.*\.pdf(\?.*)?$/i.test(url)) return;
  if ((await getPdfMode()) !== "auto") return;
  const viewerUrl = chrome.runtime.getURL("vendor/pdfjs/web/viewer.html");
  chrome.tabs.update(tabId, { url: `${viewerUrl}?file=${encodeURIComponent(url)}` });
});

// Opening HueMark's own viewer is a choice to use HueMark on that PDF, so the tab starts switched on.
// Done once per tab: a later switch-off in that tab is respected. Only tab ids are kept, never URLs.
// The viewer page announces itself (content.js); the record survives a sleeping background worker.
const VIEWER_SEEN_KEY = "huemark_viewer_seen";
const SWAP_TOKENS_KEY = "huemark_swap_tokens";
// Serialised read-modify-write of the token map: fn(tokens) returns [newTokens, result].
let swapTokenChain = Promise.resolve();
function withSwapTokens(fn) {
  const run = swapTokenChain.then(async () => {
    const d = await chrome.storage.session.get(SWAP_TOKENS_KEY);
    const [next, result] = fn(d[SWAP_TOKENS_KEY] || {});
    await chrome.storage.session.set({ [SWAP_TOKENS_KEY]: next });
    return result;
  });
  swapTokenChain = run.catch(() => {});
  return run;
}
async function viewerOpened(tabId) {
  const d = await chrome.storage.session.get(VIEWER_SEEN_KEY);
  const seen = d[VIEWER_SEEN_KEY] || [];
  if (seen.includes(tabId)) return;
  await chrome.storage.session.set({ [VIEWER_SEEN_KEY]: [...seen, tabId] });
  await setTabOn(tabId, true);
}
chrome.tabs.onRemoved.addListener(async (tabId) => {
  try {
    const d = await chrome.storage.session.get(VIEWER_SEEN_KEY);
    const seen = d[VIEWER_SEEN_KEY] || [];
    if (seen.includes(tabId)) await chrome.storage.session.set({ [VIEWER_SEEN_KEY]: seen.filter((id) => id !== tabId) });
  } catch (_) {}
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "huemark:getTabOn" || message?.type === "huemark:setTabOn") {
    // Only the popup page may name a tab (it is not a tab in the toolbar, but is when opened as one);
    // a content script, on a web page or in the viewer, always means its own tab.
    const fromPopup = (sender.url || "").startsWith(chrome.runtime.getURL("src/popup.html"));
    const tabId = fromPopup && typeof message.tabId === "number" ? message.tabId : sender.tab?.id;
    if (sender.tab && sender.frameId > 0 && (sender.url || "").startsWith(chrome.runtime.getURL("vendor/pdfjs/web/viewer.html"))) {
      const tid = sender.tab.id, fid = sender.frameId;
      loadViewerFrames().then(() => {
        if (!viewerFrames.has(tid)) viewerFrames.set(tid, new Set());
        if (!viewerFrames.get(tid).has(fid)) { viewerFrames.get(tid).add(fid); saveViewerFrames(); }
      });
    }
    const p = message.type === "huemark:setTabOn" ? setTabOn(tabId, !!message.on) : isTabOn(tabId);
    p.then((on) => sendResponse({ on: !!on, tabId }), () => sendResponse({ on: false, tabId }));
    return true;
  }
  // The "Open in HueMark?" pill on a native PDF page (content.js). Per-tab dismissal keeps only tab
  // ids (in session storage), never URLs.
  if (message?.type === "huemark:viewerOpened" && sender.tab && sender.frameId === 0) {
    viewerOpened(sender.tab.id).then(() => sendResponse({}), () => sendResponse({}));
    return true;
  }
  if (message?.type === "huemark:pdfPillCheck" && sender.tab) {
    Promise.all([getPdfMode(), pillDismissedIds()]).then(([mode, dismissed]) => sendResponse({ show: mode === "ask" && !dismissed.includes(sender.tab.id) }));
    return true;
  }
  if (message?.type === "huemark:pdfPillDismiss" && sender.tab) {
    dismissPill(sender.tab.id);
    return;
  }
  if (message?.type === "huemark:pdfPillOpen" && sender.tab && typeof message.url === "string" && /^(https?|file):/i.test(message.url)) {
    chrome.tabs.update(sender.tab.id, { url: `${chrome.runtime.getURL("vendor/pdfjs/web/viewer.html")}?file=${encodeURIComponent(message.url)}` });
    return;
  }
  // One-time tokens for a viewer HueMark frames into a page (content.js swapNativePdf). The viewer
  // redeems its token here before loading; without one it refuses to run embedded, so a web page
  // cannot frame the (web-accessible) viewer on a URL of its choosing. Kept in session storage so
  // they survive the worker sleeping, and they expire after a minute.
  if (message?.type === "huemark:swapToken" && sender.tab) {
    const token = crypto.randomUUID();
    const now = Date.now();
    withSwapTokens((tokens) => {
      const live = Object.fromEntries(Object.entries(tokens).filter(([, t]) => now - t < 60000));
      live[token] = now;
      return [live, null];
    }).then(() => sendResponse({ token }), () => sendResponse({}));
    return true;
  }
  if (message?.type === "huemark:viewerCheck" && sender.tab && typeof message.token === "string" && (sender.url || "").startsWith(chrome.runtime.getURL("vendor/pdfjs/web/viewer.html"))) {
    withSwapTokens((tokens) => {
      const t = tokens[message.token];
      const ok = typeof t === "number" && Date.now() - t < 60000;
      delete tokens[message.token];
      return [tokens, ok];
    }).then((ok) => sendResponse({ ok }), () => sendResponse({ ok: false }));
    return true;
  }
  if (message?.type === "huemark:nativePdfFrame" &&sender.tab && typeof message.url === "string") {
    // A frame holds a PDF drawn by the browser's own viewer: let every frame of the tab know,
    // so the one embedding it can swap in the bundled viewer (content.js swapNativePdf).
    chrome.tabs.sendMessage(sender.tab.id, { type: "huemark:swapNativePdf", url: message.url }, () => void chrome.runtime.lastError);
    return;
  }
  if (message?.type === "huemark:exportBegin" && sender.tab && sender.frameId === 0) {
    exportStartedThisLife = true;
    runningExports.add(sender.tab.id);
    exportStore.set({ [EXPORT_KEY]: { state: "running", tabId: sender.tab.id } });
    setExportBadge("…", "#888888");
    return;
  }
  if (message?.type === "huemark:exportDone" && sender.tab && sender.frameId === 0) {
    const data = message.data;
    const total = data ? data.rows.length + (data.frames || []).reduce((n, f) => n + f.rows.length, 0) : 0;
    const state = !data ? "failed" : total === 0 && !data.scanned ? "none" : "ready";
    const tabId = sender.tab.id;
    runningExports.delete(tabId);
    const entry = { state, tabId, data: state === "ready" ? data : null, names: message.names || [] };
    const failed = { state: "failed", tabId, data: null, names: message.names || [] };
    // A very large result can exceed the storage quota: report failure instead of staying on "running".
    Promise.resolve().then(() => exportStore.set({ [EXPORT_KEY]: entry }))
      .then(() => setExportBadge(state === "ready" ? "✓" : "!", state === "ready" ? "#2e7d32" : "#c62828"))
      .catch(() => {
        exportStore.set({ [EXPORT_KEY]: failed }).catch(() => {});
        setExportBadge("!", "#c62828");
      });
    return;
  }
  if (message?.type === "huemark:exportClear") {
    exportStore.remove(EXPORT_KEY);
    chrome.action.setBadgeText({ text: "" });
    return;
  }
  if (sender.tab && typeof message?.type === "string" && message.type.startsWith("huemark:frame")) {
    handleFrameRelay(message, sender.tab.id).then(sendResponse);
    return true;
  }
  if (message?.type === "huemark:subChanged" && sender.tab) {
    // An iframe's match count changed: let the top frame refresh its totals.
    chrome.tabs.sendMessage(sender.tab.id, { type: "huemark:subChanged" }, { frameId: 0 },
      () => void chrome.runtime.lastError);
    return;
  }
});

// The top frame's view of the page's iframes. Frames can't message each other,
// so content.js asks here and these run the matching window.__huemarkApi
// method inside the iframes (same isolated world as the content scripts).
const FRAME_API_METHODS = new Set(["counts", "focus", "clearCurrent", "export"]);

// Bundled PDF viewers swapped into an embedded PDF (content.js swapNativePdf) are extension pages:
// scripting.executeScript can't reach them, so they register here (their getTabOn message carries
// the frame id) and are asked through tabs.sendMessage instead. Frame ids only, never URLs.
// Mirrored into storage.session so a sleeping background worker doesn't forget them.
const viewerFrames = new Map(); // tabId -> Set<frameId>
const VIEWER_FRAMES_KEY = "huemark_viewer_frames";
let viewerFramesLoaded = null;
function loadViewerFrames() {
  viewerFramesLoaded ||= chrome.storage.session.get(VIEWER_FRAMES_KEY).then((d) => {
    for (const [t, ids] of Object.entries(d[VIEWER_FRAMES_KEY] || {})) {
      const set = viewerFrames.get(+t) || new Set();
      for (const id of ids) set.add(id);
      viewerFrames.set(+t, set);
    }
  }).catch(() => {});
  return viewerFramesLoaded;
}
function saveViewerFrames() {
  const o = {};
  for (const [t, s] of viewerFrames) if (s.size) o[t] = [...s];
  chrome.storage.session.set({ [VIEWER_FRAMES_KEY]: o }).catch(() => {});
}
chrome.tabs.onRemoved.addListener((tabId) => {
  loadViewerFrames().then(() => { if (viewerFrames.delete(tabId)) saveViewerFrames(); });
});

async function askViewerFrames(tabId, method, args, onlyFrameIds) {
  await loadViewerFrames();
  const ids = [...(viewerFrames.get(tabId) || [])].filter((id) => !onlyFrameIds || onlyFrameIds.includes(id));
  return Promise.all(ids.map((frameId) => new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, { type: "huemark:frameApi", method, args }, { frameId }, (result) => {
      if (chrome.runtime.lastError) { viewerFrames.get(tabId)?.delete(frameId); saveViewerFrames(); return resolve(null); } // frame gone
      resolve(result == null ? null : { frameId, result });
    });
  }))).then((rs) => rs.filter(Boolean));
}

async function runInFrames(tabId, target, method, args) {
  if (!FRAME_API_METHODS.has(method)) return [];
  const viewers = askViewerFrames(tabId, method, args, target.frameIds);
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, ...target },
      func: (m, a) => {
        const api = window.__huemarkApi;
        return api && typeof api[m] === "function" ? api[m](...a) : null;
      },
      args: [method, args],
    });
    const scripted = results
      .filter((r) => r.frameId !== 0 && r.result != null)
      .map((r) => ({ frameId: r.frameId, result: r.result }));
    return [...scripted, ...(await viewers)];
  } catch {
    return viewers; // tab navigated away or a frame is not scriptable
  }
}

async function handleFrameRelay(message, tabId) {
  const all = { allFrames: true };
  if (message.type === "huemark:frameCounts") {
    const keys = Array.isArray(message.keys) ? message.keys.filter((k) => typeof k === "string") : [];
    return runInFrames(tabId, all, "counts", [keys]);
  }
  if (message.type === "huemark:frameClear") {
    return runInFrames(tabId, all, "clearCurrent", []);
  }
  if (message.type === "huemark:frameExport") {
    return runInFrames(tabId, all, "export", []);
  }
  if (message.type === "huemark:frameFocus") {
    if (typeof message.key !== "string" || !Number.isInteger(message.idx) || !Number.isInteger(message.frameId)) return [];
    await runInFrames(tabId, all, "clearCurrent", []);
    return runInFrames(tabId, { frameIds: [message.frameId] }, "focus", [message.key, message.idx]);
  }
  return [];
}

// frameId: 0 - only the top-level frame runs the bar/nav state content.js
// tracks; see the matching comment in popup.js's trySendMessage.
const COMMAND_MESSAGES = {
  "huemark-cycle-word": { type: "huemark:cycleWord", direction: "next" },
  "huemark-jump-prev": { type: "huemark:jumpActive", direction: "prev" },
  "huemark-jump-next": { type: "huemark:jumpActive", direction: "next" }
};

function trySendToTab(tabId, message) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, message, { frameId: 0 }, (response) => {
      if (chrome.runtime.lastError) return resolve(undefined); // no content script on this tab
      resolve(response ?? null);
    });
  });
}

// Tabs that were already open before the extension was installed/reloaded
// never got the content script auto-injected by the manifest, so the first
// sendMessage to them fails with "Receiving end does not exist" - same issue
// popup.js's injectContentScript works around; commands need the same fix.
async function injectContentScript(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      files: ["src/highlighter.js", "src/exporter.js", "src/content.js"],
    });
    return true;
  } catch {
    return false; // restricted page (chrome://, about:, Web Store, etc.)
  }
}

async function sendToTab(tabId, message) {
  let response = await trySendToTab(tabId, message);
  if (response === undefined) {
    const injected = await injectContentScript(tabId);
    if (!injected) return null;
    response = await trySendToTab(tabId, message);
  }
  return response ?? null;
}

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;

  if (command === "huemark-toggle-fc") {
    // Derive the current step from real state rather than tracking our own
    // counter - the popup or bar can close by other means (the bar's own X
    // button, clicking away from the popup) and a stored counter would drift.
    const state = await sendToTab(tab.id, { type: "huemark:getToggleState" });
    if (!state) {
      console.warn("HueMark: huemark-toggle-fc got no toggle state from content script");
      return;
    }
    if (state.popupOpen) {
      // No API closes the action popup from here - ask the popup script,
      // which is still alive while its window is open, to close itself.
      chrome.runtime.sendMessage({ type: "huemark:closePopup" }, () => {
        void chrome.runtime.lastError; // popup already closed - ignore
      });
    } else if (state.barVisible) {
      await sendToTab(tab.id, { type: "huemark:hideBar" });
      // Firefox 149+ supports action.openPopup() from a background script
      // without requiring a user gesture (older Firefox lacked this
      // entirely, which is why this used to be Chromium-only). Call it
      // unconditionally and log failures instead of silently no-op'ing, so
      // a regression on some Firefox version shows up in the background
      // console instead of just quietly skipping the popup step.
      try {
        await chrome.action.openPopup();
      } catch (err) {
        console.warn("HueMark: chrome.action.openPopup() failed", err);
      }
    } else {
      sendToTab(tab.id, { type: "huemark:showBar" });
    }
    return;
  }

  const message = COMMAND_MESSAGES[command];
  if (!message) return;
  sendToTab(tab.id, message);
});
