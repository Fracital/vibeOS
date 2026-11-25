# vibeOS HTML5 rebuild handoff

Updated November 21, 2026. The work is uncommitted on `master`.

## Reference and active implementation

The unchanged original is preserved in the detached worktree `.worktrees/original` at
commit `81fde71`. It still runs with `python3 -m http.server 4322 --bind 127.0.0.1`
from that directory.

The active single-page app uses Astro, native HTML/CSS and strict TypeScript modules.
The entry is `src/pages/index.astro`. The shell, desktop apps, browser and emulator
are in `src/dom/`. Its assets are available at historic root URLs through `public/`.
The Cloudflare Pages build output is `dist/`, with `public/_redirects` supplying
the SPA fallback. `src/desktop/` retains compatibility TypeScript copies of the old
canvas runtime as a migration reference, and is not used by the production entry.
Third-party vendor libraries remain separately maintained. The v86 JavaScript and wasm
were subsequently replaced together from the official `v86@0.5.473` npm tarball;
`scripts/v86/UPSTREAM` records their hashes and provenance. The other vendor
files retain their original bytes.

## Welcome window and first-boot setup

The startup screen in `src/dom/welcome.ts` and `welcome.css` uses the compact
"Getting Started with Windows 2000" layout as a visual reference:
https://guidebookgallery.org/screenshots/welcome/ and
https://discover.hubpages.com/technology/Install-Windows-2000-Professional-In-Oracle-VM-VirtualBox.
It uses original vibeOS branding, a small logo header, topic navigation, brief
onboarding instructions and a footer preference.

By default it opens once on each desktop boot. The startup checkbox and
"Never show again" button update the shared local preference
`vibeos.welcome.showOnBoot.v1`. The Settings > General page exposes the same
checkbox and a manual "Open Welcome" action; Applications > Settings >
Getting Started opens it too. A singleton prevents duplicate welcome windows.
The welcome window offers direct actions for vibeBrowser and App Manager.

`node tooling/smoke-welcome.mjs` reuses an existing CDP browser endpoint at
port 9357, checks the first boot, topic navigation, never-show persistence,
reload behavior, re-enabling from Settings, manual opening, and preference
synchronization, then restores the test browser's original storage value.
The test screenshot is `.parity/welcome-startup.png`. The original Windows 2000
popup was not part of the old vibeOS baseline, so parity snapshots dismiss the
optional window before comparing the desktop underneath it.

## Browser tab tear-off and window groups

The new browser drag behavior is implemented in `src/dom/chromeTabStrip.ts`,
`src/dom/browserDock.ts`, and `src/dom/browser.ts`. Drag a browser tab more
than 64 pixels vertically away from its strip or 90 pixels beyond its side
to tear it into a separate window. The new window follows the held pointer.
Release on the desktop to keep it separate, or hover over another browser's
tab strip to see the blue snap target and release to merge the tab.
Moving away from a snap target clears the preview and keeps dragging.

Each browser window is a group of tabs. Drag an existing browser window by
unused space on its tab bar onto another browser's tab bar to merge the entire
group in its current tab order. This also works when the source has only one
tab. The original window closes after its tabs have been added, so no empty
browser window remains. Press Escape during a drag to cancel docking. A
transparent pointer shield keeps tear-off dragging responsive over iframes.
The same-window Chrome tab reorder animation and shortcut controls remain.

Currently the transferred tab keeps its URL, title, favicon, and tab order,
but its proxied page reloads in the destination window. In-page form state,
scroll position, and backward/forward history may therefore reset on a move.
Window grouping is currently scoped to vibeBrowser windows. Arbitrary desktop
application windows do not yet join browser tab groups.

`tooling/smoke-docking.mjs` checks floating-window drag, persistent URL across
tear and merge, iframe drag shield lifecycle, snap preview, moving away from
the snap target, whole-window merging, immediate drop-to-merge, last-tab moves,
and Escape cancellation. Its visual preview is
`.parity/browser-dock-preview.png` (ignored by Git). Existing
`tooling/smoke-tabdrag.mjs` continues to check the horizontal sort animation,
keyboard shortcuts, bookmarks, and drag cancellation inside the row.

The Astro migration was committed on November 21 as `82b9988` and pushed to
`Fracital/vibeOS` master without coauthor trailers. The subsequent docking
feature remains uncommitted for review.

## Docklike taskbar and native XFCE migration

The top panel now uses a dedicated Docklike-style grouped taskbar rather than
creating task buttons only for minimized windows. `src/dom/docklike.ts` and
`src/dom/docklike.css` own the icon groups, saved pin/order preferences,
window picker, context menu, open-count indicators and keyboard shortcuts.
`src/dom/desktop.ts` registers window handles when opened and refreshes
them on title/icon, focus, minimize, restore and close. Its interfaces are
independent of the existing window manager so the panel can be removed
when XFCE owns the native desktop.

Defaults pin vibeBrowser, Terminal, Text Editor, JS Terminal, Settings
and Emulator.
Left click launches or activates, and clicking the only active instance
minimizes it. Shift-click opens another instance; middle-click closes
all windows in a group; scrolling an icon cycles through its windows.
Hover reveals per-window entries and close buttons. Right click provides
new instance, pin/unpin, show, minimize all and close all. Dragging groups
reorders the panel and persists order. Super+1 through Super+9 activates
the corresponding group. Groups remain while running even if unpinned.
Applications opened as webviews/games also get stable groups and can be
pinned across reloads with their launch URLs.

Storage keys:

- `vibeos.docklike.pinned.v1` for icon pinning
- `vibeos.docklike.order.v1` for group order
- `vibeos.docklike.webapps.v1` for web launcher metadata

`tooling/smoke-docklike.mjs` verifies pins, group counts, indicators,
minimize/restore, window cycling, contextual actions, saved order,
Super+1, web app pin/relaunch, narrow viewport overflow, and corrupted
storage recovery. Its desktop screenshot is
`.parity/docklike-default.png`.

The original XFCE plugin implementation was inspected in the ignored
`.worktrees/xfce-docklike-upstream/` at upstream mirror revision
`1e9d022`, notably `src/Dock.cpp`, `src/Group.cpp` and
`src/GroupMenu.cpp`. The web implementation follows its behaviors rather
than copying the GTK/C++ source.
Official documentation:
https://docs.xfce.org/panel-plugins/xfce4-docklike-plugin/start

**Architecture direction:** the long-term desktop should boot Linux and
real XFCE4/xfwm4/xfce4-panel instead of extending the HTML window manager.
The first practical proof of concept is upstream v86_64 booting Debian
XFCE from a streamed disk. See `docs/NATIVE_XFCE.md` for the kernel versus
desktop split, the tested upstream profile, dependency requirements,
WebAssembly-native alternatives, integration bridge, and migration stages.

