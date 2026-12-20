function applyI18n() {
  // @@bidi_dir is a predefined chrome.i18n message ("ltr"/"rtl") driven by
  // the active locale, so Arabic/Hebrew/etc. get a mirrored layout without
  // hardcoding a language list here - the popup's CSS is plain flexbox with
  // no hardcoded left/right, so setting dir is all that's needed.
  document.documentElement.dir = chrome.i18n.getMessage("@@bidi_dir") || "ltr";
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    const msg = chrome.i18n.getMessage(el.dataset.i18n);
    if (!msg) return;
    const attr = el.dataset.i18nAttr;
    if (attr) el.setAttribute(attr, msg);
    else el.textContent = msg;
  });
}
applyI18n();

// Chrome/Edge don't always apply manifest suggested_key bindings (conflicts,
// OS-level Alt+Shift layout switching), so when any HueMark command has no
// shortcut assigned, point the user at the browser's shortcuts page instead
// of leaving them with silently dead keys.
async function initShortcutBanner() {
  const banner = document.getElementById("shortcutBanner");
  try {
    if (!chrome.commands || !chrome.commands.getAll) return;
    const { huemark_shortcut_hint_dismissed } = await chrome.storage.local.get("huemark_shortcut_hint_dismissed");
    if (huemark_shortcut_hint_dismissed) return;
    const commands = await chrome.commands.getAll();
    if (commands.some((c) => c.name.startsWith("huemark-") && !c.shortcut)) {
      banner.hidden = false; // some key is unassigned: shown until dismissed
    } else {
      // All keys assigned: show a one-time first-run tip (Chrome, Edge, Firefox).
      const { huemark_shortcut_intro_seen } = await chrome.storage.local.get("huemark_shortcut_intro_seen");
      if (huemark_shortcut_intro_seen) return;
      await chrome.storage.local.set({ huemark_shortcut_intro_seen: true });
      const label = banner.querySelector("span");
      label.dataset.i18n = "popupShortcutsIntro"; // keep the key in step with the text shown
      label.textContent = chrome.i18n.getMessage("popupShortcutsIntro");
      banner.hidden = false;
    }
    // Firefox before 137 cannot open its shortcuts page from an extension.
    if (!chrome.commands.openShortcutSettings && navigator.userAgent.includes("Firefox")) {
      document.getElementById("setShortcutsBtn").hidden = true;
    }
  } catch (err) {
    console.warn("HueMark: shortcut check failed", err);
    return;
  }
  document.getElementById("setShortcutsBtn").addEventListener("click", () => {
    if (chrome.commands.openShortcutSettings) {
      chrome.commands.openShortcutSettings(); // Firefox 137+
    } else {
      const scheme = navigator.userAgent.includes("Edg/") ? "edge" : "chrome";
      chrome.tabs.create({ url: `${scheme}://extensions/shortcuts` });
    }
  });
  document.getElementById("shortcutDismissBtn").addEventListener("click", () => {
    banner.hidden = true;
    chrome.storage.local.set({ huemark_shortcut_hint_dismissed: true });
  });
}
initShortcutBanner();

// Chrome/Edge only let an extension see file:// pages after the user flips
// "Allow access to file URLs" on its details page. Without it local PDFs just
// open in the browser's own viewer with no explanation, so say so here.
// Firefox has no such toggle (isAllowedFileSchemeAccess is absent), so it is skipped.
async function initFileAccessBanner() {
  const banner = document.getElementById("fileAccessBanner");
  try {
    // Firefox has no such toggle, and tabs.create can't open its settings pages (chrome:// is blocked).
    if (!chrome.extension?.isAllowedFileSchemeAccess || navigator.userAgent.includes("Firefox")) return;
    const { huemark_file_access_hint_dismissed } = await chrome.storage.local.get("huemark_file_access_hint_dismissed");
    if (huemark_file_access_hint_dismissed) return;
    const allowed = await new Promise((resolve) => chrome.extension.isAllowedFileSchemeAccess(resolve));
    if (allowed) return;
    banner.hidden = false;
  } catch (err) {
    console.warn("HueMark: file access check failed", err);
    return;
  }
  document.getElementById("fileAccessBtn").addEventListener("click", () => {
    const scheme = navigator.userAgent.includes("Edg/") ? "edge" : "chrome";
    chrome.tabs.create({ url: `${scheme}://extensions/?id=${chrome.runtime.id}` });
  });
  document.getElementById("fileAccessDismissBtn").addEventListener("click", () => {
    banner.hidden = true;
    chrome.storage.local.set({ huemark_file_access_hint_dismissed: true });
  });
}
initFileAccessBanner();

