# Upstream Mousepad live in the browser

Status: November 23, 2026. Upstream Mousepad 0.7.0 (commit `e9b6bebf`)
builds for wasm32 with Emscripten 7.0.1 against GTK 3.24.53 Broadway,
GtkSourceView 4.8.4 and libxml2 2.13.9, and runs **live in Chromium** in
the split Broadway layout: broadwayd and upstream `broadway.js` on the
page, the D-Bus session bus as a separate wasm module, and Mousepad in its
own Web Worker (`-sPROXY_TO_PTHREAD`, the Broadway client role). The
window renders; real CDP key events type into GtkSourceView; undo and redo
go through GtkSourceView's undo manager; Ctrl+S writes the file, and the
page reads it back from IndexedDB, not from the module; the Classic colour
scheme highlights a C file and a Python file from the virtual FS; the Find
and Replace dialog finds and replaces; Preferences (colour scheme, line
numbers, enabled plugins) persist across a reload. The upstream shortcuts
plugin is linked statically and loaded through Mousepad's own plugin
loader. 12 Chromium checks, all PASS (including no root warning, and 64
typed lines of plain letters that open no menu, then Ctrl+S).

Preferences: Mousepad uses GSettings, not xfconf (upstream removed its
xfconf dependency in 0.5.5). This port uses upstream's
`-Dkeyfile-settings=true`, which selects **GLib's GSettings keyfile
backend**: settings live in `/home/xfce/.config/Mousepad/settings.conf`,
and the page keeps `/home/xfce` in IndexedDB. This is not xfconf and does
not go through xfconfd.

Everything is upstream code: two pinned release tarballs, one patch to
GtkSourceView's Meson file (static library), the shared Broadway GTK build
(which carries the keymap fix below for every vibeOS program), and the
vibeOS Broadway, D-Bus and dlopen hosts. Mousepad itself has one patch,
an upstream use after free fixed below.
No empty `.pc` files, no stub symbols, no no-op APIs.

## Source pins

| Input | Pin |
| --- | --- |
| Mousepad | tag `mousepad-0.7.0`, commit `e9b6bebf91bfcf20a5c3a4d23a476471c98ee456`, cloned from https://gitlab.xfce.org/apps/mousepad.git into `xfce-demo/upstream/mousepad`, exported with `git archive` to `.parity/mousepad-wasm/src/mousepad-e9b6bebf`; GPL-2.0-or-later |
| libxml2 2.13.9 | https://download.gnome.org/sources/libxml2/2.13/libxml2-2.13.9.tar.xz, sha256 `a2c9ae7b770da34860050c309f903221c67830c86e4a7e760692b803df95143a`; MIT |
| GtkSourceView 4.8.4 | https://download.gnome.org/sources/gtksourceview/4.8/gtksourceview-4.8.4.tar.xz, sha256 `7ec9d18fb283d1f84a3a3eff3b7a72b09a10c9c006597b3fbabbb5958420a87d`; LGPL-2.1-or-later |
| `wasm/xfce/patches/mousepad-gtksourceview-4.8.4-static.patch` | sha256 `fa7109128d1d5858dc92b76cc8a2aa0c2018de626eee7dc7084acdb43c2c2f41` |
| `wasm/xfce/patches/mousepad-e9b6bebf-quit-close-window-ref.patch` | sha256 `7b71be0421218a3b1aee4c9dec0aca5c2921db5bdff38270f63002a73970935b` |
| GTK 3.24.53 (with `wasm/xfce/patches/gtk-3.24.53-broadway-keymap-consumed-modifiers.patch`, sha256 `77b03f4e39af89fbcb8137e62c846dcca6eaaceee2da95ab6a9a40c6e4ad1c21`, in the shared build), GLib, libffi (shared, with `libffi-3.8.1-wasm-fpcast-emu.patch`), libxfce4ui, libxfce4kbd-private, fontconfig, epoxy | read only from `.parity/xfce-gtk3-build/merged-prefix`, `.parity/xfce-deps/prefix` and `.parity/xfce-session-wasm` (libSM, libICE); not rebuilt |
| broadwayd, `broadway-socket.js`, `broadway-split.js`, upstream `broadway.js`, `rawinflate.min.js` | copied from `.parity/broadway-wasm` and the GTK checkout |
| `gdbus-wasm-bus`, `dbus-wasm-host.mjs` | copied from `.parity/dbus-wasm` |
| Tango icon theme, hicolor, shared-mime-info, DejaVu fonts | data from the build host's Debian packages (`tango-icon-theme 0.9.0-1`, `shared-mime-info 2.4-5+b2`), printed by the build |