## Recent desktop improvements

The HTML5 shell now dismisses Applications when launching an entry or clicking
outside the menu. Window content and embedded iframe focus raise their owner
window. The clock offers a hover and keyboard-focus date/time tooltip, and native
scrollbars use a Windows-like track and thumb. The v86 display scales within
its available viewport without a page scrollbar.

Mouse and Touchpad settings are available from the Settings menu. Kittydog Crystal
is the default cursor theme, with 23 original Xcursor sprites converted from the
user-provided archive into `public/cursors/kittydog/`. Tango Classic and the
system cursor are selectable with live previews. The old pointer acceleration
setting has been replaced with cursor speed (0.5x to 2x) and image size
(16px to 64px), persisted under `vibeos.mouse.settings`. Cursor images are
resized for the actual themed cursor and their live preview. Browser security
prevents a site from changing the physical OS mouse speed; the speed control
instead adjusts vibeOS desktop window dragging.

## Browser kernel, Node APIs, Git, SSH and XFCE Terminal

The current userland kernel is backed by `@nightnetwork/dusk@1.0.1`.
It provides separate worker processes with PIDs and stdin/stdout/stderr,
a persistent OPFS-backed filesystem, an interactive POSIX-like shell, a
Node-compatible runtime and Wisp network transport. `src/dom/kernel.ts`
owns the process manager, while `src/dom/childProcess.ts` exports async
Node-style `spawn`, `exec`, `execFile` and `fork` for desktop apps.
`src/dom/fsPromises.ts` provides a broad async filesystem facade with file
handles, directory iteration, recursive globs, watching and vector I/O.
The browser host is not a Linux kernel; real native XFCE4 remains the later
Linux guest migration described in `docs/NATIVE_XFCE.md`.

Git is implemented with `isomorphic-git` over the same OPFS and Nova/Wisp
transport. Local init/config/add/commit/status/log and public HTTPS
`git clone` have passed browser tests. LunaSSH is registered as the
`ssh` command, and Terminal > Connect over SSH opens a direct session.
The shell was adjusted so its actual command dispatch reaches the Git and
SSH adapters. Shell `curl` and direct process `curl` both fetched
`https://example.com/` over Wisp with an HTTP 200 response. An authenticated
SSH connection and private Git credentials still need external integration
testing. A live SSH handshake with GitHub on port 443 passed host-key
verification using an independently checked GitHub-published ECDSA fingerprint,
then ended with the expected authentication rejection because no credentials
were supplied.

`src/dom/terminal.ts` and `terminal.css` now recreate the classic
XFCE Terminal structure, using the official `terminal-window.c` actions
as a reference. The Files pane and bottom PID/OPFS status line are removed.
Its menus are File, Edit, View, Terminal, Tabs and Help. The UI supports
running per-tab workers, GTK-style tab strip, tab drag/reorder, live tab
detach into another window, process cleanup, undo close, keyboard navigation,
search, terminal preferences and an optional toolbar. The JS Terminal uses
a persistent worker-backed `node:repl`, while the normal Terminal uses
the Dusk POSIX-like shell.

The following all passed against a real Chromium instance: `npm run check`,
`tooling/smoke-kernel.mjs`, `tooling/smoke-kernel.mjs --network`,
`tooling/smoke-kernel.mjs --git-remote`,
`tooling/smoke-fs-promises.mjs`, `tooling/smoke-xfce-terminal.mjs`,
`tooling/smoke-features.mjs`, `tooling/smoke-tabdrag.mjs`,
`tooling/smoke-docking.mjs`, `tooling/smoke-docklike.mjs`, and
`tooling/smoke-welcome.mjs`. The last production-equivalent Astro build
contained 3,897 files, with all 3,815 historical assets matching SHA-256
and a largest file size of 11.12 MiB, under Cloudflare Pages limits.

For a supported API matrix, tested examples, deployment requirements,
shortcuts, runtime differences from Node and remaining limitations, read
`docs/BROWSER_KERNEL.md`.

The browser now has classic Chrome-styled tabs, bookmarks, navigation controls,
keyboard shortcuts and separate STomp frames. `src/dom/catalog.ts` keeps
metadata-backed website titles, descriptions, icons and manifests, using the
original Tango icons only when metadata is unavailable. The Installed Apps
category and App Manager support installing, launching and uninstalling STomp
apps and PWA launchers. A PWA launcher installed in vibeOS is not a host-browser
or operating-system installation. Chrome Canvas opens through STomp without
an additional URL strip or "Open in browser" button. Its iframe fills the
web-app content area directly below the native vibeOS window titlebar. A live
proxy smoke test returned the site title `Canvas` and a STomp-encoded iframe
URL without console errors.

The November 20 Chrome interaction pass further tightened the interface.
Buttons and their labels are non-selectable, and Applications keeps only one
category expanded at a time, including nested menus. The browser now places the
original vibeOS window-manager controls in the same slim blue tab bar, reusing
the Tango min, max and close icons rather than creating separate browser buttons.
A minimized browser
can be restored from its taskbar button; double-clicking the free tabstrip
area maximizes or restores the window. Tabs reorder by drag and drop, can
accept dropped bookmarks, and middle-click closes one. Bookmarks reorder by
drag and drop and persist in the local browser profile.

`src/dom/bookmarks.ts` seeds the exact ten STomp demo bookmarks from
Fracital/powerMouse revision `058c7e729c67f1a2f31b09ed3919652572aa315c`:
Fracital, vibeOS, estrogen, Krunk, Reddit, Google, YouTube, Discord,
Chrome Web Store and N SVG. Curated icons from that pinned revision are in
`public/stomp-bookmarks/icons/`, with SHA-256 hashes in the adjacent `SOURCE`.
The module imports existing vibeBrowser bookmark data before initializing its
own saved order. It can read a same-origin `stomp-demo:bookmarks` store, but
browser origin isolation prevents directly reading the remote STomp demo's
storage on `stomp.fracit.al`. The New Tab layout also reflects Chrome's older
grid-and-sidebar approach, with bookmarks, search and recently closed tabs.

