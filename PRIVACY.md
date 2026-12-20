# HueMark Privacy Policy

_Last updated: 2026-12-16_

HueMark does not collect, transmit, or sell any user data.

## What HueMark stores, and where

- Your search terms, their assigned colors, your saved term lists (up to 10
  lists, each with its own terms and colors), and your settings (whole-word
  matching, colorblind palette, toolbar position, etc.) are saved using the
  browser's built-in `chrome.storage.local` API.
- Your Copy matches preferences (format, mode, citation style) and whether the
  popup's "Advanced" section was left open are saved the same way.
- Whether you have seen or dismissed the one-time keyboard-shortcut tip, and
  whether you dismissed the "Allow access to file URLs" reminder, are saved the
  same way.
- When Copy matches has collected a result that you have not copied yet, that
  result (the matched text with the text around it) is held in the browser's
  session storage. Session storage is cleared when the browser closes. If the
  browser has no session storage, the result is kept in `chrome.storage.local`
  instead, until you copy it.
- HueMark is off in every tab until you switch it on for that tab. To remember
  which tabs are switched on, it keeps an in-memory list of browser tab numbers
  in session storage. It stores no website addresses, site names, page titles
  or browsing history, and the list is cleared when a tab or the browser closes.
- This data is stored **only on your own device**. It is never synced to a
  server, sent to HueMark's developer, or shared with any third party.
- HueMark itself never sends your terms anywhere. While HueMark is switched on
  in a tab, however, the highlights it adds to a page carry your search terms
  in the page's own markup (a `data-huemark-term` attribute). Scripts that the
  website itself runs on that page can read them, as they can read anything on
  the page. Switch HueMark off for the tab to remove the highlights.
- A small "donate prompt dismissed" flag is also kept in local storage if you
  dismiss that prompt. It holds no personal data.
- Uninstalling the extension removes this data.

## Copy matches and the clipboard

- When you click Copy matches, HueMark reads the text of the page you are on,
  including its embedded frames, in your browser. This happens only after you
  start Copy matches. It can continue while the popup is closed.
- Text is written to your clipboard only when you click Copy. HueMark does not
  read your clipboard.
- The collected text is not sent anywhere.

## What HueMark does not do

- No analytics, telemetry, or usage tracking.
- No external servers of any kind. HueMark makes no network requests on your
  behalf, other than loading a PDF you open in its bundled viewer.
- No advertising or ad networks.
- No sale or sharing of data, because none is collected in the first place.

## Permissions

HueMark requests these permissions: `storage`, `scripting`, `activeTab`,
`declarativeNetRequest`, `webRequest`, `contextMenus`, and host access to all
sites (`<all_urls>`). They are used only to:

- highlight text on any page or PDF you choose to use HueMark on;
- read the page's text for Copy matches, when you ask for it;
- offer to open a PDF in HueMark's bundled PDF.js viewer (or, if you choose
  "Open in HueMark" in the popup, redirect PDF navigations there), because
  browsers don't allow third-party scripts inside their built-in PDF viewer.
  Your choice (ask, open, or leave alone) is stored on your device; dismissing
  the offer is remembered in memory for that tab only, never by address;
- while HueMark is switched on for a tab, replace a PDF embedded in the page
  with the same bundled viewer, and put the original back when you switch off;
- recognise PDFs whose address does not end in ".pdf". For this, `webRequest`
  reads only the `Content-Type` and `Content-Disposition` headers of a page you
  open, in the browser, to see whether it is a PDF. Nothing is stored, logged
  or sent anywhere, and no request is blocked or changed; and
- add an "Add selection to HueMark" item to the right-click menu for selected
  text.

None of these permissions are used to collect or transmit data.

## Contact

Questions about this policy can be raised via the [HueMark GitHub
repository](https://github.com/nawaz13bit/HueMark).
