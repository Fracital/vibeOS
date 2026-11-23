# Upstream xfce4-settings live in the browser

Status: November 23, 2026. Upstream xfce4-settings 4.21.3 (commit
`aacc6077`) builds for wasm32 with Emscripten 7.0.1 against GTK 3.24.53
Broadway, libxfce4ui 4.21.9, xfconf 4.21.2 and garcon 4.21.0, and five of
its programs run **live in Chromium** in the split Broadway layout:
xfce4-settings-manager, xfce4-appearance-settings, xfce4-settings-editor,
xfce4-mime-settings (Default Applications) and xfce4-mime-helper. Each is a
process of the vibeOS process kernel of the xfce4-session port
(`docs/XFCE_SESSION_WASM.md`): its own Web Worker, module instance, pid and
environment. The D-Bus session bus and upstream xfconfd run as separate wasm
modules on the page. The page starts only the settings manager; **the
manager starts Appearance, Settings Editor and Default Applications itself**,
as new processes whose parent it is, the way it does on Wayland
(`xfce_spawn_command_line ()`, `g_spawn_async ()`, here `vibeos_proc_spawn
()`). Switching Style, Icons and Fonts in the real Appearance dialog writes
`/Net/ThemeName`, `/Net/IconThemeName` and `/Gtk/FontName` through xfconfd;
`xfconf-query`, another module, reads them back; the values survive a
reload; and the change restyles the settings manager, another process,
through upstream's own non-X11 mechanism (the GTK module
`xfsettingsd-gtk-settings-sync`, see below).

Everything is upstream code. One pinned Meson-only patch to xfce4-settings,
one vibeOS loader file (`gtk-module-dlfcn.c`, which lets GTK's module loader
find a module that is linked into the program), the vibeOS Broadway and
D-Bus hosts documented in `docs/XFCE_BROADWAY_BROWSER.md`,
`docs/XFCE_DBUS_WASM.md` and `docs/XFCE_PANEL_WASM.md`, and the session
port's process runtime, used unchanged. No empty `.pc` files, no stub
symbols, no no-op APIs.

## Source pins