`tooling/smoke-features.mjs` includes assertions for single-category menu
expansion, non-selectable button labels, exact STomp bookmark names/icons,
bookmark drag and saved order, tab reordering, middle-click close, the
integrated window buttons and taskbar restoration. The follow-up browser
test passed these checks in Chromium before and after the final New Tab visual
pass. A subsequent Windows 8-era pass replaces the early three-column
most-visited/sidebar mockup with a responsive Apps-first launcher. The new
bookmark icon paths and pinned
SHA-256 checks are also validated in `tooling/check-build.mjs`. The latest
full Astro build and strict TypeScript check pass, with 3,869 files in the
validated staging output (`/dev/shm/vibeos-astro`)
within Cloudflare Pages limits and all 3,815 original assets still matching.

## 2012 to 2014 Chrome on Windows 8 redesign

The browser now follows the pre-Material Chrome desktop look from the Windows 8
period, rather than the older 2008/2009 version: desaturated blue window frame,
low-angle trapezoid tabs, white active tab continuous with the toolbar, classic
gray-blue omnibox, compact bookmark strip and integrated window controls. The
bookmarks row now shares one continuous 65px toolbar gradient with the address
and navigation controls, with no separating border or visible native scrollbar.
Horizontal bookmark scrolling and drag reordering remain available; when the
bookmarks bar is hidden, the toolbar supplies the bottom border instead. The
new-tab page is the **Apps** page itself (not a bookmark-bar link). It displays
the original STomp site shortcuts, plus apps installed within vibeOS, with
large 64px icons and responsive layout. The original YouTube logo did not fit
the square tile cleanly, so `/icons/youtube.svg` is a locally drawn, properly
proportioned red play-button icon rather than a stretched bitmap.

The hand-built tab DOM was replaced with the MIT-licensed `chrome-tabs@5.4.0`
package, which depends on `draggabilly@2.2.0`. Chrome Tabs still supplies the
tab shapes, layout and reorder operations. Its Draggabilly event handling was
later deliberately disabled in the typed `src/dom/chromeTabStrip.ts` adapter:
the upstream implementation rebuilds drag instances on tab changes and uses
delayed drag cleanup, which proved unreliable with repeated operations.

The adapter now owns one pointer-driven, horizontally constrained drag session
at a time. It caches geometry at pointer-down, waits for a 5px movement, moves
at animation-frame rate, uses a 7px reorder hysteresis and animated neighboring
tabs, then settles into the new slot. Escape, pointer cancellation, window blur,
visibility changes, resizing and tab closure end the drag without leaving
stale transforms or sorting classes. Cancelled drags restore original order.
Tabs no longer shrink to an unclickable 24px minimum: the strip scrolls at a
readable minimum width, supports wheel scrolling and scrolls automatically
near its edges while dragging. Keyboard-selected tabs are brought into view.
Reduced-motion preferences disable settle animation without disabling drag.
The decorative browser icon at the start of the upper tab strip was removed.
The original Tango window controls remain in the same slim bar.

`src/dom/browser.ts` continues to manage STomp frames, tab state, keyboard
shortcuts, and modified link clicks. Closing a tab during drag now resolves
its current model position after cancellation, avoiding a stale-index bug that
previously left a closed entry in keyboard tab navigation. Bookmarks retain
persistent native drag-and-drop reordering, and middle-click closes a tab.

Chrome-like modified link gestures are supported for bookmarks, the Apps page,
and accessible STomp-proxied documents: Ctrl-click or middle-click opens a
background tab; Ctrl+Shift-click opens a foreground tab; Shift-click opens a
separate vibeOS browser window. Accessible iframe documents forward their
keyboard events and hyperlink modifier gestures to the browser window. Cross-
origin frames that cannot expose their document cannot be intercepted by the
host DOM, so support there depends on the STomp controller.

The browser keyboard shortcuts include Ctrl+T/W/Shift+T, Ctrl+Tab and
Ctrl+Shift+Tab, Ctrl+1 through 9, Ctrl+L or Alt+D, Ctrl+R/F5,
Alt+Left/Right, Ctrl+D, Ctrl+Shift+B, Ctrl+Plus/Minus/0,
Ctrl+Shift+PageUp/PageDown, Escape, and Ctrl+N (new vibeOS browser window).
`tooling/smoke-tabdrag.mjs` tests keyboard shortcuts, drag movement and release,
horizontal clamp, rapid reversals, Escape/blur/pointercancel, closing while
dragging, reduced motion, modified clicks, crowded tab scrolling and same-origin
iframe interactions. The latest staging run passed 33 of 33 tests with zero
runtime errors. The broader
app smoke test also verified that the three native window controls were moved
into the tab bar and that STomp, App Manager and FreeDOS still work. No commits or
deployments were made.

The `chrome-tabs` and `draggabilly` MIT notices are published in
`public/licenses/` and checked with other built assets. The source parity
check and the complete Astro build checker passed against the staging output,
including all 3,815 original asset hashes and Cloudflare file limits. On this
machine the default disk-backed `dist/` copy became stuck in filesystem I/O,
so `VIBEOS_DIST_ROOT=/dev/shm/vibeos-astro node tooling/check-build.mjs` was
used to verify the finished production-equivalent Astro output.

`tooling/smoke-features.mjs` verifies menu dismissal, mouse theme and pointer
response, clock tooltip, iframe window stacking, browser tab actions, App Manager
install/uninstall and FreeDOS viewport scaling. `--remote-stomp` adds the live
Chrome Canvas relay check. An earlier local production build on November 20
passed strict TypeScript checks, copied 3,815 original assets with matching
SHA-256, and produced 3,855 Cloudflare-compatible files.

## Checks already performed

- `npm run build` and `npm run check` pass, including strict TypeScript checking
  and static asset comparisons. The most recent full build verified 3,815 source
  assets and 3,815 deployed assets by SHA-256, within Cloudflare Pages limits.
- `tooling/parity-browser.mjs` opens the original and the Astro site in Chrome
  at ports 4322 and 4321. It saves screenshots and observations to `.parity/`.
  The harness recognizes both canvas and native DOM versions, and can be run
  with `--size=800x600` or `--size=1920x1080`.
- The native desktop opens Settings, Text Editor, JS Terminal, Wallpaper Picker,
  2048, Tetris, Breakout, vibeBrowser and the DuckDuckGo webview.
  All three embedded HTML games loaded. The v86 emulator booted Floppy Bird.
  The browser checks recorded no JavaScript exceptions.
- The v86 replacement also passed an isolated FreeDOS boot in Chromium with the
  existing BIOS and floppy. The HTML5 emulator now uses the original VM, State,
  Systems, Online, and Games top menus. Its pause icon and status appear in the
  original locations; file state import/export and in-memory Save/Load are present.
  Tests assert FreeDOS boot, then a Floppy Bird boot with 320x200 framebuffer
  rendered at exactly 640x400, including the running state indicator. Streaming
  operating systems and guest networking remain unverified.
