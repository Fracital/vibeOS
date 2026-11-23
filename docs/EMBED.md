# The desktop embedded in a host page

`src/dom/embed.ts` mounts the vibeOS desktop inside another page (the STomp demo,
Fracital/powerMouse, keeps vibeOS as a submodule and bundles this module). The host hands it a
`BrowserHost` (`src/dom/types.ts`): its proxy, its tabs (`HostTab`, each with its live frame
element), its browser menu, its network (`fetch`, `relay`) and, optionally, its own names for
vibeOS's files (`pages`, `assets`). `mountDesktop(host)` returns `show(tabs, focus)`,
`hide()`, `adopt(tab)` and `runKey(key)`.

Standalone (`src/pages/index.astro`, no host) nothing of this applies: vibeBrowser makes its own
Stomp frames, the welcome window opens, and `assetUrl` returns every path unchanged.

## Host tabs and browser windows that dock

Embedded, every vibeBrowser tab that shows a page is one of the host's tabs: the tab's panel
holds the host's own frame element, moved there with `Element.moveBefore` so its document is
never reloaded, or, without `moveBefore`, left where the host keeps it and laid over the panel
(`overlayFrame` in `src/dom/browser.ts`). Standalone, vibeBrowser windows are tab groups that
dock (`src/dom/browserDock.ts`): a tab dragged out of its strip becomes a window of its own, and a
window dragged by its strip onto another merges its tabs into it, moving each live iframe.

Both work together, with nothing limited in host mode. A dock tab handed from one window to
another (`DockTab`, with its `LiveTabTransfer` in `liveTabs`) carries the `HostTab` it shows.
The window that adopts it first places the host's element in its new panel (an atomic move, or
none when the frame is laid over the panel), then the source window releases the tab
(`releaseTab`: it stops following the host tab, never closes it and never hands it back), and
the new window binds the host tab (`bindHost`). So in host mode:

- tear-off and merge keep the host's document, its scroll and its focus, with or without
  `moveBefore` (an overlaid frame is simply laid over its new panel);
- the host is never told to close or create a tab for a move, and its list of tabs stays the
  same;
- `hide()` reports each tab in the window it was moved to, and `show()` puts it back there.

A torn-off tab whose transfer is unavailable (its window closed meanwhile) falls back as it does
standalone, by URL: the new window asks the host for a new tab and the old one is closed.

The rest of host mode is as `origin/master` made it: new tabs, navigation, back, forward,
reload and close go to the host; the menu button opens the host's menu (`openMenu`), and Open
in browser is on the tab strip's context menu, while each tab keeps its own context menu (Reload
reloads the host tab); `runKey` runs newTab, closeTab, restoreTab, reload and hardReload in the
window on top; titles and icons come from the host, never fetched; and the panel's leave button
(`BrowserHost.leaveLabel`) sits right after the applications menu, wherever the panel layout
(`src/dom/panelPlugins.ts`) puts that menu.

## Files next to the module

The host bundles `src/dom/embed.ts` into one ES module that defines `__VIBEOS_EMBED__`, and
rebases its stylesheets' root-relative `url(/...)` to the directory of `embed.css`. The sources
name every static file through `assetUrl` (`src/dom/types.ts`), so they are found next to the
module, under the host's own names when it gives them. A host serves, next to `embed.js`:

| Directory | From | Used by |
| --- | --- | --- |
| `tango/`, `appfiles/` | `tango/`, `appfiles/` | icons, wallpapers, games |
| `cursors/`, `icons/`, `stomp-bookmarks/`, `licenses/`, `LICENSE.md` | `public/` | pointers, bookmarks, about |
| `fonts/` | `public/fonts/` | Open Sans and Inconsolata (`src/dom/fonts.css`) |
| `themes/` | `themes/` | Arc window decorations and previews |
| `dusk/` | `public/dusk/`, staged by `tooling/stage-dusk.mjs` | the browser kernel (terminal, file manager, desktop icons, ssh, git) |
| `wasm-apps/` | `public/wasm-apps/` | the bundled WebAssembly examples |

`themes/`, `dusk/` and `wasm-apps/` are new since the host's list was written. LunaSSH's Dusk
command (`dusk/ssh/dusk.mjs`) is imported from `dusk/` at run time, as Nova is, instead of
being bundled: it also carries a Node-only socket transport (`require("node:net")`) that a
browser bundle cannot resolve. The kernel needs `SharedArrayBuffer`, so the host page must be
cross-origin isolated for it, as vibeOS's own page is.

The native XFCE runtimes (`/native/`) are not part of the embed: `nativeEnabled`
(`src/dom/variant.ts`) is false in a bundle that defines `__VIBEOS_EMBED__`, so their menu
entries are absent, and the paths of those runtimes stay root-relative. The emulator's files
come from their pinned sources through the host's `fetch` (`src/dom/v86files.ts`).

## Minimized windows

A minimized window keeps its layout box (`visibility: hidden`, `pointer-events: none`) and is
`inert`, so a frame in it keeps its scroll, focus and selection. The transients that the window
manager hides with their parent (`minimizedWithParent` in `src/dom/desktop.ts`, which GTK
toplevels from `src/dom/gtkWm.ts` use too) are inert with it. Windows on another workspace are
still `display: none` (`.vo-workspace-hidden`, `src/dom/xfceLayout.css`).

## Checks

`node tooling/smoke-embed.mjs` bundles the module as a host does (esbuild when it resolves, or
the esbuild of `VIBEOS_EMBED_ESBUILD`, else Vite's library build), serves it under a neutral
directory with a minimal cross-origin isolated host page of plain iframe tabs, and checks
`show`, `adopt`, `runKey`, tear-off and merge of host tabs, minimize, `hide` and `show` again
(order, live documents, bounds), the leave button, the fonts and the console, then the same
without `moveBefore`, where the frames are laid over their windows.
