# The XFCE applications in one native session

Thunar, Mousepad, xfce4-terminal, xfce4-appfinder, the xfce4-settings
programs and xfce4-notifyd run as processes of ONE shared native session
inside vibeOS. Every GTK toplevel they map, dialogs included, is a vibeOS
window with the identity of the program that owns it. This replaces the six
per-app runtimes, which each had their own broadwayd, bus, xfconfd and kernel
in a frame inside one vibeOS window.

Code:

- `src/dom/nativeSession.ts`: the session module (frame, launches, identity).
- `src/dom/gtkWm.ts`: the window manager (`window.vibeosGtkWm`,
  `docs/GTK_WINDOW_MANAGER.md`), with per-window identity.
- `src/dom/apps.ts`: the menu entries.
- `wasm/xfce/vibeos-session-wasm/` (`docs/VIBEOS_SESSION.md`): the session
  runtime, staged as `public/native/session/`. Two link-time shims were added
  for this work: `gdbus-no-fd-passing.c` and `vte-after-dispose.c`.
- `tooling/smoke-vibeos-native.mjs`: the end to end check in the vibeOS page.

## Design

```
vibeOS page                                    hidden frame /native/session/index.html?wm=1
+----------------------------------------+     +---------------------------------------+
| Applications > Demos > Thunar (native) |     | broadwayd.wasm, upstream broadway.js  |
|   nativeSession.ts: ensureSession ()  -+---->| D-Bus session bus, xfconfd,           |
|   vibeosSession.spawn (['thunar'])     |     | xfce4-notifyd, the process kernel     |
| .vo-window per GTK toplevel  <---------+-----+ thunar, mousepad, xfce4-terminal, sh, |
|   (gtkWm.ts, identity per program)     |     | xfce4-appfinder, xfce4-settings-*, .. |
+----------------------------------------+     +---------------------------------------+
```

- **One frame, created lazily.** The first menu launch creates a 1x1
  `visibility: hidden` same-origin frame (classes `vo-native-gtk-wm-frame
  vo-native-session-frame`, `allow="cross-origin-isolated"`) on
  `/native/session/index.html?wm=1`, after checking the runtime's
  `manifest.json` and `crossOriginIsolated`. The page attaches
  `window.vibeosGtkWm` before any program starts and resolves
  `window.vibeosSession.ready` once xfconfd answers and xfce4-notifyd runs.
  Later launches reuse the frame. It is not a vibeOS window.
- **Launch = spawn.** Each menu entry calls `vibeosSession.spawn (argv)`.
  When that process ends abnormally (exit status other than 0, or a signal)
  vibeOS opens a message window naming the status; a normal exit (a second
  instance that handed its command line over) shows nothing.
- **Teardown only when the session dies.** A watchdog notices when the frame
  was removed or its page lost `window.vibeosSession` (it went away): it
  detaches the window manager, terminates the kernel's process workers and
  the display clients, removes the frame and opens a message window. A
  start failure (manifest missing, no cross-origin isolation, the page not
  loading within 120 s, `vibeosSession.ready` rejecting) does the same,
  showing the reason or the first FAIL line of the session log. The next
  launch starts a new session.
- **Single instance like XFCE.** A second `thunar` or `mousepad`, from the
  menu or the shell, is a GApplication that finds the running instance on
  the session bus and sends it its command line, then exits 0. Thunar opens
  a new window; Mousepad opens a new tab in its window (its default
  `opening-mode`).
- **Lite build.** `nativeSession.ts` is imported only from the
  `nativeEnabled` branch of the menu (`src/dom/variant.ts`), and
  `tooling/check-build.mjs` checks that the lite bundle has no
  `/native/session/` string.

Menu (Applications > Demos), each spawned into the session:

| Entry | argv |
| --- | --- |
| Thunar (native) | `thunar` |
| Mousepad (native) | `mousepad` |
| Terminal (native) | `xfce4-terminal` |
| Application Finder (native) | `xfce4-appfinder` |
| Xfce Settings (native) | `xfce4-settings-manager` |
| Notifications (native) | `xfce4-notifyd-config` (the daemon runs with the session) |
| Test Notification (native) | `notify-send --icon=dialog-information 'Hello from vibeOS' ...` |

