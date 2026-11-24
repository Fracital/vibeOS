# Native XFCE shell

The full desktop can replace the legacy HTML panel, wallpaper and desktop
icons with upstream xfce4-panel and xfdesktop running in the shared native
session. HTML applications and their DOM window manager remain the same
windows. The lite build and an embedded desktop always keep the legacy shell.

## Startup and ownership

`bootDesktop()` builds the legacy shell first. This gives the page a usable,
visible first paint and lets an HTML application open before any wasm runtime
is ready. Native startup is asynchronous and runs only after the applications
folder has been synchronized to the shared file system. Garcon has no file
monitor in this runtime, so starting the panel earlier would give it an
incomplete Applications Menu.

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
recomputed from the native panels' actual edge struts. With the default native
layout this reserves the top panel and the bottom panel's 49-pixel height. A
maximized HTML window therefore verifies the native workarea directly.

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

## Applications Menu

The native panel reads the same applications folder as the legacy menu. Native
`.desktop` entries spawn programs in the shared session. vibeOS entries use
`vibeos-open`, which reaches `window.vibeosApps` through the native host bridge.
One menu can therefore start both Mousepad and the HTML Markdown without
creating a second application registry or duplicate launcher entries.

Super opens the Applications Menu belonging to the active shell: the native
Garcon menu during takeover and the legacy DOM menu after native session death.
It works while an HTML application has focus.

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

1. legacy panel, Applications button and wallpaper at the first desktop paint;
2. the HTML windowtest demo (`spicy!`) opened before takeover, with its title,
   icon and workarea;
3. native panel and xfdesktop takeover, legacy shell hiding, native panel
   workarea and unchanged pre-existing window geometry;
4. the pre-takeover window appearing once in the native tasklist with its real
   title and icon;
5. Super opening the native menu, not the hidden legacy menu;
6. the native Applications Menu launching the HTML Markdown after takeover;
7. both HTML windows appearing once with matching titles and icons;
8. native tasklist activate, minimize, restore, Maximize, Unmaximize and Close
   actions, including DOM state, exact maximized workarea and restored geometry;
9. the same native menu launching Mousepad as one real native process and GTK
   window with the correct identity;
10. no duplicate session, panel, desktop, application entry, launcher or HTML
    stand-in, and no native session FAIL line;
11. native session death restoring the legacy shell without moving the
    surviving HTML window;
12. Super opening the restored legacy menu;
13. lite remaining legacy with no native frame or native applications;
14. no uncaught page, worker or service-worker error.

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
