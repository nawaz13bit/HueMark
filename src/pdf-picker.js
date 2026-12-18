// HueMark PDF viewer helper (loaded by vendor/pdfjs/web/viewer.html).
//
// Legacy ?pick=<id> flow: fetch bytes stashed by background.js and load
// them straight into PDF.js. The viewer's own toolbar is left untouched.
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

(function () {
  const id =new URLSearchParams(location.search).get("pick");
  if (!id) return;

  chrome.runtime.sendMessage({ type: "huemark:fetchPickedPdf", id }).then((entry) => {
    if (!entry?.base64) return;
    const bytes = Uint8Array.from(atob(entry.base64), (c) => c.charCodeAt(0));
    const openWithData = () => {
      window.PDFViewerApplication.open({ data: bytes, filename: entry.name });
    };
    // window.PDFViewerApplication.initializedPromise isn't set until
    // PDFViewerApplication.run() actually starts, so poll for it.
    const waitForApp = setInterval(() => {
      const promise = window.PDFViewerApplication?.initializedPromise;
      if (!promise) return;
      clearInterval(waitForApp);
      promise.then(openWithData);
    }, 20);
  });
})();