The "(native WM)" demo entries are gone. So are GTK (native), Xfce Panel
(native), Xfce Session (native), Xfce Desktop (native) and xfdesktop
(native), removed on 2026-11-25 with their runtimes (`/native/broadway/`,
`xfce-panel/`, `xfce-session/`, `xfce-desktop/` and `xfdesktop/`): each ran
its own broadwayd, bus and xfconfd in a frame inside one vibeOS window, and
xfce4-panel, xfce4-session and xfdesktop now run as processes of the
session.

## Window identity

Every GTK toplevel is owned by one display client, and every display client
is one kernel process. The identity of a window is the identity of that
process's program.

1. The patched GDK Broadway client publishes each toplevel in broadwayd's
   registry (`wasm/xfce/xfw-broadway/broadway-toplevel-protocol.h`) with its
   `pid`, the application id and the WM class. The pid is `getpid ()`,
   which `vibeos-proc.c` answers with the kernel pid.
2. `gtkWm.ts` parses those fields and asks the identify callback of the
   frame (`setGtkWmIdentity (frame, identify)`, or `attach`'s
   `identify` option) with `{ clientId, pid, appName, className }`.
3. `nativeSession.ts` looks the pid up in `vibeosSession.processes ()` and
   trusts it only if the display has a client of that name and pid
   (`vibeosClients` holds `name[pid]`). The program name selects the
   identity from a table: `thunar` is `native-thunar`, `mousepad` is
   `native-mousepad`, `xfce4-terminal` is `native-terminal`,
   `xfce4-appfinder` is `native-appfinder`, `xfce4-settings-manager` is
   `native-xfce-settings`, `xfce4-appearance-settings` is
   `native-xfce-appearance`, `xfce4-notifyd-config` is `native-notifyd`,
   `xfce4-about` is `native-xfce-about`, and so on. A program not in the
   table gets `native-<program>` with the generic GTK icon. Without a
   matching process the application id or the WM class names the program.
4. The window gets `data-gtk-app` (the vibeOS application id),
   `data-gtk-program` and `data-gtk-pid`; `win.setAppId ()` (new in
   `src/dom/desktop.ts` and `types.ts`) moves it to that taskbar group. The
   identity's title and icon are fallbacks: GTK's own title and icon win
   once it publishes them.

So a dialog has its program's identity (same pid), and a program started
by another program has its own: `mousepad` started from the shell in the
terminal, `xfce4-appearance-settings` started by the settings manager and
`xfce4-about` started by `xfrun4` each get their own taskbar group.

The registry's `client_id` is not used. It is broadwayd's internal client
counter, not the stream id the page got from
`_broadway_wasm_daemon_client_open ()` (which reuses the lowest free slot);
mapping one to the other attributed a second Thunar window to the terminal.