| Input | Pin |
| --- | --- |
| xfce4-settings | tag `xfce4-settings-4.21.3`, commit `aacc6077e924fc0947b906b5a45e1d86526bb6a1`, cloned from `https://gitlab.xfce.org/xfce/xfce4-settings.git` into `xfce-demo/upstream/xfce4-settings`, exported with `git archive` |
| `wasm/xfce/patches/xfce4-settings-aacc6077-broadway.patch` | sha256 `e9fb73775478fd379f0ff528caef723e51f000acf734718d89df1a7dd2f4600d` |
| Debian `libxml2-utils_2.12.7+dfsg+really2.9.14-2.1+deb13u3_amd64.deb` (host `xmllint`, configure time only) | sha256 `cfa40541f9b314491c53b6c63e23ee1a2afa2ac309e6ca379c1081ef2b62e773` |
| upstream `gdk/broadway/broadway.js`, `rawinflate.min.js` | the panel's pins (`736e9237...`, `eecc22ba...`), checked again |
| process runtime (objects of `session-wasm/build-session-wasm.sh` stage 2, copied into `.parity/xfce-settings-wasm/proc-obj/` at build time) | `vibeos-proc.o` sha256 `cbb27664...`, `gspawn-posix.o` (GLib 2.86.0 with `session-wasm/patches/glib-2.86.0-gspawn-wasm.patch`) `da5cae6e...`, nine musl passwd and group objects; `www/proc-kernel.mjs` `77214855...`, `www/proc-worker.js` `96ffbd3d...`; every hash of the last build in `.parity/xfce-settings-wasm/proc-objects.txt` |
| GTK themes (data) | `/usr/share/themes/{Adwaita,Adwaita-dark,HighContrast}` from Debian `gnome-themes-extra-data 3.28-4` (each `gtk.css` imports GTK's built-in Adwaita or HighContrast CSS) |
| Icon themes (data) | Tango (`tango-icon-theme 0.9.0-1`, `index.theme` sha256 `2f93d4b1...`) and HighContrast (`gnome-accessibility-themes 3.28-4`, `index.theme` sha256 `d7c2c486...`), PNG sizes 16, 22, 24 and 32; icon caches written for exactly the staged files by the host `gtk-update-icon-cache` (`gtk-update-icon-cache 4.18.6+ds-2`) |

4.21.3 is the release that asks for exactly what the shared prefix has:
`libxfce4ui-2 >= 4.21.9`, `glib-2.0 >= 2.80` (2.86.0 in the merged
prefix), `libxfconf-0`/`garcon-1 >= 4.20`. The libraries below and their
pins are in `docs/XFCE_DEPS_WASM.md`.

## The patch

**`wasm/xfce/patches/xfce4-settings-aacc6077-broadway.patch`** (header in
the file). Meson only, no C source changes; the defaults keep upstream
builds unchanged.

- `broadway` (feature, `auto` like `x11` and `wayland`, from
  `gdk-broadway-3.0`): upstream's "at least one of the X11 and Wayland
  backends" check also accepts a Broadway-only GTK and defines
  `ENABLE_BROADWAY`, which nothing else uses. Every X11 and Wayland path in
  the dialogs is already behind `ENABLE_X11`/`ENABLE_WAYLAND` and
  `GDK_IS_*_DISPLAY ()`; on Broadway the programs take the same path they
  take on Wayland minus the Wayland protocols (for example the Appearance
  dialog hides its X11 font rendering frames, `main.c:1777`).
- `keyboard-settings` (boolean, `true`): `xkbregistry` is used only by the
  keyboard dialog. With `false` it is not looked up and that dialog is not
  built.
- `mouse-settings` is only built with X11 or Wayland: its device managers
  exist for those two backends only.

## What is built, what is not, and why

| Program | State | Reason |
| --- | --- | --- |
| xfce4-settings-manager | built, runs | GTK, garcon, libxfce4ui, xfconf; starts the dialogs as processes |
| xfce4-appearance-settings | built, runs | GTK, libxfce4ui, xfconf; `-Dsound-settings=false` (no libcanberra or `pactl` here) |
| xfce4-settings-editor | built, runs | GTK, libxfce4ui, xfconf |
| xfce4-mime-settings (Default Applications) | built, runs | GTK, GIO, libxfce4ui, xfconf. Upstream's 89 helper `.desktop` files are staged in `/usr/share/xfce4/helpers` and its `helpers.rc` in `/etc/xdg/xfce4`. A helper counts when one of its `X-XFCE-Binaries` is found in `PATH`; none of them is a program of this page (no web browser, mail reader, file manager, terminal, editor, image viewer or player exists as a wasm program in vibeOS yet), so every category reads "No application selected". Nothing is listed that could not start |
| xfce4-keyboard-settings | not built | needs `xkbregistry` (libxkbcommon with xkeyboard-config data), which no vibeOS prefix has; its layout and shortcut parts act through X11 (libxklavier, xfsettingsd's key grabs). Optional, as asked |
| xfce4-mouse-settings | not built | device managers are XInput (X11) or Wayland only |
| xfce4-display-settings | not built | needs XRandR (X11) or wlr output management (Wayland); upstream does not define the target otherwise |
| xfce4-accessibility-settings, xfce4-find-cursor | not built | upstream builds them only with X11 (XKB accessibility, pointer grabs) |
| xfce4-color-settings | not built | needs colord (a system D-Bus service) |
| xfce4-mime-helper | built, runs | the launcher behind "preferred applications" (`xfce-open`, `exo-open`); with the process runtime its `g_spawn_async ()` of a helper is real. With no usable helper, `--launch WebBrowser` shows its "Choose Preferred Application" dialog, which offers nothing; Cancel ends it |
| xfsettingsd | not built | see the next section |

## xfsettingsd on Broadway

xfsettingsd's job is to push the `xsettings` channel into running GTK
programs. Its paths, at this commit:

- **X11**: `xsettings.c` owns the `_XSETTINGS_S<n>` selection and publishes
  the XSETTINGS property; GTK's X11 backend reads it. X11 only.
- **Wayland**: `gtk-settings.c` owns `org.gtk.Settings` on the session bus
  and exports `Modules = "xfsettingsd-gtk-settings-sync"`; GTK's Wayland
  backend (`gdkscreen-wayland.c`) reads that property and loads the GTK
  module, which then follows the channel itself
  (`xfsettingsd/gtk-settings-module.c`: `gtk_module_init ()` applies the
  channel to `GtkSettings` and connects to `property-changed`).
  The same helper also mirrors some keys into GNOME's
  `org.gnome.desktop.interface` GSettings schema.
- **Broadway**: GTK's Broadway backend reads no settings source at all
  (`gdk_broadway_screen_get_setting ()` returns `FALSE` for every name) and
  does not read `org.gtk.Settings`. Running xfsettingsd here would only start
  the decorations helper (an xfwm4 to `/Gtk/DecorationLayout` copy, useful
  only with xfwm4) and the GSettings mirror (no GNOME schemas are shipped).
  It would not restyle anything, so it is not built or started. Building it
  also fails upstream in this configuration: `xfsettingsd/meson.build` links
  `libsettings_common` (which holds `xfsettings_dbg ()`) only when display
  settings are enabled, so `main.c` and `gtk-settings.c` end with
  `undefined symbol: xfsettings_dbg`. The same happens upstream for an X11
  build without XRandR. Not patched, since the program is not shipped.

**Its session management guard.** xfsettingsd's `XfceSMClient` use
(`main.c:130-141`: restart style immediately, priority 20, `quit` ends
`gtk_main ()`) is inside `#ifdef ENABLE_X11` and `GDK_IS_X11_DISPLAY ()`.
libxfce4ui's `XfceSMClient` now works on Broadway (`docs/XFCE_DEPS_WASM.md`,
"XfceSMClient on Broadway"), so a narrow patch widening that guard would
compile and connect. It is not made: session management restarts a daemon
that does a job, and xfsettingsd has no job on Broadway (above), so the
patch would only let xfce4-session keep an idle process alive. If a later
Broadway backend reads a settings source (for example `org.gtk.Settings`),
the guard should be widened together with that path.

The honest Broadway path is the client half of the Wayland mechanism: the
same upstream GTK module, loaded through the variable GTK itself documents
for this, `GTK_MODULES`. The page starts every settings program with
`GTK_MODULES=xfsettingsd-gtk-settings-sync` and `GTK_PATH=/usr/lib/gtk-3.0`
(what a session sets in its environment). GTK's unchanged module loader
(`gtk/gtkmodules.c`) finds `/usr/lib/gtk-3.0/modules/libxfsettingsd-gtk-settings-sync.so`
and calls `g_module_open ()` on it. On wasm32 there is no dynamic loader, so:

- `gtk-settings-module.c` is compiled with Meson's own command for its
  `shared_module ()` minus `-fPIC`, with its two entry points renamed
  (`-Dgtk_module_init=xfsettingsd_gtk_settings_sync_gtk_module_init`,
  `-Dg_module_check_init=..._g_module_check_init`), and linked into each
  settings program with `common/libsettings-common.a`.
- the module file is a text descriptor whose first line is
  `#!vibeos-linked-gtk-module`.
- `wasm/xfce/xfce-settings-wasm/gtk-module-dlfcn.c` replaces Emscripten's
  failing `dlopen ()`/`__dlsym ()` stubs. It is `self-dlfcn.c` (dlopen
  (NULL) and the `*_get_type` table, see `docs/XFCE_PANEL_WASM.md`) plus a
  table of linked modules: `dlopen ()` of a descriptor with that first line
  and a known name returns that module's handle; `dlsym ()` on it finds only
  `gtk_module_init` and `g_module_check_init`, so GTK's
  `gtk_progress_get_type` probe for GTK 2 symbols is correctly undefined.
  Any other file fails as a shared object must in a static program.

GModule then runs the module's own `g_module_check_init ()`
(`xfconf_init ()`, `g_module_make_resident ()`) and GTK its
`gtk_module_init ()`. With `?xfsettingsd_debug=gtk-settings` the module's
own debug lines show it at work ("Xfconf property '/Net/ThemeName' changed,
syncing with GtkSettings property 'gtk-theme-name'"). Every GTK program on
the page that links the module follows the channel live: a theme change in
the Appearance dialog (one worker) restyles the settings manager (another
worker) through xfconfd's `PropertyChanged` signal, and a program started
later applies the saved channel at startup. `?gtk_modules=0` starts the
programs without it, which shows the Broadway default: nothing follows.

## What runs

```text
page (main thread)                         worker per process (proc-worker.js)
  broadway.js <-> broadwayd.wasm             xfce4-settings-manager.wasm (pid 100, parent: the page)
  proc-kernel.mjs: spawn, exit, inbox  <---> xfce4-appearance-settings.wasm (parent 100)
  gdbus-wasm-bus (wasm:bus=session) <------> xfce4-settings-editor.wasm     (parent 100)
  xfconfd.wasm (xsettings system channel)    xfce4-mime-settings.wasm       (parent 100)
  xfconf-query.wasm, one per command         xfce4-mime-helper.wasm
                                             each: main () on a pthread, GDK stream (pipe mode),
                                             GDBus through the kernel, GTK module (linked)
```

- **Page** (`wasm/xfce/xfce-settings-wasm/www/index.html`,
  `xfce-settings-page.js`, a copy of the panel page's pattern): starts
  broadwayd through `broadway-split.js`, then GLib's `GDBusDaemon` at
  `wasm:bus=session` and upstream xfconfd through `dbus-wasm-host.mjs`.
  xfconfd reads the system channel
  `/etc/xdg/xfce4/xfconf/xfce-perchannel-xml/xsettings.xml`: upstream
  `xfsettingsd/xsettings.xml`, which distributions install there, with one
  distribution choice made by the build (it checks that exactly one line
  differs): `/Net/IconThemeName` is Tango instead of Adwaita, because the
  Adwaita icon theme is SVG and the wasm gdk-pixbuf has no SVG loader. User
  changes live in `/home/xfce/.config` and are synced to IndexedDB;
  `?fresh=1` deletes that store first. The page waits until `xfconf-query
  -c xsettings -p /Net/ThemeName` answers, then starts the programs named in
  `?apps=` (default: only `xfce4-settings-manager`) as processes.
  `window.vibeosSettings.spawn (program, args)` starts another one and
  returns its pid, `window.vibeosSettings.kernel` is the kernel (its
  `events` list every spawn and exit with pid and parent), and
  `window.vibeosSettings.xfconfQuery (args)` runs xfconf-query.
- **Processes**: `proc-kernel.mjs` and `proc-worker.js` are copied
  unchanged from `wasm/xfce/session-wasm/www`. The program table holds the
  five programs above, all `display: true`; the display adapter (the one of
  `session-page.mjs`) gets each worker from `broadway-split.js`, so the
  windows of every process are on the one broadwayd, and closes a process's
  streams when it exits. `/usr/bin` has exactly one descriptor per program
  of that table, so `g_find_program_in_path ()` (garcon hides an entry
  whose program is missing; Default Applications a helper whose binary is
  missing) finds what a spawn can start, and the kernel resolves a spawn by
  that name. A child inherits the parent's environment (GLib passes
  `environ`). D-Bus bytes reach a process through its inbox
  (`gdbus-wasm-transport.c` over `vibeos-proc.c`), not through the
  `_gdbus_wasm_fd_*` exports `xfce-client-worker.js` used, so the modules no
  longer export those.
- **Program environment**: `USER`, `LOGNAME`, `HOME`, `PATH=/usr/bin`,
  `TMPDIR`, the XDG variables, `GTK_MODULES`, `GTK_PATH`, `FONTCONFIG_FILE`
  and `FONTCONFIG_PATH=/etc/fonts`. The latter matters: without it fontconfig
  resolves `<include>conf.d</include>` against its compiled-in directory, so
  none of `conf.d/*.conf` load and generic families like `Serif` fall back
  to DejaVu Sans (seen with `?fc_debug=1024`; the panel page sets only
  `FONTCONFIG_FILE`).
- **Modules**: each is Meson's own link of the program, relinked with the
  panel's browser flags (`-sPROXY_TO_PTHREAD`, the vibeOS D-Bus transport
  and patched `gdbusaddress.o`, the Broadway host archive in its CLIENT role)
  plus `gtk-module-dlfcn.o`, its own `*_get_type` table, the GTK settings
  module and the data package, then `wasm-opt -O2`. The process runtime is
  linked as the session port links it (`browser_link ()` in
  `build-session-wasm.sh`): `vibeos-proc.o` and the patched
  `gspawn-posix.o` first on the line, ahead of `libglib-2.0.a`, so GLib's own
  spawn member is never pulled; musl's passwd and group objects with
  `-Wl,--wrap=getpwuid`, `-Wl,--wrap=getpwnam` and `-Wl,--wrap=getpwent` (`/etc/passwd` and `/etc/group`
  from `session-wasm/rootfs/etc`); `-Wl,--wrap=exit`, so `exit ()` reports
  the process's end to the kernel; the same `INCOMING_MODULE_JS_API` list.
  Not `vibeos-proc-poll.o`: these programs run `main ()` on a pthread and
  keep libc's `poll ()`. These programs export no
  symbols (unlike xfce4-panel, which links `gmodule-export-2.0`), so the
  `*_get_type` table comes from a second link of Meson's command with
  `--profiling-funcs` (838 to 848 functions per program).
- **Data package** (7.3 MB, the same for every program): DejaVu Sans, Sans
  Bold, Sans Mono and Serif with the fontconfig configuration; the settings
  manager's `xfce-settings-manager.menu` and garcon's category `.directory`
  files; the four dialogs' `.desktop` files and one `/usr/bin` descriptor
  per program of the kernel's table (garcon hides entries whose program is
  missing, so the manager lists exactly the dialogs that exist); upstream's
  helper files and `helpers.rc`; `/etc/passwd` and `/etc/group`; the three GTK themes; the
  Tango, HighContrast and hicolor icon themes with xfce4-settings' own
  `org.xfce.settings.*` icons; GTK's GSettings schemas; the GTK module
  descriptor.

