// HueMark PDF viewer helper (loaded by vendor/pdfjs/web/viewer.html).
//
// Toolbar "Open" button: same action as the Tools menu entry, one click closer. Built at runtime so
// the vendored PDF.js files stay untouched. Copies the menu button's (already translated) tooltip.
(function addToolbarOpenButton() {
  const menuBtn = document.getElementById("secondaryOpenFile");
  const anchor = document.getElementById("printButton")?.parentElement;
  if (!menuBtn || !anchor || document.getElementById("huemarkOpenFile")) return;
  const style = document.createElement("style");
  style.textContent = "#huemarkOpenFile::before{-webkit-mask-image:var(--toolbarButton-openFile-icon);mask-image:var(--toolbarButton-openFile-icon)}";
  document.head.appendChild(style);
  const btn = document.createElement("button");
  btn.id = "huemarkOpenFile";
  btn.className = "toolbarButton";
  btn.type = "button";
  btn.tabIndex = 0;
  const syncLabel = () => { btn.title = menuBtn.title || menuBtn.textContent.trim() || "Open File"; };
  syncLabel();
  new MutationObserver(syncLabel).observe(menuBtn, { attributes: true, attributeFilter: ["title"] });
  btn.addEventListener("click", () => menuBtn.click());
  anchor.parentElement.insertBefore(btn, anchor);
})();

// Guided open (?open=1, from the popup): the empty viewer shows one big "Choose a PDF" button that opens the
// viewer's file picker. Needed on Firefox, where extensions can't read local files by address. Dropping a file
// on the page also works (PDF.js handles that itself). The button goes away as soon as a document is loaded.
(function addChooseOverlay() {
  const params = new URLSearchParams(location.search);
  if (params.get("open") !== "1" || params.get("file")) return;
  const menuBtn = document.getElementById("secondaryOpenFile");
  if (!menuBtn) return;
  const btn = document.createElement("button");
  btn.id = "huemarkChoosePdf";
  btn.type = "button";
  btn.textContent = chrome.i18n.getMessage("pdfChoosePrompt") || "Choose a PDF, or drop one here";
  btn.style.cssText = "padding:28px 40px;font:600 18px system-ui,sans-serif;border:2px dashed #888;border-radius:12px;" +
    "background:#fff;color:#222;cursor:pointer;box-shadow:0 4px 18px rgba(0,0,0,.2);";
  btn.addEventListener("click", () => menuBtn.click());

  // A pasted link opens the online PDF in this viewer (same as the popup's "Open in HueMark").
  const form = document.createElement("form");
  form.id = "huemarkOpenLink";
  form.style.cssText = "display:flex;gap:6px;width:100%;";
  const input = document.createElement("input");
  input.type = "url";
  input.required = true;
  input.placeholder = chrome.i18n.getMessage("pdfLinkPlaceholder") || "Or paste a PDF link";
  input.style.cssText = "flex:1;padding:10px 12px;font:14px system-ui,sans-serif;border:1px solid #888;border-radius:8px;background:#fff;color:#222;";
  const go = document.createElement("button");
  go.type = "submit";
  go.textContent = "→";
  go.setAttribute("aria-label", input.placeholder);
  input.setAttribute("aria-label", input.placeholder);
  go.style.cssText = "padding:0 16px;font:600 18px system-ui,sans-serif;border:1px solid #888;border-radius:8px;background:#fff;color:#222;cursor:pointer;";
  form.append(input, go);
  const err = document.createElement("div");
  err.id = "huemarkLinkError";
  err.setAttribute("role", "alert");
  err.style.cssText = "display:none;padding:8px 12px;font:13px system-ui,sans-serif;border-radius:8px;background:#fde8e8;color:#8a1c1c;";
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    let url;
    try { url = new URL(input.value.trim()); } catch { return; }
    if (url.protocol !== "http:" && url.protocol !== "https:") return;
    const app = window.PDFViewerApplication;
    if (!app?.open) { location.href = `${location.pathname}?file=${encodeURIComponent(url.href)}`; return; }
    err.style.display = "none";
    // Open in place: on failure the overlay (and the typed link) stays so the address can be fixed.
    // On success the overlay goes away by itself (documentloaded) and the address is kept for reloads.
    app.open({ url: url.href }).then(
      () => history.replaceState(null, "", `${location.pathname}?file=${encodeURIComponent(url.href)}`),
      () => {
        err.textContent = chrome.i18n.getMessage("pdfLinkFailed") || "Couldn't open that link. Check the address and try again.";
        err.style.display = "block";
        input.focus();
      }
    );
  });

  const box = document.createElement("div");
  box.id = "huemarkChooseBox";
  box.style.cssText = "position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);z-index:100000;" +
    "display:flex;flex-direction:column;align-items:stretch;gap:12px;width:min(420px,90vw);";
  box.append(btn, form, err);
  document.body.appendChild(box);
  const hide = () => box.remove();
  let tries = 0;
  const waitForApp = setInterval(() => {
    const app = window.PDFViewerApplication;
    if (!app?.initializedPromise) { if (++tries > 500) clearInterval(waitForApp); return; }
    clearInterval(waitForApp);
    app.initializedPromise.then(() => {
      app.eventBus.on("documentloaded", hide);
      if (app.pdfDocument) hide();
    });
  }, 20);
})();