`window.vibeosGtkWm.activate (appId)` raises the topmost window of that
application id in any attached runtime. Closing a window with the vibeOS
close button sends the registry CLOSE (GTK's delete event); when it was the
program's last window, the GtkApplication quits and the process exits. When
a process exits, broadwayd destroys its surfaces and their vibeOS windows
close.

## Changes to make it work

- **`gdbus-no-fd-passing.c`** (all relinked session programs,
  `--wrap=g_dbus_connection_call_with_unix_fd_list[_sync]`). GApplication's
  remote command line attaches the caller's stdin as a Unix fd. The wasm
  bus is a pair of kernel pipes and cannot pass fds, so GDBus's writer
  failed and closed the connection: a second `thunar` died with "The
  connection is closed" (exit 143). The shim drops a non-empty fd list on a
  connection without `G_DBUS_CAPABILITY_FLAGS_UNIX_FD_PASSING`; the primary
  instance then sees no stdin, as without fd passing.
- **`gio-dir-monitor.c`** (all relinked session programs,
  `--wrap=g_local_file_monitor_new_for_path`). The wasm GLib has no inotify,
  kqueue or FAM backend: for one file GIO falls back to its poll monitor, but
  `g_file_monitor_directory ()` returned NULL. xfdesktop's desktop folder
  model never heard of a new file, so Create Document wrote
  `~/Desktop/New Empty File` and no icon appeared until a reload (reported as
  a frozen desktop, 2026-11-25). A directory now gets a `GFileMonitor` that
  lists the folder (readdir and lstat through the kernel) in a GLib worker
  thread every second, 50 times the scan time when a scan takes over 20 ms
  and at most every 10 s, and emits CREATED, DELETED, CHANGED,
  CHANGES_DONE_HINT, ATTRIBUTE_CHANGED and, with
  `G_FILE_MONITOR_WATCH_MOVES`, RENAMED for an inode with a new name, in the
  context the monitor was made in. A file monitor keeps GLib's own path.
- **`vte-after-dispose.c`** (xfce4-terminal only,
  `--wrap=gtk_widget_destroy,g_object_set`). VTE drops its C++ widget in
  dispose, then GtkScrolledWindow's remove resets the terminal's
  adjustments, and VTE's setters throw "Widget is nullptr". Natively the
  setter catches that; VTE in this build has no exception catching, so
  every close of the terminal's window aborted the process (status 134,
  "Aborted(undefined)" in the worker). The shim marks a VteTerminal in
  `gtk_widget_destroy ()` and makes `g_object_set ()` on a marked terminal
  do nothing, which is what the native build ends up doing.
- **Placement** (`gtkWm.ts`). broadwayd puts every toplevel created without
  a position at (100, 100), so all windows opened exactly over each other.
  A toplevel with no transient parent, no requested position and that
  default position is now cascaded by 32 px to the first place where no
  shown window has its content corner; GTK learns the position from the
  configure notify. Windows that ask for a position keep it.
- **Keyboard focus on frame presses** (`gtkWm.ts`). A press on a GTK
  window's titlebar or border moved the DOM focus to the focusable desktop
  root, so keys stopped reaching GTK. The frame's mousedown now keeps the
  focus on the surface holder, as xfwm4's frame never takes the focus from
  the client.
- **Resize handles above the surface** (`gtkWm.css`). broadway.js sets each
  surface's `z-index` to its GTK stacking index, which lifted the canvas of
  a window over its own resize handles once several surfaces existed. The
  holder is now `isolation: isolate`.

## Retired runtimes

`tooling/stage-native.mjs` keeps the six entries (the session's own entry
is built from them through `combines`) but marks them `retired: true`: they
are not staged, and staging removes their stale directories.
`tooling/check-build.mjs` reports a retired directory under
`public/native/`. Their `wasm/` sources and `.parity` builds stay on disk.

| Runtime | Bytes in `public/native` before |
| --- | --- |
| `xfce-settings` | 122,587,418 |
| `notifyd` | 57,379,629 |
| `appfinder` | 52,495,297 |
| `thunar` | 42,743,480 |
| `mousepad` | 38,053,044 |
| `terminal` | 34,384,899 |
| total | 347,643,767 |

Measured on 2026-11-23:

| | Before | After |
| --- | --- | --- |
| `public/native` | 901,447,446 bytes, 868 files, 12 runtimes | 553,808,109 bytes, 458 files, 6 runtimes |
| `dist` | 725,581,739 bytes, 4,791 files (an older build with the 11 runtimes and no session) | 609,721,610 bytes, 4,497 files |
| `dist/native` | 643,989,798 bytes | 528,110,819 bytes |