// What to do with a PDF that opens in the browser's own viewer: ask (default), open in HueMark, or leave it.
// background.js reads huemark_pdf_mode to register/remove the redirects and to decide on the pill.
(async () => {
  const sel = document.getElementById("pdfModeSelect");
  // Firefox's own PDF viewer blocks extensions, so the setting does nothing there: hide it.
  if (navigator.userAgent.includes("Firefox")) {
    sel.closest(".pdf-mode-row")?.setAttribute("hidden", "");
    // The default help text talks about web links and file-URL access (Chrome/Edge); swap in the Firefox text.
    const hint = document.querySelector('[data-i18n="popupHintPdfViewer"]');
    const text = chrome.i18n.getMessage("popupHintPdfViewerFirefox");
    if (hint && text) { hint.removeAttribute("data-i18n"); hint.textContent = text; }
    return;
  }
  try {
    const { huemark_pdf_mode } = await chrome.storage.local.get("huemark_pdf_mode");
    sel.value = ["ask", "auto", "never"].includes(huemark_pdf_mode) ? huemark_pdf_mode : "ask";
  } catch (_) {}
  sel.addEventListener("change", () => chrome.storage.local.set({ huemark_pdf_mode: sel.value }));
})();

const termBoxes = document.getElementById("termBoxes");
const enabledToggle = document.getElementById("enabledToggle");
const wholeWordToggle = document.getElementById("wholeWordToggle");const colorblindToggle = document.getElementById("colorblindToggle");
const clearAllBtn = document.getElementById("clearAllBtn");

const STANDARD_PALETTE = ["#ffeb3b", "#8bc34a", "#4fc3f7", "#f48fb1", "#ffab40", "#ce93d8"];
// Okabe-Ito colorblind-safe set - stays distinguishable under deuteranopia,
// protanopia, and tritanopia, unlike the standard palette's yellow/green
// and orange/pink pairs.
const COLORBLIND_PALETTE = ["#E69F00", "#56B4E9", "#009E73", "#F0E442", "#D55E00", "#CC79A7"];

let terms = []; // { term, color }
let options = { enabled: true, wholeWord: false, colorblind: false };
let saveHandle = null;

function activePalette() {
  return options.colorblind ? COLORBLIND_PALETTE : STANDARD_PALETTE;
}

function nextColor() {
  return activePalette()[terms.length];
}

// Saved term lists: copies of the term set that can be loaded back in. The
// active terms (huemark_terms) stay the single source the content script
// reads - loading a list just replaces them.
let lists = []; // { id, name, terms: [{ term, color }] }
let activeListId = null; // the list last loaded/saved, for the "modified" dot

async function loadState() {
  const data = await chrome.storage.local.get(["huemark_terms", "huemark_options", "huemark_lists", "huemark_active_list"]);
  lists = data.huemark_lists || [];
  activeListId = data.huemark_active_list || null;
  terms = (data.huemark_terms || []).map((t) => ({ ...t }));
  options = { wholeWord: false, colorblind: false, ...(data.huemark_options || {}), enabled: false };
  // "enabled" is the per-tab switch: it comes from the background, not from storage.
  const tab = await getActiveTab();
  activeTabId = tab?.id ?? null;
  activeTabIsPdf = !!tab?.url && tab.url.startsWith(chrome.runtime.getURL("vendor/pdfjs/web/viewer.html"));
  initPdfDetectBanner(tab);
  if (activeTabId != null) {
    try {
      const r = await chrome.runtime.sendMessage({ type: "huemark:getTabOn", tabId: activeTabId });
      options.enabled = !!r?.on;
    } catch (_) {}
  }
}

let activeTabId = null;
let activeTabIsPdf = false;

