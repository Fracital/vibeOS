# Upstream xfce4-appfinder live in the browser

Status: November 23, 2026. Upstream xfce4-appfinder 4.21.1 (commit
`1ce6be94`) builds for wasm32 with Emscripten 7.0.1 against GTK 3.24.53
Broadway, libxfce4ui 4.21.9, xfconf 4.21.2 and garcon 4.21.0, and runs
**live in Chromium** under the vibeOS process kernel of the xfce4-session
port: broadwayd and upstream `broadway.js` on the page, the D-Bus session
bus and upstream xfconfd as page modules, and xfce4-appfinder plus every
program it starts as processes, one Web Worker and one wasm module instance
each. Both windows render, typing filters garcon's entries, categories and
favorites work, launching an entry starts a real worker process, an entry
whose program is not in the process table fails through appfinder's own
error path, and the xfconf channel, the command history and the favorites
survive a reload. 14 Chromium checks, all PASS.

Everything is upstream code. xfce4-appfinder needs **no patch**. The
additions are the vibeOS process runtime and hosts it links (documented in
`docs/XFCE_SESSION_WASM.md`, `docs/XFCE_BROADWAY_BROWSER.md`,
`docs/XFCE_DBUS_WASM.md`, `docs/XFCE_PANEL_WASM.md`), compiled here from
their read-only sources, and one link flag (below). No empty `.pc` files,
no stub symbols, no no-op APIs.

## Source pins

| Input | Pin |
| --- | --- |
| xfce4-appfinder | tag `xfce4-appfinder-4.21.1`, commit `1ce6be94d8bc0abdd8fd565a55133a1be90496b8`, cloned from `https://gitlab.xfce.org/xfce/xfce4-appfinder.git` into `xfce-demo/upstream/xfce4-appfinder`, exported with `git archive` |
| GLib 2.86.0 `glib/gspawn-posix.c` | input sha256 `f89484aa...`, patched with `wasm/xfce/session-wasm/patches/glib-2.86.0-gspawn-wasm.patch` (sha256 `55cddece72b2297efc383c6c7e4bdbc7b8ab0f766e57065c3216a00c0eb2c25a`), result sha256 `e43a9616...`, compiled with the exact command of the GLib build |
| upstream `gdk/broadway/broadway.js`, `rawinflate.min.js` | sha256 `736e9237...`, `eecc22ba...`, as in the panel page |
| Tango icon theme, DejaVu fonts | data from the build host's Debian packages (`tango-icon-theme 0.9.0-1`), printed by the build |
| `xfce4-about.desktop` | from the pinned `libxfce4ui-4.21.9.tar.xz` of `build-xfce-deps.sh` |

4.21.1 asks for `libxfce4ui-2 >= 4.21.0`, `glib >= 2.72`, `gtk+-3.0 >=
3.24` and `garcon-1`/`libxfconf-0`/`libxfce4util-1.0 >= 4.18`, all in the
shared prefix.

## Why no patch

The Meson build has no backend options: it needs GTK, not a GDK backend.
The program's only X11 use is the desktop item editor's `--xid`
(`appfinder-window.c:39`), already behind `GDK_WINDOWING_X11`, which the
Broadway-only GTK does not define. Everything else is GTK, GIO, garcon,
libxfce4ui and xfconf.

## The one link flag

GtkBuilder resolves `<object class="XfceTitledDialog">` in
`appfinder-preferences.glade` by calling `xfce_titled_dialog_get_type ()`,
which it finds with `dlsym ()` on the program itself. With libxfce4ui as a
shared library that lookup finds the library's export. In a static wasm link
the linker drops every function the program does not call, and appfinder
references `xfce_titled_dialog_get_type ()` only in a debug assertion, so
the first Preferences click failed (`gtk_builder_add_from_resource ()`
returned an error, every widget lookup was NULL). The build reads the class
names of the program's `.glade` files, and for every class outside GTK
(only `XfceTitledDialog` at this commit) links with
`-Wl,--undefined=<type>_get_type -Wl,--export=<type>_get_type`: the function
is kept exactly as the shared library would export it, and the self dlsym
table of `wasm/xfce/self-dlsym` (848 `*_get_type` functions) finds it.
GTK's own classes are already linked through GTK.

## What runs

```text
page (main thread)                            workers (proc-kernel.mjs, one per process)
  broadway.js <-> broadwayd.wasm                xfce4-appfinder.wasm  pid 100, D-Bus service
  gdbus-wasm-bus (wasm:bus=session) <--------->   org.xfce.Appfinder, GTK on Broadway
  xfconfd.wasm (channel xfce4-appfinder, IDB)   xfce4-appfinder.wasm  pid 102, 103 (second
  xfconf-query.wasm, one per command              invocations: OpenWindow over D-Bus, exit 0)
  IndexedDB store of the shared home files      gtk-client.wasm       pid 101, 104 (launched
                                                  by appfinder, parent 100)
```