- External webviews now attach to the shared Stomp controller rather than loading
  DuckDuckGo or Bing directly. Live Chrome Canvas through STomp was verified by
  `tooling/smoke-features.mjs --remote-stomp`: the iframe had an encoded STomp
  URL, its site title resolved to Canvas, and no runtime console errors appeared.

## Remaining parity work

**Visual fidelity is close but not yet pixel-identical.** The controlled comparison
`tooling/compare-classic.mjs` launches the same apps in the original and new
desktop with menus dismissed. The latest paired screenshots at 1366x768 and
800x600 show these approximate fractions of pixels differing by more than
3 RGB levels:

| State | 1366x768 | 800x600 |
| --- | ---: | ---: |
| Empty desktop | 0.13% | 0.28% |
| Settings | 5.56% | 12.15% |
| JS Terminal | 2.21% | 4.81% |
| Text Editor | 4.34% | 3.90% |
| Wallpaper Picker | 5.76% | 8.70% |
| Floppy Bird VM | 6.19% | 13.58% |

These differences include independently advancing emulator frames, the clock,
and deliberate additions such as the new welcome preference and native window
minimize/maximize buttons. The wallpaper picker now arranges seven thumbnails
per row at standard desktop widths and wraps them on narrower screens, as the
original did. The editor uses the original orange rich-text toggle. The
original canvas screenshots remain the visual reference.

**Behavior still needing coverage:** full navigation across diverse external
websites, all remaining guest operating systems, streamed remote disk images,
guest networking, all editor commands and state-management edge cases.
Many functional operations have been covered: window placement, stacking,
resizing, menus, browser shortcuts, bookmark persistence, tab dragging,
App Manager install/uninstall, emulator game boot, welcome window persistence
and startup settings. The native JS Terminal deliberately evaluates code inside
a sandboxed iframe. The original evaluated code in the desktop global context,
so this remains an intentional behavioral difference.
Cloudflare Pages deep-link fallback has been configured but has not been tested
on a deployed Pages instance. The local Astro preview does not implement that
fallback.

## Next verification

Run `npm install` once, `npm run dev` for development, `npm run build` for the
production output and `npm run preview -- --host 127.0.0.1 --port 4321` for
comparison. Serve the detached original on port 4322, then run
`node tooling/compare-classic.mjs --size=1366x768` and
`node tooling/compare-classic.mjs --size=800x600` to capture synchronized
desktop and app states. Use `node tooling/smoke-welcome.mjs` and
`tooling/smoke-features.mjs` for behavioral checks. The latest strict
TypeScript check and full Astro staging build passed, with 3,815 original
static assets matching by SHA-256 and 3,869 deployed files under Cloudflare
Pages limits. Build staging on this host uses
`npx astro build --outDir /dev/shm/vibeos-astro-final` and
`VIBEOS_DIST_ROOT=/dev/shm/vibeos-astro-final node tooling/check-build.mjs`
because writing to the disk-backed `dist/` has previously stalled.

No Git commits, pushes, rebases or pull requests were made.

## Xfce settings source and browser implementation

See [`docs/XFCE_SETTINGS_SOURCE.md`](XFCE_SETTINGS_SOURCE.md) for verified official
`xfce-mirror` C and Glade paths, upstream function names and line references
for Settings Manager, Appearance, Keyboard, Settings Editor, Xfconf,
`xfsettingsd`, About Xfce, XFWM4, the Panel and `xfdesktop`.
It maps the active browser framework in `src/dom/xfconf.ts`,
`src/dom/xfceLayout.ts`, `src/dom/xfceSettings.ts` and `desktop.ts`.
The framework validates typed channel properties, persists versioned changes
in `vibeos.xfconf.v1`, synchronizes same-origin tabs and applies supported
DOM layout updates immediately. It is not a native Xfconf daemon, GTK settings
application or Linux desktop, and native-only limitations are enumerated there.

## November 21: vibeOS panel, desktop and context menus

The operating system stays branded vibeOS. The About page and Terminal help
dialog use that name, while Xfce is credited as the upstream reference.

Docklike hover previews now regenerate when windows open, close or change.
The preview closes after its final window exits. This is covered by
tooling/smoke-docklike.mjs using real browser interactions.

The Applications Menu plugin has source-matched properties for its icon,
button title, title visibility, generic names, menu icons and tooltips.
Settings > Panel > Applications Menu controls the visible start button
immediately, and a right click on the button opens the plugin settings.
The panel background has its own right-click menu, distinct from taskbar
item menus, with item configuration, locking and preferences. The separate
panel plugin registry in src/dom/panelPlugins.ts preserves the original
compact layout by default and allows Show Desktop, Clock and Separator
plugins to be added, removed and reordered with persistence.
Lock Panel now actually hides movement grips. Unlocking displays draggable
handles which move the panel to the upper or lower edge, including keyboard
arrow support. This follows the Xfce panel's source-documented lock behavior.
See docs/XFCE_PANEL_SOURCE.md.

The desktop supports a source-inspired background right-click menu with
a recursively nested Applications tree,
middle-click live window list, and keyboard context menu. Real OPFS desktop
file icons are mounted from /home/user/Desktop with persisted icon positions
and context actions. Guest file copy/cut/paste is shared across the desktop
and the File Manager. Desktop create file/folder and paste actions create
real virtual files. See docs/XFDESKTOP_SOURCE.md.

The browser-backed File Manager has folder navigation, address bar,
history, sorting, show/hide hidden files, text preview, create, rename,
copy, paste, duplicate, properties and permanent deletion; it marks Trash
unsupported instead of inventing behavior. See docs/THUNAR_SOURCE.md.
Every window titlebar has xfwm4's window menu, drawn and driven as a GTK 3
Adwaita menu (keyboard navigation, mnemonics, the workspace submenu, Move
and Resize). See docs/WINDOW_MENU_SOURCE.md. vibeBrowser has a six-action tab context menu;
see docs/BROWSER_TABMENU_SOURCE.md.

Chromium regression scripts include smoke-docklike, smoke-panel-config,
smoke-panel-context, smoke-panel-plugins, smoke-desktop-menu,
smoke-desktop-icons, smoke-file-manager, smoke-window-menu,
smoke-browser-tabmenu, smoke-xfce-settings and smoke-xfce-terminal.
The file-manager smoke verifies virtual clipboard sharing in both directions
and removes its own fixtures. Strict TypeScript and original asset hash
checks remain in place.

This is source-referenced browser parity, not native GTK or a full 1:1
port. Multiple independent panels, the full panel plugin ABI, systray,
workspace pager, GVfs, system Trash, templates, full Thunar multi-select
and Garcon custom menu file parsing remain future work.
The working tree is uncommitted and no deployment was performed.