// Firefox shows PDFs in its own viewer, where no extension can put the "Open in HueMark?" pill, so the
// popup offers it instead when the current tab looks like a PDF (by its address) and isn't HueMark's viewer.
function initPdfDetectBanner(tab) {
  if (!navigator.userAgent.includes("Firefox") || !tab?.url || activeTabIsPdf) return;
  // http(s) only: Firefox blocks extension pages from reading file:// URLs even with "Access local files"
  // turned on (fetch and XHR both fail, verified), so the viewer can't open a local PDF from its address.
  // Local files go through the popup's "Open PDF viewer" button; a local .pdf tab gets a banner that says so.
  if (/^file:/i.test(tab.url) && /\.pdf([?#]|$)/i.test(tab.url)) {
    document.getElementById("pdfLocalBanner").hidden = false;
    document.getElementById("pdfLocalOpenBtn").addEventListener("click", () => {
      chrome.tabs.create({ url: `${chrome.runtime.getURL("vendor/pdfjs/web/viewer.html")}?open=1` });
      window.close();
    });
    return;
  }
  if (!/^https?:/i.test(tab.url) || !/(\.pdf([?#]|$)|^https:\/\/(www\.)?arxiv\.org\/pdf\/)/i.test(tab.url)) return;
  const banner = document.getElementById("pdfDetectBanner");
  banner.hidden = false;
  document.getElementById("pdfDetectOpenBtn").addEventListener("click", async () => {
    await chrome.tabs.update(tab.id, { url: `${chrome.runtime.getURL("vendor/pdfjs/web/viewer.html")}?file=${encodeURIComponent(tab.url)}` });
    window.close();
  });
}

function ensureTrailingEmptyBox() {
  const last = terms[terms.length - 1];
  if ((!last || last.term.trim().length > 0) && terms.length < activePalette().length) {
    terms.push({ term: "", color: nextColor() });
  }
}

// Remaps every term's color to the same slot in the newly-active palette, so
// switching palettes recolors existing terms instead of leaving them on
// colors from the palette that's no longer selected.
function remapColorsToActivePalette() {
  const standardIdx = new Map(STANDARD_PALETTE.map((c, i) => [c, i]));
  const colorblindIdx = new Map(COLORBLIND_PALETTE.map((c, i) => [c, i]));
  const palette = activePalette();
  terms.forEach((t) => {
    const idx = standardIdx.has(t.color) ? standardIdx.get(t.color) : colorblindIdx.get(t.color);
    if (idx !== undefined) t.color = palette[idx];
  });
}

function saveTermsNow() {
  chrome.storage.local.set({ huemark_terms: terms.filter((t) => t.term.trim().length > 0) });
  renderLists();
  scheduleCountRefresh();
}

const listSelect = document.getElementById("listSelect");
const listSaveBtn = document.getElementById("listSaveBtn");
const listDeleteBtn = document.getElementById("listDeleteBtn");
const listNameRow = document.getElementById("listNameRow");
const listNameInput = document.getElementById("listNameInput");
const listNameOk = document.getElementById("listNameOk");

function currentListTerms() {
  return terms.filter((t) => t.term.trim().length > 0).map((t) => ({ term: t.term, color: t.color }));
}

function persistLists() {
  return chrome.storage.local.set({ huemark_lists: lists, huemark_active_list: activeListId });
}

function renderLists() {
  if (activeListId && !lists.some((l) => l.id === activeListId)) activeListId = null;
  const active = lists.find((l) => l.id === activeListId);
  const dirty = active && JSON.stringify(currentListTerms()) !== JSON.stringify(active.terms);
  listSelect.innerHTML = "";
  listSelect.add(new Option(chrome.i18n.getMessage("listsPlaceholder"), ""));
  lists.forEach((l) => {
    const mark = l === active && dirty ? " •" : "";
    listSelect.add(new Option(`${l.name} (${l.terms.length})${mark}`, l.id));
  });
  listSelect.value = active ? active.id : "";
  listDeleteBtn.disabled = !active;
  resetDeleteConfirm();
}

// Loading replaces the active terms with the list's copy.
function loadList(id) {
  const list = lists.find((l) => l.id === id);
  activeListId = list ? list.id : null;
  chrome.storage.local.set({ huemark_active_list: activeListId });
  if (!list) return renderLists();
  terms = list.terms.map((t) => ({ ...t }));
  remapColorsToActivePalette();
  ensureTrailingEmptyBox();
  render();
  saveTermsNow();
}

// Overwriting an existing list by name is always allowed; only a new list is
// refused once the cap is hit. Returns false when the save was refused.
const MAX_LISTS = 10;

function saveCurrentAsList(name) {
  const saved = currentListTerms();
  name = name.trim();
  if (!name || saved.length === 0) return true;
  let list = lists.find((l) => l.name.toLowerCase() === name.toLowerCase());
  if (list) {
    list.terms = saved;
  } else {
    if (lists.length >= MAX_LISTS) return false;
    list = { id: crypto.randomUUID(), name, terms: saved };
    lists.push(list);
  }
  activeListId = list.id;
  persistLists();
  renderLists();
  return true;
}

let deleteConfirmHandle = null;
function resetDeleteConfirm() {
  clearTimeout(deleteConfirmHandle);
  listDeleteBtn.classList.remove("confirming");
  listDeleteBtn.textContent = chrome.i18n.getMessage("listsDelete") || "Delete";
}

function hideNameRow() {
  listNameRow.hidden = true;
}

listSelect.addEventListener("change", () => loadList(listSelect.value));

listSaveBtn.addEventListener("click", () => {
  if (currentListTerms().length === 0) return;
  listNameInput.value = lists.find((l) => l.id === activeListId)?.name || "";
  listNameRow.hidden = false;
  listNameInput.placeholder = chrome.i18n.getMessage("listsNamePlaceholder");
  listNameInput.focus();
  listNameInput.select();
});

function commitListName() {
  if (saveCurrentAsList(listNameInput.value)) return hideNameRow();
  // Cap reached: keep the row open so the user can type an existing name instead.
  listNameInput.value = "";
  listNameInput.placeholder = chrome.i18n.getMessage("listsLimit");
  listNameInput.focus();
}
listNameOk.addEventListener("click", commitListName);
listNameInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    commitListName();
  } else if (e.key === "Escape") {
    e.preventDefault();
    hideNameRow();
  }
});

// Deleting only removes the saved copy - the terms on screen stay as they are.
listDeleteBtn.addEventListener("click", () => {
  if (!activeListId) return;
  if (!listDeleteBtn.classList.contains("confirming")) {
    listDeleteBtn.classList.add("confirming");
    listDeleteBtn.textContent = chrome.i18n.getMessage("listsDeleteConfirm") || "Sure?";
    deleteConfirmHandle = setTimeout(resetDeleteConfirm, 3000);
    return;
  }
  lists = lists.filter((l) => l.id !== activeListId);
  activeListId = null;
  persistLists();
  renderLists();
});

function saveTermsDebounced() {
  clearTimeout(saveHandle);
  saveHandle = setTimeout(saveTermsNow, 250);
}

async function saveOptions() {
  const { enabled, ...persisted } = options; // the per-tab switch is never written to storage
  await chrome.storage.local.set({ huemark_options: persisted });
  scheduleCountRefresh();
}

async function getActiveTab() {
  // currentWindow can resolve to this popup's own pseudo-window on Firefox
  // instead of the browser window it's anchored over, which silently breaks
  // tab lookup (empty result) - lastFocusedWindow targets the real browser
  // window on both Chromium and Firefox.
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab || null;
}

function trySendMessage(tabId, message) {
  return new Promise((resolve) => {
    // frameId: 0 = top-level document only. content.js also runs inside
    // every ad/tracking iframe on the page (manifest has all_frames: true),
    // and an unaddressed sendMessage races all of them for the one reply
    // the callback gets - an iframe with zero matches could "win" and make
    // counts/jumps look broken even though the main-page highlights are fine.
    chrome.tabs.sendMessage(tabId, message, { frameId: 0 }, (response) => {
      if (chrome.runtime.lastError) return resolve(undefined); // no listener yet
      resolve(response ?? null);
    });
  });
}

// Tabs that were already open before the extension was installed/reloaded
// never got the content script auto-injected by the manifest, so the first
// sendMessage to them fails with "Receiving end does not exist" and counts
// silently stay at 0/0. Inject it on demand and retry once.
async function injectContentScript(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] }, // only the top-level frame - see trySendMessage
      files: ["src/highlighter.js", "src/exporter.js", "src/content.js"],
    });
    return true;
  } catch {
    return false; // restricted page (chrome://, Web Store, etc.) - nothing we can do
  }
}