## Commands

```sh
bash wasm/xfce/build-gtk3-broadway.sh              # inputs, as for the panel
bash wasm/xfce/broadway-wasm/build-broadway-wasm.sh
bash wasm/xfce/build-xfce-deps.sh
bash wasm/xfce/dbus-wasm/build-dbus-wasm.sh
git clone https://gitlab.xfce.org/xfce/xfce4-settings.git ../xfce-demo/upstream/xfce4-settings
bash wasm/xfce/xfce-settings-wasm/build-xfce-settings-wasm.sh
node wasm/xfce/xfce-settings-wasm/smoke-xfce-settings.mjs   # --keep leaves it running
```

The build takes about 2 minutes (Meson `-j4`, then per program a names
link, the browser link and `wasm-opt -O2`). The smoke serves
`.parity/xfce-settings-wasm/www` with cross-origin isolation on a free
local port, starts its own headless Playwright Chromium
(`~/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`) with a
scratch profile in the system temporary directory on CDP port 9419
(`XFCE_SETTINGS_CDP_PORT` overrides it), and stops it and deletes the
profile at the end. Its checks read broadwayd's toplevel registry, the
pixels broadway.js drew for a window (mean luminance of the client area,
bands of icon pixels in the manager's icon column, a digest of its label
column), `xfconf-query` and the programs' log; input is real mouse events.

