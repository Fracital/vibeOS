# Upstream xfce4-notifyd live in the browser

Status: November 23, 2026. Upstream xfce4-notifyd 0.9.7 (commit
`9031cd94`) builds for wasm32 with Emscripten 7.0.1 against GTK 3.24.53
Broadway, libxfce4ui 4.21.9, xfconf 4.21.2, libnotify 0.8.9 and sqlite
3.54.1, and runs **live in Chromium** as the `org.freedesktop.Notifications`
daemon of the page's D-Bus session bus. The vibeOS process kernel of the
xfce4-session port runs it: broadwayd and upstream `broadway.js` on the
page, the session bus (GLib's GDBusDaemon) and upstream xfconfd as page
modules, and xfce4-notifyd, xfce4-notifyd-config, libnotify's `notify-send`
and a small GDBus watcher as processes, one Web Worker and one wasm module
instance each.

A notification sent over D-Bus from another module (`notify-send`, its own
process) shows as a real xfce4-notifyd popup on the Broadway display,
expires, can be closed with a click, and its action buttons send
`ActionInvoked` back over D-Bus to the sender and to every other client.
xfce4-notifyd-config changes theme, position and timeout through xfconfd;
the running daemon follows them, and they persist across a reload. 9
Chromium checks, all PASS.

Everything is upstream code. xfce4-notifyd needs one pinned patch (a
Broadway path: below), libnotify one pinned build patch (static library).
The other additions are the vibeOS process runtime and hosts (documented in
`docs/XFCE_SESSION_WASM.md`, `docs/XFCE_BROADWAY_BROWSER.md`,
`docs/XFCE_DBUS_WASM.md`), compiled here from their read-only sources. No
empty `.pc` files, no stub symbols, no no-op APIs. `sqlite3.pc` describes
the real library built here.

## Source pins

| Input | Pin |
| --- | --- |
| xfce4-notifyd | tag `xfce4-notifyd-0.9.7`, commit `9031cd94e173424841b31201d158a766c20059a8`, cloned from `https://gitlab.xfce.org/apps/xfce4-notifyd.git` into `xfce-demo/upstream/xfce4-notifyd`, exported with `git archive` |
| xfce4-notifyd patch | `wasm/xfce/patches/xfce4-notifyd-9031cd94-broadway.patch`, sha256 `769c9cc7dba196f4341e046256c128bb9a175370e1cee3625031cead9cd8820c` |
| libnotify | `libnotify-0.8.9.tar.xz` from download.gnome.org, sha256 `c906bb084027ea512f94a60fbfc0cc8d4f17e4b4d525bed370d07a6d8714c923` (the value of GNOME's `.sha256sum`) |
| libnotify patch | `wasm/xfce/notifyd-wasm/patches/libnotify-0.8.9-static-library.patch`, sha256 `674ef4f6a0644168a429c4bb3b9c453c673e2105e933f5f416a10a5589cc9166` |
| sqlite | `sqlite-autoconf-3540100.tar.gz` from sqlite.org, sha256 `926ef8d3eab93fbf6e06011901273eec076b25594a4e1cdadd50c987f4f6d64e`; the build also checks the SHA3-256 sqlite.org publishes, `b6ced585c750916b1052667239a12c25a7ff34e7f06e1e6e01ecb0427657d9c4` |
| GLib 2.86.0 `glib/gspawn-posix.c` | input sha256 `f89484aa...`, patched with `wasm/xfce/session-wasm/patches/glib-2.86.0-gspawn-wasm.patch` (sha256 `3b9555b9...`), result sha256 `193fd812...`, as in the appfinder page |
| upstream `gdk/broadway/broadway.js`, `rawinflate.min.js` | sha256 `736e9237...`, `eecc22ba...` |
| Tango icon theme, DejaVu fonts | data from the build host's Debian packages (`tango-icon-theme 0.9.0-1`), printed by the build |

Tarballs are kept in `.parity/notifyd-wasm/sources`; every pin is checked
by `build-notifyd-wasm.sh` before anything is built.

## What xfce4-notifyd needs off X11, and the Broadway path

Upstream 0.9.7 knows two display systems. `main.c`
(`check_windowing_system_support ()`) refuses to start unless the display
is X11, or Wayland with the layer-shell protocol (gtk-layer-shell). On X11
a popup is a normal GTK toplevel with the NOTIFICATION type hint that the
daemon places itself: `xfce_notify_window_set_geometry ()` computes
absolute coordinates inside the monitor's workarea
(`gdk_monitor_get_workarea ()`) and `xfce_notify_window_move ()` calls
`gtk_window_move ()`. On Wayland it anchors a layer surface instead.

Broadway has no layer-shell, but it does what the X11 path needs: broadwayd
places a toplevel exactly where `gtk_window_move ()` asks, reports one
monitor whose size is the browser's, and has type hints. So the honest
path is the X11 placement code on Broadway, which is what the patch does:

- `meson_options.txt`, `meson.build`: a `broadway` feature option (auto,
  like `x11` and `wayland`) that looks up `gdk-broadway-3.0` and defines
  `ENABLE_BROADWAY`; a `panel-plugin` boolean (default true) so that
  `libxfce4panel-2.0` is required only when the panel plugin is built.
  Upstream looked it up twice, unconditionally, though only `panel-plugin/`
  uses it.
- `xfce4-notifyd/main.c`: `check_windowing_system_support ()` accepts a
  Broadway display.
- `xfce4-notifyd/xfce-notify-window.c`: on Broadway the X11 absolute
  placement and `gtk_window_move ()` are used.
- `xfce4-notifyd/xfce-notify-daemon.c`: on Broadway the workarea is read
  again when the screen emits `size-changed`. Broadway's monitor gets its
  size from the browser only after the display opens (and again on every
  resize), and GDK reports that as `size-changed`, not `monitors-changed`.
  Without this the first popup sat at x = -223 (a 0x0 workarea); X11
  watches the root window's `_NET_WORKAREA` instead.
- `xfce4-notifyd-config/main.c`: `<gtk/gtkx.h>` and the GtkPlug path of
  `--socket-id` (embedding in xfce4-settings-manager) are compiled only
  with `GDK_WINDOWING_X11`. GtkPlug exists only in GTK's X11 backend; a GTK
  without it fails to link `gtk_plug_new ()`. Without X11 the dialog runs
  on its own, as without the option.

Defaults keep upstream builds unchanged; the patch applies with
`patch -p1` to `git archive 9031cd94`.

The rest of the dependency list, and what this build does with it:

| Upstream needs | Here |
| --- | --- |
| libnotify (xfce4-notifyd-config's preview, and the client side) | 0.8.9 built with its own Meson, static. Its `libnotify/meson.build` calls `shared_library ()`, and wasm-ld has no shared libraries, so the libnotify patch makes it `library ()`, which honors `-Ddefault_library=static` (upstream default builds are unchanged) |
| sqlite3 (the notification log) | 3.54.1 from the pinned amalgamation, `-DSQLITE_THREADSAFE=1 -DSQLITE_OMIT_LOAD_EXTENSION=1 -DSQLITE_DQS=0`, with a `sqlite3.pc` written for that archive |
| libcanberra (sound) | `-Dsound=disabled`, an upstream option |
| systemd user unit, D-Bus service file | `-Dsystemd=disabled`; GDBusDaemon has no activation, so the page starts xfce4-notifyd the way a session's autostart does |
| libxfce4panel (panel plugin) | not built, `-Dpanel-plugin=false` |
| gtk-layer-shell, X11 | `-Dwayland=disabled -Dx11=disabled -Dbroadway=enabled` |

## What runs

`.parity/notifyd-wasm/www/index.html` with `notifyd-page.mjs`:

| Where | What |
| --- | --- |
| page | broadwayd.wasm and upstream `broadway.js` (`broadway-split.js`), `gdbus-wasm-bus` (GLib's GDBusDaemon at `wasm:bus=session`), upstream xfconfd (channel files in IndexedDB) and xfconf-query, through `dbus-wasm-host.mjs` |
| process `notify-watch` | `wasm/xfce/notifyd-wasm/notify-watch.c`, a GDBus client (vibeOS test code, GIO only). It watches the name `org.freedesktop.Notifications`, asks each new owner for `GetServerInformation` and `GetCapabilities`, and prints every `NotificationClosed` and `ActionInvoked` signal |
| process `xfce4-notifyd` | the daemon, a GTK program on the Broadway display |
| process `notify-send` | libnotify's own `tools/notify-send`, started per notification |
| process `xfce4-notifyd-config` | the settings dialog, a GTK program on the display |

Every process links `-sPROXY_TO_PTHREAD`, so `main ()` runs on a pthread
and the worker's own event loop stays free for the D-Bus transport (the
dbus-wasm port's xfconfd and xfconf-query link the same way). A first
build linked `notify-watch` as a worker-main process with the kernel's
`vibeos-proc-poll.c`, and `g_bus_get_sync ()` timed out. Every process also
links `-sEMULATE_FUNCTION_POINTER_CASTS`: libnotify's own Meson link has no
such flag, and `notify-send` trapped with a function signature mismatch
without it.

xfce4-notifyd-config's UI file names `XfceTitledDialog`; its
`xfce_titled_dialog_get_type` is kept and exported for the self dlsym
table, as in the appfinder build.

## Commands

```
df -h /home/dev
bash wasm/xfce/notifyd-wasm/build-notifyd-wasm.sh
node wasm/xfce/notifyd-wasm/smoke-notifyd.mjs [--keep] [--until=N]
```

The build prints a PASS line per stage (pins, sqlite, libnotify, export and
patch, configure, Meson build, runtime objects, each browser link, staging).
Meson builds the two upstream programs in about 5 s at `-j4`; each GTK
browser link takes about 15 s. The smoke starts its own headless Playwright
Chromium (`~/.cache/ms-playwright/chromium-1255`) on CDP port 9427 with a
scratch profile under `/tmp/vbnd-<pid>`, serves the page with COOP/COEP,
and removes the profile when it ends.

## Results

`.parity/notifyd-wasm/smoke.txt`:

```
PASS xfce4-notifyd owns org.freedesktop.Notifications on the session bus in 825 ms; notify-watch (its own process) got GetServerInformation "Xfce Notify Daemon Xfce 0.9.7 1.2" and GetCapabilities action-icons,actions,body,body-hyperlinks,body-markup,icon-static,x-canonical-private-icon-only
PASS notify-send (pid 102) Notify () returned id 1; xfce4-notifyd showed a popup on the Broadway display: toplevel 1 359x76 at 825,16 (top right of the 1200x800 display), type hint NOTIFICATION, 3552 ink pixels (.parity/notifyd-wasm/screenshots/01-popup.png)
PASS notification 1 expired: NotificationClosed (1, 1 = expired) seen by notify-watch 3242 ms after notify-send started (-t 3000, fade out on); its toplevel is gone
PASS notification 2 (-t 0) still shown after 4 s (.parity/notifyd-wasm/screenshots/02-persistent.png); a click on it closed it: NotificationClosed (2, 2 = dismissed by the user), toplevel gone
PASS notification 3 with actions yes/no (.parity/notifyd-wasm/screenshots/03-actions.png): a click on "Yes please" sent ActionInvoked (3, "yes") to notify-watch and to notify-send --wait (pid 104), which printed "yes" and exited 0; then NotificationClosed (3, 2)
PASS xfce4-notifyd-config (Appearance tab) changed the xfce4-notifyd channel through xfconfd: /theme unset (Default) -> Smoke, /notify-location unset (top right) -> bottom-right, /expire-timeout unset (10 s) -> 3 (.parity/notifyd-wasm/screenshots/05-config-changed.png)
PASS the running xfce4-notifyd applied them: a notification without -t is drawn with the Smoke theme (mean brightness 95, the Default popup was 241) at 971,726 (bottom right), and expired after 3243 ms (expire timeout 3 s plus the fade out) (.parity/notifyd-wasm/screenshots/06-smoke-theme.png)
PASS after a reload (page up in 418 ms) xfconf-query reads /theme Smoke, /notify-location bottom-right, /expire-timeout 3 from the restored channel; a new xfce4-notifyd draws with Smoke (mean 97) at 1003,726 (bottom right) and expires after 3233 ms (.parity/notifyd-wasm/screenshots/07-after-reload.png); xfce4-notifyd-config shows the same values (.parity/notifyd-wasm/screenshots/08-config-after-reload.png)
PASS log of both page loads: no FAIL, CRITICAL, abort or RuntimeError in 69 lines (2 GTK warning lines, listed in docs/XFCE_NOTIFYD_WASM.md)
```

How the smoke drives it: every notification is a new `notify-send`
process (`--print-id`, `-t`, `--action`, `--wait`). Popups are found in
broadwayd's toplevel registry (type hint 11, NOTIFICATION) and their
pixels read from the canvas `broadway.js` drew. Closing is a mouse click
on the popup (xfce4-notifyd's `button_release_event` closes with reason 2);
the action is a click on the "Yes please" button. In the dialog, the
Appearance tab is clicked; the theme and position combo boxes get the focus
with a click and change with GtkComboBox's own Down key binding; "Disappear
after" goes from 10 to 3 with seven clicks on its minus button. Changing
the theme makes xfce4-notifyd-config show its own three preview popups
(through libnotify); the smoke waits for them to expire.

The synthetic mouse click on a combo box did not pop its menu up in this
harness within 800 ms (Enter on the focused combo box does). It was not
investigated further, since the key bindings are the same GtkComboBox
code path that sets the active row.

### Log lines that remain

```
xfce4-notifyd-config[N]: (xfce4-notifyd-config:N): Gtk-WARNING **: Could not load a pixbuf from /org/gtk/libgtk/theme/Adwaita/assets/bullet-symbolic.svg.
xfce4-notifyd-config[N]: This may indicate that pixbuf loaders or the mime database could not be found.
```

once per dialog start: GTK's built-in Adwaita theme has SVG assets, and the
wasm gdk-pixbuf has no SVG loader (the same limitation as in the other
ports; icon themes are staged PNG only for this reason).

## Not covered

- `CloseNotification` from a client (reason 3), urgency levels, do not
  disturb, per-application muting and the Log tab are built but not
  checked by the smoke.
- The notification log (sqlite, `log.sqlite` under the XDG cache home)
  opens without error, but the home directory of the processes is not
  persisted on this page, so the log starts empty after a reload. Only the
  xfconf channel is persisted (xfconfd's IndexedDB mount).
- The panel plugin is not built (`-Dpanel-plugin=false`); it would need
  libxfce4panel and the panel's external plugin host.
- No sound (`-Dsound=disabled`).
- Multiple monitors: Broadway has one.

## vibeOS integration

- www: `.parity/notifyd-wasm/www`, entry `index.html` (55 MB). It needs
  cross-origin isolation (`Cross-Origin-Opener-Policy: same-origin`,
  `Cross-Origin-Embedder-Policy: require-corp`) for SharedArrayBuffer.
- Query parameters: `?fresh=1` deletes the xfconf store first, `?nowatch=1`
  skips notify-watch, `?nodaemon=1` skips xfce4-notifyd, `?g_debug=` and
  `?gtk_debug=` reach every process.
- `window.vibeosNotifyd` exposes `kernel`, `router`, `spawn (argv)`,
  `xfconfQuery (args)`, `waitLog (re)`, `lines` and `toplevels ()`.
- In a desktop page that already runs a session bus, xfconfd and the
  kernel, xfce4-notifyd is one more program table entry
  (`xfce4-notifyd.js`, factory `createXfce4Notifyd`, `display: true`),
  started at session start, and every other module's GDBus or libnotify
  client reaches it as `org.freedesktop.Notifications`.

Sizes (`wasm-opt -O2`):

| File | Bytes |
| --- | --- |
| `xfce4-notifyd.wasm` | 14591975 |
| `xfce4-notifyd-config.wasm` | 13568069 |
| `xfce4-notifyd.data`, `xfce4-notifyd-config.data` (fonts, Tango, themes, schemas) | 5350086 each |
| `notify-send.wasm` | 1911586 |
| `notify-watch.wasm` | 1831266 |

## Files

- `wasm/xfce/notifyd-wasm/build-notifyd-wasm.sh`: pins, sqlite, libnotify,
  the patched xfce4-notifyd Meson build, the browser links, the page.
- `wasm/xfce/notifyd-wasm/notify-watch.c`: the GDBus watcher.
- `wasm/xfce/notifyd-wasm/www/index.html`, `notifyd-page.mjs`: the page.
- `wasm/xfce/notifyd-wasm/smoke-notifyd.mjs`: the Chromium smoke.
- `wasm/xfce/notifyd-wasm/patches/libnotify-0.8.9-static-library.patch`.
- `wasm/xfce/patches/xfce4-notifyd-9031cd94-broadway.patch`.
- Output: `.parity/notifyd-wasm/` (`www`, `screenshots`, `smoke.txt`,
  `browser-log.txt`, `logs`, `prefix`, `sources`).