function sendToActiveTab(message) {
  return new Promise(async (resolve) => {
    const tab = await getActiveTab();
    if (!tab?.id) return resolve(null);
    let response = await trySendMessage(tab.id, message);
    if (response === undefined) {
      const injected = await injectContentScript(tab.id);
      if (!injected) return resolve(null);
      response = await trySendMessage(tab.id, message);
    }
    resolve(response ?? null);
  });
}

let countRefreshHandle = null;
let countFollowUps = [];
function scheduleCountRefresh(delay = 150) {
  clearTimeout(countRefreshHandle);
  countFollowUps.forEach(clearTimeout);
  countFollowUps = [];
  countRefreshHandle = setTimeout(refreshCounts, delay);
  // A PDF page re-highlights its text layers asynchronously, often later than the first refresh, which then
  // reads stale counts. Ask again a few times so the counter catches up without another keystroke.
  if (activeTabIsPdf) countFollowUps = [delay + 400, delay + 1100, delay + 2500].map((ms) => setTimeout(refreshCounts, ms));
}

async function refreshCounts() {
  const names = terms.map((t) => t.term.trim()).filter(Boolean);
  if (names.length === 0) return;
  const result = await sendToActiveTab({ type: "huemark:getCounts", terms: names });
  if (!result) return;
  termBoxes.querySelectorAll(".term-box").forEach((box) => {
    const term = box.dataset.term;
    if (!term) return;
    const info = result[term];
    if (!info) return;
    updateCountUi(box, info.current, info.count);
  });
}

function updateCountUi(box, current, count) {
  const label = box.querySelector(".match-count");
  const upBtn = box.querySelector(".nav-up");
  const downBtn = box.querySelector(".nav-down");
  if (label) label.textContent = `${current}/${count}`;
  const disabled = count === 0;
  if (upBtn) upBtn.disabled = disabled;
  if (downBtn) downBtn.disabled = disabled;
}

function insertBoxAfter(entry) {
  const idx = terms.indexOf(entry);
  const newEntry = { term: "", color: nextColor() };
  terms.splice(idx + 1, 0, newEntry);
  render();
  focusBoxFor(newEntry);
  // render() rebuilds every box from scratch (counts reset to 0/0) - re-pull
  // the real counts for the terms that already existed, since none of them
  // changed, storage.set was never called for this action.
  scheduleCountRefresh();
}

function clearAll() {
  terms = [];
  ensureTrailingEmptyBox();
  render();
  saveTermsNow();
}

function focusBoxFor(entry) {
  const box = [...termBoxes.querySelectorAll(".term-box")].find((b) => b._entry === entry);
  box?.querySelector("input[type=text]")?.focus();
}

// True for a /regex/ term that will not highlight: it doesn't compile, or it is the kind of nested
// repeat that can freeze a page ((a+)+ and friends). Mirrors isValidTerm in highlighter.js, which
// the popup does not load.
const RISKY_REPEAT = /\((?:\?:)?(?:\\.|\[(?:[^\]\\]|\\.)*\]|[^()\\|[])(?:[+*]|\{\d+,\d*\})\??\)(?:[+*]|\{\d+,\d*\})/;
function regexProblem(term) {
  const m = /^\/(.+)\/$/.exec(term.trim());
  if (!m) return false;
  if (RISKY_REPEAT.test(m[1])) return true;
  try { new RegExp(m[1], "u"); return false; } catch { return true; }
}