- **Page** (`wasm/xfce/appfinder-wasm/www/index.html`, `appfinder-page.mjs`):
  starts broadwayd through `broadway-split.js`, the bus and xfconfd through
  `dbus-wasm-host.mjs` (xfconfd's `~/.config` mounted on IDBFS), then the
  process kernel of `wasm/xfce/session-wasm/www/proc-kernel.mjs` (copied,
  not edited) with the session page's display adapter, and spawns
  `xfce4-appfinder`. `window.vibeosAppfinder.spawn (argv)` starts another
  process, `.xfconfQuery (args)` runs xfconf-query, `.toplevels ()` reads
  broadwayd's registry. `?fresh=1` deletes both IndexedDB stores first;
  `?args=a,b` passes arguments to the first appfinder; `?g_debug=`,
  `?gtk_debug=` reach every process.
- **Process table**: `xfce4-appfinder`, `xfrun4` (upstream installs it as a
  symlink to xfce4-appfinder; it starts collapsed) and `gtk-client`.
- **xfce4-appfinder.wasm**: Meson's own link of `src/xfce4-appfinder.js`
  relinked with `-sPROXY_TO_PTHREAD`, the Broadway host in its CLIENT role,
  `vibeos-proc.o`, the patched `gspawn-posix.o`, musl's passwd and group
  lookup (`/etc/passwd` names the user `xfce`), the D-Bus transport objects
  of `.parity/dbus-wasm`, `self-dlfcn.o` with its `*_get_type` table, and the
  data package, then `wasm-opt -O2`.
- **gtk-client.wasm**: `wasm/xfce/broadway-wasm/gtk-broadway-demo.c` (the
  GTK demo program of the other pages) linked the same way as a process,
  so it has a pid, a parent and an exit status. It is what the staged
  "GTK demo window" entry runs (`Exec=gtk-client --title "GTK demo
  window"`).
- **Data package** (5.7 MB): DejaVu Sans, Sans Bold and Sans Mono with
  fontconfig; Tango PNG icons 16 to 48 px and appfinder's own
  `org.xfce.appfinder` PNGs with icon caches; `/etc/xdg/gtk-3.0/settings.ini`
  (Tango); GTK's GSettings schemas; `/etc/passwd`, `/etc/group`; garcon's
  `xfce-applications.menu` and category `.directory` files; the
  `.desktop` files `xfce4-appfinder.desktop` and `xfce4-run.desktop` (built
  by Meson from upstream), `vibeos-gtk-client.desktop` and libxfce4ui's
  `xfce4-about.desktop`; `/usr/bin` descriptors for `xfce4-appfinder`,
  `gtk-client` and `xfce4-about`, and the `xfrun4` symlink. garcon hides an
  entry whose program is not on `PATH`, so each listed entry has a
  descriptor. `xfce4-about` has one but no module on this page: it is the
  installed program whose start fails.

### Launching, and its failure

Activating an entry runs upstream `xfce_appfinder_model_execute ()` ->
libxfce4ui `xfce_spawn ()` -> `g_spawn_async ()` -> the patched
`gspawn-posix.c` -> `vibeos_proc_spawn ()`; the kernel resolves the program
name against its table and starts the module in a new worker as a child of
appfinder (libxfce4ui's child watch then sees its exit). A typed command
takes `xfce_appfinder_window_execute_command ()` to the same place. When the
name is not in the table the kernel answers `ENOENT`, exactly as `exec ()`
of a missing binary, and GLib reports "Failed to execute child process
“xfce4-about” (No such file or directory)". appfinder shows that through its
own path: the `dialog-error` icon on the entry with the message as tooltip,
"failed to execute" on stderr, the window stays open, and a failed typed
command is not saved to the history.

### Where appfinder keeps its state, and how it persists

| State | Upstream location | Persistence here |
| --- | --- | --- |
| window size, pane position, `/hide-category-pane`, view options, custom actions | xfconf channel `xfce4-appfinder` | xfconfd's IDBFS mount (`~/.config` of the xfconfd module) |
| command history | `$XDG_CACHE_HOME/xfce4/appfinder/history` | appfinder's own file system; the kernel collects it |
| frecency (recently used) | `$XDG_CACHE_HOME/xfce4/appfinder/frecency` | same |
| favorites (bookmarks until 4.20) | `$XDG_CONFIG_HOME/xfce4/appfinder/favorites` | same |

The kernel shares files under the home directory between processes as
copies (`docs/XFCE_SESSION_WASM.md`, "Processes"). The page asks the running
appfinder for its changed files once a second (`kernel.collect ()`, answered
by the worker thread, which `-sPROXY_TO_PTHREAD` keeps free), and every
process hands its changes over before a spawn and at exit. The page keeps
the kernel's copy in one IndexedDB record (`vibeos-appfinder-home`) and
loads it before the first spawn, so after a reload appfinder starts with
the files it wrote.

## Commands

```sh
bash wasm/xfce/build-gtk3-broadway.sh              # inputs, as for the panel
bash wasm/xfce/broadway-wasm/build-broadway-wasm.sh
bash wasm/xfce/build-xfce-deps.sh
bash wasm/xfce/dbus-wasm/build-dbus-wasm.sh
bash wasm/xfce/appfinder-wasm/build-appfinder-wasm.sh   # clones the checkout if missing
node wasm/xfce/appfinder-wasm/smoke-appfinder.mjs      # --keep leaves it running
```

A clean build takes about 40 s (Meson `-j4` in 3 s, a names link, two
browser links and `wasm-opt -O2`). The smoke serves
`.parity/appfinder-wasm/www` with cross-origin isolation on a free local
port, starts its own headless Playwright Chromium
(`~/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`) on CDP port
9427 (`APPFINDER_CDP_PORT` overrides it) with a profile at
`/tmp/vbaf-<pid>`, and stops it and deletes the profile at the end. Its
checks read broadwayd's toplevel registry, the pixels broadway.js drew
(rows of icon pixels in the item and category columns, red pixels of the
entry's error icon), the kernel's spawn and exit events, the shared home
files, xfconf-query and the programs' log. Input is real mouse and keyboard
events.

## Results

Build (`.parity/appfinder-wasm/build-output.txt`):

```text
PASS pinned inputs: xfce4-appfinder 1ce6be94d8bc0abdd8fd565a55133a1be90496b8 (xfce4-appfinder-4.21.1), no patch; gspawn patch sha256=3b9555b9e08baa3feb8d800b98bee1bf4853d8981e9b94bc0fc348e33aeeab18
PASS exported xfce4-appfinder 1ce6be94
  meson: Run-time dependency gtk+-3.0 found: YES 3.24.53
  meson: Run-time dependency libxfce4ui-2 found: YES 4.21.9
  meson: Run-time dependency libxfce4util-1.0 found: YES 4.21.0
  meson: Run-time dependency garcon-1 found: YES 4.21.0
  meson: Run-time dependency libxfconf-0 found: YES 4.21.2
PASS configured xfce4-appfinder (no backend options upstream: GTK only)
PASS built src/xfce4-appfinder.js with Meson in 2 s (0 compiler warnings)
PASS process runtime: vibeos-proc.c, GLib 2.86.0 gspawn-posix.c with glib-2.86.0-gspawn-wasm.patch (result 193fd81256daf93e44cd7e83b1d80bd79a67dc63632bfb727cedb30618e00958), musl passwd/group lookup
INFO GtkBuilder classes outside GTK in the UI files, kept (linked and exported, as libxfce4ui.so exports them) for the self dlsym table: xfce_titled_dialog_get_type
PASS linked xfce4-appfinder.wasm for a Web Worker in 14 s: 17855674 bytes, -O2 13634508 bytes, data package 5706361 bytes; self dlsym table: 848 functions matching [a-z0-9_]+_get_type with signature () -> i32
PASS linked gtk-client.wasm (wasm/xfce/broadway-wasm/gtk-broadway-demo.c as a process) in 13 s: 17469045 bytes, -O2 13205775 bytes
PASS staged /home/dev/src/vibeos/.parity/appfinder-wasm/www (50M, entry index.html)
```

Chromium smoke: `.parity/appfinder-wasm/smoke.txt` (14 PASS: expanded
window, typing filter, launch, D-Bus reopen, failure path, categories
through Preferences, favorites, collapsed window, failing and working typed
commands, xfconfd save, reload persistence, log) and screenshots
`01-expanded.png` to `10-reload-history.png` in
`.parity/appfinder-wasm/screenshots/`.

### Log lines that remain, and why

- `Unknown DBus error: GDBus.Error:org.freedesktop.DBus.Error.ServiceUnknown:
  The name org.xfce.Appfinder is unknown`, once, from the first appfinder:
  it asks a running instance first with `G_DBUS_CALL_FLAGS_NO_AUTO_START`
  and expects `NameHasNoOwner`, which dbus-daemon sends for that case.
  GLib's `GDBusDaemon` (the bus module) answers every call to an unowned
  name with `ServiceUnknown` (`gdbusdaemon.c:1421`). appfinder then does
  what it does on `NameHasNoOwner`: it becomes the service.
- `gtk_icon_info_load_symbolic_for_context: assertion 'icon_info != NULL'`
  with `g_object_unref: assertion 'G_IS_OBJECT (object)'`, one pair per
  load of `system-run-symbolic` (the icon of command history items):
  `xfce_appfinder_model_load_pixbuf ()` looks the name up with
  `GTK_ICON_LOOKUP_FORCE_SYMBOLIC` and uses the result without a NULL
  check. There is no symbolic icon theme here (Adwaita's symbolic icons are
  SVG and the wasm gdk-pixbuf has no SVG loader), so history items show
  GTK's missing-image fallback.
- `Could not load a pixbuf from .../check-symbolic.svg`: the same missing
  SVG loader, for GTK's check mark in the Preferences dialog.
- `xfconf-WARNING: Failed to set property "xfce4-appfinder::/actions":
  Operation was cancelled`: opening Preferences, upstream's
  `xfce_appfinder_actions_get ()` saves its default custom actions and the
  dialog's first refresh cancels that call; the actions arrive with the
  next write (they are in the saved channel).

## Not covered

- "Edit" in the item menu runs `xfce-desktop-item-edit` (exo), which is
  not built for wasm32; by upstream's code path the spawn fails into
  appfinder's "Failed to launch desktop item editor" dialog (not exercised
  by the smoke).
- Custom actions that run `xfce-open` (file manager, man page, web search)
  need programs that are not modules on this page; they fail the same way
  as `xfce4-terminal` above.
- The Preferences dialog (440x757) is taller than the smoke's 800 px page
  minus its (100,100) position, so its Help and Close buttons are below the
  page; the smoke closes it with the title bar button.

## vibeOS integration

The page is standalone under `.parity/`; it is not part of `npm run build`
or `src/dom`.

- www path: `.parity/appfinder-wasm/www` (50 MB, staged by the build)
- entry HTML: `index.html` (`?fresh=1`, `?args=--collapsed` for the run
  dialog). It needs cross-origin isolation
  (`Cross-Origin-Opener-Policy: same-origin`,
  `Cross-Origin-Embedder-Policy: require-corp`).
- page API: `window.vibeosAppfinder.spawn (argv)`, `.xfconfQuery (args)`,
  `.toplevels ()`, `.kernel`, `.services.xfconfd`.

In a shared session appfinder would join the one broadwayd, bus, xfconfd
and kernel, and its program table would be the session's.

## Filling the frame (`?fill=1`)

vibeOS opens this page as `index.html?fill=1`. The page then adds
`VIBEOS_FILL_FRAME=1` to the session environment and gives the page
Adwaita's window background (`#f6f5f4`). `xfce4-appfinder.wasm` links
`wasm/xfce/session-wasm/proc/vibeos-gtk-frame.c` with
`-Wl,--wrap=gtk_init,--wrap=gtk_init_check,--wrap=gtk_init_with_args`
(step 2 of `build-appfinder-wasm.sh` compiles it; `gtk-client` is not
linked with it). appfinder calls `gtk_init_with_args ()`; the wrapper then
installs the hook and removes the variable, so what appfinder launches
(GTK demo window) starts with the old behavior. The appfinder window is
undecorated and maximized before it is realized, at (0,0) over the frame,
and follows the frame's size; the Preferences dialog keeps its titlebar
and floats. Without `?fill=1` nothing changes; the standalone smoke does
not pass it. The design is in `docs/NATIVE_INTEGRATION.md`, "Filling the
frame".

The fill is for the expanded window that vibeOS opens. In collapsed mode
(`?args=--collapsed`) appfinder's own `window-state-event` handler
(`appfinder-window.c`) unmaximizes the window and resizes it, so with
`?fill=1` that window would be undecorated but not fill the frame; vibeOS
does not open it that way.

Checked on 2026-11-23: rebuilt with the full script (exit 0); the
standalone smoke without `?fill=1` passed (14 PASS, exit 0).

## Files

- `wasm/xfce/appfinder-wasm/build-appfinder-wasm.sh`: build, runtime
  objects, data package, browser links and page staging.
- `wasm/xfce/appfinder-wasm/www/index.html`, `appfinder-page.mjs`: the page.
- `wasm/xfce/appfinder-wasm/smoke-appfinder.mjs`: the Chromium proof.
- `xfce-demo/upstream/xfce4-appfinder`: the upstream clone at
  `xfce4-appfinder-4.21.1`.

Outputs under `.parity/appfinder-wasm/` (85 MB in all): `www/`, `src/`,
`build/`, `rootfs/`, `obj/`, `glib-patched/`, `logs/`, `screenshots/`,
`smoke.txt`, `smoke-stdout.txt`, `browser-log.txt`, `build-output.txt`.