## Results

Build (`bash wasm/xfce/xfce-settings-wasm/build-xfce-settings-wasm.sh`):

```text
PASS pinned inputs: xfce4-settings aacc6077e924fc0947b906b5a45e1d86526bb6a1 (xfce4-settings-4.21.3), patch sha256=e9fb73775478fd379f0ff528caef723e51f000acf734718d89df1a7dd2f4600d
INFO process runtime from /home/dev/src/vibeos/.parity/xfce-session-wasm/obj: cbb2766484e5a05f da5cae6e96733eb9 (vibeos-proc.o, gspawn-posix.o; all in proc-objects.txt)
PASS exported xfce4-settings aacc6077 and applied xfce4-settings-aacc6077-broadway.patch
  meson: Run-time dependency garcon-1 found: YES 4.21.0
  meson: Run-time dependency libxfce4ui-2 found: YES 4.21.9
  meson: Run-time dependency libxfconf-0 found: YES 4.21.2
  meson: Run-time dependency xkbregistry found: NO (tried pkgconfig and cmake)
  meson: Run-time dependency gdk-broadway-3.0 found: YES 3.24.53
PASS configured xfce4-settings with -Dbroadway=enabled -Dx11=disabled -Dwayland=disabled -Dkeyboard-settings=false
PASS built 5 programs with Meson in 5 s: dialogs/xfce4-appearance-settings.js xfce4-settings-manager/xfce4-settings-manager.js xfce4-settings-editor/xfce4-settings-editor.js dialogs/mime-settings/xfce4-mime-settings.js dialogs/mime-settings/xfce4-mime-helper.js
INFO Default Applications: 89 upstream helper files, 0 with a binary in /usr/bin
INFO icon caches for Tango, HighContrast and hicolor written by the host gtk-update-icon-cache (gtk-update-icon-cache 4.18.6+ds-2)
INFO data: 4 settings .desktop files (xfce4-appearance-settings.desktop xfce4-settings-manager.desktop xfce4-settings-editor.desktop xfce4-mime-settings.desktop), GTK themes Adwaita Adwaita-dark HighContrast (gnome-themes-extra-data 3.28-4), icon themes Tango (tango-icon-theme 0.9.0-1, index.theme sha256=2f93d4b169bbc620...) HighContrast (gnome-accessibility-themes 3.28-4, index.theme sha256=d7c2c4867dd00afe...), 5627 PNG icons
PASS compiled upstream xfsettingsd/gtk-settings-module.c (GTK module xfsettingsd-gtk-settings-sync) for static linking and gtk-module-dlfcn.c
PASS linked xfce4-appearance-settings.wasm for a Web Worker in 12 s: 17948206 bytes, -O2 13682914 bytes, data package 7348045 bytes; self dlsym table: 838 functions matching [a-z0-9_]+_get_type with signature () -> i32
PASS linked xfce4-settings-manager.wasm for a Web Worker in 15 s: 17898873 bytes, -O2 13599091 bytes, data package 7348045 bytes; self dlsym table: 848 functions matching [a-z0-9_]+_get_type with signature () -> i32
PASS linked xfce4-settings-editor.wasm for a Web Worker in 14 s: 17727619 bytes, -O2 13460781 bytes, data package 7348045 bytes; self dlsym table: 837 functions matching [a-z0-9_]+_get_type with signature () -> i32
PASS linked xfce4-mime-settings.wasm for a Web Worker in 15 s: 17667349 bytes, -O2 13469965 bytes, data package 7348045 bytes; self dlsym table: 840 functions matching [a-z0-9_]+_get_type with signature () -> i32
PASS linked xfce4-mime-helper.wasm for a Web Worker in 13 s: 17630741 bytes, -O2 13438882 bytes, data package 7348045 bytes; self dlsym table: 835 functions matching [a-z0-9_]+_get_type with signature () -> i32
PASS staged /home/dev/src/vibeos/.parity/xfce-settings-wasm/www (117M)
```