## November 21: browser Node REPL follow-up

The browser-hosted `/bin/vibe-repl` now provides readable error names and
messages instead of exposing Dusk's generated worker-loader stack paths.
Its built-in `fs`, `require('node:fs')`, `util.format()`, dynamic imports,
input history, and subsequent commands after errors were verified through
an actual Chromium PTY in `tooling/smoke-repl-errors.mjs`.

A follow-up caught an additional error in the compatibility rewrite for
dynamic `import(...)`: a global regular expression changed user strings
such as `"import("` to `"__import__("`. `src/dom/kernel.ts` now rewrites code
tokens without changing strings, template literals, comments, or object
methods named `import`. Dusk also counts parentheses inside regular expression literals as unmatched
multiline input. The wrapper validates complete JavaScript syntax before
relying on this heuristic, so expressions with escaped regex parentheses
complete normally while unfinished statements still use multiline input.
The expanded browser REPL smoke passes all 15 cases with zero browser
exceptions, concise user errors, command history and correct `.exit`.

The Node module smoke, process tools smoke, and full kernel smoke also pass.
`npm run check` passes strict TypeScript and 3,815/3,815 SHA-256 source
asset parity checks. The separate Linux compatibility audit currently
reports 48 supported and nine incomplete probes out of 57; permissions,
symlinks, shell job control, and parts of `/proc`, `/dev`, and `/sys` are
not yet native Linux-compatible. No commit or deployment was performed.

## November 21: persistent guest Trash and continued parity work

`src/dom/trash.ts` now implements a freedesktop-style home Trash in the
same persistent Dusk guest filesystem as the Terminal and File Manager.
Files move into `/home/user/.local/share/Trash/files` with original
locations and deletion dates recorded under `Trash/info/*.trashinfo`.
The underlying TFS implementation can retain stale metadata for reused
Trash filenames, so each move uses an immutable unique storage name
while the File Manager displays the original filename from its metadata.

File Manager's former disabled Move to Trash action now works. Its Places
sidebar includes Trash, with Restore, Empty Trash, and Delete Permanently.
Delete defaults to Trash, Shift+Delete confirms permanent removal, and
restoring refuses to overwrite files or recreate missing parent folders.
The desktop icon menu now offers the same real Move to Trash operation,
with keyboard Delete and Shift+Delete support. These actions only affect
virtual guest files, never host filesystem files.

`tooling/smoke-file-manager.mjs` now verifies the actual browser
move/restore cycle, metadata preservation, repeated moves, keyboard
Delete, collision-safe restoration, and filenames close to the guest
filesystem's directory-component limit. `tooling/smoke-desktop-icons.mjs`
verifies desktop icon Trash and restore. Both passed in Chromium with
zero console errors. `npm run check` passed TypeScript and 3,815 source
asset SHA-256 checks. Automated tests deliberately do not empty any
pre-existing persistent Trash contents.

An additional regression pass succeeded across ten Chromium suites:
`smoke-docklike`, `smoke-panel-config`, `smoke-panel-context`,
`smoke-panel-plugins`, `smoke-desktop-menu`, `smoke-window-menu`,
`smoke-browser-tabmenu`, `smoke-tabdrag`, `smoke-features`, and
`smoke-wasm-apps`. A fresh production-equivalent Astro staging build in
`/dev/shm/vibeos-astro-continue` passed `tooling/check-build.mjs` with
3,815/3,815 public and dist SHA-256 original asset matches, 3,910
deployed files, and 11.12 MiB largest output, within Cloudflare Pages
limits. Deployment to Cloudflare was not performed.

The desktop icon F2 shortcut has been corrected to invoke its functional
Rename operation directly instead of opening the icon context menu. The
desktop icon Chromium smoke verifies that the guest file is renamed,
the old path disappears, and the refreshed icon uses the new filename.
The browser tab-drag smoke also passed three consecutive executions in
the same existing CDP browser, including keyboard/tab overflow cases,
without runtime errors. This narrows, but does not prove the absence of,
the previously intermittent iframe modifier-click regression.

Read-only inspection of the adjacent, separately maintained `xfce-demo`
worktree confirms real wasm32 Cairo, Pixman, and libffi static libraries
have been built there. The cross-compiled GLib executable link is still
failing on `pthread_getname_np` in `build/glib-compile.log`.
GTK3 and the actual upstream `xfce4-panel` and `xfce4-session` binaries
remain unbuilt; the auto-starting Emscripten demo runs first-party
bridges, not the native Xfce panel or session.

The open work is tracked in [REMAINING_WORK.md](REMAINING_WORK.md).
This is not the complete upstream GTK/Xfce desktop or native Thunar.
No commits, pushes or deployments were made during this work.

## November 21 evening: XFCE Directory Menu plugin

Continued from the remaining-work audit instead of treating the prior
Terminal REPL fix as the end of the vibeOS project. Implemented
`src/dom/directoryMenu.ts` and `src/dom/directoryMenu.css` as a
source-referenced browser adaptation of upstream
`xfce4-panel/plugins/directorymenu/directorymenu.c`. The plugin is
available in Panel > Items without changing the original three-item
layout, can be reordered, persists across reload, and has its own
Directory Menu Properties tab from panel right-click.

This adapter enumerates the actual Dusk guest filesystem. It supports
recursively nested, viewport-bounded directory popups, hidden-file and
wildcard filters, sorting by name/size/modified date, a live
customizable Tango or validated HTTPS button icon, and the working
upstream-style file actions. Open Folder launches File Manager; files
open in its actual preview; Open in Terminal spawns a real Dusk PTY with
the selected directory (verified by running `pwd` inside the shell);
Create Folder and Create Text Document write actual persistent guest
files with collision safety. No fake filesystem was created for the UI.

Updated `src/dom/panelPlugins.ts`, `src/dom/panelContextMenu.ts`,
`src/dom/xfceSettings.ts`, `src/dom/desktop.ts`, `src/dom/types.ts`,
`src/dom/terminal.ts` and `src/dom/fileManager.ts` to connect the
plugin to actual apps and processes. The new
`tooling/smoke-directory-menu.mjs` Chromium suite passed nested
browsing, configuration, live icon selection, actual file preview,
shell `pwd`, file/folder creation, hidden files and multiple glob
patterns, invalid pattern rejection, plugin properties, saved order
and preferences across reload. The suite removes only its disposable
guest folder and restores prior browser storage keys.

