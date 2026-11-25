# Upstream Thunar live in the browser

Status: November 23, 2026. Upstream Thunar 4.21.7 (commit `c5787ce8`) builds
for wasm32 with Emscripten 7.0.1 against GTK 3.24.53 Broadway, libxfce4ui
4.21.9, xfconf 4.21.2 and GLib 2.86.0, and runs **live in Chromium** in the
split Broadway layout: broadwayd and upstream `broadway.js` on the page,
Thunar in its own Web Worker, the D-Bus session bus and upstream xfconfd as
separate wasm modules. The real Thunar window shows the home directory of
the module's file system with Tango icons; navigating, the side pane, the
location bar, Create Folder, Rename, copy and paste, Move to Trash, the bulk
renamer and three upstream thunarx plugins work through Thunar's own dialogs
and jobs, and the view type persists through xfconf across a reload. 16
Chromium checks, all PASS.

Everything is upstream code: Thunar needs **no exo** and one source patch,
`wasm/xfce/patches/thunar-c5787ce8-fs-type-null.patch`, a NULL check that
stops a GLib-CRITICAL (`docs/NATIVE_INTEGRATION.md`, "Warnings"). It links the shared libffi, whose pinned patch to the wasm
`ffi_call ()` (`docs/XFCE_DEPS_WASM.md`) every vibeOS program now shares,
one vibeOS loader file for
the thunarx plugins (`thunarx-module-dlfcn.c`), and the vibeOS Broadway and
D-Bus hosts (`docs/XFCE_BROADWAY_BROWSER.md`, `docs/XFCE_DBUS_WASM.md`). No
empty `.pc` files, no stub symbols, no no-op APIs, no fake file monitor.

## Source pins

| Input | Pin |
| --- | --- |
| Thunar | tag `thunar-4.21.7`, commit `c5787ce863e51cd9baa17c9c4978619c3a7d6e81`, cloned from https://gitlab.xfce.org/xfce/thunar.git into `xfce-demo/upstream/thunar` (checked out at that tag), exported with `git archive` |
| shared `merged-prefix/lib/libffi.a` (v3.8.1 with `wasm/xfce/patches/libffi-3.8.1-wasm-fpcast-emu.patch`, built by `wasm/xfce/build-libffi-wasm.sh`) | sha256 `b3e206f7ba9e449938801ee2587d224d74af50244f5392db47e3b3c27560ff34`, checked by the build |
| Debian `xsltproc_1.1.35-1.2+deb13u3_amd64.deb` (host tool, configure time only) | sha256 `0853d3ae8cf51fbb9fddb9a885a6a2f5e9b37dd3bd5320344c14768e54a3c63a` |
| upstream `gdk/broadway/broadway.js`, `rawinflate.min.js` | the panel's pins (`736e9237...`, `eecc22ba...`), checked again |
| Tango icon theme, hicolor index, shared-mime-info | data from the build host's Debian packages (`tango-icon-theme 0.9.0-1`, `shared-mime-info 2.4-5+b2`) |

Why 4.21.7: it is the newest Thunar release and the first series that asks
for what the shared prefix has: `libxfce4ui-2 >= 4.21.8` (4.21.9 here),
`libxfconf-0 >= 4.12`, `glib >= 2.72`, `gtk+-3.0 >= 3.24`. Thunar 4.21.x
dropped exo (4.20.x still needs `exo-2`), so no exo is built. It has no
"at least one windowing backend" check: every X11 path is behind
`ENABLE_X11` and `GDK_IS_X11_DISPLAY ()`, so `-Dx11=disabled` on a
Broadway-only GTK configures and runs without a patch.

New dependencies: none for the program. The host `xsltproc` is only found
at configure time (Thunar's top-level `meson.build` requires it for the man
page, which this build does not build). Licenses: Thunar GPL-2.0-or-later
(`COPYING`), libthunarx and the plugins LGPL-2.0-or-later (`COPYING.LIB`),
libffi MIT (`LICENSE`); all three are staged next to the page.