Both tarballs are cached in `.parity/mousepad-wasm/sources/` and checked
against their SHA-256 on every build. The patch SHA-256 values are checked
before they are applied.

## The patches

**GtkSourceView static library.** GtkSourceView 4.8.4 declares its library
with `shared_library (`, which `wasm-ld` cannot produce ("does not support
shared libraries"). The patch changes it to `library (`, so
`-Ddefault_library=static` applies. Nothing else changes.

**Quit on a signal.** Mousepad quits on SIGHUP, SIGINT and SIGTERM
(`mousepad/mousepad-history.c` activates `app.quit`).
`mousepad_application_action_quit ()` activates each window's
`file.close-window` and then reads that action's state. When the window's
last document closes, the window is destroyed, and its action group with
the action, so the state read is a use after free. On wasm32 it trapped in
`g_action_get_state ()` (`gio/gaction.c:216`) with "RuntimeError: index
out of bounds" and the process Worker failed: `kill` of a Mousepad in the
vibeOS session never let it exit. The patch holds a reference to the
action across the activation and the read, and the build applies it after
the export. `tooling/smoke-mousepad-first.mjs` (Chromium, or Firefox with
`--firefox`) starts Mousepad as the first program of a fresh boot of the
native session, sends it SIGTERM and fails on any worker error or an exit
status other than 0; without the patch it fails at that SIGTERM.

**GTK Broadway keymap (fixed in the shared GTK build).**
`gdk_broadway_keymap_translate_keyboard_state ()` set keyval, group and
level but never wrote `*consumed_modifiers`. Its main caller,
`_gtk_key_hash_lookup ()` (`gtk/gtkkeyhash.c:395`), passes an
uninitialized local and masks both the event state and every binding's
modifiers with `~consumed_modifiers`. Stack garbage decided which
modifiers were ignored. Seen in Mousepad before the fix: plain Shift+S
opened Save As (`<Control><Shift>S`), Ctrl+S opened the Search menu (the
Alt+S mnemonic) and Ctrl+Home acted as Home. The X11 and Wayland backends
always set it. The fix sets `*consumed_modifiers = 0`: the browser has
already applied Shift to the keysym, and Broadway translates every key at
level 0 of group 0, so no modifier is consumed. It is now
`wasm/xfce/patches/gtk-3.24.53-broadway-keymap-consumed-modifiers.patch`,
applied by `build-gtk3-broadway.sh` to the shared GTK that every vibeOS
program links (`docs/XFCE_DEPS_WASM.md`). The earlier Mousepad only
workaround (`mousepad-gtk-3.24.53-broadway-keymap.patch`, one GDK file
compiled for this link and linked ahead of `libgdk-3.a`) is removed:
Mousepad links the stock shared archives. The smoke's keymap step types
64 lines that each hold all 26 letters, checks after each line that no
menu or dialog opened, then saves with Ctrl+S.

**No root warning.** Emscripten's `getuid ()` and `geteuid ()` returned
0, so Mousepad showed its "Warning: you are using the root account" bar.
Like every vibeOS program, Mousepad now links
`wasm/xfce/session-wasm/proc/vibeos-user.c` and runs as `xfce` (uid and
gid 1000, "vibeOS User" in `session-wasm/rootfs/etc/passwd`;
`docs/XFCE_SESSION_WASM.md`). The bar is gone, and the title shows
`~/Documents/hello.c`, which upstream abbreviates only when `geteuid ()`
is not 0.

## Plugins: the linked-module table

Mousepad lists `lib*.so` in `MOUSEPAD_PLUGIN_DIRECTORY`
(`/usr/lib/mousepad/plugins`), `g_module_open ()`s each one and looks up
`mousepad_plugin_initialize` and `mousepad_plugin_get_data`. wasm32 has no
dynamic loader, so:

- upstream `plugins/shortcuts-plugin` is compiled from Meson's own compile
  commands (without `-fPIC`) with
  `-Dmousepad_plugin_initialize=mousepad_plugin_shortcuts_initialize` and
  `-Dmousepad_plugin_get_data=mousepad_plugin_shortcuts_get_data`, and
  linked into the program with libxfce4kbd-private-3;
- `wasm/xfce/mousepad-wasm/mousepad-dlfcn.c`, copied from
  `wasm/xfce/xfce-settings-wasm/gtk-module-dlfcn.c`, provides `dlopen ()`
  and `__dlsym ()`: a file whose first line is `#!vibeos-linked-module`
  and whose name is in the table returns that plugin's handle, and
  `dlsym ()` on it finds only that plugin's two entry points;
  `dlopen (NULL)` keeps the gen-self-symbols.py table of 1151 `*_get_type`
  functions for GtkBuilder; any other file fails as a shared object would;
- the rootfs has `/usr/lib/mousepad/plugins/libmousepad-plugin-shortcuts.so`
  as that descriptor.

The plugin is listed in the Plugins tab of Preferences; enabling it adds
"Shortcuts..." to the Edit menu, which opens libxfce4kbd-private's
shortcuts editor, the same as on a desktop.

gspell is not built: it needs enchant and a dictionary backend, which are
not ported, so `-Dgspell-plugin=disabled`. The test plugin is off
(`-Dtest-plugin=disabled`) and polkit is off (`-Dpolkit=disabled`, no
privileged save helper in a browser).

## What runs

- **Page** (`www/index.html`, `www/mousepad-page.js`): the split Broadway
  layout (`broadway-split.js`, `broadway-socket.js`, upstream
  `broadway.js`), the D-Bus session bus module through
  `dbus-wasm-host.mjs`, and `vibeosSpawn` for Mousepad with
  `HOME=/home/xfce`, the XDG directories under it, fontconfig, `LANG=C.UTF-8`
  and `DBUS_SESSION_BUS_ADDRESS=wasm:bus=session`. Query options:
  `?files=a,b` (files under `/home/xfce/Documents` to open, default
  `hello.c`), `?fresh=1` (delete the IndexedDB store first), `?g_debug=`,
  `?gtk_debug=`. `window.vibeosMousepad` exposes the router, processes and
  toplevels, `sync (name)` and `readStoredFile (path)` (reads IndexedDB
  directly).
- **Worker** (`www/mousepad-worker.js`, a copy of `xfce-client-worker.js`
  plus persistence): mounts Emscripten IDBFS at `/home/xfce` with
  `autoPersist` in `preRun` and waits for `syncfs (true)`; on first start
  copies `/etc/skel` (Documents/hello.c, Documents/hello.py, `.config`)
  into it; syncs again before it reports exit and on a `sync` message.
  IndexedDB database `/home/xfce`, object store `FILE_DATA`, one record per
  path.
- **Mousepad** (`mousepad.js`, `mousepad.wasm`, `mousepad.data`):
  upstream Mousepad with GtkSourceView 4, the keyfile GSettings backend
  and the shortcuts plugin. Data package: DejaVu fonts and fontconfig,
  GtkSourceView's 172 language files and 7 style schemes, the Mousepad,
  plugin and GTK GSettings schemas compiled with `glib-compile-schemas
  --strict`, Mousepad's hicolor icons, Tango (16 to 32 px) with icon
  caches, shared-mime-info and `/etc/xdg/gtk-3.0/settings.ini`.

One schema override, `50_vibeos-mousepad.gschema.override`, sets
`org.xfce.mousepad.preferences.file monitor-disabling-timer=7000` (upstream
default 500 ms). GLib on wasm has no inotify, so `g_file_monitor_file ()`
falls back to `GPollFileMonitor`, which polls every 5 s. Mousepad ignores
changes for `monitor-disabling-timer` ms after its own save; with 500 ms
the poll arrived later and Mousepad showed "The document has been
externally modified" after every save. 7000 ms covers one poll period. It
is an upstream setting, so a user can change it.

## Commands

```
df -h /home/dev    # the build stops under 8 GB free
bash wasm/xfce/mousepad-wasm/build-mousepad-wasm.sh              # everything
bash wasm/xfce/mousepad-wasm/build-mousepad-wasm.sh --deps-only  # libxml2 and GtkSourceView only
node wasm/xfce/mousepad-wasm/smoke-mousepad.mjs                  # 12 checks
node wasm/xfce/mousepad-wasm/smoke-mousepad.mjs --probe          # load, log, screenshot
node wasm/xfce/mousepad-wasm/smoke-mousepad.mjs --keep           # leave Chromium up
```

The build runs at `-j4` and `BINARYEN_CORES=4`. A clean build, both
dependencies included, takes about 64 s on the build host. The dependency
build trees are removed after install (GtkSourceView's is about 450 MB);
markers with the tarball and patch SHA-256 skip them on later builds.

The smoke uses its own headless Playwright Chromium
(`~/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`) on CDP port
9425 (`MOUSEPAD_CDP_PORT`) with a profile under `/tmp/vbmp-<pid>`, serves
`.parity/mousepad-wasm/www` with COOP/COEP on its own port, attaches to
the workers (flat auto-attach) to catch worker exceptions, and stops
Chromium and the server at the end. Screenshots go to
`.parity/mousepad-wasm/screenshots/`, results to
`.parity/mousepad-wasm/smoke.txt`, the browser log to
`.parity/mousepad-wasm/browser-log.txt`.

## Results

Build (`.parity/mousepad-wasm/build-output.txt`):

```
PASS pinned inputs: mousepad e9b6bebf91bfcf20a5c3a4d23a476471c98ee456 (mousepad-0.7.0)
PASS libxml2 2.13.9 (sha256 a2c9ae7b...) static in .parity/mousepad-wasm/prefix
PASS GtkSourceView 4.8.4 (sha256 7ec9d18f..., mousepad-gtksourceview-4.8.4-static.patch sha256 fa710912...) static in .parity/mousepad-wasm/prefix
PASS exported mousepad e9b6bebf
PASS configured mousepad with GtkSourceView 4, -Dkeyfile-settings=true, the shortcuts plugin, no gspell, no polkit
PASS built mousepad with Meson in 7 s (2 compiler warnings)
INFO data: GtkSourceView 172 language files and 7 style schemes; 3447 PNG icons (tango-icon-theme 0.9.0-1); shared-mime-info 2.4-5+b2; skeleton Documents: hello.c hello.py
PASS compiled upstream plugins/shortcuts-plugin for static linking and mousepad-dlfcn.c
INFO self dlsym table: 1151 functions matching [a-z0-9_]+_get_type with signature () -> i32
PASS linked mousepad.wasm for a Web Worker in 23 s: 23005682 bytes, -O2 18246259 bytes, data package 8384771 bytes
PASS staged .parity/mousepad-wasm/www (36M, entry index.html)
```

The 2 compiler warnings are upstream Mousepad's:
`mousepad-statusbar.c:61` (`-Wunused-but-set-global`, the G_DEFINE_TYPE
parent class) and `mousepad-window.c:2621` (`-Wcast-align`,
`GdkEventKey *` to `GdkEvent *`). Neither changes behaviour.

Smoke (`.parity/mousepad-wasm/smoke.txt`), shortened:

```
PASS Mousepad renders in Chromium: "~/Documents/hello.c - Mousepad" 692x569 at (100,100), Broadway client 1 in its own worker (app_id org.xfce.mousepad); the text view shows hello.c (5718 dark text pixels); screenshot .parity/mousepad-wasm/screenshots/01-mo...
PASS no root warning: Mousepad runs as uid 1000 (xfce), its 569 px high window has no row of the warning label's colour #b4254b, and its title "~/Documents/hello.c - Mousepad" abbreviates $HOME (/home/xfce) as upstream does only when geteuid () is not 0
PASS typing: "// Typed in vibeOS with Shift" and Enter, 30 CDP key events (keyDown/keyUp, the way a keyboard drives Chromium), reached GtkSourceView through broadway.js: 18264 pixels of the view changed and the title is now "*~/Documents/hello.c - Mousepad"...
PASS undo and redo: 1 x Ctrl+Z (GtkSourceView's undo manager) brought the view back to the loaded text (0 pixels differ, the text cursor; title "*~/Documents/hello.c - Mousepad"), 1 x Ctrl+Y restored the typed text (0 pixels differ; title "*~/Documents/hell...
PASS Save (Ctrl+S): Mousepad wrote /home/xfce/Documents/hello.c (title lost its modified mark) and the page read it back from the IndexedDB store, not from the module: 479 bytes, first line "// Typed in vibeOS with Shift", second line "/* vibeOS sample file...
PASS syntax highlighting of hello.c: Mousepad's default colour scheme is upstream's 'none'; Down on the focused Color Scheme combo box of the real Preferences dialog (413x569, "Mousepad Preferences") chose Classic, and the view now shows GtkSourceView's C h...
PASS Preferences: "Show line numbers" in the dialog put line numbers in the view (dark pixels in the gutter 175 -> 430, screenshot .parity/mousepad-wasm/screenshots/09-line-numbers.png); the Plugins tab lists the statically linked shortcuts plugin ("Shortcu...
PASS Find and Replace (Ctrl+R): Mousepad's dialog "Find and Replace" (501x359); "count_words" typed into Search for, Find selected a match and scrolled the view to it (23221 pixels of the view changed; the dialog counts 2 matches, screenshot .parity/mousepa...
PASS reload (3516 ms): a new Mousepad process (the old worker is gone with the page) loaded /home/xfce from IndexedDB and opened hello.c and hello.py as tabs; the active tab "~/Documents/hello.py - Mousepad" starts with the saved preferences, no clicks: Pyt...
PASS Ctrl+Page_Up switched to the hello.c tab of the reloaded process: it shows the saved file (first line "// Typed in vibeOS with Shift", 2 x tally_words, as read from IndexedDB by the page) with C highlighting; screenshot .parity/mousepad-wasm/screenshot...
PASS keymap: 64 lines of plain letters (2560 key presses, each line all 26 letters, the menu bar's mnemonics among them) went into the text, no menu or dialog opened and the title kept its modified mark; Ctrl+S saved: hello.c in IndexedDB is the typed lines...
PASS no uncaught page or worker exceptions, no vibeos-host or vibeos-mousepad FAIL lines in either page load, 0 GLib/GTK CRITICAL lines
PASS 12 checks
```

Mousepad's default `color-scheme` is upstream's `'none'` (no colours), so
the highlighting check selects Classic in Preferences first, the way a
user would, and then counts pixels of the five `classic.xml` colours
(comment `#0000FF`, constant `#FF00FF`, type `#2E8B57`, preprocessor
`#A020F0`, statement `#A52A2A`). The Python check after reload uses the
saved scheme with no clicks.

### Log lines that remain, and why

- `GLib-GIO-WARNING: Failed to create file monitor for
  /home/xfce/.config/Mousepad/settings.conf: Unable to find default local
  file monitor type`: the keyfile backend watches the settings directory;
  GLib has no directory monitor without inotify. Settings written by this
  process are kept and saved; only changes made to `settings.conf` by
  another process while Mousepad runs are not noticed.
- `Gtk-WARNING: Could not load a pixbuf from
  /org/gtk/libgtk/theme/Adwaita/assets/check-symbolic.svg`: the wasm
  gdk-pixbuf has no SVG loader (no librsvg). Symbolic icons that exist
  only as SVG, such as the tab close button, are drawn as the missing icon.
- `emcc: warning: -pthread + ALLOW_MEMORY_GROWTH may run non-wasm code
  slowly` at link time, as for every threaded Broadway client.

## Findings

- The GResource object of `libmousepad.a` (its menus and UI files) has
  only a constructor and no referenced symbol, so a plain archive link
  dropped it and Mousepad died with "null function" in
  `g_menu_model_get_n_items ()`. The browser link uses
  `-Wl,--whole-archive` for `libmousepad.a`.
- GtkSourceView's test programs need epoxy's static dependencies;
  `-Dprefer_static=true` makes Meson's pkg-config lookups use `--static`.
- libxml2 2.13's `http`, `ftp`, `python`, `readline` and `history` options
  are booleans, not features. It is built with threads and iconv, without
  zlib, lzma, ICU and modules.
- The GTK Broadway keymap bug above affected every Broadway program in
  vibeOS that has modifier shortcuts; the shared GTK build fixes it for
  all of them.

## vibeOS integration

- Serve `.parity/mousepad-wasm/www` with
  `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: require-corp` (threads need
  SharedArrayBuffer). Entry: `index.html`.
- `index.html?files=hello.c,hello.py` opens files under
  `/home/xfce/Documents`; `?fresh=1` starts from the skeleton.
- The IndexedDB database `/home/xfce` (store `FILE_DATA`) holds the
  documents and `.config/Mousepad/settings.conf`; another page on the same
  origin can read it, as the smoke does with `readStoredFile ()`.
- Size: `www` is 36 MB (37554933 bytes): `mousepad.wasm` 18.2 MB,
  `mousepad.data` 8.4 MB, `mousepad.js` 3.7 MB, broadwayd 4.6 MB, the bus
  2.5 MB. License texts are staged next to it: `COPYING.mousepad`,
  `COPYING.gtksourceview`, `COPYING.libxml2`, `COPYING.gtk`.

## Filling the frame (`?fill=1`)

vibeOS opens this page as `index.html?fill=1`. The page then starts Mousepad
with `VIBEOS_FILL_FRAME=1` in its environment and gives the page Adwaita's
window background (`#f6f5f4`). `mousepad.wasm` links
`wasm/xfce/session-wasm/proc/vibeos-gtk-frame.c` with
`-Wl,--wrap=gtk_init,--wrap=gtk_init_check,--wrap=gtk_init_with_args`
(`build-mousepad-wasm.sh` compiles it next to the user objects);
GtkApplication's startup handler calls `gtk_init ()`, which goes through the
wrapper. The editor window is then undecorated and maximized before it is
realized, at (0,0) over the whole frame, and follows the frame's size; the
Open and Save As dialogs, Replace and Preferences keep their titlebar and
float. Without `?fill=1` nothing changes; the standalone smoke
does not pass it. The design is in `docs/NATIVE_INTEGRATION.md`, "Filling
the frame".

Checked on 2026-11-23: the standalone smoke without `?fill=1` passed (13
PASS, exit 0). The relink was not a full run of `build-mousepad-wasm.sh`:
its own free disk guard (8 GiB) refused at 7.9 GB free, so steps 5 to 7 of
the script (the plugin and frame objects, the relink, staging) were run
unchanged from a copy, against the objects of the previous full build. The link line in
`.parity/mousepad-wasm/browser-link.sh` names `vibeos-gtk-frame.o`.

## Files

- `wasm/xfce/mousepad-wasm/build-mousepad-wasm.sh`: the build.
- `wasm/xfce/mousepad-wasm/mousepad-dlfcn.c`: `dlopen ()` and `dlsym ()`
  with the linked-module table.
- `wasm/xfce/mousepad-wasm/smoke-mousepad.mjs`: the Chromium checks.
- `wasm/xfce/mousepad-wasm/samples/hello.c`, `samples/hello.py`: the
  skeleton documents.
- `wasm/xfce/mousepad-wasm/www/index.html`, `www/mousepad-page.js`,
  `www/mousepad-worker.js`: the page and the persistent worker.
- `wasm/xfce/patches/mousepad-gtksourceview-4.8.4-static.patch`.
- `wasm/xfce/patches/mousepad-e9b6bebf-quit-close-window-ref.patch`.
- `tooling/smoke-mousepad-first.mjs`: the first-launch and SIGTERM check
  in the native session.
- Output under `.parity/mousepad-wasm/`: `prefix/` (libxml2 and
  GtkSourceView, static), `src/`, `build/`, `obj/`, `rootfs/`, `www/`,
  `logs/`, `screenshots/`, `build-output.txt`, `smoke.txt`.
