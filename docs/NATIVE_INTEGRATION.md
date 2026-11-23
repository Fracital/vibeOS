# Native runtimes inside vibeOS

Status on 2026-11-23: eleven upstream runtimes were packaged into the
deployable site and ran as apps in normal vibeOS windows (menu **Demos**).
Since then Thunar, Mousepad, Terminal, Application Finder, Xfce Settings
and Notifications (native) run as processes of one shared session, every
GTK window a vibeOS window ([`VIBEOS_NATIVE_SESSION.md`](VIBEOS_NATIVE_SESSION.md));
their six per-app runtimes below are retired (not staged, sources and
builds kept). The first five still run in their own runtimes:

- **GTK (native)**: the GTK 3 Broadway runtime from
  [`XFCE_BROADWAY_BROWSER.md`](XFCE_BROADWAY_BROWSER.md) (one demo program).
- **Xfce Panel (native)**: upstream xfce4-panel from
  [`XFCE_PANEL_WASM.md`](XFCE_PANEL_WASM.md), with the D-Bus session bus and
  xfconfd, its Applications Menu launching real processes (xfce4-about,
  xfce4-session-logout, `xfce4-panel --preferences`) through the process
  kernel of [`XFCE_SESSION_WASM.md`](XFCE_SESSION_WASM.md).
- **Xfce Session (native)**: upstream xfce4-session from
  [`XFCE_SESSION_WASM.md`](XFCE_SESSION_WASM.md), its minimal session, and
  its own logout dialog.

- **Xfce Desktop (native)**: the combined desktop from
  [`XFCE_NATIVE_DESKTOP.md`](XFCE_NATIVE_DESKTOP.md): xfce4-session as the
  first process starts xfce4-panel as its session client on one display.
- **xfdesktop (native)**: upstream xfdesktop from
  [`XFDESKTOP_WASM.md`](XFDESKTOP_WASM.md): the backdrop named by xfconf and
  the file icon view in a DESKTOP type window, xfdesktop a process of the
  process kernel.
- **Xfce Settings (native)**: upstream xfce4-settings from
  [`XFCE_SETTINGS_WASM.md`](XFCE_SETTINGS_WASM.md): the settings manager as
  a kernel process, which starts the dialogs (Appearance, Default
  Applications, Settings Editor) as its child processes.
- **Thunar (native)**: upstream Thunar 4.21.7 from
  [`THUNAR_WASM.md`](THUNAR_WASM.md) with its thunar-apr, thunar-sbr and
  thunar-wallpaper plugins, on `/home/xfce` of its module's file system.
- **Mousepad (native)**: upstream Mousepad 0.7.0 with GtkSourceView 4.8.4
  from [`MOUSEPAD_WASM.md`](MOUSEPAD_WASM.md); documents and preferences
  persist in IndexedDB.
- **Terminal (native)**: upstream xfce4-terminal 1.2.0 with VTE 0.76.6 from
  [`XFCE_TERMINAL_WASM.md`](XFCE_TERMINAL_WASM.md), running BusyBox 1.37.0
  `sh` on a real pty of the terminal runtime's process kernel.
- **Application Finder (native)**: upstream xfce4-appfinder 4.21.1 from
  [`XFCE_APPFINDER_WASM.md`](XFCE_APPFINDER_WASM.md) as a kernel process;
  launching an entry starts another process.
- **Notifications (native)**: upstream xfce4-notifyd 0.9.7 from
  [`XFCE_NOTIFYD_WASM.md`](XFCE_NOTIFYD_WASM.md) as the
  `org.freedesktop.Notifications` daemon of the frame's bus, with
  xfce4-notifyd-config and libnotify's `notify-send`.

The menu labels name the XFCE program, as the first six do; Thunar keeps its
own name because the HTML desktop already has a "File Manager", and the
other four use the names of their upstream `.desktop` files ("Mousepad",
"Application Finder", "Notifications") or the plain "Terminal" users look
for. The icons come from the Tango theme in `tango/`
(`apps/16/system-file-manager.png`, `apps/16/accessories-text-editor.png`,
`apps/16/utilities-terminal.png`, `actions/16/system-search.png`,
`apps/16/cs-notifications.png`).

The Xfconf bridge between the HTML desktop and the real xfconfd from
[`XFCE_DBUS_WASM.md`](XFCE_DBUS_WASM.md) is designed below and not
implemented. The HTML desktop, its panel, window manager and settings are
unchanged; each native runtime is one more app, not a second shell.

## Packaging: `tooling/stage-native.mjs`

`npm run dev`, `npm run build` and `npm run check` run the script right after
`tooling/stage-dusk.mjs` (the `predev`, `prebuild` and `check` scripts). Each
runtime is one entry of its `runtimes` table: the ignored `.parity` build
directory, the files it deploys with their roles, the components linked into
its modules, its build chain and its license choices. The script copies each
runtime into `public/native/<id>/` (ignored by git, like `public/dusk/`), from
where Astro serves it in development and copies it into `dist/`.

| Runtime | Source | Entry | Staged |
| --- | --- | --- | --- |
| `public/native/broadway/` (GTK (native)) | `.parity/broadway-wasm/www` | `split.html` | 39 files, 19.12 MiB |
| `public/native/xfce-panel/` (Xfce Panel (native)) | `.parity/xfce-panel-wasm/www` | `index.html` | 77 files, 89.81 MiB |
| `public/native/xfce-session/` (Xfce Session (native)) | `.parity/xfce-session-wasm/www` | `session.html` | 72 files, 57.23 MiB |
| `public/native/xfce-desktop/` (Xfce Desktop (native)) | `.parity/xfce-native-desktop/www` | `desktop.html` | 83 files, 102.11 MiB |
| `public/native/xfdesktop/` (xfdesktop (native)) | `.parity/xfdesktop-wasm/www` | `index.html?demo=0` | 72 files, 46.94 MiB |
| `public/native/xfce-settings/` (Xfce Settings (native)) | `.parity/xfce-settings-wasm/www` | `index.html` | 79 files, 116.89 MiB |
| `public/native/thunar/` (Thunar (native)) | `.parity/thunar-wasm/www` | `index.html` | 63 files, 40.76 MiB |
| `public/native/mousepad/` (Mousepad (native)) | `.parity/mousepad-wasm/www` | `index.html` | 60 files, 36.29 MiB |
| `public/native/appfinder/` (Application Finder (native)) | `.parity/appfinder-wasm/www` | `index.html` | 65 files, 50.06 MiB |
| `public/native/notifyd/` (Notifications (native)) | `.parity/notifyd-wasm/www` | `index.html` | 71 files, 54.72 MiB |
| `public/native/terminal/` (Terminal (native)) | `.parity/terminal-wasm/www` | `terminal.html` | 71 files, 32.73 MiB |

Sizes as staged on 2026-11-23 (the native builds change them): 752 files and
646.7 MiB in all (the first six 422 files and 432.1 MiB, the five
applications 330 files and 214.6 MiB). The largest file is `mousepad.wasm`
(17.40 MiB), then `xfce4-panel.wasm` (16.86 MiB, in the panel and desktop
runtimes), under the 25 MiB Cloudflare Pages limit; the whole `dist/` stays
far under 20,000 files (see the check-build line below).
Every runtime directory is self-contained (its page loads its files by
relative URL), so the shared files (broadwayd, the GTK demo client, the bus,
xfconfd, xfconf-query, the XFCE programs the desktop reuses, the license
texts) are stored once per runtime: 280.5 of the 646.7 MiB are byte-identical
copies (214.5 MiB among the first six, five identical 7.01 MiB `.data`
packages in the settings runtime alone; the five applications add 66.0 MiB:
eleven `broadwayd.wasm`, ten `gdbus-wasm-bus.wasm`, nine `xfconfd.wasm` and
`xfconf-query.wasm`, and the two identical 5.10 MiB `.data` packages of
xfce4-notifyd and xfce4-notifyd-config). Test pages of the builds
(`index.html` and `gtk-broadway.*` of the Broadway build, `xsmp.html` and
`xsmp-manager.*` of the session build, `pty.html`, `pty-page.mjs`, the
`pty-test` and `pty-child` programs and the `vte-demo` program of the
terminal build) and the builds' `COPYING.*` and `LICENSE.*` copies are not
staged; a file in a build directory that the table neither lists nor ignores
is reported and not staged.

