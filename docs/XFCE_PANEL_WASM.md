# Upstream xfce4-panel live in the browser

Status: November 23, 2026. Upstream xfce4-panel (commit `e801d6e2`) builds
for wasm32 with Emscripten 7.0.1 against GTK 3.24.53 Broadway and runs
**live in Chromium**: broadwayd and upstream `broadway.js` on the page,
xfce4-panel as a process of the vibeOS process runtime (its own Web Worker),
the D-Bus session bus and upstream xfconfd as separate wasm modules, and a
GTK demo program in another worker. Both panels of the upstream default
layout render; the tasklist, clock, Applications Menu (garcon) and Panel
Preferences work with real mouse input; `xfconf-query` from another module
resizes the live panel; the change persists across a reload. Launching from
the menu works: Settings > Panel runs `xfce4-panel --preferences` as a child
process, which reaches the running panel over D-Bus; About Xfce starts
upstream xfce4-about, which the tasklist lists; a program missing from the
kernel's table fails with `ENOENT` through xfce_spawn ()'s own error dialog.

The combined desktop, where xfce4-session starts this panel as its session
client, is [XFCE_NATIVE_DESKTOP.md](XFCE_NATIVE_DESKTOP.md).

Everything is upstream code: one pinned patch to xfce4-panel (two Meson
options), one pinned patch to GLib's configure check, the vibeOS process
runtime and GLib spawn patch of `docs/XFCE_SESSION_WASM.md`, and the vibeOS
Broadway and D-Bus hosts documented in `docs/XFCE_BROADWAY_BROWSER.md` and
`docs/XFCE_DBUS_WASM.md`. No empty `.pc` files, no stub symbols, no no-op
APIs.

## Source pins

| Input | Pin |
| --- | --- |
| xfce4-panel | `e801d6e2c99fb599a882041fe1f10dc2a52097c8` (`xfce-demo/upstream/xfce4-panel`, exported with `git archive`) |
| `wasm/xfce/patches/xfce4-panel-e801d6e2-broadway.patch` | sha256 `7db01166bed871af29e35fdb439314021b013b2a6de206fc1cc891c3937eebe4` |
| `xfce-demo/patches/glib-wasm-pthread-getaffinity-link.patch` | sha256 `d82f92c0222264edd6bead5b4c2f8eab346fa6ecee1a1bcfdb47a222e478b79c` (applied by `xfce-demo/tooling/build-native-deps.sh`) |
| upstream `gdk/broadway/broadway.js` | sha256 `736e9237b8f2a1b3cdc1d2b0d9ff11433f6d452a78ddd6e452acda17477f1064` |
| upstream `gdk/broadway/rawinflate.min.js` | sha256 `eecc22badfd43885c141c4b906ef9cd60bfe56044ffd657e816f1e891fc1bc82` |
| Tango icon theme (data, Debian `tango-icon-theme 0.9.0-1` on the build host) | `index.theme` sha256 `2f93d4b169bbc6206f7f12b6b27aa5da1e00ec3af6335a94f80a11f2ff5b42c3`, sizes 16, 22, 24 and 32 |
| hicolor icon theme | `index.theme` from the build host (the fallback theme index, no icons) |
| libxfce4ui 4.21.9 release tarball (for xfce4-about) | sha256 `d2072e0c3c27e39e1c38050c660f34806e34e8b1abba660684db586f8c4f7142`, the same file and pin as `build-xfce-deps.sh` |
| libxfce4session-client-1 | 4.21.2-dev from the xfce4-session diagnostic build in `build-xfce-deps.sh`, through Meson's uninstalled `.pc` (an installed copy in the deps prefix wins when present) |

The libraries below the panel (libxfce4util, xfconf, garcon, garcon-gtk3,
libxfce4ui, libxfce4windowing with its Broadway backend) and their pins are
in `docs/XFCE_DEPS_WASM.md`.

## Patches

**`wasm/xfce/patches/xfce4-panel-e801d6e2-broadway.patch`** (header in
the file). Two Meson options:

- `broadway` (feature, `auto` like `x11` and `wayland`, from
  `gdk-broadway-3.0`): upstream's "at least one backend" check
  (`meson.build:97`) also accepts a Broadway-only GTK and defines
  `ENABLE_BROADWAY`. Nothing else depends on it.
- `static-plugins` (boolean, `false` by default, so upstream builds are
  unchanged): the 11 internal plugins become `static_library ()` targets
  linked whole into `xfce4-panel`. With `XFCE_PANEL_STATIC_PLUGIN`,
  `XFCE_PANEL_DEFINE_PLUGIN` (`libxfce4panel/xfce-panel-macros.h`) names
  each plugin's module init function `<type_name>_xfce_panel_module_init`
  instead of `xfce_panel_module_init`, so 11 of them can live in one
  program. The new `panel/panel-module-static.c` maps each plugin's
  `X-XFCE-Module` name to that function, and `panel/panel-module.c` calls
  it where it would call `g_module_open ()` and `g_module_symbol ()`. The
  panel still discovers plugins through their `.desktop` files, and plugin
  sources are untouched.

**`xfce-demo/patches/glib-wasm-pthread-getaffinity-link.patch`**: every
program that links `gmodule-2.0` failed with `libglib-2.0.a(gthread.c.o):
undefined symbol: pthread_getaffinity_np` and `__sched_cpucount`.
Emscripten 7.0.1 declares `pthread_getaffinity_np ()` and `CPU_COUNT ()` in
its headers but its libc implements neither, so GLib's
`cc.has_header_symbol ()` check enabled `HAVE_PTHREAD_GETAFFINITY_NP`. The
patch makes that check a `cc.links ()` of both, so on wasm32 it answers NO
and `g_get_num_processors ()` uses its `sysconf (_SC_NPROCESSORS_ONLN)`
fallback. GLib was reconfigured (`build/glib-wasm-devbox/config.h` has no
`HAVE_PTHREAD_GETAFFINITY_NP`), rebuilt, and `libglib-2.0.a` restaged into
`.parity/xfce-gtk3-build/merged-prefix/lib` (sha256
`d305dc3e50f3660859603a268d6b909fda4784731b7f7394a4ddcfaccf390df4`, no
`getaffinity` or `__sched_cpucount` reference left). No replacement
function was written.

## Why static plugins, not Emscripten dynamic linking

Upstream builds each internal plugin as a Meson `shared_module ()` and
loads it with GModule. On wasm32 that would mean Emscripten's
`MAIN_MODULE`/`SIDE_MODULE` dynamic linking. The static registration was
chosen because:

1. **Upstream already runs these plugins inside the panel off X11.**
   `panel_module_new_from_desktop_file ()` picks the external (wrapper)
   mode only on X11, or with gtk-layer-shell when a plugin forces it
   (`panel-module.c:350-360` at `e801d6e2`). On any other backend the
   plugin's code runs in the panel process anyway, so linking it into the
   program changes where the code comes from, not how it runs.
2. **Dynamic linking would rebuild the whole stack.** The side modules
   fail to link because the static archives are not position independent
   (`libexpat.a(xmlparse.c.o): relocation R_WASM_TABLE_INDEX_SLEB cannot be
   used against symbol 'malloc'; recompile with -fPIC`). Every archive in
   the closure (GLib, GTK, cairo, pango, harfbuzz, fontconfig, freetype,
   pixman, expat, libxfce4*, garcon) would need a `-fPIC` rebuild, and the
   main module would have to export all of it.
3. **It is experimental with threads.** The panel needs pthreads (GLib's
   worker, D-Bus, `-sPROXY_TO_PTHREAD`); Emscripten 7.0.1 warns "dynamic
   linking + pthreads is experimental" (`tools/link.py:454`), and a
   `dlopen ()` has to be replayed in every thread. GTK on wasm32 also needs
   function pointer cast emulation (`--fpcast-emu`, a whole-binary Binaryen
   pass), which has not been proven across separately linked side modules.
