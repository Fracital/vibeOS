# Upstream xfdesktop live in the browser

Status: November 23, 2026. Upstream xfdesktop 4.21.1 (commit `37729c47`)
builds for wasm32 with Emscripten 7.0.1 against GTK 3.24.53 Broadway and
runs **live in Chromium** in the split Broadway layout of the xfce4-panel
page (`docs/XFCE_PANEL_WASM.md`): broadwayd and upstream `broadway.js` on
the page, the D-Bus session bus and upstream xfconfd as separate wasm
modules, and xfdesktop as a process of the vibeOS process runtime
(`docs/XFCE_SESSION_WASM.md`): the page's `ProcKernel` starts it in its own
Web Worker, and what xfdesktop launches becomes another worker process. The
desktop window covers the page and draws the backdrop image named by
xfconf; the file icon view shows the special icons and the desktop
directory through GIO; right click opens the desktop menu with garcon's
applications menu, and its "GTK demo window" entry starts a real process
(`xfce_spawn ()`, GLib's patched spawn, `ProcKernel.spawn ()`) whose window
appears above the desktop and is listed by the middle click window list
(libxfce4windowing's Broadway backend); a program missing from the kernel's
table fails with ENOENT through garcon's error dialog in xfdesktop; a
double click on a file icon goes through xfdesktop's real launch path and
fails honestly (no file manager service); closing the launched window ends
its process with exit status 0; `xfconf-query` from another module changes
the backdrop of the live desktop; the change persists across a reload. 18
Chromium checks, all PASS, in three consecutive runs.

Everything is upstream code: one pinned patch to xfdesktop (a `broadway`
Meson option and Broadway branches in three places where upstream knows
only X11 and Wayland, plus one unguarded X11 include), libyaml 0.2.5 from
its release tarball, the vibeOS Broadway and D-Bus hosts and the vibeOS
process runtime (objects from the xfce4-session port). No empty
`.pc` files, no stub symbols, no no-op APIs.

## Source pins

| Input | Pin |
| --- | --- |
| xfdesktop | tag `xfdesktop-4.21.1`, commit `37729c473382ac6bd406b5e0742d7558060e7d43`, cloned from https://gitlab.xfce.org/xfce/xfdesktop into `xfce-demo/upstream/xfdesktop` (checked out at that tag), exported with `git archive` |
| `wasm/xfce/patches/xfdesktop-37729c47-broadway.patch` | sha256 `740dcbcc376c42336d439e24afd7fcb021586c8a61319c6701adfd430c084250` |
| `wasm/xfce/patches/xfdesktop-37729c47-desktop-folder-error.patch` | sha256 `9d29f0127af92cc9ae3be9d80b609593cee543bb0d67aca7086ede3793f1fd54` |
| `wasm/xfce/patches/xfdesktop-37729c47-accel-map-save.patch` | sha256 `7d9fd429e61a2686992955337aff55a5e357b6f6521ca4ebd3052dbe6cffe8d2` |
| `wasm/xfce/patches/xfdesktop-37729c47-settings-broadway-window.patch` | sha256 `5f449eb038a394200b44b5b50341e92e771bfe3989f0eac5100ed86641ef6269` |
| libyaml 0.2.5 | https://pyyaml.org/download/libyaml/yaml-0.2.5.tar.gz, sha256 `c642ae9b75fee120b2d96c712538bd2cf283228d2337df2cf2988e3c02678ef4` (cached in `.parity/xfdesktop-wasm/sources/`) |
| backdrop images | `backgrounds/xfce-verticals.png` (sha256 `297ff1bc5ccc5fd028bdb5933e2e30e0250e606ba6e1ad66c6a62e00cfa1f4cd`, 3840x2160) and `backgrounds/xfce-stripes.png` (sha256 `9bf1d883de95565749a9950737f4c7dd6356c6d7e9419748cc84b963e4c2018f`, 3840x2160) from xfdesktop commit `8f5e2cb34f1258344cd3fe13d6b9301867a602d0`, read with `git show` |
| upstream `gdk/broadway/broadway.js`, `rawinflate.min.js` | sha256 `736e9237...` and `eecc22ba...`, as in the panel page |
| Tango icon theme, hicolor index, shared-mime-info | data from the build host's Debian packages (`tango-icon-theme 0.9.0-1`, `shared-mime-info 2.4-5+b2`), printed by the build |
| vibeOS process runtime | `.parity/xfce-session-wasm/obj/vibeos-proc.o`, `gspawn-posix.o` (GLib 2.86.0 with `session-wasm/patches/glib-2.86.0-gspawn-wasm.patch`, pinned there) and the nine `musl-passwd-*.o`, built by `session-wasm/build-session-wasm.sh` stage 2; `proc-kernel.mjs`, `proc-worker.js` and `rootfs/etc/{passwd,group}` copied unchanged from `wasm/xfce/session-wasm` |
| GTK demo program | `.parity/broadway-wasm/obj/gtk-broadway-demo.o` (from `wasm/xfce/broadway-wasm/gtk-broadway-demo.c`; sha256 `042461cbf1b04cb618e612b7083f644f4db3ce1d45824844030482a417753390` in this build, printed by the build) |
| libxfce4session-client-1 | 4.21.2-dev from the xfce4-session diagnostic build in `build-xfce-deps.sh` (the same source the live panel links), or an installed copy in the deps prefix when present |

Why 4.21.1 and not 4.20.2: xfdesktop 4.20.x requires exo-2, which is not
built for wasm32; 4.21.1 dropped exo and takes libxfce4ui >= 4.21.0,
libxfce4windowing >= 4.20.6, libxfce4session-client-1 >= 4.21.2 and xfconf
>= 4.19.3, which is exactly what the shared prefix has (libxfce4ui 4.21.9,
libxfce4windowing 4.20.7, garcon 4.21.0, xfconf 4.21.2).

Why those two PNGs: the wasm gdk-pixbuf has only its built-in PNG and GIF
loaders (no librsvg, no libjpeg), and xfdesktop 4.21.1 ships only SVG
backdrops and one JPEG. Commit `79328611` ("SVG wallpapers with licenses",
August 2024) replaced the last upstream raster backdrops; its parent
`8f5e2cb3` still has them. They are installed at their historic upstream
path `/usr/share/backgrounds/xfce/`, and `-Ddefault-backdrop-filename`
points the compiled-in default at `xfce-verticals.png`.

## The patch

`wasm/xfce/patches/xfdesktop-37729c47-broadway.patch` (header in the file),
applied with `patch -p1` to the export:

- `meson_options.txt`, `meson.build`: a `broadway` feature option (`auto`,
  like `x11` and `wayland`) that looks up `gdk-broadway-3.0` and defines
  `ENABLE_BROADWAY`. Upstream has no "at least one backend" check, so
  without the option xfdesktop configures, but its code refuses to run.
- `src/xfce-desktop.c`, `xfce_desktop_place_on_monitor ()`: on Broadway
  the desktop window is moved to its monitor's origin with
  `gtk_window_move ()`, as upstream does on X11. Broadway has no
  layer-shell, and broadwayd places a toplevel that never moves itself at
  (100,100) (`broadway-server.c:1885`).
- `src/xfdesktop-icon-view-holder.c`: upstream calls `g_error ("Unknown or
  unsupported windowing system")` for any backend but X11 and Wayland. On
  Broadway the icon view uses upstream's X11 path, which is plain GTK and
  libxfce4windowing API: a `GtkFixed` in the desktop window, sized to the
  `XfwMonitor` workarea and following `notify::workarea`. No Xlib.
- `src/windowlist.c`: includes `<gdk/gdkx.h>` unconditionally although it
  uses no GDK X11 API, so every build without X11 fails there (a
  Wayland-only build would too). Guarded with `ENABLE_X11` like the other
  sources.

No Broadway GDK API is called; the new branches only compare
`xfw_windowing_get ()` with `XFW_WINDOWING_BROADWAY` (the libxfce4windowing
Broadway patch, `docs/XFCE_DEPS_WASM.md`).

`wasm/xfce/patches/xfdesktop-37729c47-desktop-folder-error.patch`, applied
after it, fixes an upstream use-after-free that is not about Broadway:
`check_create_desktop_folder ()` (`src/xfdesktop-file-icon-model.c`) frees
the "could not create the desktop folder" `GError` and then emits the
model's `error` signal with it, so the "Desktop Folder Error" dialog showed
freed memory as its detail text. The patch frees it after the emission.
Still the same on xfdesktop master in November 2026.

`wasm/xfce/patches/xfdesktop-37729c47-accel-map-save.patch`, applied third,
changes when `accels.scm` is written. Upstream `accel_map_changed ()`
(`common/xfdesktop-keyboard-shortcuts.c`) saves the whole accel map on every
GtkAccelMap `changed` signal, and the managers connect their action entries
at startup one change at a time; `gtk_accel_map_save ()` then writes each
line with its own `write ()`. In the vibeOS session that was about 1000
WRITE requests to the page's file system per boot. The patch saves 1 s
after the last change of a burst (and at shutdown if a save is still
waiting), building the file in memory with the same header and lines as
GTK 3.24.53's `gtk_accel_map_save_fd ()` and writing it with one `write ()`.

`wasm/xfce/patches/xfdesktop-37729c47-settings-broadway-window.patch`,
applied last, is for xfdesktop-settings. Its Background tab tracks the
dialog's own XfwWindow, and `is_our_window ()`
(`settings/xfdesktop-background-settings.c`) matches it by XID on X11 and
by title on Wayland; any other windowing reaches `g_assert_not_reached ()`,
so on Broadway xfdesktop-settings aborted (exit status 134) on the first
window libxfce4windowing reported. The patch adds a Broadway branch: the
window whose XfwApplicationInstance pid is `getpid ()` and whose title is the
dialog's. Broadway has no XEmbed, so the dialog is never a GtkPlug there.
Broadway announces a window with its first toplevel message, which can come
before the client has published its title and its application id with the
pid, so a Broadway window that does not match yet is looked at again on its
`name-changed` and `class-changed` signals. broadwayd's list of windows can
also come in while the dialog is built, so the dialog can be in the
XfwScreen's list before `window-opened` is connected; on Broadway the patch
also looks at the windows the screen lists already, from an idle callback once
the tab's widgets exist.
With the window found the Background tab loads the backdrop folder twice in
a row, and the second load cancels the first; `xfdesktop_image_list_add_dir ()`
showed that cancellation as an "Unable to load images from folder" dialog, and
now skips `G_IO_ERROR_CANCELLED` as `cb_enumerator_file_ready ()` does.

## What needed X11, and the Broadway answer

| X11 feature in xfdesktop | Where | On Broadway |
| --- | --- | --- |
| `_XROOTPMAP_ID`, `ESETROOT_PMAP_ID`, `_XFCE_DESKTOP_WINDOW`, `XFDESKTOP_IMAGE_FILE_N` root window properties | `src/xfdesktop-x11.c` (built only with X11), called from `xfce-desktop.c` | Not built. Broadway has no root window and no other client that reads a root pixmap; the backdrop is the desktop window's own pixels. Same as upstream's Wayland build. |
| Desktop manager selection (`_NET_DESKTOP_MANAGER_S0`), waiting for the window manager | `xfdesktop-application.c` (X11 only) | Not built. Uniqueness comes from GApplication on the session bus (`org.xfce.xfdesktop`), as on Wayland. There is no window manager on Broadway. |
| Desktop window type | `gtk_window_set_type_hint (GDK_WINDOW_TYPE_HINT_DESKTOP)` (all backends) | Works: the vibeOS GDK Broadway patch publishes the type hint to broadwayd's toplevel registry (type hint 7 in the smoke), and broadwayd never raises or focuses a DESKTOP (or DOCK) window on a click (`broadway_toplevels_server_takes_click_focus ()`). |
| Keeping the desktop below other windows | `gdk_window_lower ()` in `xfce_desktop_realize ()` | Upstream GTK 3 Broadway cannot lower: `gdk_window_broadway_lower ()` is empty and the protocol has no lower request. The desktop stays below because it is mapped first (the page starts xfdesktop first, as a session does, and the programs it launches map after it) and because clicks never raise it. A window mapped before the desktop would stay below it. |
| Window placement on its monitor | `gtk_window_move ()` only on X11 | The patch adds the Broadway branch (above). |
| XRandR monitors | libxfce4windowing's X11 backend | libxfce4windowing's Broadway backend: one `XfwMonitor` per `GdkMonitor`, connector `Broadway-0`, so the backdrop properties are `/backdrop/screen0/monitorBroadway-0/workspace0/...`. |
| Scroll events forwarded to the window manager (workspace switching) | `create_desktop ()`, X11 only | Not connected; Broadway has one workspace (libxfce4windowing's dummy workspace manager). |
| Icon view container | `xfdesktop-icon-view-holder.c` | The patch's Broadway branch (above). |
| `xfdesktop-settings --socket-id` (XEmbed into the settings manager), X11 monitor chooser | `settings/` | `xfdesktop-settings` compiles and links with Meson but is not staged as a browser module. |

## Icons

The file icon view (`desktop-icons/style` 2, upstream's default) works:
`-Ddesktop-icons=true -Dfile-icons=true`, with libyaml for the icon
position store. GIO reads the module's own file system: Home
(`/home/xfce`), File System (`/`), Trash, and the entries of
`/home/xfce/Desktop` (upstream xfdesktop's `README.md` and `COPYING`, a
`Wallpapers` folder with the two backdrop PNGs, and the `xfce4-about.desktop`
launcher). Content types come from the shared-mime-info database staged at
`/usr/share/mime`, icons from Tango through `GtkIconTheme`. Window icons
(style 1) use the same libxfce4windowing window list the middle click menu
proves; they were not separately exercised.

What does not work, and why (no stand-ins were added for any of it):

- **No live updates of the desktop directory.** GLib on wasm32 has no local
  `GFileMonitor` backend (no inotify; GLib has no polling fallback for
  local files), so `g_file_monitor ()` returns NULL. Where xfdesktop does
  not check that it logs `g_signal_connect_data: assertion
  'G_TYPE_CHECK_INSTANCE (instance)' failed`: the desktop folder
  (`xfdesktop-file-icon-model.c:1166`), each directory icon
  (`xfdesktop-regular-file-icon.c:296`) and the backdrop image's directory
  (`xfdesktop-backdrop-cycler.c:656`); the other sites check for NULL. Files
  created through the desktop menu are written but not shown until a
  reload, and a backdrop image replaced on disk is not reloaded (a change
  of the xfconf property is, as the smoke shows). The fix belongs in GLib (a
  local file monitor for Emscripten), not in xfdesktop.
- **Trash**: `trash:///` needs gvfs (`Failed to load metadata for
  trash:///: Operation not supported`); the icon is shown, its count is
  not.
- **Removable volumes**: none are reported by GIO here, so no volume
  icons.
- **Thumbnails**: there is no tumbler service on the bus (`Thumbnailer
  failed calling GetFlavors`); icons are themed icons.
- **Opening files**: upstream xfdesktop opens a file icon (and runs a
  `.desktop` launcher on the desktop) only through the file manager's
  D-Bus interface, `org.xfce.FileManager` (`Launch`, `Execute`;
  `xfdesktop-file-utils.c`). No file manager is ported, so that name has
  no owner on the bus and the call fails: xfdesktop shows "The requested
  operation could not be completed" with
  `GDBus.Error:org.freedesktop.DBus.Error.ServiceUnknown: The name
  org.xfce.FileManager is unknown` (proven by the smoke). Programs from the
  menus do launch (Process runtime, below).
- **Icon positions** are written to the xfdesktop module's in-memory
  `/home/xfce/.config/xfce4/desktop/`; only xfconfd's store persists in
  IndexedDB, so positions reset on reload.
- **thunarx** and **libnotify** are disabled (not built for wasm32), and
  `-Dvideo-backdrop=false` (no GStreamer).

## What runs

```text
page (main thread)                          worker: xfdesktop.wasm, pid 100
  broadway.js <-> broadwayd.wasm              main () on a pthread (PROXY_TO_PTHREAD)
     ^  xfdesktop stream 0  <--------------->   Broadway stream 0: GDK display
     |  xfdesktop stream 1  <--------------->   Broadway stream 1: libxfce4windowing
     |  gtk-client stream 0 <-------+         worker: gtk-client.wasm, pid 101
  ProcKernel (proc-kernel.mjs)      +------->   launched by xfdesktop (xfce_spawn ())
     spawn, exit, inbox frames, D-Bus ports
  gdbus-wasm-bus (wasm:bus=session) <-------> GDBus of every process (xfconf, GApplication, session client)
  xfconfd.wasm (system channel xfce4-desktop.xml, user channel in IndexedDB)
  xfconf-query.wasm, one per command
```

- **Page** (`wasm/xfce/xfdesktop-wasm/www/index.html`,
  `xfdesktop-page.js`, the panel page's pattern): starts broadwayd through
  `broadway-split.js`, then the bus and xfconfd through
  `dbus-wasm-host.mjs`. xfconfd reads `xfce4-desktop.xml` as the system
  channel `/etc/xdg/xfce4/xfconf/xfce-perchannel-xml/xfce4-desktop.xml`
  (vibeOS defaults: last-image `xfce-verticals.png`, image-style 5 zoomed,
  icon style 2 files, and `last-settings-migration-version` 1, because the
  defaults are already in the current format; without it
  `xfdesktop_migrate_backdrop_settings ()` renames the old upstream
  `xfce-verticals.png` to the `.svg` that replaced it). User changes live
  in `/home/xfce/.config` and are synced to IndexedDB; `?fresh=1` deletes
  that store first. The page then creates the `ProcKernel` and spawns
  `xfdesktop` (pid 100) with a session environment (`HOME`, `USER` and
  `LOGNAME` xfce, `PATH=/usr/bin`, the XDG variables, `TMPDIR`,
  `FONTCONFIG_FILE`, `FONTCONFIG_PATH`, `DBUS_SESSION_BUS_ADDRESS`);
  `?g_debug=` and `?gtk_debug=` add `G_DEBUG` and `GTK_DEBUG`.
- **Process runtime**: the kernel and its worker script are
  `wasm/xfce/session-wasm/www/proc-kernel.mjs` and `proc-worker.js`, copied
  unchanged into the page. The program table is
  `{ xfdesktop: xfdesktop.js, gtk-client: gtk-client.js }`, both
  `display: true`: their worker comes from `broadway-split.js`'s spawn
  (the display adapter of the session and panel pages), which carries the
  Broadway streams and hands every other message (inbox, spawn, exit,
  D-Bus, output) to the kernel. D-Bus connections go through the kernel to
  the router (`dbus-connect`), and the bytes back through the process's
  inbox ring. `/usr/bin` in each module's file system holds one
  descriptor per program of the table, so garcon's `PATH` lookup lists
  exactly the entries that can run here; a name that is not in the table
  is ENOENT (WASI numbering, 44) from `ProcKernel.spawn ()`, which GLib
  reports as "Failed to execute child process ... (No such file or
  directory)".
- **xfdesktop.wasm**: Meson's own link of `src/xfdesktop.js`, relinked with
  the same command plus the browser flags, the process runtime
  (`vibeos-proc.o`, the patched `gspawn-posix.o` and musl's passwd and
  group lookup, inserted right after `-o`, so ahead of `libglib-2.0.a`;
  `-Wl,--wrap=exit` and `-Wl,--wrap=getpwuid,getpwnam,getpwent`;
  `vibeos-proc-poll.o` is left out, GLib's own `poll ()` serves xfdesktop),
  the vibeOS D-Bus transport (`gdbus-wasm-transport.o` and the patched
  `gdbusaddress.o`), the Broadway host archive in its CLIENT role,
  `self-dlfcn.o` with a table of 878 `*_get_type` functions
  (`wasm/xfce/self-dlsym`, for GtkBuilder), the data package and
  `-sINCOMING_MODULE_JS_API` with `mainScriptUrlOrBlob`, `thisProgram` and
  `onExit` (what `proc-worker.js` passes), then `wasm-opt -O2`. Meson's
  first link gets `--profiling-funcs` so that `gen-self-symbols.py` can
  read function names (xfdesktop's `buildtype=debugoptimized` links
  without `-g`).
- **gtk-client.wasm**: the broadway-wasm GTK demo program
  (`gtk-broadway-demo.o`, the same object as broadway-wasm's
  `gtk-client.wasm`: a window with an entry, a button and labels; `main ()`
  ends in `gtk_main ()` and returns when the window is destroyed), relinked
  by this build as a process: the same runtime objects and wraps,
  `-sPROXY_TO_PTHREAD` (so it runs the Broadway CLIENT role in pipe mode,
  like xfdesktop, and takes its bytes as `deliver` messages), `-sEXIT_RUNTIME`
  and its own small data package (fonts, `/etc/passwd`, `/etc/group`,
  `settings.ini`). Its pid, argv and environment come from the kernel, and
  its exit is reported to the kernel and, as a wait status, to xfdesktop.
- **Data package** (6.6 MB): DejaVu fonts and fontconfig, xfdesktop's
  installed data (session `.desktop` file, pixmaps, hicolor PNG icons), the
  two backdrops, garcon's `xfce-applications.menu` with its `.directory`
  files and the same application `.desktop` files as the panel page plus
  `vibeos-gtk-client.desktop` (`Exec=gtk-client --title "GTK demo
  window"`, Categories Development;GTK), the `/usr/bin` descriptors
  (`xfdesktop`, `gtk-client`; garcon lists only entries whose program is on
  `PATH`, so the Applications submenu holds one category, Development, with
  "GTK demo window"), `/etc/passwd` and `/etc/group` from
  `session-wasm/rootfs` (user `xfce`, uid 1000, home `/home/xfce`), Tango PNG
  icons at 16 to 32 px, shared-mime-info, GTK's GSettings schemas, and
  `/etc/xdg/gtk-3.0/settings.ini` selecting Tango.

The user database: with musl's lookup linked, `getpwuid_r ()` reads
`/etc/passwd` from the process's own file system instead of Emscripten's
stub (which answers ENOENT, so GLib names the user "somebody"). The smoke
does not show the user name anywhere; it is linked and staged as in the
session and panel pages, not separately checked here.

**Finding for the other XFCE pages:** GTK reads `settings.ini` from its
compiled-in sysconfdir
(`GTK_SYSCONFDIR` in `.parity/xfce-gtk3-build/gtk-build/config.h`, a build
host path that is not in any module's file system) and from each
`$XDG_CONFIG_DIRS` entry. A file at `/etc/gtk-3.0/settings.ini` is never
read: with it, xfdesktop's icon theme fell back to hicolor and GTK's
built-in resource icons (`GTK_DEBUG=icontheme` never scanned Tango, and
Home and README.md had no icon). `/etc/xdg/gtk-3.0/settings.ini` fixed it.
The xfce4-panel page stages `/etc/gtk-3.0/settings.ini`; its owner may want
to check the same.

## Commands

Inputs, in order (each script names what it needs and fails otherwise):

```sh
bash wasm/xfce/build-gtk3-broadway.sh
bash wasm/xfce/broadway-wasm/build-broadway-wasm.sh
bash wasm/xfce/build-xfce-deps.sh
bash wasm/xfce/dbus-wasm/build-dbus-wasm.sh
bash wasm/xfce/session-wasm/build-session-wasm.sh
bash wasm/xfce/xfdesktop-wasm/build-xfdesktop-wasm.sh
node wasm/xfce/xfdesktop-wasm/smoke-xfdesktop.mjs     # --keep leaves it running
```

The build clones the xfdesktop checkout if it is missing, checks every pin,
builds libyaml once into `.parity/xfdesktop-wasm/prefix` (marker file per
tarball SHA-256), then exports, patches, configures (`-Dx11=disabled
-Dwayland=disabled -Dbroadway=enabled -Ddesktop-menu=enabled
-Ddesktop-icons=true -Dfile-icons=true -Dthunarx=disabled
-Dnotifications=disabled -Dvideo-backdrop=false -Dtests=false`), builds
with `-j4`, installs into a `destdir` for the data, relinks xfdesktop,
links the gtk-client process and stages. A clean run takes about 40 s.
It needs `.parity/xfce-session-wasm/obj` from
`bash wasm/xfce/session-wasm/build-session-wasm.sh` (stage 2). The smoke serves
`.parity/xfdesktop-wasm/www` with cross-origin isolation on a free local
port, starts its own headless Playwright Chromium
(`~/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`) on CDP port
9420 (`XFDESKTOP_CDP_PORT` overrides it) with a profile at
`/tmp/vbxfd-<pid>`, and stops it and deletes the profile at the end. It
also serves the two backdrop PNGs under `/reference/` for its pixel
comparison only.

How the smoke decides: the desktop geometry, type hint, stacking, focus and
menus come from broadwayd's toplevel registry
(`broadway_wasm_toplevels_json ()`) and the DOM order of upstream
`broadway.js` canvases. The backdrop is checked on the desktop surface's
own canvas: 147 sample points in an area free of icons and windows are
compared with each reference PNG decoded by Chromium and drawn the way
`XFCE_BACKDROP_IMAGE_ZOOMED` places it (scaled to cover, centred); the
expected image must be within 12 per channel on average and the other one
at least three times as far. Icons are checked the same way per grid slot
(icon square and label band against the backdrop, and the empty slot after
them). Processes are checked from the kernel's own event list
(`kernel.events`: `spawn` with pid, parent and argv, `spawn-failed`,
`exit` with the status) and from the per-process log lines. The two error
dialogs are identified as new non-temporary toplevels of xfdesktop's
Broadway client; their text is in the screenshots
(`08-enoent-dialog.png`, `09-icon-launch-error.png`), not read by the
smoke. For the ENOENT check the smoke takes `gtk-client` out of the
kernel's table at run time (the descriptor stays in `/usr/bin`, so garcon
still lists the entry) and puts it back afterwards, the way the panel
smoke does with xfce4-about.

## Results

Build (`bash wasm/xfce/xfdesktop-wasm/build-xfdesktop-wasm.sh`, clean run):

```text
PASS pinned inputs: xfdesktop 37729c473382ac6bd406b5e0742d7558060e7d43 (xfdesktop-4.21.1), patch sha256=740dcbcc376c42336d439e24afd7fcb021586c8a61319c6701adfd430c084250
PASS libyaml 0.2.5 (sha256 c642ae9b75fee120b2d96c712538bd2cf283228d2337df2cf2988e3c02678ef4) static in /home/dev/src/vibeos/.parity/xfdesktop-wasm/prefix
INFO libxfce4session-client-1 4.21.2-dev (diagnostic build /home/dev/src/vibeos/.parity/xfce-deps/diagnostic/xfce4-session/build/meson-uninstalled)
PASS exported xfdesktop 37729c47 and applied xfdesktop-37729c47-broadway.patch
  meson: Run-time dependency libxfce4windowing-0 found: YES 4.20.7
  meson: Run-time dependency libxfce4session-client-1 found: YES 4.21.2-dev
  meson: Run-time dependency garcon-gtk3-1 found: YES 4.21.0
  meson: Run-time dependency gdk-broadway-3.0 found: YES 3.24.53
  meson: Run-time dependency yaml-0.1 found: YES 0.2.5
PASS configured xfdesktop with -Dbroadway=enabled -Dx11=disabled -Dwayland=disabled, desktop menu and file icons on
PASS built xfdesktop and xfdesktop-settings with Meson in 7 s (1 compiler warnings)
INFO the one compiler warning is upstream's own: xfdesktop-background-settings.c:1637 'toplevel' is used only in its ENABLE_X11 block
INFO data: backdrops xfce-verticals.png xfce-stripes.png from xfdesktop 8f5e2cb34f1258344cd3fe13d6b9301867a602d0; 8 application .desktop files; 3443 Tango PNG icons (tango-icon-theme 0.9.0-1); shared-mime-info 2.4-5+b2; Desktop: COPYING README.md Wallpapers xfce4-about.desktop ; /usr/bin: gtk-client xfdesktop ; /etc/passwd: xfce:0:/home/xfce
INFO self dlsym table: 878 functions matching [a-z0-9_]+_get_type with signature () -> i32
PASS linked xfdesktop.wasm for a Web Worker in 12 s: 18377526 bytes, -O2 14067612 bytes, data package 6559431 bytes
PASS linked gtk-client.wasm (broadway-wasm gtk-broadway-demo.o sha256=042461cbf1b04cb618e612b7083f644f4db3ce1d45824844030482a417753390) as a process in 14 s: 17469045 bytes, -O2 13205775 bytes
PASS staged /home/dev/src/vibeos/.parity/xfdesktop-wasm/www (entry index.html)
```

Chromium smoke (`node wasm/xfce/xfdesktop-wasm/smoke-xfdesktop.mjs`, also
written to `.parity/xfdesktop-wasm/smoke.txt`), the third of three
consecutive runs (all three: `PASS 18 checks`):

```text
PASS xfdesktop renders in Chromium (3029 ms): the process kernel started it as pid 100 (proc-worker.js, its Broadway streams through broadway-split.js); "Desktop" is a DESKTOP type toplevel (type hint 7) of Broadway client 1, 1200x800 at (0,0) covering the page; libxfce4windowing opened its second Broadway stream
PASS backdrop from xfconf /backdrop/screen0/monitorBroadway-0/workspace0/last-image = /usr/share/backgrounds/xfce/xfce-verticals.png (image-style 5, zoomed): 147 desktop canvas pixels differ from the pinned xfce-verticals.png by 0.04 per channel on average and from xfce-stripes.png by 67.09 (mean colour rgb(0,111,145))
PASS screenshot .parity/xfdesktop-wasm/screenshots/01-desktop.png
PASS file icon view (XFCE_DESKTOP_ICON_STYLE_FILES, GIO on the module's file system, Tango icons): 7 icons in the first column (Home, File System, Trash, About Xfce, README.md, COPYING, Wallpapers); per-slot difference from the backdrop, icon square / label: Home 86.9/14.3, File System 101.6/26.6, Trash 88.3/12.4, About Xfce 117.5/24.8, README.md 104.7/31.3, COPYING 106.3/21.8, Wallpapers 52.4/26.6; the empty slot below them 0
PASS a click selects the Home icon; screenshot .parity/xfdesktop-wasm/screenshots/02-icons-home-selected.png
PASS right click on the bare desktop opened xfdesktop's desktop menu: 161x240 popup at (895,367) of client 1 (Create Launcher..., Create Folder..., Arrange Desktop Icons, Desktop Settings..., Applications); screenshot .parity/xfdesktop-wasm/screenshots/03-desktop-menu.png
PASS Applications submenu (src/menu.c menu_populate (): garcon's xfce-applications.menu through GarconGtkMenu): 130x48 popup at (1042,563); screenshot .parity/xfdesktop-wasm/screenshots/04-applications-submenu.png
PASS garcon category submenu Development opened from the Applications submenu: 136x44 at (920,566) with the "GTK demo window" entry of vibeos-gtk-client.desktop (Exec=gtk-client --title "GTK demo window"); screenshot .parity/xfdesktop-wasm/screenshots/05-garcon-category.png
PASS launching from the menu: Applications > Development > GTK demo window ran xfce_spawn (), and the kernel started process 101 ["gtk-client","--title","GTK demo window"] (child of xfdesktop, pid 100) in a new worker (proc-worker.js, gtk-client.wasm with the process runtime); its window "GTK demo window" (Broadway client 3, a pipe stream of that process) is 412x289 at (14,17) above the desktop; screenshot .parity/xfdesktop-wasm/screenshots/06-menu-launch.png
PASS middle click opened the window list menu (src/windowlist.c, xfw_window_list_menu_new () on the libxfce4windowing Broadway backend): 136x68 at (895,596), "Workspace 0" with "GTK demo window" of process 101; screenshot .parity/xfdesktop-wasm/screenshots/07-window-list.png
PASS activating "GTK demo window" in the window list focused that window of process 101 (broadwayd: focused=true) and closed the menu
PASS a program missing from the kernel's table fails for real: with gtk-client taken out of the table, the menu item made the kernel answer -ENOENT to xfdesktop's spawn (event spawn-failed, parent 100), and garcon showed xfce_dialog_show_error () in xfdesktop: an untitled dialog 523x186 (Broadway client 1), "Failed to execute command" with GLib's "Failed to execute child process “gtk-client” (No such file or directory)"; screenshot .parity/xfdesktop-wasm/screenshots/08-enoent-dialog.png
PASS double click on the README.md icon: xfdesktop_file_utils_launch () called org.xfce.FileManager.Launch over the session bus, which has no file manager here, and xfdesktop showed its error dialog "Error" 661x183 ("The requested operation could not be completed" with the bus's error); no process was spawned; screenshot .parity/xfdesktop-wasm/screenshots/09-icon-launch-error.png
PASS closing "GTK demo window" (its client side close button) ended process 101: main () returned, the kernel reaped it with exit status 0 and sent its wait status to the parent xfdesktop (SIGCHLD frame), and broadwayd dropped the window; screenshot .parity/xfdesktop-wasm/screenshots/09b-after-exit.png
PASS xfconf-query -c xfce4-desktop -p /backdrop/screen0/monitorBroadway-0/workspace0/last-image -s /usr/share/backgrounds/xfce/xfce-stripes.png (separate wasm module, D-Bus to xfconfd) changed the live desktop in 1092 ms: the canvas now differs from xfce-stripes.png by 0.01 and from xfce-verticals.png by 67.05 (mean colour rgb(40,170,247)); screenshot .parity/xfdesktop-wasm/screenshots/10-xfconf-backdrop.png
PASS xfconfd wrote /home/xfce/.config/xfce4/xfconf/xfce-perchannel-xml/xfce4-desktop.xml with last-image /usr/share/backgrounds/xfce/xfce-stripes.png after 3792 ms and the page synced it to IndexedDB
PASS reload (2523 ms): the kernel, xfdesktop, the bus and xfconfd started again; /backdrop/screen0/monitorBroadway-0/workspace0/last-image is still /usr/share/backgrounds/xfce/xfce-stripes.png (xfconfd's IndexedDB store) and the desktop canvas differs from xfce-stripes.png by 0.01 (from xfce-verticals.png by 67.05); screenshot .parity/xfdesktop-wasm/screenshots/11-reload.png
PASS no uncaught page exceptions and no vibeos-host or vibeos-desktop FAIL lines in either page load
PASS 18 checks
```

Not exercised: the desktop menu's file actions (Create Launcher, Create
Folder; they spawn `xfce-desktop-item-edit` or write through GIO),
"Desktop Settings..." (`xfdesktop-settings` is built but not in the
kernel's table, so it would fail with ENOENT like any program outside it),
and file icon activation with a file manager present (none is ported).

### Log lines that remain, and why

From `.parity/xfdesktop-wasm/browser-log.txt`, once per page load:

- `Failed to connect to session manager: ... org.xfce.SessionManager is
  unknown`: no xfce4-session on this page; upstream's behaviour without a
  session.
- `xfdesktop_backdrop_render: assertion 'width > 0' failed`: the first
  render request comes before broadway.js has told broadwayd the page
  size, while the `GdkMonitor` (and so the `XfwMonitor`) is still 0x0. The
  monitor update that follows renders the backdrop.
- `invalid (NULL) pointer instance` with `g_signal_connect_data:
  assertion 'G_TYPE_CHECK_INSTANCE (instance)' failed`, four pairs at
  startup and one more each time the backdrop image changes: the unchecked
  `g_file_monitor ()` results (Icons, above).
- `Thumbnailer failed calling GetFlavors`, `Failed to load metadata for
  trash:///`: no tumbler, no gvfs (Icons, above).
- `Failed to get system bus: Unable to create socket`: xfce-desktop.c
  `set_accountsservice_user_bg ()` reports the primary monitor's backdrop
  to AccountsService on the system bus, which does not exist here.
- `GModule-CRITICAL ... g_module_symbol` and `g_module_close` from
  `gtk-client[101]`, once at its start: GTK's `gtkmodules.c:585` opens the
  program itself (`g_module_open (NULL, 0)`) to look for GTK 2 symbols,
  which fails without a dynamic loader; the broadway-wasm and panel pages
  print the same for their demo client. xfdesktop links `self-dlfcn.o` and
  does not.

## vibeOS integration

The page is standalone under `.parity/`; it is not part of `npm run build`
or `src/dom`. For a later integration:

- www path: `.parity/xfdesktop-wasm/www` (staged by the build, 47 MB)
- entry HTML: `index.html` (`?fresh=1` resets the xfconf store). It needs
  cross-origin isolation
  (`Cross-Origin-Opener-Policy: same-origin`,
  `Cross-Origin-Embedder-Policy: require-corp`).
- page API: `window.vibeosDesktop.xfconfQuery (args)`,
  `.toplevels ()`, `.kernel` (the `ProcKernel`: `programs`, `events`,
  `spawn ()`), `.processes.xfdesktop` (its pid), `.processes.xfconfd`.

xfdesktop, the panel and later XFCE programs should share one broadwayd,
one bus, one xfconfd and one process kernel; this page and the panel page
each start their own.

## Files

- `wasm/xfce/patches/xfdesktop-37729c47-broadway.patch`: the Broadway patch.
- `wasm/xfce/patches/xfdesktop-37729c47-desktop-folder-error.patch`: the
  desktop folder error use-after-free fix.
- `wasm/xfce/patches/xfdesktop-37729c47-accel-map-save.patch`: one accel map
  save per burst of changes, in one write.
- `wasm/xfce/xfdesktop-wasm/build-xfdesktop-wasm.sh`: libyaml, xfdesktop,
  data package, browser relink with the process runtime, the gtk-client
  process and page staging.
- `wasm/xfce/xfdesktop-wasm/smoke-xfdesktop.mjs`: the Chromium proof.
- `wasm/xfce/xfdesktop-wasm/www/index.html`, `xfdesktop-page.js`,
  `xfce4-desktop.xml`: the page and the system channel defaults.
- `xfce-demo/upstream/xfdesktop`: the upstream clone at `xfdesktop-4.21.1`.

Outputs under `.parity/xfdesktop-wasm/`: `www/`, `prefix/` (libyaml),
`sources/`, `src/`, `build/`, `destdir/`, `rootfs/`, `gtk-client-rootfs/`,
`logs/`, `screenshots/01-desktop.png` to `11-reload.png`, `smoke.txt`,
`smoke-stdout.txt`, `browser-log.txt`; about 117 MB in all.