function removeBox(entry) {
  const idx = terms.indexOf(entry);
  if (idx === -1) return;
  terms.splice(idx, 1);
  ensureTrailingEmptyBox();
  render();
  saveTermsNow();
}

function makeBox(entry) {
  const box = document.createElement("div");
  box.className = "term-box";
  box._entry = entry;

  const canAddFrom = (e) =>
    e.term.trim().length > 0 &&
    terms.indexOf(e) === terms.length - 1 &&
    terms.length < activePalette().length;

  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.className = "circle-btn add-btn";
  addBtn.textContent = "+";
  addBtn.title = chrome.i18n.getMessage("termAddAnother");
  addBtn.disabled = !canAddFrom(entry);
  addBtn.addEventListener("click", () => {
    if (!canAddFrom(entry)) return;
    insertBoxAfter(entry);
  });

  const textWrap = document.createElement("div");
  textWrap.className = "text-box";

  const text = document.createElement("input");
  text.type = "text";
  text.placeholder = chrome.i18n.getMessage("termPlaceholder");
  text.value = entry.term || "";
  const refreshRegexFlag = () => {
    const bad = regexProblem(text.value);
    box.classList.toggle("badregex", bad);
    text.title = bad ? chrome.i18n.getMessage("termBadRegex") : "";
  };
  text.addEventListener("input", () => {
    refreshRegexFlag();
    entry.term = text.value;
    box.dataset.term = text.value.trim();
    minusBtn.disabled = text.value.trim().length === 0;
    addBtn.disabled = !canAddFrom(entry);
    markDuplicates();
    saveTermsDebounced();
  });
  text.addEventListener("blur", () => {
    if (!text.value.trim() && terms.length > 1 && terms.indexOf(entry) !== terms.length - 1) {
      removeBox(entry);
    } else if (!text.value.trim() && terms.indexOf(entry) === terms.length - 1) {
      // trailing empty slot: nothing to clean up
    }
  });
  text.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (canAddFrom(entry)) insertBoxAfter(entry);
    } else if (e.key === "Backspace" && !text.value && terms.length > 1) {
      e.preventDefault();
      removeBox(entry);
    }
  });

  textWrap.append(text);
  refreshRegexFlag();

  const navWrap = document.createElement("div");
  navWrap.className = "nav-box";

  const upBtn = document.createElement("button");
  upBtn.type = "button";
  upBtn.className = "circle-btn nav-up";
  upBtn.textContent = "▲";
  upBtn.title = chrome.i18n.getMessage("termPreviousMatch");
  upBtn.disabled = true;
  upBtn.addEventListener("click", async () => {
    const term = entry.term.trim();
    if (!term) return;
    const res = await sendToActiveTab({ type: "huemark:jump", term, direction: "prev" });
    if (res) updateCountUi(box, res.current, res.count);
  });

  const downBtn = document.createElement("button");
  downBtn.type = "button";
  downBtn.className = "circle-btn nav-down";
  downBtn.textContent = "▼";
  downBtn.title = chrome.i18n.getMessage("termNextMatch");
  downBtn.disabled = true;
  downBtn.addEventListener("click", async () => {
    const term = entry.term.trim();
    if (!term) return;
    const res = await sendToActiveTab({ type: "huemark:jump", term, direction: "next" });
    if (res) updateCountUi(box, res.current, res.count);
  });

  const count = document.createElement("span");
  count.className = "match-count";
  count.textContent = "0/0";

  navWrap.append(upBtn, downBtn, count);

  const colorWrap = document.createElement("div");
  colorWrap.className = "color-box";

  const swatchBtn = document.createElement("button");
  swatchBtn.type = "button";
  swatchBtn.className = "color-swatch-btn";
  swatchBtn.style.backgroundColor = entry.color || nextColor();
  swatchBtn.title = chrome.i18n.getMessage("termHighlightColor");
  swatchBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    openColorPopover(swatchBtn, (picked) => {
      entry.color = picked;
      swatchBtn.style.backgroundColor = picked;
      saveTermsNow();
    });
  });

  colorWrap.append(swatchBtn);

  const minusBtn = document.createElement("button");
  minusBtn.type = "button";
  minusBtn.className = "circle-btn remove-btn";
  minusBtn.textContent = "−";
  minusBtn.title = chrome.i18n.getMessage("termRemove");
  minusBtn.disabled = (entry.term || "").trim().length === 0;
  minusBtn.addEventListener("click", () => removeBox(entry));

  box.dataset.term = (entry.term || "").trim();
  box.append(addBtn, textWrap, navWrap, colorWrap, minusBtn);
  return box;
}

// A native <input type="color"> opens the OS color picker, which is a
// separate window. Firefox (unlike Chrome) closes extension popups the
// instant they lose focus to any external window, so that native picker
// closes the whole popup before a color can be picked. This in-DOM swatch
// popover never leaves the popup, so nothing ever steals focus.
let colorPopoverEl = null;
let colorPopoverCloseHandler = null;

