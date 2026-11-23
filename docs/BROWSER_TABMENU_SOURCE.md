# vibeBrowser tab context menu

The tab menu follows the tab actions implemented in Chromium's `TabStripModel`.

- Chromium source: https://chromium.googlesource.com/chromium/src/+/refs/heads/main/chrome/browser/ui/tabs/tab_strip_model.cc
- Chromium command declarations and enabled state: https://chromium.googlesource.com/chromium/src/+/refs/heads/main/chrome/browser/ui/tabs/tab_strip_model.h

Chromium dispatches commands to a tab context index (or a selected group). The vibeBrowser menu is inspired by these actions and draws its own HTML menu. It is not a Chromium code port. Actions operate on vibeBrowser's existing `BrowserTab` model and `VibeChromeTabs` instance. The menu includes New Tab, Reload, Duplicate, Close, Close Other Tabs, and Reopen Closed Tab. The final action uses the browser window's existing recently closed stack. Closing the last tab closes its window, consistent with existing browser behavior.

The menu is positioned within its browser root, clamped to available space, and dismissed by Escape, outside pointer interaction, tab activation, and tab closing. Drag and detach gestures continue to be owned by `VibeChromeTabs` and `browserDock`.

Run `node tooling/smoke-browser-tabmenu.mjs` against the existing development server on port 4321 and existing Chrome CDP instance on port 9357. Override these with `VIBEOS_TEST_URL` and `VIBEOS_CDP_PORT`.