`npm run build:desktop` and the original panel plugin, panel context,
panel config, desktop icons, XFCE terminal and browser feature smoke
suites passed. The existing File Manager Trash smoke intermittently
reported a Dusk Object error during restore in one full regression run,
but it passed on retry; the transient has not been root-caused or
permanently fixed. The prior XFCE Settings smoke needed its expected
tab list updated to include the functional new Directory Menu page.

The native GTK panel and Xfce session still are not compiled. The
Directory Menu is an HTML adaptation of upstream source, not an
upstream GModule binary. The broader runtime and GTK ABI work in
`docs/REMAINING_WORK.md` remains open. No commits or pushes were made.

## November 21 evening: intermittent Dusk TFS metadata failure

A broader sequential Chromium regression pass reproduced occasional
failures in both File Manager Trash restore and Directory Menu's
Create Folder. Using Chrome DevTools remote object inspection exposed
the actual guest error rather than the generic `Object` description:
`ENOENT`, `path: ".dusk-metadata.json"`, `message: "no such file or
directory"`. This implicated Dusk 1.0.1's persistent TFS metadata
reader, which checked `exists` then immediately read the same metadata
file without handling transient ENOENT.

Added `tooling/patch-dusk-tfs.mjs` and integrated it into
`tooling/stage-dusk.mjs` alongside the existing verified Node POSIX
path patch. It verifies the exact upstream Dusk browser bundle
SHA-256 and applies a six-attempt, short, bounded retry only to an
`ENOENT` from a metadata read after existence was observed. It keeps
all actual file contents and persisted metadata, never resets or
silently creates a blank metadata map, and fails closed on permanent
errors, unexpected source versions or malformed JSON. Staging copies
the patch into `public/dusk/duskjs.js` and leaves `node_modules`
unmodified. Added a new release stamp including both patch hashes.

`tooling/smoke-dusk-tfs-patch.mjs` verifies transient recovery,
permanent failure, invalid JSON preservation and an actually fresh
filesystem. Added that staging and smoke verification to
`npm run check`. After staging the patch, the following eleven
checks ran sequentially and all passed: `smoke-dusk-tfs-patch`,
`smoke-directory-menu`, `smoke-file-manager`,
`smoke-xfce-settings`, `smoke-panel-plugins`,
`smoke-panel-context`, `smoke-fs-promises`, `smoke-kernel`,
`smoke-node-modules`, `smoke-xfce-terminal`, and
`smoke-features`. The Directory Menu additionally no longer issues
duplicate `stat` calls in name-sort mode, and limits metadata reads
to four concurrent workers for size/date sorting, reducing TFS lock
contention. This is a tested mitigation, not a complete upstream TFS
consistency fix. See `docs/BROWSER_KERNEL.md` for details.

## November 21 evening: WASM app security and release verification

The WASM security smoke exposed a missing built-in menu entry for an
already-compiled first-party Emscripten C app whose manifest and
`hello.mjs` plus `hello.wasm` assets already existed under
`public/wasm-apps/hello/`. Added Emscripten Console to
`builtinWasmApps` in `src/dom/wasmApps.ts`. It now appears under
Applications > System > WebAssembly Apps. No new fake binary or
untrusted script execution was introduced.

Both `smoke-wasm-apps.mjs` and `smoke-wasm-security.mjs` pass. The
security suite verified compiled C output, frame sandbox attributes,
window cleanup, manifest path validation, and unchanged installed app
storage. Direct sandbox-frame execution was unavailable through the
Chromium CDP frame tree, so we created a separate in-frame security
fixture to verify the effective origin and live outbound behavior.

The trusted test-only manifest and module at
`public/wasm-apps/security-probe/` execute inside the exact same
`sandbox="allow-scripts"` iframe and Blob module loader as real apps.
`tooling/smoke-wasm-security.mjs` registers the fixture temporarily,
launches it through Applications > System > WebAssembly Apps and reads
its observations through the existing sandbox log bridge. The live test
confirms `self.origin === 'null'`, blocked parent-document access,
and a TypeError from a prohibited outbound no-CORS fetch. The
`location.origin` property reflects the iframe URL origin rather
than its effective security origin, so `self.origin` is the correct
value for this test. The probe closes and restores prior application
registration storage. The suite now has no unverified security checks
for those properties. A stale test-only registration left by an initial
failed harness run was removed after checking it was the sole entry
and matched the exact test fixture path; unrelated registrations
were preserved.

The later regression sweep passed desktop menus, window context menus,
browser tab menus, tab dragging, WASM app integration, the Dusk metadata
patch, and the earlier eleven kernel/settings/terminal suites. One
security run had failed because the Emscripten Console entry was
missing; its follow-up run passed with the menu action restored.

`npm run check` now runs version-pinned Dusk staging, checks the
patch's transient and permanent error behavior, compiles strict
TypeScript, and checks historical source assets. A production-equivalent
Astro build in `/dev/shm/vibeos-current-build` passed all 3,815
public/dist SHA-256 source asset matches and Cloudflare Pages file
limits. It contained 3,910 files before adding the two-file security
fixture. The subsequent production-equivalent build passed again with
3,912 files, the same 3,815/3,815 public and dist historical asset
hashes, and an unchanged 11.12 MiB maximum output size.
No deployment, commit or push was performed.

## November 22 early morning: Thunar bulk operations and TFS store fix

Resumed work in `/vibeos` from the open Thunar parity backlog.
Implemented actual multi-selection and bulk file operations in
`src/dom/fileManager.ts`: Ctrl/Meta-click, Shift-click, keyboard range
selection, select-all, invert/unselect, Escape, ARIA selection state,
and contextual multi-item Properties. The Edit menu and file context
menu operate on the selected group. Real guest filesystem actions
include bulk copy, cut, paste, duplicate, Trash, restore, and permanent
deletion with a single confirmation. Single-file Rename and Open
remain limited to one entry.

Extended `src/dom/guestClipboard.ts` to store multiple guest paths
while preserving the single-path API used by desktop icons. Paste
preflights source existence, all destination collisions and directory
cycles before mutating any source file. Cut operations retain
unprocessed source paths if later steps fail. Clipboard paths now
remap or invalidate after file/folder rename, Trash, restore and
deletion across File Manager and desktop icons. Directory refresh
uses four bounded concurrent stats, safely skips vanished entries,
and defers its own live refresh during batch mutations.

