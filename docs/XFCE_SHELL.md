# Native XFCE shell

The full desktop can replace the legacy HTML panel, wallpaper and desktop
icons with upstream xfce4-panel and xfdesktop running in the shared native
session. HTML applications and their DOM window manager remain the same
windows. The lite build and an embedded desktop always keep the legacy shell.

## Startup and ownership

On the full build, `bootDesktop()` does not present the legacy panels. The
first paint is the boot screen: the vibeOS emblem, its name and an
indeterminate progress bar on a dark teal gradient. It is static markup with
inline CSS in `src/pages/index.astro` (full build only), so it paints before
any script or stylesheet loads, and only transform and opacity animate, which
the compositor keeps running while the page's scripts hold the main thread.
It covers everything under it, HTML windows opened during boot included. The
legacy panels, wallpaper and icons are in the page but hidden. They are not a
second panel, and they are not what a working full build shows.

Native startup is asynchronous and runs only after the applications folder has
been synchronized to the shared file system. Garcon has no file monitor in this
runtime, so starting the panel earlier would give it an incomplete Applications
Menu. When xfce4-panel and xfdesktop have both painted, `data-native-shell`
becomes `native`, and the boot screen fades off the painted surfaces in 0.35 s
and is removed from the page. If the native session fails to start, or has not
painted a panel and the desktop after 45 s (`bootFallbackMs` in
`src/dom/desktop.ts`), the boot screen fades off the legacy shell instead. That
is the failure path; a stalled native shell that paints later still takes over.
The lite build and an embedded desktop have no native runtime and no boot
screen, so they show the legacy shell immediately.

`startNativeShell()` in `src/dom/nativeSession.ts` starts one xfdesktop and one
xfce4-panel with `nativeOnly` in the existing `/native/session/` runtime. They
are ordinary processes of that session, alongside native applications started
from the menu. The runtime also contains xfce4-session,
xfce4-session-logout and iceauth for the native session applications, but the
current takeover path starts the panel and desktop directly.

The session runtime is staged by `tooling/stage-native.mjs`. After changing the
libxfce4windowing consumer, rebuild it with the existing dependency build
(`bash wasm/xfce/build-xfce-deps.sh`, which uses four jobs and does not rebuild
GTK), then run
`bash wasm/xfce/vibeos-session-wasm/build-vibeos-session-wasm.sh` and
`node tooling/stage-native.mjs`. The build's `programs.json` and manifest are
useful inventory checks, but the smoke tests start the real page and inspect
the live process list rather than inferring a working shell from staged files.

## Native surfaces and the legacy shell

`src/dom/gtkWm.ts` recognizes xfce4-panel DOCK surfaces and the xfdesktop
DESKTOP surface by their native program identity and Broadway type hint. A
native shell surface uses the whole viewport as its display area. Ordinary GTK
application windows still use the HTML window manager's workarea.

Once both shell surfaces are available, the native shell controller hides the
legacy panels, Applications Menu, wallpaper and desktop icons. It does not
replace or move the HTML windows layer. Existing windows keep their bounds
when they already fit. The workarea for HTML and framed GTK windows is
recomputed from the native panels' actual edge struts. A panel reserves its
edge only when xfce4-panel would set a strut on X11
(`panel_window_screen_struts_edge ()`): its "Reserve space on borders" option
(`/panels/panel-N/enable-struts`, on by default) is on and autohide is off.
With the default native layout this reserves the top panel's 27 pixels; the
bottom panel autohides intelligently (autohide-behavior 1), so it reserves
nothing and maximized windows reach the bottom edge under it. A maximized
HTML window therefore verifies the native workarea directly. See "Panel
struts" in `docs/GTK_WINDOW_MANAGER.md`.

When the native session ends, its native surfaces and GTK windows are removed
and the legacy shell becomes visible again. Surviving HTML windows keep their
geometry. A failed native start also leaves the legacy shell usable.

## HTML windows in the native tasklist

`window.vibeosNativeShell`, typed in `src/dom/types.ts`, is the bridge between
the DOM window manager and libxfce4windowing:

| Member | Meaning |
| --- | --- |
| `version` | bridge version, currently 1 |
| `state()` | `legacy`, `starting` or `native` |
| `windows()` | HTML windows offered to the native tasklist |
| `subscribe(listener)` | initial and subsequent state/list notifications, returns the remover |
| `activate(id)` | raise and focus an HTML window |
| `setMinimized(id, value)` | minimize or restore an HTML window |
| `setMaximized(id, value)` | maximize or restore an HTML window |
| `close(id)` | close an HTML window through its normal close path |

Each `windows()` row carries the DOM window id, application id, title, icon,
geometry, minimized, maximized, active and workspace-hidden state. GTK
application windows are not duplicated in this list because Broadway's
libxfce4windowing backend already publishes them to the panel.