function closeColorPopover() {
  if (colorPopoverEl) {
    colorPopoverEl.remove();
    colorPopoverEl = null;
  }
  if (colorPopoverCloseHandler) {
    document.removeEventListener("pointerdown", colorPopoverCloseHandler, true);
    colorPopoverCloseHandler = null;
  }
}

function openColorPopover(anchorBtn, onPick) {
  closeColorPopover();

  const panel = document.createElement("div");
  panel.className = "color-popover";
  activePalette().forEach((c) => {
    const sw = document.createElement("button");
    sw.type = "button";
    sw.className = "color-popover-swatch";
    sw.style.backgroundColor = c;
    sw.title = c;
    sw.addEventListener("click", () => {
      onPick(c);
      closeColorPopover();
    });
    panel.appendChild(sw);
  });

  // Appended to <body> (not inside #termBoxes) and positioned fixed, so the
  // scroll container's overflow can't clip it - see #termBoxes CSS.
  document.body.appendChild(panel);
  colorPopoverEl = panel;

  const anchorRect = anchorBtn.getBoundingClientRect();
  const panelRect = panel.getBoundingClientRect();
  const viewportW = document.documentElement.clientWidth;
  const viewportH = document.documentElement.clientHeight;

  let left = anchorRect.right - panelRect.width;
  left = Math.max(4, Math.min(left, viewportW - panelRect.width - 4));
  let top = anchorRect.bottom + 4;
  if (top + panelRect.height > viewportH - 4) {
    top = anchorRect.top - panelRect.height - 4; // no room below - flip up
  }
  panel.style.left = `${left}px`;
  panel.style.top = `${top}px`;

  colorPopoverCloseHandler = (e) => {
    if (panel.contains(e.target) || anchorBtn.contains(e.target)) return;
    closeColorPopover();
  };
  document.addEventListener("pointerdown", colorPopoverCloseHandler, true);
}

function render() {
  termBoxes.innerHTML = "";
  terms.forEach((entry) => termBoxes.appendChild(makeBox(entry)));
  enabledToggle.checked = options.enabled;
  renderEnabledLabel();
  wholeWordToggle.checked = options.wholeWord;
  colorblindToggle.checked = options.colorblind;
  markDuplicates();
  renderLists();
}

// Two terms that differ only by case highlight the exact same page text, so
// only one of their colors can ever actually render - the highlighter keys
// each <mark> by its matched text, not by which term produced it (see
// content.js's matchGroups). That used to fail silently; flag it instead.
function findDuplicateKeys() {
  const seen = new Map();
  for (const t of terms) {
    const key = t.term.trim().toLowerCase();
    if (!key) continue;
    seen.set(key, (seen.get(key) || 0) + 1);
  }
  return new Set([...seen].filter(([, count]) => count > 1).map(([key]) => key));
}

function markDuplicates() {
  const dupKeys = findDuplicateKeys();
  termBoxes.querySelectorAll(".term-box").forEach((box) => {
    const key = (box.dataset.term || "").toLowerCase();
    const isDup = key.length > 0 && dupKeys.has(key);
    box.classList.toggle("duplicate", isDup);
    box.title = isDup ? chrome.i18n.getMessage("termDuplicateWarning") : "";
  });
}

enabledToggle.addEventListener("change", async () => {
  options.enabled = enabledToggle.checked;
  // The off hint appears/disappears, so the popup resizes; hide scrollbars while the browser catches up.
  document.documentElement.classList.add("resizing");
  setTimeout(() => document.documentElement.classList.remove("resizing"), 300);
  renderEnabledLabel();
  if (activeTabId == null) return;
  try {
    await chrome.runtime.sendMessage({ type: "huemark:setTabOn", tabId: activeTabId, on: options.enabled });
  } catch (_) {}
  scheduleCountRefresh();
});

function renderEnabledLabel() {
  const label = document.getElementById("enabledLabel");
  const text = chrome.i18n.getMessage(activeTabIsPdf ? "popupEnabledPdf" : "popupEnabledTab");
  if (label && text) label.textContent = text;
  enabledToggle.title = chrome.i18n.getMessage(
    options.enabled ? (activeTabIsPdf ? "barDisablePdf" : "barDisable") : (activeTabIsPdf ? "barEnablePdf" : "barEnable")
  );
  const hint = document.getElementById("offHint");
  if (hint) hint.hidden = options.enabled;
}

wholeWordToggle.addEventListener("change", () => {
  options.wholeWord = wholeWordToggle.checked;
  saveOptions();
});

colorblindToggle.addEventListener("change", () => {
  options.colorblind = colorblindToggle.checked;
  remapColorsToActivePalette();
  render();
  saveOptions();
  saveTermsNow();
});

clearAllBtn.addEventListener("click", clearAll);