4. **The change is small and reversible.** Two Meson options, one 79 line
   registry, a few `#ifdef` blocks in `panel-module.c`; the default build
   is unchanged.

External plugins (`wrapper-2.0`, a second process per plugin) are not
used: they need XEmbed or gtk-layer-shell, neither of which exists on
Broadway.

## What runs

```text
page (main thread)                         worker: xfce4-panel.wasm (process 100)
  broadway.js <-> broadwayd.wasm             main () on a pthread (PROXY_TO_PTHREAD)
     ^  client 1: GTK demo window               Broadway stream 0: GDK display
     |  client 2, 3: xfce4-panel streams  <-->  Broadway stream 1: libxfce4windowing
  gdbus-wasm-bus (wasm:bus=session) <-------->  GDBus connection (xfconf, session client)
  xfconfd.wasm                               workers: what the panel spawns (101, 102, ...)
  xfconf-query.wasm, one per command           xfce4-panel --preferences, xfce4-about,
  proc-kernel.mjs: pids, spawn, wait, exit     xfce4-session-logout
                                             worker: gtk-client.wasm ("GTK demo window")
```

- **Page** (`wasm/xfce/xfce-panel-wasm/www/index.html`,
  `xfce-panel-page.js`): starts broadwayd through
  `broadway-split.js`, then GLib's `GDBusDaemon` at `wasm:bus=session` and
  upstream xfconfd through `dbus-wasm-host.mjs`. xfconfd reads the panel's
  own `migrate/default.xml` (configver 2) as the system channel
  `/etc/xdg/xfce4/xfconf/xfce-perchannel-xml/xfce4-panel.xml`, which is
  how distributions ship panel defaults; user changes live in
  `/home/xfce/.config` and are synced to IndexedDB. `?fresh=1` deletes that
  store first. The page waits until `xfconf-query -c xfce4-panel -p
  /configver` answers, then starts the GTK demo worker and spawns
  `xfce4-panel` through the process kernel.
- **Process kernel** (`proc-kernel.mjs` from `wasm/xfce/session-wasm/www`):
  its program table names the programs of this page, `xfce4-panel`,
  `xfce4-about` and `xfce4-session-logout`, all GTK programs whose worker
  comes from `broadway-split.js` (`window.vibeosSpawn`). The panel links
  `vibeos-proc.o` and GLib's `gspawn-posix.c` with the wasm spawn patch, so
  `xfce_spawn ()` (Applications Menu, launchers, action buttons) reaches
  `vibeos_proc_spawn ()`: the child is a new worker with its own pid, the
  parent sees its exit through `waitpid ()`, and a name missing from the
  table is `ENOENT`. `window.vibeosPanel.kernel` exposes the kernel and its
  event list to the smoke.
- **Panel worker** (`proc-worker.js` from `wasm/xfce/session-wasm/www`, one
  process per worker): `main ()`
  and `gtk_main ()` run on a pthread, so the worker's own thread is free to
  move bytes. Each Broadway stream the module opens (GDK's display
  connection, libxfce4windowing's manager connection) is announced with
  `open`; the page answers with `deliver`, which
  `broadway_wasm_client_deliver ()` writes into that stream's pipe, so
  GLib's ordinary blocking `poll ()` wakes as for a socket (pipe mode in
  `broadway-wasm-host.c`). D-Bus connections are `MessageChannel` ports to
  the bus module.
- **xfce4-panel.wasm**: Meson's own link of `panel/xfce4-panel.js`, relinked
  with the same command plus the browser flags, the vibeOS D-Bus transport
  (`gdbus-wasm-transport.o` and the patched `gdbusaddress.o`), the Broadway
  host archive in its CLIENT role (`pkg-config --libs
  vibeos-broadway-wasm-client`), `self-dlfcn.o`, the process runtime
  objects of `.parity/xfce-session-wasm/obj` (`vibeos-proc.o`,
  `gspawn-posix.o` and musl's user and group database, with
  `-Wl,--wrap=exit,--wrap=getpwuid,--wrap=getpwnam,--wrap=getpwent`) and the
  data package.