Actual multi-item Trash tests revealed uncaught
`NotReadableError`/`NotFoundError` exceptions from Terbium TFS's
fire-and-forget `/.TFS_STORE` permissions writer during directory
rename/unlink. Added the source-fingerprint-checked
`tooling/patch-dusk-tfs-store.mjs`, applied through
`tooling/stage-dusk.mjs` only to a staged copy of the Dusk runtime.
It serializes writes via an exclusive browser Web Lock, retries those
two transient OPFS errors with bounded backoff and fails closed on
persistent or unrelated errors. No installed third-party source was
edited. The new `tooling/smoke-dusk-tfs-store-patch.mjs` VM test
proved 34 concurrent updates committed without loss, transient
failures recovered and permanent/malformed metadata rejected.
`npm run check` now includes this unit test.

`tooling/smoke-file-manager-bulk.mjs` tests real Chrome CDP and guest
OPFS: Ctrl/Shift and keyboard selection, group Properties, batch
copy and cut/paste, collision preflight, nested folder contents,
clipboard remapping, multi-item Trash round-trip and confirmed bulk
deletion. After correcting the test's wait for full restore completion
and restarting the Astro server to clear stale Vite hot-reloaded
module instances, three consecutive full runs passed with no
unhandled browser exceptions and test-only file cleanup. The
original `smoke-file-manager`, `smoke-desktop-icons`,
`smoke-directory-menu`, `smoke-fs-promises`, `smoke-kernel`,
`smoke-wasm-apps`, and `smoke-wasm-security` suites passed
after these edits as well. The latter confirmed the iframe security
probe's opaque origin and blocked network.

Native Thunar/GIO jobs, file associations, remote GVfs mounts,
native Linux permissions, and real upstream XFCE GTK executables
are still not implemented. See `docs/REMAINING_WORK.md`.
No commit, push or deployment was authorized or performed.

## November 22 early morning: desktop icon group actions and dragging

Continued the same file operations work in `src/dom/desktopIcons.ts`.
Ctrl/Shift clicking and keyboard selection now support multiple guest
desktop files, with selected ARIA state and group-aware right-click
menus. Copy, Cut, Paste Into Folder, Move to Trash, permanent delete
and Properties operate on the actual guest files using the shared
multi-path clipboard. Group deletion asks for one confirmation and
single-file Rename and Open are unchanged.

Dragging a selected group now moves all member icons by the same
grid offset and persists each location. Every destination is checked
against the viewport bounds and other occupied cells, rejecting
overlapping placements without moving unrelated icons. A successful
group drag keeps the group selected. File drag/drop transfer into an
external application is still an unimplemented native parity gap.

Added `tooling/smoke-desktop-bulk.mjs` with real Chrome pointer
events to verify group dragging, saved positions, rejected collisions
and bare desktop click clearing. It also exercises Ctrl and keyboard
selection, group Properties,
clipboard paste into an actual guest directory, multi-item Trash
with restored contents, and one-confirmation permanent deletion.
Each uniquely named test fixture cleans up its own guest files,
Trash metadata and local storage icon placements. The new suite
passed three consecutive Chromium runs, followed by the original
single-icon and File Manager bulk regression suites. See
`docs/XFDESKTOP_SOURCE.md` for the source-based behavior and
`docs/REMAINING_WORK.md` for native GTK/GIO gaps.

This work was not committed, pushed or deployed.

## November 22 06:20 UTC: native dependencies and guest file transfers

Resumed the outstanding native XFCE dependency work. The independent
`xfce-demo` build prefix now has real wasm32 `libpng16.a` 1.6.60 and
`libgdk_pixbuf-2.0.a` 2.44.8 compiled with Emscripten 7.0.1,
threading flags matching the existing GLib/GIO libraries and built-in
PNG/GIF loaders. Its three gdk-pixbuf utility JS/Wasm executables
linked. Upstream sources were checked out under that sibling's
ignored `upstream/` directory; build logs and target static archives
are in its ignored `build/` prefix. The linked image decoding
runtime probe under `/tmp/vibe-gdk-pixbuf-probe` still fails with a
Wasm indirect-call signature mismatch after increasing stack size.
PNG/GIF decoding is therefore **not verified**. Garcon, GTK3, and
actual upstream `xfce4-panel`/`xfce4-session` executables remain
unfinished. The active workspace denied editing tracked source in
the sibling project, so its build recipes were not modified.
See `docs/XFCE_WASM_BUILD.md` for the source revisions and
remaining native-runtime blocker.

Continued the approved vibeOS source work on the actual guest file
transfer gap. `src/dom/guestClipboard.ts` now exposes the shared
`guestTransferPaths` helper, preserving clipboard behavior while
preflighting all source/destination paths and refusing collisions
or folder cycles before mutating files. The new
`src/dom/guestDrag.ts` keeps guest paths in private module state and
uses only an opaque one-time MIME token for HTML DataTransfer.
Drag/drop handlers in `src/dom/fileManager.ts` accept selected
groups on directory rows, current directory and Places buttons.
File Manager rows can initiate the drag. File Manager windows
share the transfer bridge. `src/dom/desktopIcons.ts` accepts
File Manager drops on desktop folder icons and bare desktop
background, moving or copying real guest OPFS content. Holding
Ctrl/Meta copies; ordinary drops move. The existing icon group
grid-position drag is retained.

Added `tooling/smoke-guest-drag.mjs`. It opens a disposable
Chromium CDP page with real File Manager instances and disposable
guest files. It uses actual DOM event handlers and DataTransfer
objects to test a selected two-file move to a folder, Ctrl-copy to
desktop icon, move onto the desktop background, a move to the
Workspace Places shortcut, refusal of a direct Trash shortcut
drop, transfer into a second File Manager window,
source/destination collision rejection, directory-cycle rejection
and forged drag token denial. Original
content and test fixture cleanup are checked. A separate attempt
to automate the whole pointer gesture with CDP
`Input.dispatchMouseEvent` emitted `dragstart` but did not
complete `drop`. Full physical pointer drag is **not yet
verified**, and no claim of native GTK/GIO drag ABI is made.

After restarting Astro to avoid stale Vite hot-reloaded module
instances, a sweep of **17 Chromium smoke suites** completed with
zero failing suites: guest drag, File Manager bulk and baseline,
desktop bulk and icons, Directory Menu, desktop menu, panel context
and plugins, Docklike, browser tab menu and tab dragging, kernel,
WASM apps and sandbox security, XFCE Settings and XFCE Terminal.
`npm run check` passed strict TypeScript, the two checksum-pinned
Dusk metadata tests and 3,815 of 3,815 source SHA-256 asset checks.
Prettier and `git diff --check` passed. A production-equivalent
Astro build in `/tmp/vibeos-0620-production` passed with all
3,815 original public and dist asset hashes matching and 3,912
Cloudflare Pages output files, largest 11.12 MiB, both within
provider limits. No real deployment was performed.
No commits, pushes, deployment or README changes were made.