The largest served file is `/native/session/mousepad.wasm` (17.41 MiB, under
Cloudflare's 25 MiB), and `dist` has 4,497 files (under 20,000).
`public/native/session` is 115 files, 212.92 MiB.

## Checks

All on 2026-11-23, each smoke with its own headless Chromium on a CDP port
of 9451 to 9455 and a scratch profile it deletes, against the dev server.

- `VIBEOS_CDP_PORT=9451 node tooling/smoke-vibeos-native.mjs`, three runs in
  a row: 19 PASS and exit 0 each time (49 s, 48 s, 46 s). In the real
  vibeOS page it checks:
  1. Thunar and Terminal from the menu in one session: one hidden 1x1 frame
     `/native/session/index.html?wm=1`, one broadwayd and one broadway.js,
     one bus, one xfconfd, no runtime window, the identities and taskbar
     groups, every native worker under `/native/session/`;
  2. `mousepad $HOME/x.txt &` in the terminal: a child of the shell, its own
     window with Mousepad's identity and taskbar entry;
  3. typing and Ctrl+S in Mousepad, `cat` in the terminal shows the line;
  4. Mousepad (native) and Thunar (native) again while they run: each new
     process exits 0, Mousepad opens a tab, Thunar a second window; that
     window's vibeOS close button closes it while Thunar keeps running;
  5. a titlebar drag and a corner resize of Thunar, which GTK follows;
  6. View > Reload in Thunar, Select by Pattern finds `x.txt`, F2 opens its
     Rename dialog as a vibeOS window, transient and modal, with Thunar's
     identity;
  7. `notify-send` from the shell: the popup is an overlay, not a window;
     Test Notification (native) exits 0;
  8. `xfrun4 &` runs `xfce4-about` (own identity); Xfce Settings (native)
     starts Appearance as its child (own identity); Application Finder and
     Notifications open in the same session; all close with their vibeOS
     close buttons and their processes exit;
  9. Mousepad's Save Changes dialog (transient, modal, Mousepad's identity),
     Don't Save, Mousepad exits; Thunar's last window and the terminal
     close; thunar, xfce4-terminal and mousepad exit with status 0 and only
     xfconfd and xfce4-notifyd remain;
  10. no uncaught exception in the page or its workers (about 185) and no
     FAIL line in the session log;
  11. the session's page goes away while Thunar runs: its window closes, the
     frame is removed, a message window says the session ended, and the
     next Thunar (native) starts a new session frame.

  Screenshots and the session log go to `.parity/vibeos-native/`.
- `VIBEOS_WM_CDP_PORT=9452 node tooling/smoke-gtk-wm.mjs` (now on the
  session; same coverage as before): 14 PASS, exit 0.
- `VIBEOS_SESSION_CDP_PORT=9454 node
  wasm/xfce/vibeos-session-wasm/smoke-vibeos-session.mjs`: 12 PASS, exit 0.
- `VIBEOS_CDP_PORT=9453 node tooling/smoke-native-xfce.mjs` (its per-app
  sections 12d and 12e are removed; the not built check covers the session
  apps' message windows): 23 PASS, exit 0.
- `npm run check`, `npm run build`, `npm run build:lite` and
  `npm run check:leaks`: exit 0.
- `node tooling/check-production.mjs --cdp-port 9455`: 27 passed, 1 failed,
  4 warnings. The failure is the known `leaks.parity-paths`, now 64 served
  files (121 with the eleven runtimes before). `chromium.native-app` passes
  with Mousepad (native) in the session.
- `node tooling/check-production.mjs --lite --cdp-port 9455`: 27 passed,
  0 failed, 3 warnings.

## What does not work

- Mousepad (native) while Mousepad runs opens a new tab, not a new window
  (Mousepad's default `opening-mode`).
- A second instance's stdin does not reach the primary instance (no fd
  passing on the wasm bus).
- Identity depends on the patched GDK client publishing the kernel pid. A
  window whose pid is not a live display client of the session falls back
  to the application id or WM class, then to `native-<name>` with the
  generic icon.
- Placement is a simple cascade from broadwayd's default position, not
  xfwm4's smart placement.
- `vte-after-dispose.c` only covers property sets after VTE's dispose. Any
  other VTE path that throws (natively caught and logged) still aborts
  xfce4-terminal.
- Closing the terminal hangs up the jobs of its shell, as on Linux: an
  `xfrun4 &` started there ends with SIGHUP.
- After the session dies its windows close and an error window opens; the
  next launch starts a fresh session, so unsaved state is lost. The
  watchdog only sees the page going away: a session whose page stays but
  whose broadwayd or bus fails is not torn down (its FAIL lines are in the
  session log).
- The limits of the session itself (`docs/VIBEOS_SESSION.md`, "What does
  not work") and of the window manager (`docs/GTK_WINDOW_MANAGER.md`,
  "Limits") still apply.