- **xfce4-about.wasm**: upstream `xfce4-about/main.c` from the pinned
  libxfce4ui 4.21.9 tarball (the deps build skips that program), linked
  against the deps prefix's `libxfce4ui-2.a` as a whole archive (its
  GResource and every type GtkBuilder may name), the same process runtime,
  D-Bus transport and self-dlsym table (1145 `*_get_type` functions from a
  first link with `--no-gc-sections`). libxfce4ui's `.pc` now requires
  `sm` and `ice` (XfceSMClient); the build finds them in
  `.parity/xfce-session-wasm/prefix`.
- **xfce4-session-logout.wasm** is copied from the session build.
- **`wasm/xfce/self-dlsym/`**: GtkBuilder resolves classes that are not
  registered yet (`XfceTitledDialog`, `XfceItemListView`, `GtkColorButton`
  in the plugin and preferences `.glade` files) by calling
  `<type>_get_type ()` found through `g_module_open (NULL)`. A static
  Emscripten link has only `dlopen ()` and `dlsym ()` stubs that fail.
  `self-dlfcn.c` replaces them for the program itself: `dlopen (NULL)`
  returns a handle, and `dlsym ()` searches a table that
  `gen-self-symbols.py` writes from Meson's first link (1135 functions
  named `*_get_type` with signature `() -> i32`, declared weak so the
  second link never pulls in new code). Any other name is "undefined
  symbol", and `dlopen ()` of a file still fails.