// Copies every current match, with surrounding text, as Markdown. The page's
// content script collects the rows (PDFs are stepped through page by page, so
// this can take a few seconds); the text is built here from the shared
// exporter.js and written with the popup's click activation.
//
// Collecting runs in the page and is reported through the background, so it
// carries on if the popup closes. The result waits in the background (toolbar
// badge: … while running, a check mark when ready); reopening the popup turns
// the button into "Copy" because the clipboard write needs a fresh click.
const exportBtn = document.getElementById("exportBtn");
const exportHint = document.getElementById("exportHint");
const msg = (key) => chrome.i18n.getMessage(key) || "";
const EXPORT_KEY = "huemark_export";
const exportStore = chrome.storage.session || chrome.storage.local;
const exportIdleText = exportBtn.textContent;
let exportReady = null; // stored { data, names } when a finished export is waiting

// Sentence/paragraph mode and clubbing are applied when copying, not when
// collecting, so they can be changed after the page has been read.
const exportMode = document.getElementById("exportMode");
const exportClub = document.getElementById("exportClub");
const exportClubRow = document.getElementById("exportClubRow");
const exportClubInfo = document.getElementById("exportClubInfo");
const exportClubInfoBtn = document.getElementById("exportClubInfoBtn");
const EXPORT_PREFS_KEY = "huemark_export_prefs";

const exportPreset = document.getElementById("exportPreset");
const exportStyle = document.getElementById("exportStyle");
const exportLegalStyle = document.getElementById("exportLegalStyle");
const exportStyleRow = document.getElementById("exportStyleRow");
const currentExportStyle = () => (exportPreset.value === "legal" ? exportLegalStyle : exportStyle).value;

function syncExportPrefsUi() {
  const legal = exportPreset.value === "legal";
  exportStyleRow.hidden = !(legal || exportPreset.value === "citation");
  exportStyle.hidden = legal;
  exportLegalStyle.hidden = !legal;
  // Every preset but Matches lists each passage once, so clubbing by term does not apply.
  exportClubRow.hidden = exportPreset.value !== "matches" || exportMode.value === "snippet";
  if (exportClubRow.hidden) {
    exportClubInfo.hidden = true;
    exportClubInfoBtn.setAttribute("aria-expanded", "false");
  }
}
function saveExportPrefs() {
  chrome.storage.local.set({
    [EXPORT_PREFS_KEY]: { mode: exportMode.value, club: exportClub.checked, preset: exportPreset.value, style: exportStyle.value, legalStyle: exportLegalStyle.value },
  });
}
chrome.storage.local.get(EXPORT_PREFS_KEY).then((r) => {
  const prefs = r[EXPORT_PREFS_KEY] || {};
  if (["snippet", "sentence", "paragraph"].includes(prefs.mode)) exportMode.value = prefs.mode;
  if (typeof prefs.club === "boolean") exportClub.checked = prefs.club;
  if (["matches", "citation", "legal", "research", "resume"].includes(prefs.preset)) exportPreset.value = prefs.preset;
  if ([...exportStyle.options].some((o) => o.value === prefs.style)) exportStyle.value = prefs.style;
  if ([...exportLegalStyle.options].some((o) => o.value === prefs.legalStyle)) exportLegalStyle.value = prefs.legalStyle;
  syncExportPrefsUi();
});
const advancedSection = document.getElementById("advancedSection");
chrome.storage.local.get("huemark_advanced_open").then((r) => {
  if (r.huemark_advanced_open === true) advancedSection.open = true;
}).catch(() => {});
advancedSection.addEventListener("toggle", () => {
  chrome.storage.local.set({ huemark_advanced_open: advancedSection.open });
});
exportPreset.addEventListener("change", () => { syncExportPrefsUi(); saveExportPrefs(); });
exportStyle.addEventListener("change", saveExportPrefs);
exportLegalStyle.addEventListener("change", saveExportPrefs);
exportMode.addEventListener("change", () => { syncExportPrefsUi(); saveExportPrefs(); });
exportClub.addEventListener("change", saveExportPrefs);
exportClubInfoBtn.addEventListener("click", () => {
  exportClubInfo.hidden = !exportClubInfo.hidden;
  exportClubInfoBtn.setAttribute("aria-expanded", String(!exportClubInfo.hidden));
});

function exportLabels() {
  return {
    title: msg("exportMdTitle"), source: msg("exportMdSource"), exported: msg("exportMdExported"),
    terms: msg("exportMdTerms"), matches: msg("exportMdMatches"), page: msg("exportMdPage"),
    line: msg("exportMdLine"), scanned: msg("exportMdScanned"), unreadable: msg("exportMdUnreadable"),
    none: msg("exportMdNoMatches"), more: msg("exportMdMore"), passages: msg("exportMdPassages"),
    citeTitle: msg("exportCiteTitle"), citeQuotes: msg("exportCiteQuotes"), citeReference: msg("exportCiteReference"),
    researchTitle: msg("exportResearchTitle"), researchAuthor: msg("exportResearchAuthor"), researchDate: msg("exportResearchDate"),
    resumeTitle: msg("exportResumeTitle"), resumeCoverage: msg("exportResumeCoverage"), resumeOther: msg("exportResumeOther"),
  };
}
function showExportState(stored) {
  exportReady = null;
  const state = stored?.state;
  exportHint.hidden = state !== "running";
  exportBtn.disabled = state === "running";
  if (state === "running") exportBtn.textContent = msg("exportWorking");
  else if (state === "ready") { exportReady = stored; exportBtn.textContent = msg("exportReadyBtn"); }
  else if (state === "none" || state === "failed") {
    exportBtn.textContent = msg(state === "none" ? "exportNone" : "exportFailed");
    chrome.runtime.sendMessage({ type: "huemark:exportClear" });
    setTimeout(() => { if (!exportReady) exportBtn.textContent = exportIdleText; }, 2000);
  } else exportBtn.textContent = exportIdleText;
}