## Configuration

`-Dx11=disabled -Dsession-management=disabled -Dgio-unix=enabled
-Dgudev=disabled -Dlibcanberra=disabled -Dlibnotify=disabled
-Dpolkit=disabled -Dterminal=disabled -Dgexiv2=disabled -Dpcre2=disabled
-Dintrospection=false -Dthunar-apr=enabled -Dthunar-sbr=enabled
-Dthunar-wallpaper=enabled -Dthunar-tpa=disabled -Dtests=false`, static
libraries, the same fpcast-emu link flags as the other XFCE pages.

| Optional part | State | Reason |
| --- | --- | --- |
| gudev (volumes, thunar-volman) | off | no udev |
| libnotify | off | not built for wasm32, no notification daemon |
| polkit | off | no system bus |
| tumbler / thumbnails | not on the bus | no thumbnailer service exists; the root file system sets Thunar's own preference to no thumbnails (`/etc/xdg/xfce4/xfconf/xfce-perchannel-xml/thunar.xml`, read by the session's xfconfd), so Thunar shows themed icons and asks tumbler only once, at start |
| gvfs (trash:///, network, recent) | not present | GIO answers only `file://`; Thunar hides Trash, Network and Recent in the side pane (`thunar_g_vfs_is_uri_scheme_supported ()`). Move to Trash works without it (below) |
| session management | off | Thunar uses libxfce4session-client only for restart hints; no session manager on this page |
| VTE terminal, libcanberra, gexiv2, pcre2 | off | not built for wasm32; thunar-apr then shows only gdk-pixbuf's image type and size, thunar-sbr's Search and Replace has no regular expressions |
| thunar-tpa | off | a panel plugin (needs libxfce4panel), not a Thunar extension |
| custom actions (thunar-uca) | on | part of Thunar itself since 4.21 (`thunar_uca_plugin_init ()`), `uca.xml` staged at `/etc/xdg/Thunar` |

## thunarx plugins

On wasm32 there is no dynamic loader and Emscripten's dynamic linking does
not fit these static, fpcast-emulated programs (`docs/XFCE_PANEL_WASM.md`).
Thunar's plugin loader is left unchanged: `thunarx-provider-factory.c` lists
every `*.so` in `/usr/lib/thunarx-3` and `thunarx-provider-module.c`
`g_module_open ()`s each and looks up `thunar_extension_initialize`,
`thunar_extension_shutdown` and `thunar_extension_list_types`. The build
compiles each object of the three plugins' `shared_module ()` targets with
Meson's own command minus `-fPIC`, renaming the three entry points to
`<plugin>_thunar_extension_*`, and links them into Thunar. The files in
`/usr/lib/thunarx-3` (`thunar-apr.so`, `thunar-sbr.so`,
`thunar-wallpaper-plugin.so`) are text descriptors whose first line is
`#!vibeos-linked-thunarx-module`; `wasm/xfce/thunar-wasm/thunarx-module-dlfcn.c`
(the `gtk-module-dlfcn.c` pattern of the settings page plus the self dlsym
table) answers `dlopen ()` of such a file with that plugin, and `dlsym ()`
on it finds only the three entry points. Any other file fails as a shared
object must in a static program. The plugins then register their types
through `ThunarxProviderPlugin` exactly as when loaded from disk. The smoke
proves each one: "Set as wallpaper" (thunar-wallpaper) writes the xfdesktop
backdrop properties through xfconfd, Properties gets thunar-apr's Image
page, and "Rename Multiple Files" uses thunar-sbr's renamers.

## libffi and the generic marshaller

GLib's `g_signal_new ()` without a C marshaller uses
`g_cclosure_marshal_generic ()`, which calls the handler through libffi.
libffi's wasm port (`src/wasm/ffi.c`, `ffi_call_js ()`) calls the function
table entry from JavaScript with the C values. Every XFCE program here is
linked with `-sEMULATE_FUNCTION_POINTER_CASTS`, and Binaryen's
`--fpcast-emu` turns every table entry into a thunk that takes
`max-func-params` (24 here) i64 parameters and returns an i64. With stock
libffi the first generic-marshalled signal (Thunar: opening a folder by
double click) threw `Cannot convert 21580528 to a BigInt` on the program's
main pthread.

Thunar first carried its own fix: a patched `ffi.o` in a private copy of
`libffi.a` (`thunar-libffi-de7afe7a-wasm-fpcast-emu.patch`,
`.parity/thunar-wasm/prefix/lib/libffi.a`). That copy, its patch and its
build step are removed. The fix is now
`wasm/xfce/patches/libffi-3.8.1-wasm-fpcast-emu.patch` in the shared
`libffi.a` that every vibeOS program links (`docs/XFCE_DEPS_WASM.md`,
"Shared GTK and libffi patches"): `ffi_call ()` detects the emulation and
its parameter count at run time and then calls in the thunk ABI. The
Thunar build checks that the shared archive is that build (by SHA-256)
and that `thunar.js` contains the patched `ffi_call_js ()`. ffi closures
are not changed (GLib and GTK do not use them).

## What runs

```text
page (main thread)                         worker: thunar.wasm (thunar-client-worker.js)
  broadway.js <-> broadwayd.wasm             main () on a pthread (PROXY_TO_PTHREAD)
     ^  client 1: Thunar stream 0  <------>    Broadway stream 0: GDK display
  gdbus-wasm-bus (wasm:bus=session) <------>   GDBus (xfconf, GApplication org.xfce.Thunar)
  xfconfd.wasm (user channels in IndexedDB)    MEMFS: /home/xfce, /usr/share, /etc
  xfconf-query.wasm, one per command
```

- **Page** (`wasm/xfce/thunar-wasm/www/index.html`, `thunar-page.js`, the
  xfdesktop page's pattern): starts broadwayd through `broadway-split.js`,
  the bus and xfconfd through `dbus-wasm-host.mjs`, waits until
  `xfconf-query -l` answers, then starts Thunar with `/home/xfce` as its
  argument. Thunar keeps its preferences in the xfconf channel `thunar`
  (upstream defaults, no system channel); xfconfd keeps user changes in
  `/home/xfce/.config` and the page syncs that to IndexedDB. `?fresh=1`
  deletes the store, `?path=` opens another folder, `?g_debug=`,
  `?gtk_debug=` and `?g_messages_debug=` reach Thunar.
- **Worker** (`thunar-client-worker.js`): `xfce-client-worker.js` of
  `wasm/xfce/broadway-wasm/www` copied, with two additions: `mkdirs` in the
  start message creates directories before `main ()` (the XDG user
  directories, as `xdg-user-dirs-update` does at session start;
  Emscripten's file packager drops empty directories), and an `fs` request
  that lets the page list, stat, read, write, rename and mkdir in the Thunar
  process's file system. The smoke uses it to check what Thunar changed and
  to make a change Thunar did not make, as a second process would.
- **thunar.wasm**: Meson's own link of `thunar/thunar.js` relinked with the
  browser flags, the vibeOS D-Bus transport (`gdbus-wasm-transport.o`, the
  patched `gdbusaddress.o`), the Broadway host archive in its CLIENT role,
  the shared libffi, `thunarx-module-dlfcn.o` with a table of 1240
  `*_get_type` functions (from a second link with `--profiling-funcs`), the
  plugin objects and the data package, then `wasm-opt -O2` (17.7 MB).
- **Data package** (8.7 MB): DejaVu Sans, Sans Bold and Sans Mono with
  fontconfig (`FONTCONFIG_FILE`, `FONTCONFIG_PATH`), Tango PNG icons at 16 to
  32 px with an icon cache, hicolor with Thunar's own PNG icons, the
  shared-mime-info database including the per-type XML files (GIO's xdgmime
  reads the descriptions "Folder", "Markdown document", "PNG image" from
  them), GTK's GSettings schemas, `/etc/xdg/gtk-3.0/settings.ini` selecting
  Tango, Thunar's `.desktop` files and `uca.xml`, the plugin descriptors,
  `/usr/bin` descriptors, and the home directory: `README.md` from Thunar,
  `Documents/{AUTHORS,COPYING,NEWS}` from Thunar, two Tango PNGs in
  `Pictures`, `~/.config/user-dirs.dirs`.

## How Thunar learns about changes

GLib has no local `GFileMonitor` backend on wasm32 (no inotify, and GLib
has no polling fallback for local files), so `g_file_monitor_directory ()`
fails with "Unable to find default local file monitor type". Thunar handles
that upstream: `thunar_folder_reset_monitor ()` keeps no monitor, and when
one of its own jobs finishes, `thunar-application.c` reloads every
containing folder that has no monitor (`thunar_folder_has_folder_monitor
()`). So everything done through Thunar (create, rename, copy, paste,
trash, bulk rename) shows at once. A change made by someone else does not:
the smoke writes `EXTERNAL.txt` into the home folder from the page, the
view stays the same for 4 s, and View > Reload shows it. Nothing fakes a
monitor.

What a real backend would take: a `GLocalFileMonitor` subclass in GIO for
Emscripten, registered at `G_LOCAL_FILE_MONITOR_EXTENSION_POINT_NAME` like
the inotify, kqueue and FEN backends, fed either by the Emscripten file
system (MEMFS node operations of the same module, which today have no
event hook GLib can subscribe to without patching Emscripten's FS library)
or by polling the watched directories with `stat ()`/`readdir ()` from
GLib's worker thread and feeding `g_file_monitor_source_handle_event ()`.
Changes made by another module would additionally need a file system shared
between modules: today each module has its own MEMFS, and the session
runtime shares home by copy at spawn and exit
(`docs/XFCE_SESSION_WASM.md`). The backend belongs in the shared GLib build
and would need every GIO consumer relinked; it was not done here.

The shared vibeOS session (`docs/VIBEOS_SESSION.md`) has one file system for
every process, and since 2026-11-25 its relinked programs, Thunar included,
link `wasm/xfce/vibeos-session-wasm/gio-dir-monitor.c`: a link-time
`--wrap=g_local_file_monitor_new_for_path` that gives a directory a polling
monitor (readdir and lstat from a GLib worker thread every second). There a
change made by another process shows in Thunar without View > Reload. This
standalone runtime does not link it.

## Trash and delete

Delete moves to the trash with GLib's own `g_file_trash ()` for local
files: it writes `~/.local/share/Trash/files/<name>` and
`info/<name>.trashinfo` (freedesktop Trash specification), which the smoke
reads back. Thunar's Delete (permanently) entry is in the same menu. What
needs gvfs is browsing the trash (`trash:///`), restoring and emptying it
from Thunar; the Trash entry is hidden in the side pane without it.

## Commands

```sh
bash wasm/xfce/build-gtk3-broadway.sh              # inputs, as for the panel
bash wasm/xfce/broadway-wasm/build-broadway-wasm.sh
bash wasm/xfce/build-xfce-deps.sh
bash wasm/xfce/dbus-wasm/build-dbus-wasm.sh
bash wasm/xfce/thunar-wasm/build-thunar-wasm.sh
node wasm/xfce/thunar-wasm/smoke-thunar.mjs        # --keep leaves it running, --probe only loads
```

The build clones Thunar if the checkout is missing, checks every pin, and
takes about one minute (Meson `-j4`, the names link, the browser link,
`wasm-opt -O2` with `BINARYEN_CORES=4`). The smoke serves
`.parity/thunar-wasm/www` with cross-origin isolation on a free local port
(and Tango PNGs from the module's rootfs under `/reference/`, for the icon
comparison only), starts its own headless Playwright Chromium
(`~/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`) on CDP port
9426 (`THUNAR_CDP_PORT` overrides it) with a profile at
`/tmp/vbthunar-<pid>`, and stops it and deletes the profile at the end.
Input is real mouse and key events through upstream broadway.js. Window
titles and popups come from broadwayd's toplevel registry, file system
results from the Thunar process (thunar-client-worker.js), settings from
xfconf-query, and the icon checks compare the canvas pixels broadway.js drew
with the pinned Tango PNGs decoded by Chromium.

Browser shortcuts: keys that Chromium keeps for itself never reach the page
(Ctrl+Shift+N opened a new browser tab in an early run, Ctrl+R reloads,
Ctrl+1 to Ctrl+3 switch tabs, Ctrl+T, Ctrl+W, Ctrl+N), so the smoke uses
Thunar's menus for Create Folder, Reload and the view type. Ctrl+C, Ctrl+V,
Ctrl+L, Ctrl+A, F2 and Delete reach Thunar.

## Results

Build (`bash wasm/xfce/thunar-wasm/build-thunar-wasm.sh`, also in
`.parity/thunar-wasm/build-output.txt`):

```text
PASS pinned inputs: Thunar c5787ce863e51cd9baa17c9c4978619c3a7d6e81 (thunar-4.21.7), no Thunar source patch; shared libffi.a b3e206f7ba9e449938801ee2587d224d74af50244f5392db47e3b3c27560ff34 (build-libffi-wasm.sh)
PASS exported Thunar c5787ce8
  meson: Run-time dependency gtk+-3.0 found: YES 3.24.53
  meson: Run-time dependency libxfce4ui-2 found: YES 4.21.9
  meson: Run-time dependency libxfce4util-1.0 found: YES 4.21.0
  meson: Run-time dependency libxfconf-0 found: YES 4.21.2
  meson: Program xdt-gen-visibility found: YES (/home/dev/src/vibeos/.parity/thunar-wasm/src/thunar-c5787ce8/xdt-gen-visibility)
  meson: Program xsltproc found: YES (/home/dev/src/vibeos/.parity/thunar-wasm/host-tools/bin/xsltproc)
  meson: Run-time dependency gio-unix-2.0 found: YES 2.86.0
PASS configured Thunar with -Dx11=disabled -Dgio-unix=enabled, thunar-apr, thunar-sbr and thunar-wallpaper on
PASS built thunar/thunar.js and 17 plugin objects with Meson in 13 s (11 compiler warnings)
PASS compiled 17 thunarx plugin objects (thunar-apr, thunar-sbr, thunar-wallpaper) for static linking and thunarx-module-dlfcn.c
INFO data: 3443 Tango PNG icons (tango-icon-theme 0.9.0-1); shared-mime-info 2.4-5+b2; home: ./Desktop ./Documents ./Documents/AUTHORS ./Documents/COPYING ./Documents/NEWS ./Downloads ./Music ./Pictures ./Pictures/system-file-manager.png ./Pictures/user-home.png ./README.md ./Templates ./Videos
PASS linked thunar.wasm for a Web Worker in 16 s: 22445197 bytes, -O2 17676049 bytes, data package 8663354 bytes; self dlsym table: 1240 functions matching [a-z0-9_]+_get_type with signature () -> i32
PASS staged /home/dev/src/vibeos/.parity/thunar-wasm/www (41M, entry index.html)
```

The 11 compiler warnings are upstream's own: unused `*_parent_class`
variables, an unused pcre2 variable without pcre2, and
`thunar-preferences-dialog.c:185` printing a `guint64` with `%ld`, which on
any 32-bit target prints only the low half (the thumbnail size limit
label).

Chromium smoke (`node wasm/xfce/thunar-wasm/smoke-thunar.mjs`, also in
`.parity/thunar-wasm/smoke.txt`):

```text
PASS Thunar renders in Chromium (4560 ms): "xfce - Thunar" 692x569, Broadway client 1 in its own worker; the icon view shows /home/xfce of the module's file system (Desktop, Documents, Downloads, Music, Pictures, README.md, Templates, Videos) with Tango icons: drawn icon vs pinned Tango PNG, mean channel difference Documents 0.88 at 64 px (other Tango icons >= 3.5); Music 0.9 at 64 px (other Tango icons >= 3.52); Pictures 0.92 at 64 px (other Tango icons >= 4.63); Desktop 0.72 at 64 px (other Tango icons >= 36.8); screenshot .parity/thunar-wasm/screenshots/01-home.png
PASS no root warning: Thunar runs as uid 1000 (xfce), its 569 px high window has no row of the warning bar colour #f1e6d9, and the view starts right under the location bar (the icons above sit where they do without the 32 px bar)
PASS double click on Documents opened /home/xfce/Documents ("Documents - Thunar", AUTHORS, COPYING, NEWS; screenshot .parity/thunar-wasm/screenshots/02-documents.png); the Back button returned to "xfce - Thunar"
PASS File > Create Folder... opened Thunar's "Create New Folder" dialog (352x191); typing "Projects" and Enter created /home/xfce/Projects (a directory in the Thunar process's file system, read by the page); screenshot .parity/thunar-wasm/screenshots/03-created.png
PASS F2 on README.md opened "Rename "README.md"" with the base name selected; typing "NOTES" and Enter renamed it: /home/xfce now holds Desktop, Documents, Downloads, Music, NOTES.md, Pictures, Projects, Templates, Videos (NOTES.md, 2015 bytes, starts "[![License](https://img.shields.io/badge"); screenshot .parity/thunar-wasm/screenshots/04-renamed.png
PASS Ctrl+C on NOTES.md, a double click on the new Projects folder ("Projects - Thunar", which shows that Thunar listed the folder it created) and Ctrl+V copied it through Thunar's transfer job: /home/xfce/Projects holds NOTES.md with the same 2015 bytes, the original stays; screenshot .parity/thunar-wasm/screenshots/05-pasted.png
PASS Delete moved the pasted file to the trash with GLib's own local g_file_trash () (no gvfs): /home/xfce/.local/share/Trash/files holds NOTES.md, info/NOTES.md.trashinfo says Path=/home/xfce/Projects/NOTES.md, DeletionDate=2026-11-23T01:18:29; screenshot .parity/thunar-wasm/screenshots/06-trashed.png
PASS side pane: "File System" opened / ("File System - Thunar", screenshot .parity/thunar-wasm/screenshots/07-side-pane-file-system.png), "xfce" (Home) returned to "xfce - Thunar"
PASS location bar: Ctrl+L, typing /usr/share/icons/Tango/32x32/places and Enter opened it ("places - Thunar", 50 Tango PNGs; screenshot .parity/thunar-wasm/screenshots/08-location-bar.png); the Home button returned
PASS thunarx plugins (upstream thunar-wallpaper, thunar-apr, thunar-sbr linked into the program, loaded by thunarx's own loader from /usr/lib/thunarx-3): the context menu of an image has "Set as wallpaper" (screenshot .parity/thunar-wasm/screenshots/09-context-menu.png), which wrote /backdrop/screen0/monitor0/image-path, /backdrop/screen0/monitor0/workspace0/last-image = /home/xfce/Pictures/user-home.png through xfconfd (read back by xfconf-query); Properties shows thunar-apr's "Image" page after General, Emblems, Highlight and Permissions (tab row ends 447 px into the dialog; screenshots .parity/thunar-wasm/screenshots/09-properties.png, .parity/thunar-wasm/screenshots/09-properties-image.png)
PASS F2 on three selected files opened Thunar's "Rename Multiple Files" with thunar-sbr's Insert / Overwrite renamer; inserting "sbr" and Rename renamed them all: /home/xfce/Documents holds sbrAUTHORS, sbrCOPYING, sbrNEWS; screenshot .parity/thunar-wasm/screenshots/09b-bulk-rename.png
PASS a file written into /home/xfce by another party (the page, through the Thunar process's file system) does not appear by itself (view digest unchanged after 4 s: GLib has no local file monitor on wasm32, so Thunar's folder has none and refreshes only after its own jobs); View > Reload shows it (digest 2697785532 -> 3191851905); screenshot .parity/thunar-wasm/screenshots/10-external-reload.png
PASS View > Compact View and View > List View switch the real views (screenshots .parity/thunar-wasm/screenshots/11-compact-view.png, .parity/thunar-wasm/screenshots/11-list-view.png; the list view's fourth row shows Tango's small folder-music icon, mean difference 0, where the icon view had 53.16) and write /last-view to the xfconf channel "thunar" (xfconf-query reads ThunarCompactView, then ThunarDetailsView)
PASS xfconfd wrote /home/xfce/.config/xfce4/xfconf/xfce-perchannel-xml/thunar.xml with last-view ThunarDetailsView after 2513 ms and the page synced it to IndexedDB
PASS reload (1092 ms): the bus, xfconfd and Thunar started again; /last-view is still ThunarDetailsView (xfconfd's IndexedDB store) and Thunar opened /home/xfce in the list view (fourth row: Tango folder-music, mean difference 0); the file system is the module's fresh one again (README.md, no Projects); screenshot .parity/thunar-wasm/screenshots/12-reload-list-view.png
PASS no uncaught page exceptions and no host, worker or runtime failures in either page load
PASS 16 checks
```

The wallpaper plugin writes `monitor0`: `gdk_monitor_get_model ()` is NULL
on Broadway, so upstream falls back to the monitor number, while xfdesktop
on libxfce4windowing's Broadway backend reads `monitorBroadway-0`. Both are
upstream behaviour; on a shared page the desktop would not follow this
plugin until one of them names the monitor the same way.

### Log lines that remain, and why

From `.parity/thunar-wasm/browser-log-first-load.txt`:

- `ThunarThumbnailer: Failed to retrieve supported types ... Thumbnailer1
  is unknown`, `Thumbnailer Proxy Failed ... starting attempt to
  re-initialize`, `ThunarThumbnailCache: failed to call Copy()`: no tumbler
  on the bus (above). In the session runtime, whose xfconfd reads the
  `thunar.xml` default of the root file system, only the first line is
  left, once per start; this page's xfconfd is its own module with its own
  files and does not see that default.
- `GLib-CRITICAL g_strstr_len: assertion 'haystack != NULL' failed`, once
  per create and rename dialog: `thunar_g_file_get_fs_max_name_length ()`
  passes the `filesystem::type` attribute to `g_strstr_len ()` without a
  NULL check, and GIO cannot name the file system type of the module's MEMFS
  (no mount table). Upstream then uses its default of 255. Fixed by
  `thunar-c5787ce8-fs-type-null.patch` from the next build on.
- `GLib-GIO-WARNING Failed to create file monitor for
  /home/xfce/.config/glib-2.0/settings/keyfile`: GSettings' keyfile
  backend, the same missing local file monitor.
- `Gtk-WARNING Could not load a pixbuf from .../check-symbolic.svg`: no
  SVG loader in the wasm gdk-pixbuf, as on the other pages.
- `Gtk-CRITICAL gtk_widget_show: assertion 'GTK_IS_WIDGET (widget)'
  failed`, once, when the Properties dialog switches to its Image page. Not
  attributed further; the page renders (screenshot
  `09-properties-image.png`).
- No root warning: Thunar showed "Warning: you are using the root
  account" under the toolbar while Emscripten's libc answered 0 for
  `geteuid ()`. Thunar now links `session-wasm/proc/vibeos-user.c` with
  musl's passwd and group lookup, like every vibeOS program, and runs as
  `xfce` (uid and gid 1000, "vibeOS User"; `docs/XFCE_SESSION_WASM.md`).
  The smoke checks that the window has no row of the warning bar's colour.

## Not exercised, and known gaps

- **Opening files with applications**, Open Terminal Here, Send To and
  custom actions' commands: they spawn programs, and this page links no
  process runtime (`docs/XFCE_SESSION_WASM.md` has one). xfce_spawn and
  GAppInfo launches fail the way they do on the settings page.
- **Persistence of the file system**: the home directory is the module's
  MEMFS from the data package; changes made through Thunar last until the
  page is reloaded. Only xfconf settings persist (xfconfd's IndexedDB
  store).
- **Trash browsing, removable media, network**: need gvfs, udev and a
  system bus.
- Drag and drop inside Thunar was not exercised.

## vibeOS integration

The page is standalone under `.parity/`; it is not part of `npm run build`
or `src/dom`.

- www path: `.parity/thunar-wasm/www` (staged by the build, 42 MB: thunar
  17.7 MB wasm and an 8.7 MB data package, broadwayd, the bus, xfconfd and
  xfconf-query modules)
- entry HTML: `index.html` (`?fresh=1` resets the xfconf store, `?path=`
  opens a folder). It needs cross-origin isolation
  (`Cross-Origin-Opener-Policy: same-origin`,
  `Cross-Origin-Embedder-Policy: require-corp`).
- page API: `window.vibeosThunar.fs (op, path, extra)`, `.xfconfQuery
  (args)`, `.toplevels ()`, `.processes.xfconfd`, `.client ()`.

Thunar, the panel, xfdesktop and the settings dialogs should share one
broadwayd, one bus and one xfconfd; each page starts its own today.

## Filling the frame (`?fill=1`)

vibeOS opens this page as `index.html?fill=1`. The page then starts Thunar
with `VIBEOS_FILL_FRAME=1` in its worker environment and gives the page
Adwaita's window background (`#f6f5f4`). `thunar.wasm` links
`wasm/xfce/session-wasm/proc/vibeos-gtk-frame.c` with
`-Wl,--wrap=gtk_init,--wrap=gtk_init_check,--wrap=gtk_init_with_args`
(step 3 of `build-thunar-wasm.sh` compiles it); GtkApplication's startup
handler calls `gtk_init ()`, which goes through the wrapper. Thunar's
browser window is then undecorated and maximized before it is realized: it
sits at (0,0), covers the frame without a GTK titlebar and follows the
frame's size. Dialogs (Create Folder, Properties, the rename dialog) keep
their client-side titlebar and float over it. Without `?fill=1` the page
and Thunar behave as before; the standalone smoke does not pass it. The
design is in `docs/NATIVE_INTEGRATION.md`, "Filling the frame".

Checked on 2026-11-23: rebuilt with the full script (exit 0), the
standalone smoke without `?fill=1` passed (17 PASS, exit 0), and the page
with `?fill=1` at a 1200x800 viewport showed Thunar's toplevel at (0,0),
1200x800, with no titlebar (a probe screenshot, since replaced by the
smoke's own run).

## Files

- `wasm/xfce/thunar-wasm/build-thunar-wasm.sh`: pins, the shared libffi check, the
  Meson build, the plugin objects, the data package, the browser relink and
  page staging.
- `wasm/xfce/thunar-wasm/thunarx-module-dlfcn.c`: `dlopen ()`/`dlsym ()`
  for the program itself and for the thunarx plugins linked into it.
- `wasm/xfce/thunar-wasm/smoke-thunar.mjs`: the Chromium proof.
- `wasm/xfce/thunar-wasm/www/index.html`, `thunar-page.js`,
  `thunar-client-worker.js`: the page and the worker.
- `xfce-demo/upstream/thunar`: the upstream clone at `thunar-4.21.7`.

Outputs under `.parity/thunar-wasm/`: `www/`, `src/` (Thunar export), `build/`,
`plugins/`, `rootfs/`, `host-tools/` (xsltproc), `logs/`,
`screenshots/01-home.png` to `12-reload-list-view.png`, `smoke.txt`,
`smoke-stdout.txt`, `build-output.txt`, `browser-log-first-load.txt`,
`browser-log.txt`.