The panel receives Broadway stand-ins for the HTML rows. Its normal
libxfce4windowing tasklist therefore shows native and HTML windows together,
with the real title and icon. The consumer lives in
`wasm/xfce/xfw-broadway/libxfce4windowing/xfw-screen-broadway.c` and
`xfw-window-broadway.c`: only xfce4-panel subscribes, each HTML window gets a
real `XfwWindowBroadway` with a host ID, and updates create, change, stack and
remove those objects. `session-wasm/www/proc-worker.js` carries updates and
loads each icon URL through OffscreenCanvas into the existing RGBA icon path.
`proc-kernel.mjs` owns the page-side subscription and removes it when the panel
process exits.

Tasklist activation, minimization, restoration, maximization and Close call the
bridge above and operate on the actual DOM window. Unsupported geometry and
other native-only operations return an Xfw error instead of silently doing
nothing. The bridge is production window-manager API, not a smoke-only control
surface.

The tasklist decides on a click from its own copy of the state: it minimizes
a window that `xfw_window_is_active ()` reports active and activates any
other. Two sources move that state, the page's `windows()` rows and
broadwayd's focus, which its stacking messages name and its toplevel messages
carry as the ACTIVE bit. `update_active ()` in `xfw-screen-broadway.c` makes
one active window of the two: the HTML window the page's last rows mark
active, otherwise the normal GTK window with broadwayd's focus, unless it is
minimized. broadwayd's focus on a panel changes nothing (xfwm4 never
activates a dock, and a tasklist click must find the active window still
active); on xfdesktop's DESKTOP window or on no listed toplevel no GTK window
is active. The page's rows are applied at `G_PRIORITY_HIGH`, before GDK input
that arrived after them. Before 2026-11-25 a stacking message that arrived
after the page's row cleared the activation, and a tasklist click then
activated the active HTML window instead of minimizing it (the shell smoke's
"native tasklist to minimize vibeBrowser" timeout). Until the later fix the
same day, broadwayd kept its focus on a GTK window while an HTML window was
active and repeated it in every later message, so Mousepad's button stayed
active behind vibeBrowser and a click on it minimized Mousepad.

A tasklist or Docklike click on a GTK window sends broadwayd a
TOPLEVEL_ACTION ACTIVATE. broadwayd records the toplevel
(`broadway_wasm_toplevels_take_activation ()`) and sends a stacking message
even when the window already had its focus. The page (`gtkWm.ts`,
`followFocus ()`) follows that focus change over an active HTML window, as
xfwm4 honors a pager's `_NET_ACTIVE_WINDOW`; a focus change GTK makes on its
own (a dialog closing gives its parent the focus) still leaves an active HTML
window active.

## Applications Menu

The native panel reads the same applications folder as the legacy menu. Native
`.desktop` entries spawn programs in the shared session. vibeOS entries use
`vibeos-open`, which reaches `window.vibeosApps` through the native host bridge.
One menu can therefore start both Mousepad and the HTML Markdown without
creating a second application registry or duplicate launcher entries.

Super opens the Applications Menu belonging to the active shell: the native
Garcon menu during takeover and the legacy DOM menu after native session death.
It works while an HTML application has focus.

## Icon sizes and device pixel ratio

The bottom panel is 48 px, so `xfce_panel_plugin_get_icon_size ()` asks for
44 px launcher icons, and xfdesktop's icons are 48 px. Debian's
tango-icon-theme ships PNGs at 16, 22, 24 and 32 px and SVGs above that, and
the wasm gdk-pixbuf has no SVG loader, so GTK scaled those icons up from
32 px. Stage 2 of `build-vibeos-session-wasm.sh` runs
`wasm/xfce/vibeos-session-wasm/tango-sizes.mjs`, which renders the Tango SVGs
in `/usr/share/icons/Tango/scalable` at 44, 48, 64 and 88 px with sharp
(librsvg) into the session's root file system. The script adds Fixed 44 and
88 px directories to Tango's index.theme, so GTK can load the launcher
icons at exactly 44 physical pixels at scale 1 and 88 at scale 2. The
native Show Desktop and App Finder icons come from hicolor's installed PNG
sizes (48 px and larger), which GTK resamples when they do not exactly
match. The panel-icons session build packed rootfs.data at 18949803 bytes
from the current staged program trees, compared with 12862469 bytes in
the earlier 48 and 64 px build. The staged trees changed in the meantime,
so the difference is not exclusively the new Tango PNGs.

The HTML panel, used in lite and after native session failure, draws the
same 44 CSS px launcher icons. `tooling/gen-tango-large.mjs` generates its
44 and 88 px Tango PNGs and alias index from the same SVGs. `iconSrcset ()`
in `src/dom/appRegistry.ts` supplies width descriptors, and the panel sets
the image's `sizes` to the configured icon size. The browser can then pick
the 44 or 88 px file at ratio 1 or 2 instead of stretching a 16 px file.
Show Desktop uses the upstream xfce4-panel artwork at its installed sizes;
native application entries also expose the larger PNGs from the session
root file system. The 16 px sources remain available for the top panel.