async function copyMatches() {
  if (exportReady) {
    const { data, names } = exportReady;
    const labels = exportLabels();
    let text;
    try {
      const opts = { mode: exportMode.value, club: exportClub.checked, preset: exportPreset.value, style: currentExportStyle() };
      // Rich text (bold hits, headings, bullets) plus clean plain text for Notepad / .txt.
      const plain = window.__huemarkExport.toPlain(data, names, labels, opts);
      if (typeof ClipboardItem === "function" && navigator.clipboard.write) {
        const html = window.__huemarkExport.toHtml(data, names, labels, opts);
        await navigator.clipboard.write([new ClipboardItem({
          "text/html": new Blob([html], { type: "text/html" }),
          "text/plain": new Blob([plain], { type: "text/plain" }),
        })]);
      } else {
        await navigator.clipboard.writeText(plain);
      }
      text = msg("exportCopied");
      chrome.runtime.sendMessage({ type: "huemark:exportClear" });
      exportReady = null;
    } catch (err) {
      console.warn("HueMark: export failed", err);
      text = msg("exportFailed");
    }
    const keep = exportReady;
    exportBtn.textContent = text;
    setTimeout(() => showExportState(keep), 2000);
    return;
  }
  exportBtn.disabled = true;
  exportBtn.textContent = msg("exportWorking");
  exportHint.hidden = false;
  const names = [...new Set(terms.map((t) => t.term.trim()).filter(Boolean))];
  const ack = await sendToActiveTab({ type: "huemark:export", names });
  if (!ack?.started) {
    exportHint.hidden = true;
    exportBtn.disabled = false;
    exportBtn.textContent = ack?.off ? msg("exportOff") : msg("exportFailed");
    setTimeout(() => { exportBtn.textContent = exportIdleText; }, 2000);
  }
}
exportBtn.addEventListener("click", copyMatches);

exportStore.get(EXPORT_KEY).then((r) => showExportState(r[EXPORT_KEY]));
chrome.storage.onChanged.addListener((changes, area) => {
  if (EXPORT_KEY in changes && (area === "session" || exportStore === chrome.storage.local)) {
    showExportState(changes[EXPORT_KEY].newValue);
  }
});

// Opens HueMark's PDF.js viewer with no file loaded, so the user can pick a
// local PDF via PDF.js's own built-in "Open File" toolbar option. That path
// reads the file as a File object directly (no fetch, no file:// origin
// involved), so it works even on Firefox, which blocks extension pages from
// fetching file:// URLs outright (unlike Chrome/Edge, where the automatic
// file:// redirect in background.js already handles this).
// Opens the bundled PDF viewer tab; the file / link bar lives inside the viewer (src/pdf-picker.js).
document.getElementById("openLocalPdfBtn")?.addEventListener("click", () => {
  // ?open=1: the viewer shows a big "Choose a PDF" button until a file is loaded (src/pdf-picker.js).
  chrome.tabs.create({ url: `${chrome.runtime.getURL("vendor/pdfjs/web/viewer.html")}?open=1` });
});

// Tells content.js's floating bar to hide while this popup is open. The
// port disconnects automatically when the popup window closes - that's the
// reliable "popup just closed" signal (no unload/beforeunload needed).
async function connectPopupPort() {
  const tab = await getActiveTab();
  if (!tab?.id) return;
  try {
    const port = chrome.tabs.connect(tab.id, { name: "huemark-popup", frameId: 0 });
    // No listener on the other end fails asynchronously via onDisconnect,
    // not by throwing here - read lastError to mark it "checked" and stop
    // Chrome from logging "Unchecked runtime.lastError".
    port.onDisconnect.addListener(() => void chrome.runtime.lastError);
  } catch {
    // restricted page or no content script listening - nothing to do
  }
}

// chrome.action.openPopup() can open this window (Chromium always; Firefox
// 149+ too), but there's no matching close API on either browser, so the
// toggle shortcut asks us to close ourselves instead.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "huemark:closePopup") window.close();
});

(async () => {
  await loadState();
  ensureTrailingEmptyBox();
  render();
  scheduleCountRefresh();
  connectPopupPort();
  // donate.js is untracked (see .gitignore) and controls when the donate
  // link is shown; the popup works fine without it, link just stays hidden.
  if (typeof updateDonateLinkVisibility === "function") await updateDonateLinkVisibility();
})();