- **Shared broadwayd: not done.** The eleven `broadwayd.wasm` (4.07 MiB) and
  `broadwayd.js` copies are byte-identical. Each page's `broadway-split.js`
  loads `broadwayd.js` by relative URL and the Emscripten loader resolves
  `broadwayd.wasm` next to it; there is no hook for another directory. A
  shared copy would need either a change to the page sources in the native
  builds (not this task's files) or `_redirects` rewrites
  (`/native/<id>/broadwayd.wasm /native/shared/broadwayd.wasm 200`) plus the
  same rewrite in the dev server (`astro.config.mjs`, a shared file), with
  `check-build.mjs` taught that a listed file lives elsewhere. Neither is
  clean enough to do here. The duplicates cost file count and `dist/` size,
  not a limit: the largest file and the total count stay within the Pages
  limits.
- **Optional files.** An entry may list `optional` files, staged when the
  build has them. The xfdesktop and xfce4-settings builds were relinked with
  the process runtime while this was written, so the worker hosts of their
  earlier layout (`xfce-client-worker.js`, `gtk-client-worker.js`), the kernel
  files (`proc-kernel.mjs`, `proc-worker.js`), the demo client and
  `xfce4-mime-helper` are optional; a new file that the entry does not know
  is reported and not staged, and then needs a line in the entry.

- **Manifest.** Each `manifest.json` names the runtime (`id`, `runtime`,
  `entry`, `app`), its wasm `modules`, and lists every staged file with its
  size, SHA-256, `source` and the script that produced it (`builtBy`) and its
  role. `source` holds no build machine path: a build output names its file
  in the output of `builtBy`, a license text its path in the component's
  unpacked source (`libxfce4util-4.21.0/COPYING`), in `$XFCE_DEMO`, or in
  Debian's `/usr/share/doc`. The manifest goes on with then each component's version, license,
  upstream URL, git commit (when the checkout has one) and the vibeOS patches
  that modify it; and the SHA-256 of the whole build chain: the xfce-demo
  inputs (`tooling/install-emscripten.sh`, `fetch-upstream.sh`,
  `build-native-deps.sh`, `emscripten.cross`, `patches/glib-wasm-*.patch`),
  the GTK stack scripts (`build-fontconfig-wasm.sh`, `build-harfbuzz-wasm.sh`,
  `build-fribidi-pango.sh`, `probe-atk-deps.sh`, `probe-epoxy-deps.sh`,
  `build-gtk3-broadway.sh`), the Broadway, D-Bus, XFCE deps, session and panel
  scripts with their patches and glue sources, and `stage-native.mjs` itself.
  A missing chain file is reported. It contains no timestamp, so staging the
  same inputs twice produces the same bytes; a second run prints
  `up to date` and copies nothing.
- **Licenses** (following `docs/LICENSE_AUDIT.md`). `licenses/<component>/`
  holds the license text of every component linked into the modules or packed
  into the `.data` packages, copied from the upstream trees (not from the
  builds' `COPYING.gtk`). All runtimes: GTK and Pango (LGPL-2.0-or-later),
  GLib, gdk-pixbuf, FriBidi (LGPL-2.1-or-later), ATK, cairo, Pixman, HarfBuzz
  (with `COPYING-ms-use`), Expat, libepoxy, libffi, FreeType, Fontconfig,
  libpng, PCRE2, zlib, DejaVu, and the Emscripten runtime (`emscripten`,
  `musl`, `llvm` for libc++, libc++abi and compiler-rt). The XFCE runtimes add
  xfce4-panel (`COPYING` GPL-2.0-or-later, `COPYING.LIB` for libxfce4panel),
  xfce4-session (GPL-2.0-or-later with GPL-2.0-only files), Xfconf (daemon
  and xfconf-query GPL-2.0-only, `COPYING.LGPL-2.0` for the LGPL-2.0-only
  library), libxfce4util, libxfce4ui (plus `GPL-2` for xfce4-about in the
  panel runtime), garcon, libxfce4windowing, libICE, libSM, xtrans and
  iceauth (session; libICE, libSM and xtrans also in the panel, xfdesktop and
  settings runtimes, whose libxfce4ui links them), Tango (Debian `copyright`,
  `LGPL-2.1` for the application-pdf icons) and hicolor (`copyright`,
  `GPL-2`). xfdesktop adds xfdesktop (GPL-2.0-or-later), libyaml (MIT,
  `License`), shared-mime-info (Debian `copyright`, `GPL-2`) and the two
  backdrop PNGs (`licenses/xfdesktop-backdrops/`): `xfce-verticals.png` and
  `xfce-stripes.png` from xfdesktop commit `8f5e2cb3` have no license
  statement of their own in the xfdesktop tree (no metadata beyond an
  Inkscape tag and an EXIF profile; added by Simon Steinbeiss in `5c62fd6b`
  and `c6e08db4`), so they ship under xfdesktop's `COPYING` (GPL-2.0); the
  SVG backdrops that replaced them upstream in `79328611` are CC-BY-SA-4.0 by
  Pasi Lallinaho and are not shipped. xfce4-settings adds xfce4-settings
  (`COPYING` GPL-2.0; GPL-2.0-only headers in xfce4-settings-manager and part
  of xfce4-settings-editor, GPL-2.0-or-later or LGPL-2.0-or-later elsewhere)
  and the Adwaita and HighContrast GTK and icon themes (Debian
  gnome-themes-extra-data and gnome-accessibility-themes `copyright`,
  LGPL-2.1-or-later). The five applications add, each from its build's
  unpacked source: Thunar (`COPYING` GPL-2.0-or-later, `COPYING.LIB` for
  libthunarx and the plugins); Mousepad (GPL-2.0-or-later), GtkSourceView
  4.8.4 (LGPL-2.1-or-later) and libxml2 2.13.9 (MIT, `Copyright`), the two
  with shared-mime-info; xfce4-appfinder (GPL-2.0-or-later) with garcon;
  xfce4-notifyd (GPL-2.0-or-later), libnotify 0.8.9 (LGPL-2.1-or-later) and
  SQLite 3.54.1 (public domain: the amalgamation has no license file, so
  NOTICE.txt says where the dedication is); xfce4-terminal
  (GPL-2.0-or-later), VTE 0.76.6 (`COPYING.LGPL3`, `COPYING.GPL3`,
  `COPYING.CC-BY-4-0`, `COPYING.XTERM`; NOTICE.txt notes that
  xfce4-terminal.wasm as a whole is under GPL-3.0-or-later terms), LZ4 1.10.0
  (BSD-2-Clause, `lib/LICENSE`) and BusyBox 1.37.0 (GPL-2.0-only,
  `LICENSE`). All five link libICE, libSM and xtrans through libxfce4ui. The
  upstream application commits are pinned in the table (the build exports
  them with `git archive`; the xfce4-terminal checkout is ahead of its
  `xfce4-terminal-1.2.0` tag), and the patches each NOTICE names are the
  shared GTK keymap patch
  (`gtk-3.24.53-broadway-keymap-consumed-modifiers.patch`), the shared libffi
  patch (`libffi-3.8.1-wasm-fpcast-emu.patch`), the GtkSourceView and
  libnotify static library patches, the xfce4-notifyd Broadway patch, the
  xfce4-terminal Broadway build patch, the VTE patch and the BusyBox
  configuration with `vibeos-vfork.h`; Thunar, Mousepad and xfce4-appfinder
  have no source patch, and NOTICE.txt says so. Their build chains also
  list `build-libffi-wasm.sh`, both shared patches and `vibeos-user.c`.
  Because GPL-2.0
  modules link FreeType through Pango and cairo, the XFCE runtimes take
  FreeType's GPL-2.0-or-later option and ship `GPLv2.TXT`; the GTK runtime
  keeps the FTL. `NOTICE.txt` lists every component, the patches that modify
  it, Emscripten 7.0.1 and the FreeType credit. `SOURCE-OFFER.txt` lists the
  build order and the complete chain, and for runtimes with GPL modules makes
  the GPL-2.0 section 3(b) offer "to give any third party" the complete
  corresponding source (for the terminal, with VTE's version 3 licenses,
  also under GPL-3.0 section 6(b)). Open items for the maintainer are in the audit
  (section 5.1: `wasm/` and the xfce-demo inputs are not in a public
  repository yet, and the patches carry no dated change notices).
- **Atomic and checked.** Files are written to a sibling directory, compared
  with the hashes taken before the copy (a concurrent native rebuild aborts
  staging instead of shipping a mix), and swapped in. Directories under
  `public/native/` that no table entry names are removed.
- **Absent build.** Without a runtime's build directory or without a license
  text, the script removes that runtime's stale directory, prints
  `stage-native: <runtime> not built (...); skipped` with the build commands,
  and goes on with the others; it exits 0, so a fresh clone builds. The app
  then shows "Native runtime not built".
- **Build in progress.** When the build directory exists but a listed file
  is missing, disappears or changes while it is hashed or copied (a native
  build is rewriting it), the previous staged copy stays as it was (it is
  complete and verified) and the script says so; without a previous copy it
  is the absent case. Running it again after the build finishes stages the
  new output.
- **Adding a runtime** is one entry in the `runtimes` table plus an app spec
  in `src/dom/nativeGtk.ts` (`NativeAppSpec`: base, manifest runtime and
  entry, window size, ready and exit detection, optional toolbar actions)
  and a menu entry in `src/dom/apps.ts`; the combined desktop (`xfce-desktop`)
  is done that way. An entry with `finished: '<document>'` is staged only
  once that document exists, for a build that is still being developed.
  `check-build.mjs` accepts any staged runtime with a valid manifest; its
  `nativeRuntimes` map only pins the manifest type of the known ids.
  Staging the desktop adds 102 MiB, most of it copies of the panel and
  session files (see the duplicates above).
- **`tooling/check-build.mjs`** checks every directory under
  `public/native/`: it needs a `manifest.json` naming that directory as its
  `id` (the eleven known ids must have their runtime type), lists its entry,
  `NOTICE.txt`, `SOURCE-OFFER.txt` and every module, ships a license text for
  every (L)GPL component, matches every file by size and SHA-256 in `public/`
  and in `dist/`, and fails on any unlisted file and on any `dist/native/`
  directory without a staged runtime. With nothing staged it prints
  `Native runtimes: not staged`. The existing Cloudflare limits check covers
  file size and count.
- **Headers.** `public/_headers` sends COOP and COEP for every path (below)
  and `Cache-Control: no-cache` for `/native/*`: the runtime files keep fixed
  names, so revalidation keeps a loader and its `.wasm` module from the same
  staged build.

### Build machine paths in the modules (known, not fixed here)

`tooling/check-production.mjs` (`docs/PRODUCTION_CHECKS.md`) reports
`/home/dev/...` and `.parity/...` strings in served files. The manifests no
longer contain any (see Manifest above). The rest is inside the build outputs,
which only a rebuild with the native build scripts changes: the Emscripten
loaders carry the data package's absolute build path in `PACKAGE_NAME`
(`/home/dev/src/vibeos/.parity/<build>/www/<program>.data`), and the `.wasm`
modules and `.data` packages carry build prefixes (compiled-in source and
sysconfdir paths, for example GTK's `GTK_SYSCONFDIR`, and fontconfig's
configuration under `.parity/xfce-gtk3-build/`). As staged on 2026-11-23:

| Runtime | Loaders with `PACKAGE_NAME` paths | `.wasm` with paths | `.data` with paths |
| --- | --- | --- | --- |
| `broadway` | `gtk-client.js` | 2 of 2 | 1 of 1 |
| `xfce-panel` | `xfce4-panel.js`, `xfce4-about.js`, `xfce4-session-logout.js`, `gtk-client.js` | 8 of 8 | 4 of 4 |
| `xfce-session` | `xfce4-session.js`, `xfce4-session-logout.js` | 7 of 8 | 2 of 2 |
| `xfce-desktop` | `xfce4-session.js`, `xfce4-panel.js`, `xfce4-about.js`, `xfce4-session-logout.js` | 9 of 10 | 4 of 4 |
| `xfdesktop` | `xfdesktop.js`, `gtk-client.js` | 6 of 6 | 2 of 2 |
| `xfce-settings` | the four program loaders | 8 of 8 | 4 of 4 |

They reveal the build host's directory layout and user name, nothing that
runs: `PACKAGE_NAME` is only the key of the preloaded package, and the
loaders fetch the `.data` file by `REMOTE_PACKAGE_BASE` next to the loader.
The fix belongs in the build scripts (`-ffile-prefix-map`, a relative
`--preload-file` base, a relative sysconfdir).

`node tooling/check-production.mjs --dist <build> --cdp-port 9436` after a
build with all eleven runtimes staged, on 2026-11-23: 25 passed, 1 failed,
6 warnings. The failure is still only `leaks.parity-paths`, now 121 served
files (77 before the five new apps): loaders, `.wasm` modules and `.data`
packages; no `manifest.json`, `NOTICE.txt` or `SOURCE-OFFER.txt` is among
them. `leaks.build-host-paths` warns about the same 121 files. The table
above covers the first six runtimes; the five new ones carry the same kinds
of paths. Every Chromium check passes, including `chromium.native-gtk`, and
the largest served file is `/native/mousepad/mousepad.wasm` (17.40 MiB).

## The GTK (native) app

`src/dom/nativeGtk.ts`, menu **Demos > GTK (native)**. It opens a vibeOS
window through `DesktopAPI.openWindow` and loads
`/native/broadway/split.html?apps=gtk:12:12` in an iframe that fills the
window content: broadwayd.wasm and upstream broadway.js run on the frame's
page, the GTK demo in one Web Worker. Before creating the frame it fetches
`manifest.json` and checks its JSON type and `runtime`, because the SPA
fallback (`/* /index.html 200`) answers a missing file with the desktop's HTML.

### Cross-origin isolation

The Broadway modules use pthreads, so their memories are
`SharedArrayBuffer`s and the frame must be `crossOriginIsolated`.

- vibeOS sends `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: credentialless` for every response
  (`astro.config.mjs` in development, `public/_headers` on Cloudflare Pages),
  so the frame document and its worker scripts carry COEP too.
- The frame is **same-origin and not sandboxed**, and has
  `allow="cross-origin-isolated"` (the default allowlist is already `self`; the
  attribute documents the need). A frame with an opaque origin, such as the
  `sandbox="allow-scripts"` runtime of `src/dom/wasmApps.ts`, is never
  cross-origin isolated, so the WASM app loader cannot host these modules.
  Its package format (a single module, Blob URL imports, no workers loaded by
  URL, CSP without network) also does not fit Emscripten pthreads.
- Consequence: the frame can script the desktop. This is acceptable only
  because the staged runtime is vibeOS's own reproducible build of upstream
  code, pinned by SHA-256. Third-party native packages must not use this path;
  they need a separate origin with its own COOP/COEP.

Verified in Chromium: the frame reports `crossOriginIsolated === true` and
`typeof SharedArrayBuffer === 'function'`, and broadway-split.js logs no
isolation failure.

### Input, resize and teardown

- **Focus and keyboard.** A click on a GTK surface focuses the iframe; the
  window manager's existing iframe focus tracking makes the vibeOS window
  active, and key events go to the frame, where broadway.js forwards them to
  broadwayd. When the client reports ready and the vibeOS window is active,
  the app focuses the frame so typing works without a first click.
- **Resize.** broadway.js sends the browser viewport size to broadwayd on
  `resize`. The iframe is sized by the window content, so resizing the vibeOS
  window changes the frame viewport, which is the Broadway screen: a
  maximized GTK window follows it.
- **Exit and restart.** When the GTK application quits (for example its own
  CSD close button), broadway-split.js terminates its worker, and the app
  shows "The GTK application exited." with a Restart button.
- **Close.** The window's cleanup aborts a pending manifest fetch, stops the
  status poll, terminates every client worker through the frame's
  `vibeosClients` map (which ends their pthread workers and drops their
  shared memories), and removes the iframe, which destroys broadwayd's module
  and its own pthread workers.

### Test: `tooling/smoke-native-gtk.mjs`

Uses an existing Chromium on `VIBEOS_CDP_PORT` against `VIBEOS_TEST_URL`,
like the other `tooling/smoke-*.mjs`, with trusted CDP input. Worker
lifetime is observed through `Target.setAutoAttach` (flattened, recursively
into workers), so the GTK client worker and the pthread workers it spawns are
all tracked. Screenshots go to `.parity/native-integration/`. Result on
2026-11-22 (dev server on port 4354, headless Chromium 159 on CDP 9364):

```text
PASS staged native runtime served: 35 files listed with SHA-256 in /native/broadway/manifest.json
PASS menu Demos > GTK (native) opened a vibeOS window; frame crossOriginIsolated with SharedArrayBuffer, broadwayd on the frame page, GTK client ready in a worker (546 ms, 7 worker targets)
PASS GTK toplevel rendered inside the vibeOS window: surface 412x289 in a 560x410 frame
PASS keyboard and pointer inside the vibeOS window: GtkEntry "vibe" from 4 GDK key presses, GtkButton clicked once, vibeOS window active with the frame focused
PASS resizing the vibeOS window resized the Broadway screen: frame 560x410 -> 420x320, maximized GtkWindow 560x410 -> 420x320
PASS GTK close button: the client exited and its 5 worker targets ended (broadwayd stays), the window showed Restart, and Restart brought up a new GTK client
PASS closing the vibeOS window removed the frame and ended all 9 runtime worker targets (GTK client worker and its pthreads)
PASS without a staged runtime the app shows "Native runtime not built" and starts no frame
PASS no uncaught page errors
```

The "not built" case is simulated by answering `manifest.json` with HTML
through `Fetch.requestPaused`, which is what the SPA fallback does on a clone
without `.parity` outputs.

### Known limits

- One demo program. Other GTK programs need their own `gtk-client`-style link
  (see the Broadway document); the window and staging code are generic over
  the client name and arguments.
- The GTK toplevels are managed by broadwayd inside the frame, not by the
  vibeOS window manager: one vibeOS window shows one Broadway screen. Mapping
  each GTK toplevel to its own vibeOS window would need broadway.js surface
  events surfaced to the desktop and is not attempted.
- Cold start downloads about 19 MB (Cloudflare compresses `.wasm`; the
  Broadway document measures 4.1 MB gzip for `gtk-client.wasm`). Startup with
  a warm cache is 300 to 550 ms to the client's `ready` line.
- Chromium only; clipboard and drag and drop between GTK and the desktop are
  not wired.

## The XFCE apps

The six application entries now spawn into the shared session
(`src/dom/nativeSession.ts`, [`VIBEOS_NATIVE_SESSION.md`](VIBEOS_NATIVE_SESSION.md)).
The specs `nativeSettingsApp`, `nativeThunarApp`, `nativeMousepadApp`,
`nativeTerminalApp`, `nativeAppfinderApp` and `nativeNotifydApp`, and the
sections below about their frames, describe the retired per-app runtimes.

Same host as GTK (native): `openNativeApp (api, spec)` in
`src/dom/nativeGtk.ts` takes a `NativeAppSpec` (runtime directory, manifest
`runtime` and `entry`, window size and minimum, the build document for the
"not built" message, the host log line that means ready, how an exit is
detected, and optional toolbar actions). `nativeGtkApp`, `nativePanelApp`,
`nativeSessionApp`, `nativeDesktopApp`, `nativeXfdesktopApp`,
`nativeSettingsApp`, `nativeThunarApp`, `nativeMousepadApp`,
`nativeTerminalApp`, `nativeAppfinderApp` and `nativeNotifydApp` are the
specs; `src/dom/apps.ts` lists them under **Demos**. A spec may also have
`onReady`, run once each time the runtime reports ready (the Notifications
app uses it). Manifest check, cross-origin isolation, focus, resize, restart and
teardown are the code described above, shared.

- **Xfce Panel (native)**: a 900x560 window (minimum 480x320) on
  `/native/xfce-panel/index.html`. The page starts GLib's GDBusDaemon and
  upstream xfconfd on the frame page, then xfce4-panel as the first process
  of the process kernel (`proc-kernel.mjs`), and a GTK demo window in another
  worker so the tasklist has something to show. The Broadway screen is the
  frame, so panel-1 spans the window width at the top and panel-2 sits at the
  bottom, centered. The app is running once xfce4-panel's GDK display stream
  connects; it shows "xfce4-panel exited (wait status N)." with Restart when
  the kernel reports the panel process exited. What the panel launches
  (Applications Menu, action buttons) becomes another kernel process on the
  same display. xfconfd keeps the user's channel in IndexedDB (database
  `/home/xfce/.config` in the vibeOS origin), so panel settings survive a
  reload of vibeOS.
- **Xfce Session (native)**: a 640x460 window (minimum 420x300) on
  `/native/xfce-session/session.html`, with a toolbar: a status line
  (`xfce4-session is running as pid N.`) and **Log Out...**, which runs
  upstream `xfce4-session-logout` (`window.vibeosSession.logout ()` in the
  frame), the program the XFCE panel's action buttons run. xfce4-session
  shows its own logout dialog on the display; Log Out there ends the session
  (SaveYourself (shutdown) and Die to the XSMP client, exit status 0), and
  the app shows "The session ended: xfce4-session logged out and exited with
  status 0." with **Start a new session**.
- **Xfce Desktop (native)**: a 900x560 window on
  `/native/xfce-desktop/desktop.html`, running once xfce4-panel's display
  stream connects; the toolbar shows the session's pid, and an exit of
  xfce4-session (`desktop-page: xfce4-session exited with wait status N`)
  shows the same "session ended" text as the session app. Log Out is the
  panel's own Action Buttons (`XFCE_NATIVE_DESKTOP.md`).
- **xfdesktop (native)**: a 900x560 window on
  `/native/xfdesktop/index.html?demo=0` (no demo window), running once
  xfdesktop's display stream connects (xfdesktop is a kernel process); "xfdesktop exited." with Restart when
  its client exits. The DESKTOP type window covers the Broadway screen, so
  it follows the vibeOS window size. xfconfd keeps xfce4-desktop changes in
  the same IndexedDB store as the panel.
- **Xfce Settings (native)**: a 900x700 window on
  `/native/xfce-settings/index.html?fill=1` (the settings manager fills
  the frame, see "Filling the frame" below), running once the settings manager's
  display stream connects. Its entries start the dialogs as child processes
  (`g_spawn_async ()` through `vibeos_proc_spawn ()`), on the same display;
  "The settings programs exited." with Restart once every kernel process has
  exited.
- **Thunar (native)**: an 840x720 window on
  `/native/thunar/index.html?fill=1` (Thunar's window fills the frame),
  running once Thunar's display stream connects (`thunar#1`); "Thunar
  exited." with Restart when its client exits. Thunar opens `/home/xfce` of
  its module's file system (as staged in `thunar.data`): what it changes
  lasts until the window closes. Its xfconf channel `thunar` (view type and
  so on) persists in xfconfd's IndexedDB store. No process kernel: opening
  files with other programs is not available (see `THUNAR_WASM.md`).
- **Mousepad (native)**: an 840x720 window on
  `/native/mousepad/index.html?fill=1` (Mousepad's window fills the frame;
  default document `~/Documents/hello.c`), running once Mousepad's display
  stream connects; "Mousepad exited." with Restart. `/home/xfce` is IDBFS in
  the IndexedDB database `/home/xfce` of the vibeOS origin, seeded from
  `/etc/skel`, so saved documents and the GSettings keyfile survive closing
  the window and reloading vibeOS.
- **Terminal (native)**: a 1000x720 window on
  `/native/terminal/terminal.html?fill=1` (xfce4-terminal's window fills
  the frame), running once xfce4-terminal's display stream
  connects; "xfce4-terminal exited." when every xfce4-terminal process has
  exited. VTE starts BusyBox `sh` with `vfork ()` and `execve ()` on a pty of
  the kernel. Its xfconf channel persists in IndexedDB; the shell's file
  system is BusyBox's own module copy.
- **Application Finder (native)**: a 760x620 window on
  `/native/appfinder/index.html?fill=1` (the appfinder window fills the
  frame), running once xfce4-appfinder's display
  stream connects; "xfce4-appfinder exited (wait status N)." when the first
  appfinder process exits. Its entries are garcon's menu over the staged
  `.desktop` files (About Xfce, Application Finder, GTK demo window, Run
  Program); "GTK demo window" starts a process, About Xfce fails through
  appfinder's own error path (no module on this page). History and
  favorites persist in the page's IndexedDB record `vibeos-appfinder-home`.
- **Notifications (native)**: a 900x720 window on
  `/native/notifyd/index.html` with a toolbar. The page starts notify-watch
  and xfce4-notifyd; the app is running once notify-watch has seen the
  daemon own `org.freedesktop.Notifications` and answer
  (`notifyd-page: started`). Then the app starts upstream
  xfce4-notifyd-config (`onReady`), so the dialog to change theme, position,
  timeout and do not disturb is open next to the popups, and its Preview
  button shows notifications. The toolbar shows the daemon's pid and has
  **Send Test Notification** (runs libnotify's `notify-send` with a summary,
  body and icon) and **Settings...** (starts xfce4-notifyd-config again once
  it was closed). This was chosen over a bare daemon page, which shows
  nothing until a client sends a notification. Settings persist in
  xfconfd's IndexedDB store; the running daemon follows them.
  "xfce4-notifyd exited (wait status N)." with Restart if the daemon exits.
- **Teardown.** Closing any of these windows also terminates every kernel
  process worker (`kernel.procs` of `vibeosPanel`, `vibeosSession`,
  `vibeosDesktop`, `vibeosSettings`, `vibeosAppfinder`, `vibeosNotifyd` and
  `vibeosTerminalGtk`, once those pages have a kernel) and
  every client worker (`vibeosClients`) before
  removing the frame, which ends the bus, xfconfd and broadwayd modules and
  all pthread workers.

**Headers.** The standalone pages of Thunar, Mousepad, the appfinder,
notifyd and the terminal were tested with `Cross-Origin-Embedder-Policy:
require-corp`; vibeOS serves them with `credentialless` (and COOP
`same-origin`). Every file they load is same-origin, where the two policies
behave the same, so nothing in the pages changes. Checked in Chromium: each
frame reports `crossOriginIsolated === true` and `SharedArrayBuffer` before
its program starts, the staged entry and `.wasm` responses carry COOP
`same-origin` and COEP `credentialless`, and the smoke below runs every app
under these headers.

### Filling the frame

The vibeOS window already has a titlebar, and GTK draws client-side
decorations on every Broadway toplevel (`gtk_window_should_use_csd ()`
returns TRUE for a Broadway display, unless the window is undecorated). A
new toplevel also lands near (100,100) of the display. Without help, each
single-application runtime therefore floated inside its frame under a
second, GTK drawn titlebar.

`wasm/xfce/session-wasm/proc/vibeos-gtk-frame.c` fixes that for Thunar,
Mousepad, xfce4-terminal, xfce4-appfinder and the xfce4-settings programs.
The build scripts link it into those GTK programs only, with
`-Wl,--wrap=gtk_init,--wrap=gtk_init_check,--wrap=gtk_init_with_args`
(the panel, session, xfdesktop, notifyd and broadwayd modules do not have
it, and neither do the appfinder page's `gtk-client` nor the terminal's
`vte-demo`):

- Each wrapper calls the real function and, on success, installs the hook
  once. GtkApplication calls `gtk_init ()` from its startup handler, so
  Thunar and Mousepad go through the same path as the programs that call
  `gtk_init ()` or `gtk_init_with_args ()` themselves. There is no
  constructor, because GLib's own may not have run yet.
- The hook is only installed when `VIBEOS_FILL_FRAME=1` is in the
  environment. It then removes the variable (`g_unsetenv ()`), so the
  programs this one starts do not inherit it: the Appearance dialog of the
  settings manager, the shell of the terminal and what the appfinder
  launches keep the old behavior.
- It overrides GtkWindow's `show` class handler
  (`g_signal_override_class_handler ()`) and chains up to the real one. An
  emission hook on GtkWidget::show would run too late: GLib runs the
  RUN_FIRST class closure before emission hooks, and `gtk_window_show ()`
  realizes the window, which is where the decorations are decided.
- The main window is a GTK_WINDOW_TOPLEVEL that is not a GtkOffscreenWindow,
  has no transient parent, is not mapped yet, and has the NORMAL type
  hint. Usually it is not realized yet either; xfce4-terminal realizes its
  window before showing it (`terminal_window_add ()` realizes the screen so
  the grid size applies), and for such a window
  `gtk_window_set_decorated (FALSE)` still drops the titlebar buttons and
  the shadow. The first window of the program may also have the DIALOG hint,
  because xfce4-settings-manager is an XfceTitledDialog. That window is made
  undecorated (`gtk_window_set_decorated (FALSE)`) and maximized
  (`gtk_window_maximize ()`, applied at map). Every later window, dialogs
  included, keeps its client-side decorations and floats.
- `gdk_broadway_window_maximize ()` moves the window to (0,0) at the
  Broadway screen size, which is the frame, and
  `_gdk_broadway_screen_size_changed ()` resizes maximized toplevels when
  the frame changes size, so the window follows the vibeOS window.
- broadwayd places a new toplevel created at (0,0) at (100,100)
  (`broadway_server_new_window ()`). When the maximize at map time runs
  before broadwayd's configure notify for that place arrives, GDK sends no
  move; a `configure-event` handler therefore moves a maximized main window
  that is reported anywhere but the origin back to (0,0).

The pages of the five runtimes take `?fill=1` and then put
`VIBEOS_FILL_FRAME=1` into the environment of the programs they start
(Thunar's and Mousepad's worker environment, the appfinder's session
environment, the terminal's and the settings page's `programEnv`). They
also set the page background to `#f6f5f4`, Adwaita's window background
(`$bg_color` in GTK's `gtk/theme/Adwaita/_colors.scss`), so a frame that is
briefly larger than the window during a resize shows the window's own
color. Without `?fill=1` nothing changes: the variable is not set, the hook
is not installed and the page keeps its old background, so the standalone
pages and their smokes behave as before. `src/dom/nativeGtk.ts` opens the
five apps with `?fill=1` (`fillFrame`), and `tooling/stage-native.mjs`
lists `vibeos-gtk-frame.c` as a build input of each of them.

### Test: `tooling/smoke-native-xfce.mjs`

Its per-app sections (12d for Xfce Settings, 12e for Thunar, Mousepad,
Application Finder, Notifications and Terminal) were removed with the
per-app runtimes; `tooling/smoke-vibeos-native.mjs` checks those programs in
the shared session. Section 13 now also checks that the six session
entries show "Native runtime not built" in a message window and start no
frame. Run on 2026-11-23 with `VIBEOS_CDP_PORT=9453`: 23 PASS, exit 0. The
description below is of the earlier version.

Same conventions as the GTK smoke (`VIBEOS_TEST_URL`, `VIBEOS_CDP_PORT`,
trusted CDP input, worker targets through `Target.setAutoAttach`). It reads
broadwayd's toplevel registry in the frame (`broadway_wasm_toplevels_json ()`),
xfconf-query and the runtime logs, and drives everything through page
coordinates of the vibeOS window. The close checks count the browser's real
worker threads (threads named `DedicatedWorker` in the renderer processes from
`SystemInfo.getProcessInfo`, Linux `/proc`), because DevTools can keep
listing the target of a worker whose thread has ended. Targets of the
window's running processes and of its frame page must detach within 30 s,
and the thread count must drop to the count before the window opened within
60 s. One exception is reported, not failed: Chromium sometimes takes minutes
to reclaim the thread of a worker that the kernel terminated when its process
exited before the close (seen for iceauth and xsmp-client); such a thread
sleeps in a futex with no CPU over 3 s, and DevTools still lists its target.
When `/native/xfce-desktop/` is staged the smoke also opens Xfce Desktop
(native), waits for both panels of the session-started xfce4-panel, checks
that xfce4-session is the first process and the panel a later one, and closes
it with the same worker check. When `/native/xfdesktop/` is staged it opens
xfdesktop (native), waits for the DESKTOP type window across the frame and
reads the backdrop from xfconfd; when `/native/xfce-settings/` is staged it
opens Xfce Settings (native), clicks Appearance in the settings manager
through the vibeOS window and checks that xfce4-appearance-settings runs as
the manager's child process with its dialog on the same display. Both close
with the worker check. The five upstream apps are each opened from the
Demos menu when staged and do one real thing through the vibeOS window with
trusted CDP input:

- **Thunar**: waits for "xfce - Thunar", double-clicks Documents in the
  file view and waits for the title "Documents - Thunar".
- **Mousepad**: clears its IndexedDB store, waits for
  "~/Documents/hello.c - Mousepad", types a line with a nonce at the top of
  the document (the title gains `*`), saves with Ctrl+S (the `*` goes) and
  reads the first line of `/home/xfce/Documents/hello.c` back from
  IndexedDB.
- **Application Finder**: clears its IndexedDB record, counts the entries
  in the list by the icon rows drawn on the window's canvas (4), types
  `gtk` into the search entry and waits for one row.
- **Notifications**: waits for the xfce4-notifyd-config dialog that the
  app opens, clicks **Send Test Notification** in the toolbar, waits for an
  xfce4-notifyd NOTIFICATION type window inside the frame and checks that
  notify-send exited with status 0.
- **Terminal**: waits for the shell prompt in the pty transcript, types
  `echo vibeos native <nonce>` and Enter, and checks that the shell echoed
  the command and printed the words on their own line.

The five runtimes opened with `?fill=1` (Xfce Settings, Thunar, Mousepad,
Application Finder, Terminal) also get the frame checks:

- **Filled**: once broadwayd has the position from the browser's configure
  notify (it stores a new size at once, a new position only after that
  round trip), the main toplevel in broadwayd's registry is at (0,0), its
  size equals the frame within 1 px, and its state has MAXIMIZED. On the
  window's canvas the first row is opaque, the top corner is opaque (a
  decorated window has a transparent rounded corner), the first rows are
  the theme's window background (246,245,244), and no titlebar border row
  (`#bfb8b1` focused, `#d5d0cc` backdrop) is found in the first 60 rows.
- **Dialog**: one real dialog per app opens decorated and floating (not
  maximized and not covering the frame; the appfinder's Preferences is
  757 px high, taller than a small frame; a titlebar border row, a transparent
  corner), is dragged by its titlebar until broadwayd reports it moved, and
  is closed with its titlebar close button; the main window is still
  filled afterwards. The dialogs: Appearance (a child process of the
  settings manager, whose exit is awaited), Thunar's Rename dialog (F2 on
  AUTHORS; Chromium keeps Ctrl+Shift+N for itself), Mousepad's Open dialog
  (Ctrl+O), the appfinder's
  Preferences, and xfce4-terminal's Find (Ctrl+Shift+F).
- **Resize**: the vibeOS window's bottom right handle is dragged by
  (-140,-90), and the main toplevel must take the new frame size at (0,0).
- **Terminal environment**: `set` in the shell lists `HOME=/home/xfce` and
  no `VIBEOS_FILL_FRAME`, so the variable did not leak to the child.

The click targets of the existing checks moved with the windows (they used
to sit at (100,100) under a titlebar): the settings entry, Thunar's
Documents icon and the appfinder's search entry are now clicked relative to
a window at (0,0), and the appfinder's entry rows are counted in the left
column of the filled window. New screenshots: `22-thunar-rename.png`,
`23-thunar-resized.png`, `24-mousepad-open-dialog.png`,
`25-mousepad-resized.png`, `26-appfinder-preferences.png`,
`27-appfinder-resized.png`, `28-terminal-find.png`,
`29-terminal-resized.png` and `30-xfce-settings-resized.png`.

The dialog check waits until a new dialog's place holds for 600 ms before
it drags the titlebar: a transient dialog first appears at broadwayd's
default place and is then centered on its parent.

Each of these windows is then closed with the same worker check. The
not-built case covers all ten XFCE apps: each shows "Native runtime not
built", starts no frame, and at a 640x480 viewport its window fits inside
the desktop above the taskbar. Screenshots go to `.parity/vibeos-native/`.

Result on 2026-11-23 against the `astro dev` server (port 4321, headless
Chromium on CDP 9437, all eleven runtimes staged, the five single-app
runtimes opened with `?fill=1`). Three runs in a row, each on a fresh
profile, exited 0 with 56 PASS. The third run:

```text
PASS staged Xfce Panel (native) runtime served: 77 files (89.78 MiB) listed with SHA-256 in /native/xfce-panel/manifest.json; index.html has COOP same-origin and COEP credentialless, xfce4-panel.wasm is application/wasm
PASS staged Xfce Session (native) runtime served: 72 files (57.20 MiB) listed with SHA-256 in /native/xfce-session/manifest.json; session.html has COOP same-origin and COEP credentialless, xfce4-session.wasm is application/wasm
PASS staged Xfce Desktop (native) runtime served: 83 files (102.08 MiB) listed with SHA-256 in /native/xfce-desktop/manifest.json; desktop.html has COOP same-origin and COEP credentialless, xfce4-session.wasm is application/wasm
PASS staged xfdesktop (native) runtime served: 72 files (46.91 MiB) listed with SHA-256 in /native/xfdesktop/manifest.json; index.html has COOP same-origin and COEP credentialless, xfdesktop.wasm is application/wasm
PASS staged Xfce Settings (native) runtime served: 79 files (116.87 MiB) listed with SHA-256 in /native/xfce-settings/manifest.json; index.html has COOP same-origin and COEP credentialless, xfce4-settings-manager.wasm is application/wasm
PASS staged Thunar (native) runtime served: 63 files (40.73 MiB) listed with SHA-256 in /native/thunar/manifest.json; index.html has COOP same-origin and COEP credentialless, thunar.wasm is application/wasm
PASS staged Mousepad (native) runtime served: 60 files (36.26 MiB) listed with SHA-256 in /native/mousepad/manifest.json; index.html has COOP same-origin and COEP credentialless, mousepad.wasm is application/wasm
PASS staged Application Finder (native) runtime served: 65 files (50.03 MiB) listed with SHA-256 in /native/appfinder/manifest.json; index.html has COOP same-origin and COEP credentialless, xfce4-appfinder.wasm is application/wasm
PASS staged Notifications (native) runtime served: 71 files (54.69 MiB) listed with SHA-256 in /native/notifyd/manifest.json; index.html has COOP same-origin and COEP credentialless, xfce4-notifyd.wasm is application/wasm
PASS staged Terminal (native) runtime served: 71 files (32.69 MiB) listed with SHA-256 in /native/terminal/manifest.json; terminal.html has COOP same-origin and COEP credentialless, xfce4-terminal.wasm is application/wasm
PASS menu Demos > Xfce Panel (native) opened a 900x580 vibeOS window (5292 ms): panel-1 900x27 at (0,0) spans the 900x550 frame, panel-2 306x49 at (445,501), both DOCK toplevels of Broadway client 2; "GTK demo window" is client 1; xfconfd served configver 2; screenshot .parity/vibeos-native/01-panel.png
PASS tasklist (libxfce4windowing Broadway backend) through the vibeOS window: clicking "GTK demo window" minimized it (broadwayd visible=false) and a second click restored it; vibeOS window active with the frame focused; screenshot .parity/vibeos-native/02-tasklist-minimized.png
PASS clock plugin opened its 214x140 calendar at (686,26) inside the frame and closed it on a second click; screenshot .parity/vibeos-native/03-clock-calendar.png
PASS Applications Menu (garcon-gtk3) opened a 100x96 menu and its 90x69 Settings submenu on hover; a click on the menu button closed both; screenshot .parity/vibeos-native/04-applications-menu.png
PASS About Xfce in the panel's Applications Menu, clicked through the vibeOS window, started upstream xfce4-about as process 101 (child of 100) in its own worker; its "About the Xfce Desktop Environment" window is 602x689 on the same Broadway display; screenshot .parity/vibeos-native/04b-menu-launch-about.png
PASS xfconf-query -c xfce4-panel -p /panels/panel-1/size -s 40 resized the live panel (size 26 -> 40, panel-1 27 -> 41 px); xfconfd wrote /home/xfce/.config/xfce4/xfconf/xfce-perchannel-xml/xfce4-panel.xml after 5504 ms and it is synced to IndexedDB; screenshot .parity/vibeos-native/05-xfconf-size-40.png
PASS reloading vibeOS (50 runtime workers ended with the old page) and reopening the app: xfconfd loaded /panels/panel-1/size=40 from IndexedDB and panel-1 is 41 px high; screenshot .parity/vibeos-native/06-reload-persisted.png
PASS closing the Xfce Panel (native) window removed the frame and ended all 46 runtime worker targets (2 broadwayd.js, 8 gdbus-wasm-bus.mjs, 8 xfconfd.mjs, 1 gtk-client-worker.js, 1 proc-worker.js, 4 gtk-client.js, 17 xfce4-panel.js, 5 xfconf-query.mjs) within 4078 ms; worker threads in the browser 46 -> 0 (baseline 37): xfce4-panel, xfce4-about, the GTK demo window, their pthreads, and the bus and xfconfd pthreads
PASS menu Demos > Xfce Session (native) started xfce4-session as pid 100 in its own worker (3036 ms): xfconfd serves the xfce4-session channel, the session's XSMP client registered and answered SaveYourself; toolbar "xfce4-session is running as pid 100."; screenshot .parity/vibeos-native/07-session-running.png
PASS Log Out... ran upstream xfce4-session-logout, and xfce4-session showed its modal logout dialog 337x184 at (151,118) inside the vibeOS window; screenshot .parity/vibeos-native/08-session-logout-dialog.png
PASS clicking Log Out in the dialog through the vibeOS window: the client got SaveYourself (shutdown) and Die, xfce4-session exited with status 0, and the app shows "The session ended: xfce4-session logged out and exited with status 0."; screenshot .parity/vibeos-native/09-session-logged-out.png
PASS closing the Xfce Session (native) window after the logout removed the frame and ended all 30 runtime worker targets (2 broadwayd.js, 8 gdbus-wasm-bus.mjs, 8 xfconfd.mjs, 3 proc-worker.js, 7 xfce4-session.js, 1 xsmp-client.js, 1 iceauth.js) within 60004 ms; worker threads in the browser 32 -> 3 (baseline 0); 3 thread(s) above the baseline still parked without CPU, of the worker(s) of xsmp-client[102], which the kernel terminated when the process exited before the close (Chromium reclaims them later)
PASS closing a running Xfce Session (native) window ended all 44 runtime worker targets (2 broadwayd.js, 8 gdbus-wasm-bus.mjs, 8 xfconfd.mjs, 10 xfconf-query.mjs, 3 proc-worker.js, 8 xfce4-session.js, 1 iceauth.js, 4 xsmp-client.js) within 4074 ms; worker threads in the browser 47 -> 3 (baseline 3): xfce4-session, its XSMP client, their pthreads, and the bus and xfconfd pthreads
PASS menu Demos > Xfce Desktop (native) started xfce4-session as pid 100, which started xfce4-panel as pid 102 (5919 ms; processes xfce4-session[100], iceauth[101] exited, xfce4-panel[102], xsmp-client[103]); panel-1 900x27 spans the 900x520 frame, panel-2 306x49; toolbar "xfce4-session is running as pid 100, with xfce4-panel as its client."; screenshot .parity/vibeos-native/11-desktop.png
PASS closing the Xfce Desktop (native) window ended all 51 runtime worker targets (2 broadwayd.js, 8 gdbus-wasm-bus.mjs, 8 xfconfd.mjs, 4 proc-worker.js, 8 xfce4-session.js, 17 xfce4-panel.js, 4 xsmp-client.js) within 60106 ms; worker threads in the browser 55 -> 5 (baseline 3); 2 thread(s) above the baseline still parked without CPU, of the worker(s) of iceauth[101], which the kernel terminated when the process exited before the close (Chromium reclaims them later)
PASS menu Demos > xfdesktop (native): xfdesktop's "Desktop" window is a DESKTOP type toplevel 900x550 covering the 900x550 frame; xfconfd serves last-image /usr/share/backgrounds/xfce/xfce-verticals.png; screenshot .parity/vibeos-native/12-xfdesktop.png
PASS closing the xfdesktop (native) window ended all 36 runtime worker targets (2 broadwayd.js, 8 gdbus-wasm-bus.mjs, 8 xfconfd.mjs, 1 proc-worker.js, 12 xfdesktop.js, 5 xfconf-query.mjs) within 2036 ms; worker threads in the browser 41 -> 5 (baseline 5)
PASS menu Demos > Xfce Settings (native): "Settings" 900x690 as process 100 (screenshot .parity/vibeos-native/13-xfce-settings.png); clicking Appearance in it through the vibeOS window started upstream xfce4-appearance-settings as process 101 (child of 100); xfconfd serves /Net/ThemeName=Adwaita
PASS Xfce Settings (native) fills its frame: "Settings" 900x690 at (0,0) covers the 900x690 frame, maximized, with no shadow and no GTK titlebar row (its first rows are the window background 246,245,244)
PASS Xfce Settings (native): the Appearance dialog "Appearance" opened as a floating 452x629 window at (100,100) with GTK's client-side shadow and titlebar (border row 36 px below its top; screenshot .parity/vibeos-native/14-xfce-settings-appearance.png), moved to (60,130) by a drag on its titlebar and closed with its close button; xfce4-appearance-settings exited (wait status 0)
PASS Xfce Settings (native): resizing the vibeOS window (frame 900x690 -> 760x600) resized the settings manager to 760x600 at (0,0); screenshot .parity/vibeos-native/30-xfce-settings-resized.png
PASS closing the Xfce Settings (native) window ended all 50 runtime worker targets (2 broadwayd.js, 8 gdbus-wasm-bus.mjs, 8 xfconfd.mjs, 2 proc-worker.js, 17 xfce4-settings-manager.js, 13 xfce4-appearance-settings.js) within 2051 ms; worker threads in the browser 55 -> 5 (baseline 5)
PASS menu Demos > Thunar (native) (1863 ms): upstream Thunar's "xfce - Thunar" 840x710 in the 840x710 frame (screenshot .parity/vibeos-native/15-thunar-home.png); a double click on Documents through the vibeOS window opened the folder: the window is "Documents - Thunar", and Thunar's file system lists AUTHORS, COPYING, NEWS there; screenshot .parity/vibeos-native/16-thunar-documents.png
PASS Thunar (native) fills its frame: "xfce - Thunar" 840x710 at (0,0) covers the 840x710 frame, maximized, with no shadow and no GTK titlebar row (its first rows are the window background 246,245,244)
PASS Thunar (native): the Rename dialog (F2) "Rename "AUTHORS"" opened as a floating 352x199 window at (244,255) with GTK's client-side shadow and titlebar (border row 36 px below its top; screenshot .parity/vibeos-native/22-thunar-rename.png), moved to (204,285) by a drag on its titlebar and closed with its close button
PASS Thunar (native): resizing the vibeOS window (frame 840x710 -> 700x620) resized Thunar's main window to 700x620 at (0,0); screenshot .parity/vibeos-native/23-thunar-resized.png
PASS closing the Thunar (native) window ended all 31 runtime worker targets (2 broadwayd.js, 8 gdbus-wasm-bus.mjs, 8 xfconfd.mjs, 13 thunar-client-worker.js) within 2293 ms; worker threads in the browser 36 -> 5 (baseline 5)
PASS menu Demos > Mousepad (native) (1095 ms): upstream Mousepad's "~/Documents/hello.c - Mousepad" 840x710; 35 key events through the vibeOS window typed "typed in vibeos native smoke 59176" (title "*~/Documents/hello.c - Mousepad"), Ctrl+S saved it: the IndexedDB store /home/xfce holds hello.c with 484 characters, first line "typed in vibeos native smoke 59176"; screenshot .parity/vibeos-native/17-mousepad-saved.png
PASS Mousepad (native) fills its frame: "~/Documents/hello.c - Mousepad" 840x710 at (0,0) covers the 840x710 frame, maximized, with no shadow and no GTK titlebar row (its first rows are the window background 246,245,244)
PASS Mousepad (native): the Open File dialog (Ctrl+O) "Open File" opened as a floating 772x663 window at (34,23) with GTK's client-side shadow and titlebar (border row 36 px below its top; screenshot .parity/vibeos-native/24-mousepad-open-dialog.png), moved to (-6,53) by a drag on its titlebar and closed with its close button
PASS Mousepad (native): resizing the vibeOS window (frame 840x710 -> 700x620) resized Mousepad's main window to 700x620 at (0,0); screenshot .parity/vibeos-native/25-mousepad-resized.png
PASS closing the Mousepad (native) window ended all 20 runtime worker targets (2 broadwayd.js, 8 gdbus-wasm-bus.mjs, 10 mousepad-worker.js) within 2048 ms; worker threads in the browser 25 -> 5 (baseline 5)
PASS menu Demos > Application Finder (native) (798 ms): upstream xfce4-appfinder (process 100) "Application Finder" 760x610 at (0,0) lists 4 entries (screenshot .parity/vibeos-native/18-appfinder.png); typing "gtk" through the vibeOS window filtered the list to 1 entry (GTK demo window); screenshot .parity/vibeos-native/19-appfinder-filtered.png
PASS Application Finder (native) fills its frame: "Application Finder" 760x610 at (0,0) covers the 760x610 frame, maximized, with no shadow and no GTK titlebar row (its first rows are the window background 246,245,244)
PASS Application Finder (native): the Preferences dialog "Application Finder" opened as a floating 440x757 window at (100,100) with GTK's client-side shadow and titlebar (border row 36 px below its top; screenshot .parity/vibeos-native/26-appfinder-preferences.png), moved to (60,130) by a drag on its titlebar and closed with its close button
PASS Application Finder (native): resizing the vibeOS window (frame 760x610 -> 620x520) resized the Application Finder window to 620x520 at (0,0); screenshot .parity/vibeos-native/27-appfinder-resized.png
PASS closing the Application Finder (native) window ended all 37 runtime worker targets (2 broadwayd.js, 8 gdbus-wasm-bus.mjs, 8 xfconfd.mjs, 1 proc-worker.js, 18 xfce4-appfinder.js) within 2041 ms; worker threads in the browser 42 -> 5 (baseline 5)
PASS menu Demos > Notifications (native) (1383 ms): xfce4-notifyd owns org.freedesktop.Notifications as process 101 (toolbar "xfce4-notifyd is running as pid 101."), the app opened upstream xfce4-notifyd-config ("Notifications" 745x689); Send Test Notification ran notify-send (process 103, exit status 0) and xfce4-notifyd showed its popup 301x88 at (583,16) inside the 900x680 frame, type hint NOTIFICATION; screenshot .parity/vibeos-native/20-notifyd-popup.png
PASS closing the Notifications (native) window ended all 50 runtime worker targets (2 broadwayd.js, 8 gdbus-wasm-bus.mjs, 8 xfconfd.mjs, 4 proc-worker.js, 6 notify-watch.js, 9 xfce4-notifyd.js, 8 xfce4-notifyd-config.js, 5 notify-send.js) within 2308 ms; worker threads in the browser 55 -> 5 (baseline 5)
PASS menu Demos > Terminal (native) (815 ms): upstream xfce4-terminal "Terminal - " 1000x710 with BusyBox sh (process 101) on a kernel pty; "echo vibeos native 59176" typed through the vibeOS window reached the shell and printed "vibeos native 59176"; screenshot .parity/vibeos-native/21-terminal-echo.png
PASS Terminal (native) fills its frame: "Terminal - " 1000x710 at (0,0) covers the 1000x710 frame, maximized, with no shadow and no GTK titlebar row (its first rows are the window background 246,245,244)
PASS Terminal (native): the shell has no VIBEOS_FILL_FRAME; the Find dialog (Ctrl+Shift+F) "Find" opened as a floating 452x317 window at (274,196) with GTK's client-side shadow and titlebar (border row 36 px below its top; screenshot .parity/vibeos-native/28-terminal-find.png), moved to (234,226) by a drag on its titlebar and closed with its close button
PASS Terminal (native): resizing the vibeOS window (frame 1000x710 -> 860x620) resized the xfce4-terminal window to 860x620 at (0,0); screenshot .parity/vibeos-native/29-terminal-resized.png
PASS closing the Terminal (native) window ended all 30 runtime worker targets (2 broadwayd.js, 8 gdbus-wasm-bus.mjs, 8 xfconfd.mjs, 2 proc-worker.js, 8 xfce4-terminal.js, 2 busybox.js) within 4062 ms; worker threads in the browser 35 -> 5 (baseline 5)
PASS without staged runtimes the 10 XFCE apps show "Native runtime not built" and start no frame; at 640x480 the windows fit inside the desktop above the taskbar (Xfce Panel (native) 640x454, Xfce Session (native) 640x454, Xfce Desktop (native) 640x454, xfdesktop (native) 640x454, Xfce Settings (native) 640x454, Thunar (native) 640x454, Mousepad (native) 640x454, Application Finder (native) 640x454, Notifications (native) 640x454, Terminal (native) 640x454)
PASS no uncaught page errors
```

The tasklist, clock and menu coordinates are the parity smoke's
(`wasm/xfce/xfce-panel-wasm/smoke-xfce-panel.mjs`) offsets from the frame
origin, with the clock measured from the frame's right edge. The xfconf
change goes through upstream `xfconf-query` (a separate module on the bus);
xfconfd writes the channel 5 s after a change, so the check waits for the
file and an IndexedDB sync before reloading vibeOS.

### Known limits

- Escape does not close a panel popup menu: broadwayd sends keys to the
  focused toplevel, and GTK on Broadway has no keyboard grab for popups. A
  click outside the menu closes it, as the smoke does.
- No window manager runs on the Broadway display, so xfce4-session's logout
  dialog and xfce4-about open at fixed places (the dialog at the top left).
  The dialog title reads "Log out somebody" (no user database, see
  `XFCE_SESSION_WASM.md`).
- Each window is its own display, bus and xfconfd. Two Xfce Panel (native)
  windows share the IndexedDB store, and the last xfconfd to write wins.
  The session runtime keeps no settings.
- DevTools may keep listing a worker target for a minute or more after its
  thread ended (seen for process workers the kernel terminated at exit,
  under a load average above 14); the close checks therefore count threads.
- 280.5 MiB of the 646.7 MiB in `public/native` are copies of files that
  another runtime also stages (see Packaging); the five upstream apps add
  66.0 MiB of that.
- The xfce4-notifyd-config dialog is 745x689, taller than the 900x680
  Broadway screen of the Notifications window, so its bottom row (Help and
  Close) is cut off until the vibeOS window is made taller or maximized. With
  no window manager on the display it cannot be moved.
- Thunar's file system is its module's MEMFS copy of `thunar.data`: files
  created, renamed or deleted in Thunar are gone when the window closes.
  Mousepad's `/home/xfce` is IDBFS and persists.
- xfce4-terminal logs `GnuTLS not enabled; data will be written to disk
  unencrypted!` once: VTE is built without GnuTLS and its scrollback goes to
  the module's in-memory file system, so nothing reaches a real disk.
- The Application Finder's About Xfce entry fails through appfinder's own
  error dialog, because the appfinder page has no xfce4-about module.
- A worker the process kernel terminates when its process exits can keep an
  idle OS thread for minutes in Chromium (see the test above). It uses no CPU
  and ends with the renderer's cleanup; closing the window does not affect it.

## Xfconf bridge: design (not implemented)

Goal: one settings store shared by the HTML desktop (`src/dom/xfconf.ts`,
`XfconfStore`) and native XFCE programs talking to the real xfconfd over the
wasm D-Bus bus. Not implemented in this change because it is neither small nor
safe to turn on at desktop start: it boots three pthreaded Emscripten modules
(bus, xfconfd, a client) with their worker pools and an IndexedDB store, and
needs a per-property type table that does not exist yet. The design keeps
today's behavior as the fallback.

### Who owns what

- **XfconfStore stays the synchronous front end.** The desktop reads settings
  synchronously during boot (`getProperty` in `desktop.ts` and the panel), long
  before any wasm module could answer. It keeps loading from `localStorage`
  (`vibeos.xfconf.v1`), validating every value and notifying subscribers.
- **xfconfd becomes the authority once it runs.** Its perchannel-xml files in
  IDBFS (`XDG_CONFIG_HOME=/home/xfce/.config`) are the persistent store native
  programs see.
- **One owner per browser profile.** Only one tab may own the IDBFS store.
  The tab that wins `navigator.locks.request ('vibeos-xfconfd')` runs the bus
  and xfconfd; other tabs stay on `localStorage`, and already receive the
  owner's changes through the `storage` event that `XfconfStore` handles, since
  the owner's `XfconfStore` keeps persisting to `localStorage`.

### Runtime layout

- A **session worker** (one dedicated Worker started by the desktop when the
  first native app needs settings, or at idle) runs `DBusWasmRouter`,
  `gdbus-wasm-bus` and `xfconfd` from `dbus-wasm-host.mjs`. Keeping the router
  off the page thread follows the "Workers" item in the D-Bus document.
- Native programs in a Broadway frame get a bus connection by asking the
  desktop for a `MessagePort` (`postMessage` with a transferred port); the
  desktop forwards the request to the session worker's router. The port
  protocol (raw D-Bus stream bytes, then `'eof'`) is unchanged.
- The **bridge client** for `XfconfStore` is a small wasm module linking
  libxfconf (`xfconf-bridge.c`: `get`, `set`, `reset`, and a
  `property-changed` handler that posts `{channel, path, type, value}` as
  JSON). It reuses libxfconf's cache and signal handling unchanged. A JS
  implementation of the D-Bus wire protocol for the six `org.xfce.Xfconf`
  methods and two signals would be lighter later, but is new protocol code.

### Synchronisation

1. **First start (import).** If the channel `vibeos` has no
   `/bridge/schema-version`, the bridge writes every non-default
   `XfconfStore` value with `SetProperty`, then sets the marker. Defaults are
   not written: xfconfd then answers like a fresh XFCE install, and native
   programs keep their own built-in defaults.
2. **Later starts (export).** xfconfd wins: for every property of the bridged
   channels (`xsettings`, `xfwm4`, `xfce4-panel`, `xfdesktop`,
   `xfce4-keyboard-shortcuts`), `GetAllProperties` results that pass
   `XfconfStore` validation are applied with a new `XfconfSource` value
   `'xfconfd'`; invalid ones are logged and left out.
3. **Desktop writes.** `setProperty` validates, updates memory and
   `localStorage` as today, then calls `SetProperty`. `resetProperty` and
   `resetChannel` map to `ResetProperty (channel, path, recursive)`.
4. **Native writes.** `PropertyChanged` and `PropertyRemoved` become
   `XfconfChange` events with source `'xfconfd'` (removal applies the
   desktop default).
5. **No echo loops.** `XfconfStore` emits only when a value differs, and the
   bridge never forwards a change whose source is `'xfconfd'`. A desktop write
   comes back as `PropertyChanged` with an equal value and stops there.

### Types

TypeScript `number` is ambiguous for D-Bus. The bridge needs a table from
path to GVariant type, generated from the upstream default files
(`xfwm4/defaults`, `xfce4-panel` and `xsettings` XML) and checked by a test:
`boolean` to `b`, integers to `i` or `u` as upstream declares them, fractions
to `d`, strings to `s`, string lists and number lists to `av` of `s` or of the
declared element type (Xfconf arrays). Unsigned and 16-bit types avoid
libxfconf's 16-bit bug (issue 5 in the D-Bus document) by using `u`/`i`.
Panel tree paths that `XfconfStore` accepts dynamically
(`/panels/panel-N/...`, `/plugins/plugin-N/...`) follow the upstream panel's
declared types.

### Packaging and failure modes

- `stage-native.mjs` gains a `dbus` bundle (`gdbus-wasm-bus`, `xfconfd`, the
  bridge module, `dbus-wasm-host.mjs`; about 6.5 MB of wasm) with the Xfconf
  license (GPL-2.0 for xfconfd, its `COPYING`; libxfconf's sources state
  LGPL-2.0-or-later) and libxfce4util (LGPL-2.0, `COPYING`).
- Not cross-origin isolated, runtime not staged, lock held by another tab, or
  xfconfd failing to own `org.xfce.Xfconf`: the bridge stays off and the
  desktop behaves exactly as now. GDBusDaemon has no activation, so the session
  worker must start xfconfd before any client connects.

### Tests to write with it

- Node: run the bus, xfconfd and the bridge client through
  `dbus-wasm-host.mjs` (as `smoke-dbus-node.mjs` does), import a fixture
  `localStorage` document, read it back with upstream `xfconf-query`.
- Chromium: change a setting in the HTML Settings Manager and see it with
  `xfconf-query -g`; set one with `xfconf-query -s` and see the desktop apply
  it; reload and check persistence; open a second tab and check it does not
  start xfconfd.