## November 22 15:30 UTC: real pointer file drag and XFCE panel workarea

Resumed work on the remaining browser-native XFCE interaction gaps.
The first drag regression was confirmed and fixed by operating Chrome
CDP's native pointer-initiated HTML DragEvents with
`Input.setInterceptDrags` and `Input.dispatchDragEvent`. The
`tooling/smoke-guest-drag.mjs` suite now verifies a real mouse drag
from File Manager into a folder, checking the resulting guest file
data and disappearance of the source file. The source row is marked
with `data-directory=true` for folder hit-testing. The earlier
multi-item synthetic drop tests also remain passing.
The extended suite also positions two actual File Manager windows
side by side and uses native Chromium CDP pointer initiation plus
drag interception/dispatch to move a uniquely named file from the
first window into the second. It verifies matching destination
bytes, absence of the original, intact older test fixtures and
cleanup. Two consecutive complete runs passed. No extra browser
process or profile was launched.

Implemented desktop icon file transfers to File Manager using
`src/dom/desktopIcons.ts`: actual pointer-captured icon moves and
Ctrl/Meta group copies can target folder rows, Places and a directory
listing. Targets are resolved through the live DOM and transfers use
the same `guestTransferPaths()` preflight, with no host filesystem
access. A drop on an ordinary file row does not move any files or
reposition the desktop icons. A concurrent filesystem refresh
previously replaced the pointer-captured DOM button mid-drag,
aborting the pointer sequence. The renderer now defers DOM redraws
until after the pointer operation completes. The new dedicated
`tooling/smoke-desktop-transfer.mjs` verifies a real mouse drag,
Ctrl-copy of two selected desktop icons, collision refusal,
regular-file drop refusal, and an explicit concurrent refresh.
It passed three consecutive Chromium runs with isolated cleanup.

The Xfconf panel Length and Row size controls already updated the
live panel geometry. Corrected the Always and Intelligently
auto-hide behaviors in `src/dom/xfceLayout.css` to retain access
while keyboard focus or a menu is open. Intelligently now hides
when a visible window actually overlaps the panel, including a
maximized window or an ordinary window moved to that screen edge,
but not merely because a normal window has focus. A geometry
observer tracks only actual window shell mutations rather than
terminal/game content changes, and uses the panel's intended
location instead of its translated hidden position.
The panel reveals from its four-pixel top/bottom edge strip, with
reduced-motion support. `src/dom/desktop.ts` now lets maximized
windows use the full browser workarea when auto-hide is enabled,
while the Never setting continues to reserve panel thickness.
The new `tooling/smoke-panel-behavior.mjs` passes real Chromium
tests for both panel edges, actual File Manager maximize/minimize,
length/size changes, including horizontal overlap detection for
a shortened centered panel, menu and keyboard reveal and workarea bounds,
restoring Xfconf settings after the test. The source mapping in
`docs/XFCE_PANEL_SOURCE.md` points to upstream
`xfce4-panel/panel/panel-window.c`. This remains a browser
adaptation, not actual GTK panel code.

The final regression sweep passed **20 Chromium suites** with
`SUITE_FAILURES=0`, including both new drag and panel behavior
suites, earlier desktop/File Manager bulk actions, menus, panel
plugins, Docklike, browser tabs, kernel, WASM app sandbox and
XFCE Terminal/Settings. The additional `smoke-features.mjs`
passed the game, FreeDOS/Floppy Bird emulator and desktop window
coverage without runtime errors. `npm run check` passed
TypeScript, the Dusk metadata writer/reader regression tests and
3,815/3,815 SHA-256 source asset matches. A production-equivalent
Astro build in `/tmp/vibeos-1530-production` passed and checked
3,815/3,815 public and output hashes, with 3,912 Cloudflare Pages
files and an 11.12 MiB largest asset under provider limits.
The later build in `/tmp/vibeos-1530-production-final`, after
the ordinary-window overlap logic, also passed the complete
dist/source checks. Independent post-change window-system menu,
browser docking and desktop pointer-drag regressions passed.

The actual upstream `xfce4-panel` and `xfce4-session`
executables are still unfinished. The source-fingerprint checked
GLib/GObject WebAssembly callback ABI adapter under
`wasm/xfce/patch-gobject-wasm.py`, paired with
`wasm/xfce/test-gdk-pixbuf-wasm.sh`, has now been built and
validated in a fresh disposable directory: Emscripten 7.0.1
successfully decoded actual PNG (88x31, RGB) and GIF (1x1, RGBA)
fixtures through patched GdkPixbuf/GObject static libraries in
Node 24.19.0. The independently rerun script passed.
The new `tooling/smoke-gdk-pixbuf-browser.mjs` also verified both
of those compiled decoders in real Chromium 159 using one
disposable CDP tab and a temporary isolated local HTTP server.
It checked actual rendered/console outputs, matching image bytes
and dimensions, and reported zero runtime exceptions. The
temporary browser tab/server were cleaned up. No tracked files
in the sibling `xfce-demo` repository were modified. Its
`xfce4-session` cross-Meson probe now gets past gdk-pixbuf but
requires **GTK3**; `xfce4-panel` still requires Garcon. The
source-pinned follow-up `wasm/xfce/probe-gtk3-deps.sh` was also
independently rerun successfully. Against actual GTK3 3.24.53
Meson source it first identifies missing target `cairo-gobject`,
then compiles Cairo 1.18.7 and its Cairo/GObject adapter into
threaded wasm32 static libraries, runs the real
`cairo-gobject-smoke.c` test (`CairoSurface`, 3x2 image surface)
under Emscripten Node, and advances the GTK3 configure to the
next missing package, **Pango >=1.41.0**. The GTK3 checkout's
bundled Pango 1.59.0 requires GLib 2.88 while the compiled
target prefix currently has GLib 2.86.0; this version mismatch
can be avoided with the separately downloaded, source-hash-pinned
Pango 1.56.4 release, whose Meson configuration accepts the
current GLib version. Its real cross-Meson probe then stops
at the next missing target library, **FriBidi >=1.0.6**.
Pango 1.56.4 has not been built, and later GDK/windowing
dependencies remain open. All GTK3 probe
output was staged under disposable `/tmp`, not written to
the sibling's tracked sources.
This is a real wasm32 library milestone, not proof of a running
GTK desktop. See `docs/XFCE_WASM_BUILD.md` for exact source hashes,
patch limitations and reproduction commands. Do not claim that
the native XFCE shell runs until upstream executables are
compiled and browser-tested.
No commits, pushes, or deployments were performed.