- **Data package** (`--preload-file`, 5.6 MB): DejaVu fonts and the
  fontconfig configuration, the 11 plugin `.desktop` files, garcon's
  upstream `xfce-applications.menu` and `.directory` files, real
  application `.desktop` files (Panel Preferences, xfce4-about,
  xfce4-session settings and logout, the GTK demos),
  `/usr/share/xfce4/applications/xfce4-panel.desktop` (the session
  client's desktop file), Tango PNG icons at 16, 22, 24 and 32 px (3443
  files), hicolor PNG icons from the sources (xfce4-panel's
  `org.xfce.panel*`, libxfce4ui's `org.xfce.about` and `xfce4-logo`,
  xfce4-session's `xfsm-*`; 111 files), `/etc/passwd` and `/etc/group`
  (`xfce`, uid 1000, "vibeOS User"), `/etc/xdg/gtk-3.0/settings.ini` selecting
  Tango and DejaVu Sans 9, and GTK's own GSettings schemas compiled with
  the host `glib-compile-schemas` (GLib aborts with "No GSettings schemas
  are installed" otherwise, for example when Panel Preferences closes).
  `settings.ini` lives under `/etc/xdg` because GTK reads
  `$XDG_CONFIG_DIRS/gtk-3.0` and its compiled-in sysconfdir, which in this
  GTK build is a path on the build host. The page sets
  `FONTCONFIG_FILE=/etc/fonts/fonts.conf` and `FONTCONFIG_PATH=/etc/fonts`
  so fontconfig loads `conf.d`. `/usr/bin` holds one descriptor per
  program in the kernel's table (`xfce4-panel`, `xfce4-about`,
  `xfce4-session-logout`), so garcon's `g_find_program_in_path ()` shows
  exactly the entries whose program exists here.

## Commands

Inputs, in order (each script names what it needs and fails otherwise):

```sh
bash wasm/xfce/build-gtk3-broadway.sh              # GTK 3.24.53 Broadway archives
bash wasm/xfce/broadway-wasm/build-broadway-wasm.sh # broadwayd, host archives and .pc files
bash wasm/xfce/build-xfce-deps.sh                  # libxfce4*, xfconf, garcon, session client
bash wasm/xfce/dbus-wasm/build-dbus-wasm.sh        # bus, xfconfd, xfconf-query
bash wasm/xfce/xfce-panel-wasm/build-xfce-panel-wasm.sh
node wasm/xfce/xfce-panel-wasm/smoke-xfce-panel.mjs   # add --keep to leave it running
```

The panel build takes about 30 s (Meson with `-j4`, then the browser
relink and `wasm-opt -O2`; Emscripten's `-O2` link is avoided because it
runs `--post-emscripten` after `--fpcast-emu`, see
`docs/XFCE_BROADWAY_BROWSER.md`). The smoke serves
`.parity/xfce-panel-wasm/www` with cross-origin isolation on a free local
port, starts its own headless Playwright Chromium
(`~/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`) with a
scratch profile in the system temporary directory on CDP port 9414
(`XFCE_PANEL_CDP_PORT` overrides it), stops it and deletes the profile at
the end. Its checks read broadwayd's own toplevel registry, xfconf-query
and the panel's log; it drives everything with real mouse events. Values
that settle a moment after an action (window geometry, visibility, the
xfconf size, the panel height after a reload) are polled with a bounded
wait, never read once: GTK sometimes maps panel-1 at (100,100) before
xfce4-panel moves it to (0,0). A failure prints `FAIL [<step>]` with the
step's label, also in `smoke.txt`.

## Results

Build (`bash wasm/xfce/xfce-panel-wasm/build-xfce-panel-wasm.sh`):

```text
PASS pinned inputs: xfce4-panel e801d6e2c99fb599a882041fe1f10dc2a52097c8, patch sha256=7db01166bed871af29e35fdb439314021b013b2a6de206fc1cc891c3937eebe4
INFO libxfce4session-client-1 4.21.2-dev (diagnostic build /home/dev/src/vibeos/.parity/xfce-deps/diagnostic/xfce4-session/build/meson-uninstalled)
PASS exported xfce4-panel e801d6e2 and applied xfce4-panel-e801d6e2-broadway.patch
PASS configured xfce4-panel with -Dbroadway=enabled -Dstatic-plugins=true
PASS built xfce4-panel, migrate and wrapper-2.0 with Meson in 9 s: 11 static plugin archives linked whole into panel/xfce4-panel.js
INFO GSettings: 4 GTK schemas compiled by glib-compile-schemas 2.84.4
INFO data: 11 plugin .desktop files, 7 application .desktop files, 111 hicolor PNG icons (xfce4-panel, libxfce4ui, xfce4-session), /usr/bin: xfce4-about xfce4-panel xfce4-session-logout /etc/passwd: xfce:0:/home/xfce, 3443 Tango PNG icons (16x16 22x22 24x24 32x32; Tango index.theme sha256=2f93d4b169bbc6206f7f12b6b27aa5da1e00ec3af6335a94f80a11f2ff5b42c3, tango-icon-theme 0.9.0-1)
INFO self dlsym table: 1135 functions matching [a-z0-9_]+_get_type with signature () -> i32
PASS linked xfce4-panel.wasm for a Web Worker in 13 s: 22441868 bytes, -O2 17684550 bytes, data package 5584073 bytes
PASS linked upstream xfce4-about (libxfce4ui 4.21.9, tarball sha256=d2072e0c3c27e39e1c38050c660f34806e34e8b1abba660684db586f8c4f7142) for a Web Worker in 14 s: 18068919 bytes, -O2 13796891 bytes; self dlsym table: 1145 functions matching [a-z0-9_]+_get_type with signature () -> i32
PASS staged /home/dev/src/vibeos/.parity/xfce-panel-wasm/www
```

Chromium smoke (`XFCE_PANEL_CDP_PORT=9416 node
wasm/xfce/xfce-panel-wasm/smoke-xfce-panel.mjs`, three runs in a row, all
18 checks passing each time; the third run, also written to
`.parity/xfce-panel-wasm/smoke.txt`):

```text
PASS xfce4-panel renders in Chromium (1524 ms): panel-1 1200x27 at (0,0) and panel-2 306x49 at (447,751) are DOCK toplevels of Broadway client 2 (panel-1 in place at its first frame); "GTK demo window" is client 1 (another worker); xfconfd served configver 2 from the panel's migrate/default.xml
PASS screenshot .parity/xfce-panel-wasm/screenshots/01-panel.png
PASS screenshot .parity/xfce-panel-wasm/screenshots/02-tasklist-minimized.png
PASS tasklist plugin (libxfce4windowing Broadway backend) lists "GTK demo window" of the other worker: clicking its button minimized it (broadwayd: visible=false) and clicking again restored it
PASS clock plugin opened its calendar: 214x140 window at (986,26); screenshot .parity/xfce-panel-wasm/screenshots/03-clock-calendar.png
PASS Applications Menu (garcon-gtk3 GarconGtkMenu) opened: 100x96 menu with the Settings submenu, About Xfce and Log Out (the programs of /usr/bin), Settings holds entries (90x69); screenshot .parity/xfce-panel-wasm/screenshots/04-applications-menu.png
PASS launching from the menu: Settings > Panel (panel-preferences.desktop, Exec=xfce4-panel --preferences) ran xfce_spawn (), which started process 101 ["xfce4-panel","--preferences"] (child of the panel, pid 100) through the kernel; it asked the running panel over D-Bus (org.xfce.Panel DisplayPreferencesDialog) and exited with status 0; the running panel (Broadway client 2) opened "Panel Preferences" 406x622; screenshot .parity/xfce-panel-wasm/screenshots/05-menu-activate.png
PASS screenshot .parity/xfce-panel-wasm/screenshots/05b-applications-menu-top-level.png
PASS a program missing from the kernel's table fails for real: with xfce4-about removed from the table, About Xfce made the kernel answer ENOENT to the panel's spawn, and xfce_spawn () showed its error dialog (538x168, "Failed to execute child process “xfce4-about” (No such file or directory)"); screenshot .parity/xfce-panel-wasm/screenshots/05c-enoent-dialog.png
PASS About Xfce (xfce4-about.desktop) started upstream xfce4-about as process 102 (parent 100): "About the Xfce Desktop Environment" 602x689, Broadway client 5; screenshot .parity/xfce-panel-wasm/screenshots/05d-about-xfce.png
PASS screenshot .parity/xfce-panel-wasm/screenshots/05e-tasklist-about-minimized.png
PASS tasklist lists the launched xfce4-about: its button (x=200) minimized the window (broadwayd: visible=false) and restored it
PASS About Xfce closed from its Close button: process 102 exited with status 0, its windows are gone
PASS Panel Preferences opened from the clock's context menu (Panel > Panel Preferences...): "Panel Preferences" 406x622 at (100,100), listed by the tasklist; screenshot .parity/xfce-panel-wasm/screenshots/06-panel-preferences.png
PASS xfconf-query -c xfce4-panel -p /panels/panel-1/size -s 40 (separate wasm module, D-Bus to xfconfd) resized the live panel: size 26 -> 40, panel-1 height 28 -> 42 px, Panel Preferences follows; screenshot .parity/xfce-panel-wasm/screenshots/07-xfconf-size-40.png
PASS Panel Preferences closed from its title bar; the panel keeps running
PASS xfconfd wrote /home/xfce/.config/xfce4/xfconf/xfce-perchannel-xml/xfce4-panel.xml with size 40 after 3767 ms and the page synced it to IndexedDB
PASS reload (1785 ms): xfce4-panel, the GTK window, the bus and xfconfd started again; /panels/panel-1/size is still 40 (xfconfd's IndexedDB store) and panel-1 is 41 px high; screenshot .parity/xfce-panel-wasm/screenshots/08-reload.png
```

The smoke's menu step uses the kernel's event list: the `--preferences`
spawn must be a child of the panel's pid and exit with status 0, and
Panel Preferences must belong to the running panel's Broadway client. For
`ENOENT` it removes `xfce4-about` from the program table, activates About
Xfce, waits for the kernel's `spawn-failed` event and xfce_spawn ()'s
dialog, and puts the program back.

Regression smokes rerun after the Broadway host changes (negative
descriptors in `poll ()`, the browser size on open; the two Chromium smokes
on CDP port 9416 through `BROADWAY_CDP_PORT` and `XFW_CDP_PORT`):

```text
node wasm/xfce/broadway-wasm/smoke-broadway-browser.mjs   PASS 21 checks
node wasm/xfce/xfw-broadway/smoke-xfw-broadway.mjs        PASS 17 checks
```

### Log lines that remain, and why

From `.parity/xfce-panel-wasm/browser-log.txt` (the page loads of one
smoke run):

- `liblauncher-CRITICAL: Failed to start file monitor: Unable to find
  default local file monitor type` (and the matching GIO warning for the
  GSettings keyfile): GIO has no inotify or other local file monitor on
  wasm32. The launcher works; it does not notice `.desktop` files edited
  while it runs.
- `xfce4-panel-WARNING: Failed to connect to session manager ...
  org.xfce.SessionManager is unknown`: no xfce4-session on this page. That
  is the expected upstream behaviour without a session; on the native
  desktop page the panel registers.
- `GModule-CRITICAL: g_module_symbol: assertion 'module != NULL'` and
  `g_module_close` (prefix `this.program`): from the GTK demo client
  (`gtk-client.wasm`, not the panel), whose `gtk_init ()` calls upstream
  `_gtk_module_has_mixed_deps ()`, which passes the result of
  `g_module_open (NULL)` on unchecked. The panel links `self-dlfcn` and
  does not print them.
- `Gtk-WARNING: Could not load a pixbuf from
  /org/gtk/libgtk/theme/Adwaita/assets/check-symbolic.svg`: the wasm
  gdk-pixbuf has no SVG loader (no librsvg). Adwaita draws that check mark
  with CSS instead.

The default layout's second panel holds launchers for programs that are
not part of this page (terminal, file manager, web browser, application
finder); they show Tango's generic icons.

## Next steps

1. **More programs.** Every program added to the kernel's table and to
   `/usr/bin` appears in the Applications Menu (garcon hides entries whose
   `Exec` program is not in `PATH`). xfce4-terminal, Thunar and
   xfce4-settings are ported by other builds; their pages would join this
   table.
2. **vibeOS integration.** The page is standalone under `.parity/`; it is
   not part of `npm run build` or `src/dom`.

## Files

- `wasm/xfce/patches/xfce4-panel-e801d6e2-broadway.patch`: the pinned panel
  patch.
- `wasm/xfce/xfce-panel-wasm/build-xfce-panel-wasm.sh`: build, data
  package, browser relink and page staging.
- `wasm/xfce/xfce-panel-wasm/smoke-xfce-panel.mjs`: the Chromium proof.
- `wasm/xfce/xfce-panel-wasm/www/index.html`, `xfce-panel-page.js`: the
  page.
- `wasm/xfce/session-wasm/www/proc-kernel.mjs`, `proc-worker.js` and
  `wasm/xfce/session-wasm/proc/`: the process runtime (copied into the
  page).
- `wasm/xfce/self-dlsym/self-dlfcn.c`, `gen-self-symbols.py`:
  `dlopen (NULL)`/`dlsym ()` on the program itself.
- `xfce-demo/patches/glib-wasm-pthread-getaffinity-link.patch` and its
  apply step in `xfce-demo/tooling/build-native-deps.sh`.

Outputs: `.parity/xfce-panel-wasm/www` (90 MB staged page, entry
`index.html`), `.parity/xfce-panel-wasm/screenshots/01-panel.png` to
`08-reload.png` (with `05-menu-activate.png`, `05b` to `05e` for the
launches), `smoke.txt`, `browser-log.txt` and `logs/`. The whole
`.parity/xfce-panel-wasm` tree is about 135 MB.