Tango has no `application-x-generic`, the icon GIO names last for a type
without its own (`g_content_type_get_icon ()`). An empty file is
`application/x-zerosize`, so a document made by xfdesktop's Create Document >
Empty File showed as a label with no icon. Stage 2 copies Tango's own generic
file icon, `mimetypes/unknown.png`, to `mimetypes/application-x-generic.png` in
every Tango size directory.

At devicePixelRatio 2 the panel, xfdesktop and every native window draw at
scale 2: GDK renders each surface at twice its logical size, loads icons at
the device pixel size and draws text at that resolution, while the canvas
keeps its logical CSS size ("Screen scale" in `docs/GTK_WINDOW_MANAGER.md`).
The patch is in the Broadway files that `patch-broadway-wasm.py` already
replaces, so it needs `build-broadway-wasm.sh` and a session relink, not a
GTK rebuild. vibeOS Settings, General, "Render at screen resolution" (on by
default) turned off draws at scale 1 again and the
browser stretches the canvas by 2, for a low-end machine with a high
resolution display.

## Variants

The full build gates native startup with `nativeEnabled`. The lite build has no
native runtime or native application entries and never creates a session
frame. `src/dom/embed.ts` defines the embedded variant, which likewise keeps
the legacy shell and makes no `/native/` requests.

## Verification

`tooling/smoke-xfce-shell.mjs` starts its own headless Chromium with a fresh
profile. It uses trusted CDP mouse and keyboard input, real DOM selectors,
`window.vibeosApps`, `window.vibeosNativeShell`, the same-origin session's
`window.vibeosSession`, and broadwayd's toplevel registry. It adds no
application-side test API.

Serve fresh full and lite builds on the assigned static ports:

```sh
node tooling/check-production.mjs --serve --port 4484
VIBEOS_DIST_ROOT=/home/dev/src/vibeos/dist-lite \
  node tooling/check-production.mjs --lite --serve --port 4485
```

Run the full smoke on CDP 9484:

```sh
VIBEOS_TEST_URL=http://127.0.0.1:4484/ \
VIBEOS_LITE_URL=http://127.0.0.1:4485/ \
VIBEOS_CDP_PORT=9484 \
VIBEOS_CHROMIUM=/home/dev/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome \
VIBEOS_SHELL_SLOW=2 \
VIBEOS_SHELL_SCRATCH=/tmp/claude-1000/-home-dev-src-vibeos/9671494b-64d1-4171-a80f-beb484c3fa56/scratchpad/verify \
  node tooling/smoke-xfce-shell.mjs
```

`--baseline` runs only the first-paint, pre-takeover window and lite checks.
This is useful while native takeover is being implemented. The full run checks:

1. the boot screen at the first desktop paint, with no legacy panel,
   Applications button or wallpaper, and no fake panel strut;
2. the HTML windowtest demo (`spicy!`) opened before takeover, with its title,
   icon and workarea;
3. native panel and xfdesktop takeover, legacy shell hiding, the boot screen
   removed, native panel workarea and unchanged pre-existing window geometry;
4. the pre-takeover window appearing once in the native tasklist with its real
   title and icon;
5. Super opening the native menu, not the hidden legacy menu;
6. no menu label containing "(native)", and no demo or retired per-app runtime
   (windowtest, JS Terminal, Test Notification, GTK demo, the old panel,
   session and desktop launchers) in the menu, while Mousepad and vibeBrowser
   are listed. vibeBrowser is the one HTML application in the full build's
   menu, because it has no native program yet;
7. the native menu launching vibeBrowser, both HTML windows appearing once in
   the native tasklist, and the tasklist buttons minimizing, restoring,
   maximizing to the native workarea, unmaximizing and closing them. Upstream
   sorts the buttons by class group, so the smoke finds which button is which
   from what a click on the first one does;
8. the same native menu launching Mousepad as one real native process and GTK
   window with the correct identity, and at devicePixelRatio 2 Mousepad's and
   the panel's surfaces drawing at twice their CSS size, at 1x with
   "Render at screen resolution" off;
9. no duplicate session, panel, desktop, application entry, launcher or HTML
   stand-in, and no native session FAIL line;
10. native session death restoring the legacy shell without moving the
   surviving HTML window;
11. Super opening the restored legacy menu;
12. lite remaining legacy with no native frame or native applications;
13. no uncaught page, worker or service-worker error.

Screenshots and `session-log.txt` go to `.parity/xfce-shell/`.

The embedded variant is checked separately on the assigned ports:

```sh
VIBEOS_EMBED_PORT=4486 \
VIBEOS_EMBED_CDP_PORT=9486 \
VIBEOS_CHROMIUM=/home/dev/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome \
VIBEOS_SCREENSHOT_DIR=/home/dev/src/vibeos/.parity/xfce-shell \
  node tooling/smoke-embed.mjs
```

Its shell-specific check proves that the visible embedded legacy shell starts
no native session, lists no native applications and requests no native runtime.