Chromium smoke (`node wasm/xfce/xfce-settings-wasm/smoke-xfce-settings.mjs`),
run three times in a row after the build, 15 PASS lines each, no FAIL or
BLOCKED (`.parity/xfce-settings-wasm/smoke-run1.txt` to `smoke-run3.txt`;
the third run, also `smoke.txt`):

```text
PASS xfce4-settings-manager renders in Chromium (2830 ms): process 100 of the vibeOS process kernel (proc-kernel.mjs, started by the page), "Settings" 692x589, Broadway client 1 in its own worker; its garcon menu (xfce-settings-manager.menu) lists 3 entries with icons, one per built dialog (Appearance, Default Applications, Settings Editor; the Settings Manager itself is excluded by the menu); GTK loaded the GTK module xfsettingsd-gtk-settings-sync (GTK_MODULES) and it applied the xsettings channel (/Net/ThemeName=Adwaita) to GtkSettings; screenshot .parity/xfce-settings-wasm/screenshots/01-settings-manager.png
PASS the settings manager starts dialogs as processes: activating Appearance ran xfce_settings_manager_dialog_spawn () -> xfce_spawn_command_line () -> g_spawn_async () -> vibeos_proc_spawn (), and the kernel started xfce4-appearance-settings as process 101 with parent 100 (the manager) in its own worker (2462 ms); upstream appearance-dialog.glade through GtkBuilder renders "Appearance" 452x629, Broadway client 2 of that process; its Style tab lists the GTK themes Adwaita-dark, Adwaita and High Contrast from /usr/share/themes; screenshot .parity/xfce-settings-wasm/screenshots/02-manager-starts-appearance.png
PASS Style: clicking Adwaita-dark wrote /Net/ThemeName through xfconfd; xfconf-query (separate module) reads "Adwaita-dark"
PASS theme change restyles another GTK client: the settings manager (another worker, GTK module xfsettingsd-gtk-settings-sync following the xsettings channel over D-Bus) went from mean luminance 251 to 48, the dialog itself to 50; screenshot .parity/xfce-settings-wasm/screenshots/04-style-adwaita-dark.png
PASS Icons: the tab lists HighContrast and Tango with previews; clicking HighContrast wrote /Net/IconThemeName, xfconf-query reads "HighContrast" (was Tango); screenshot .parity/xfce-settings-wasm/screenshots/05-icons-highcontrast.png
PASS Fonts: the Default Font button opened GtkFontChooserDialog "Select a default font" (476x569, screenshot .parity/xfce-settings-wasm/screenshots/06-fonts-chooser.png); choosing Serif Regular wrote /Gtk/FontName, xfconf-query reads "Serif 10" (was "Sans 10") and the settings manager redrew its labels in the serif face (DejaVu Serif through fontconfig's serif alias); screenshots .parity/xfce-settings-wasm/screenshots/07-fonts-serif.png, .parity/xfce-settings-wasm/screenshots/07-fonts-serif-manager-zoom.png
PASS xfconfd wrote /home/xfce/.config/xfce4/xfconf/xfce-perchannel-xml/xsettings.xml (ThemeName, IconThemeName, FontName) after 3850 ms and the page synced it to IndexedDB
PASS reload (4149 ms): the bus, xfconfd and the settings manager (process 100) started again, and the manager started Appearance again (process 101); xfconf-query reads /Net/ThemeName="Adwaita-dark", /Net/IconThemeName="HighContrast", /Gtk/FontName="Serif 10" from xfconfd's IndexedDB store, and both programs start dark (mean luminance 48 and 50); screenshot .parity/xfce-settings-wasm/screenshots/08-reload.png
PASS the settings manager starts Default Applications: xfce4-mime-settings is process 102 with parent 100 (the manager), "Default Applications" 652x546, Broadway client 3; screenshot .parity/xfce-settings-wasm/screenshots/09-xfce4-mime-settings.png
PASS Default Applications reads upstream's helper files (/usr/share/xfce4/helpers: 89 files; helpers.rc in /etc/xdg/xfce4): none of their X-XFCE-Binaries is a program in /usr/bin (this page's programs are the settings dialogs, no web browser, mail reader, file manager, terminal or editor), so no helper is offered and every category shows "No application selected"; screenshot .parity/xfce-settings-wasm/screenshots/10-default-applications-utilities.png
PASS closing Default Applications (its Close button) ends process 102 with status 0; the kernel closes its window and queues the wait status for its parent, the manager, which keeps running
PASS the settings manager starts Settings Editor: xfce4-settings-editor is process 103 with parent 100 (the manager), "Settings Editor" 692x589, Broadway client 4, listing xfconfd's channels; screenshot .parity/xfce-settings-wasm/screenshots/11-xfce4-settings-editor.png
PASS closing the Settings Editor ends process 103 with status 0
PASS xfce4-mime-helper --launch WebBrowser runs as process 104: no WebBrowser default and no usable web browser helper, so it shows its launcher dialog "Choose Preferred Application" 397x231 (screenshot .parity/xfce-settings-wasm/screenshots/12-mime-helper-launcher.png); Cancel ends the process with status 0
PASS no uncaught page exceptions, no host or kernel failures, no failed spawns, no GLib/GTK criticals in the log; processes of the last page: xfce4-settings-manager[100]<-0, xfce4-appearance-settings[101]<-100, xfce4-mime-settings[102]<-100, xfce4-settings-editor[103]<-100, xfce4-mime-helper[104]<-0
```

### Log lines that remain, and why

From `.parity/xfce-settings-wasm/browser-log.txt`:

- `Gtk-WARNING: GtkSettings Cursor Theme: Unsupported GDK backend`: the GTK
  module sets `gtk-cursor-theme-name` from `/Gtk/CursorThemeName`, and
  GTK 3's `settings_update_cursor_theme ()` warns on any backend other than
  X11 and Wayland. Upstream behaviour; cursors on Broadway are the browser's.
- `Gtk-WARNING: Could not load a pixbuf from .../check-symbolic.svg`: the
  wasm gdk-pixbuf has no SVG loader, as for the panel.
- `libxfce4ui-Message: startup notification not supported for wayland
  sessions`: libxfce4ui's wording for any non-X11 display, printed each time
  the settings manager launches a dialog (the dialogs' `.desktop` files ask
  for startup notification, which only X11 has).

The Icons tab marks HighContrast with upstream's "this icon theme is
incomplete. Some icons will be missing." warning: `main.c` names Adwaita
and HighContrast as known incomplete themes. Tango has no warning once its
cache is present (without caches both rows showed the "no cache file"
warning, hence the build's `gtk-update-icon-cache` step).

## Next steps

1. **Default Applications with real helpers.** As soon as a web browser,
   terminal, file manager or editor exists as a wasm program, add it to the
   page's program table and `/usr/bin`; upstream's helper file for it (or a
   distribution's, for a vibeOS program) then makes it a choice, and
   xfce4-mime-helper starts it through the same spawn path.
2. **Keyboard dialog.** Build libxkbcommon's `xkbregistry` (with libxml2 and
   xkeyboard-config's `evdev.xml`) for wasm32, then drop
   `-Dkeyboard-settings=false`. Layouts would still have nothing to act on
   under Broadway.
3. **Other GTK programs.** Any GTK program that should follow the theme
   links `gtk-settings-module.o`, `common/libsettings-common.a` and
   `gtk-module-dlfcn.o` (instead of `self-dlfcn.o`) and gets the same
   `GTK_MODULES`/`GTK_PATH`; xfce4-panel does not yet.
4. **vibeOS integration.** The page is standalone under `.parity/`; it is not
   part of `npm run build` or `src/dom`. In a session page, the settings
   programs would join that page's kernel table instead of having their own.

## Filling the frame (`?fill=1`)

vibeOS opens this page as `index.html?fill=1`. The page then adds
`VIBEOS_FILL_FRAME=1` to `programEnv`, the environment of every program it
starts from `?apps=`, and gives the page Adwaita's window background
(`#f6f5f4`). All five programs link
`wasm/xfce/session-wasm/proc/vibeos-gtk-frame.c` with
`-Wl,--wrap=gtk_init,--wrap=gtk_init_check,--wrap=gtk_init_with_args`
(step 4 of `build-xfce-settings-wasm.sh` compiles it once). The dialogs
call `gtk_init_with_args ()`, xfce4-mime-helper calls `gtk_init ()`.

The settings manager is an XfceTitledDialog, so its window has the DIALOG
type hint; the hook therefore also takes the program's first window when
it is a DIALOG. That window is undecorated and maximized before it is
realized, at (0,0) over the frame, and follows the frame's size. The hook
removes the variable from the environment after `gtk_init`, so a dialog the
manager starts (Appearance, Default Applications, Settings Editor, through
`g_spawn_async ()`) does not inherit it and opens with its own titlebar,
floating over the manager, as do the manager's and the dialogs' own
dialogs (the font chooser). A program named directly in `?apps=` together
with `?fill=1` gets the variable from the page, so its first window fills
the frame too. Without `?fill=1` nothing changes; the standalone smoke
does not pass it. The design is in `docs/NATIVE_INTEGRATION.md`, "Filling
the frame".

Checked on 2026-11-23: rebuilt with the full script (exit 0; every
program's `browser-link` script names `vibeos-gtk-frame.o`). The
standalone smoke (without `?fill=1`) still exits 0 with 15 PASS, and
`tooling/smoke-native-xfce.mjs` checks the filled window inside vibeOS.

## Files

- `wasm/xfce/patches/xfce4-settings-aacc6077-broadway.patch`: the pinned
  patch.
- `wasm/xfce/xfce-settings-wasm/build-xfce-settings-wasm.sh`: build, data
  package, GTK module object, browser relinks and page staging.
- `wasm/xfce/xfce-settings-wasm/gtk-module-dlfcn.c`: `dlopen ()`/`dlsym ()`
  for the program itself and for GTK modules linked into it.
- `wasm/xfce/xfce-settings-wasm/smoke-xfce-settings.mjs`: the Chromium
  proof.
- `wasm/xfce/xfce-settings-wasm/www/index.html`, `xfce-settings-page.js`:
  the page (with the process kernel's program table and display adapter).

Outputs: `.parity/xfce-settings-wasm/www` (117 MB staged page, entry
`index.html`; five program modules with one 7.3 MB data package each,
`proc-kernel.mjs` and `proc-worker.js`, broadwayd, the bus, xfconfd and
xfconf-query), `screenshots/`, `smoke.txt`, `smoke-run1.txt` to
`smoke-run3.txt`, `browser-log.txt`, `build-output.txt`,
`proc-objects.txt`, `proc-obj/`, `logs/`, and the build tree (`src/`,
`build/`, `rootfs/`, `host-tools/`), about 232 MB in all.
