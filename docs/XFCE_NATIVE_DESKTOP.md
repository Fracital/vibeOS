# The native desktop: xfce4-session starts xfce4-panel

Retired on 2026-11-25. This page (`/native/xfce-desktop/`, menu entry Xfce
Desktop (native)) is no longer staged, and its files under
`wasm/xfce/xfce-desktop-wasm/` (the staging script, the page and the smoke)
are removed. xfce4-session, xfce4-panel and xfdesktop run as processes of the
shared session instead ([`VIBEOS_NATIVE_SESSION.md`](VIBEOS_NATIVE_SESSION.md)).
The rest of this document records the page as it was.

Status: November 23, 2026. Upstream xfce4-session runs as the first process
of the vibeOS process kernel in Chromium and starts upstream xfce4-panel as
its session client on one GTK Broadway display. The panel registers with the
session manager over D-Bus, an XSMP client registers next to it, and Log
Out from the panel's Action Buttons ends the panel, the client and the
session cleanly (exit status 0). The logout dialog shows xfce4-session's own
icons and names the user from `/etc/passwd`.

Nothing is compiled for this page. It combines the modules of two builds,
unchanged:

- `.parity/xfce-panel-wasm/www` ([XFCE_PANEL_WASM.md](XFCE_PANEL_WASM.md)):
  broadwayd and upstream `broadway.js`, the D-Bus bus, xfconfd,
  `xfconf-query`, xfce4-panel, xfce4-about and the panel's default layout;
- `.parity/xfce-session-wasm/www` ([XFCE_SESSION_WASM.md](XFCE_SESSION_WASM.md)):
  the process kernel, xfce4-session, xfce4-session-logout, iceauth, the XSMP
  client and upstream's `xfce4-session.xml`.

## What runs

```text
page: desktop.html, desktop-page.mjs
  broadway.js <-> broadwayd.wasm         one display for every GTK process
  gdbus-wasm-bus (wasm:bus=session)       GLib's GDBusDaemon
  xfconfd                                 xfce4-panel and xfce4-session channels
  proc-kernel.mjs                         pids, spawn, wait, signals, ICE routing
    100 xfce4-session                     org.xfce.SessionManager, XSMP listener
      101 iceauth source ...              publishes the ICE cookies
      102 xfce4-panel                     session client over D-Bus (RegisterClient2)
      103 xsmp-client                     session client over XSMP (libSM)
      ... what the panel launches         xfce4-about, xfce4-session-logout,
                                          xfce4-panel --preferences
```

1. `desktop-page.mjs` starts the bus and xfconfd. xfconfd serves the panel's
   own `migrate/default.xml` as the system `xfce4-panel` channel and the
   `xfce4-session` channel from two layers: upstream's
   `settings/xfce4-session.xml` in `/etc/xdg` and `vibeos-desktop-session.xml`
   in `/etc/xdg/vibeos`, which comes first in `XDG_CONFIG_DIRS`. The vibeOS
   layer names the failsafe session `vibeOS`: upstream's entry for the
   panel (command `xfce4-panel`, priority 25) and the XSMP client (priority
   30). Upstream's own failsafe session also starts xfwm4, xfsettingsd,
   Thunar and xfdesktop, which are not programs of this system.
2. The page spawns `xfce4-session` through the kernel with the session
   environment (`USER=xfce`, `PATH=/usr/bin`, `XDG_CURRENT_DESKTOP=XFCE`,
   `FONTCONFIG_FILE=/etc/fonts/fonts.conf`, `FONTCONFIG_PATH=/etc/fonts`,
   `XFSM_VERBOSE=1`, ...). Its children inherit it, with the
   `SESSION_MANAGER` xfce4-session adds.
3. xfce4-session owns `org.xfce.SessionManager`, listens for XSMP on the wasm
   ICE transport, runs iceauth and starts the session. xfce4-panel registers
   over D-Bus: libxfce4session-client uses its D-Bus backend unless the
   display is X11 or Wayland, so the panel does not need XSMP or
   libxfce4ui's XfceSMClient. The XSMP client registers over XSMP. In
   failsafe mode both are accepted as new clients without a saved id.
4. The panel's Action Buttons plugin finds `org.xfce.SessionManager` and asks
   it `CanShutdown`, `CanRestart`, `CanSuspend`, `CanHibernate` and
   `CanHybridSleep`; with no logind or ConsoleKit only Log Out and Switch
   User are enabled. Its button reads "vibeOS User" (`g_get_real_name ()`).
5. Log Out... calls `Logout` over D-Bus; xfce4-session shows its logout dialog.
   Log Out in the dialog: xfce4-session sends SaveYourself (shutdown) to the
   XSMP client and QueryEndSession to the panel, then Die to the client and
   EndSession and Stop to the panel. The client closes its connection and
   exits, the panel answers both requests and quits, xfce4-session removes
   its ICE cookies (iceauth again), releases its bus name and exits with
   status 0, which the kernel reports to the page.

`window.vibeosDesktop` exposes `kernel`, `router`, `services`,
`xfconfQuery ()`, the session's `pid` and `done` (its wait status);
`window.vibeosDesktopLog` holds the processes' output.

## What this needed

- **The browser's size before the first draw.** Upstream `broadway.js` sends
  the browser size only in `start ()`, which runs when broadwayd first draws.
  Here the first GTK client to map anything is the panel, and GDK leaves its
  monitor at 0x0 when broadwayd reports the default 1024x768; xfce4-panel
  then hides its windows ("monitor (null) not found") and nothing ever draws.
  `broadway-socket.js` now does on `open` what the first command does
  ([XFCE_BROADWAY_BROWSER.md](XFCE_BROADWAY_BROWSER.md), "Upstream issues").
- **The user and group database.** musl's `src/passwd` from the Emscripten
  tree replaces Emscripten's stubs, and `__syscall_getgroups32 ()` in
  `vibeos-proc.c` answers the POSIX count query. Without them
  libxfce4util's kiosk warned "Unable to determine your username" and then
  "Unable to determine the number of groups", and denied every kiosk
  capability ([XFCE_SESSION_WASM.md](XFCE_SESSION_WASM.md), "Build").
- **Icons and settings.** The logout dialog's `xfsm-*` icons and
  `org.xfce.session` come from xfce4-session's `icons/` directory into the
  hicolor theme of both data packages. GTK's settings file is
  `/etc/xdg/gtk-3.0/settings.ini` (Tango, DejaVu Sans 9), because this GTK
  build's compiled-in sysconfdir is a build-host path.

Not adopted: the xfce4-settings build's GTK module that follows Appearance
changes live (`xfsettingsd-gtk-settings-sync`). This page runs no xfsettingsd
and no settings dialogs, so GTK's settings come from `settings.ini` at start.

- **Shared files by content.** The kernel shares the home directory by copy
  ([XFCE_SESSION_WASM.md](XFCE_SESSION_WASM.md), "Processes"). `proc-worker.js`
  decided what a process changed by modification time, so the panel handed
  back its inherited startup copy of xfce4-session's verbose log at exit, and
  on a loaded machine that copy replaced the session's final log (the smoke
  then found none of the panel's EndSession responses). A file now counts as
  changed only when its bytes differ.

## Commands

```sh
bash wasm/xfce/session-wasm/build-session-wasm.sh        # stages 2 to 4 at least
bash wasm/xfce/xfce-panel-wasm/build-xfce-panel-wasm.sh
bash wasm/xfce/xfce-desktop-wasm/build-xfce-desktop-wasm.sh
node wasm/xfce/xfce-desktop-wasm/smoke-xfce-desktop.mjs  # add --keep to leave it running
```

The staging script copies the listed modules, checks that `xfce4-panel.js`
links the process runtime, and writes `www-sha256.txt`. The smoke serves
`.parity/xfce-native-desktop/www` with cross-origin isolation, starts its own
headless Playwright Chromium on CDP port 9416 (`XFCE_DESKTOP_CDP_PORT`) with a
profile under `/tmp` that it deletes, and drives the desktop with real mouse
input. Its checks read broadwayd's toplevel registry, the kernel's event list
and xfce4-session's own `XFSM_VERBOSE` log. It waits for the panels to reach
their final place (GTK may map panel-1 at (100,100) first), for the Action
Buttons plugin to have asked xfce4-session, and for the logout dialog to be
mapped, focused and in the same place for a second (GTK maps it at (0,0) and
then centers it) before each click. It writes `desktop-smoke.txt`,
`desktop-log.txt`, `desktop-display-log.txt`, `desktop-verbose-log.txt`,
`desktop-events.json` and `screenshots/01-desktop.png`,
`02-actions-menu.png`, `03-logout-dialog.png` and `04-after-logout.png`.

## Results

Eight runs in a row after the last fixes, all 8 checks passing each time
(on a machine shared with about nine building agents); one of them:

```text
PASS xfconfd serves the vibeOS session: xfce4-session /general/FailsafeSessionName=vibeOS (vibeOS layer, 2 clients), xfce4-panel /configver=2, after 1 queries
PASS xfce4-session is pid 100 (parent 0, the first process); it started iceauth (pid 101), xfce4-panel (pid 102, argv ["xfce4-panel"]) and the XSMP client (pid 103) as its children
PASS the session's xfce4-panel renders (2587 ms): panel-1 1200x27 at (0,0) and panel-2 306x49 at (447,751) are DOCK toplevels of Broadway client 3
PASS both clients are registered with xfce4-session: xfce4-panel over D-Bus (RegisterClient2, "dbus_client_id found" in xfce4-session's verbose log) and the XSMP client over XSMP (it answered the initial SaveYourself); session clients /org/xfce/SessionClients/10caa207ee000179539495200000001000002_0, /org/xfce/SessionClients/10caa207ee000179539495200000001000003_1
PASS no process reports an unknown user or group: getpwuid (), getgroups () and getgrgid () answer from /etc/passwd (xfce:x:1000:1000:vibeOS User) and /etc/group, so libxfce4util's kiosk is active
PASS the panel's Action Buttons menu opens: 139x142 at (1067,21), transient for panel-1
PASS Log Out... in the panel asks xfce4-session over D-Bus; xfce4-session shows its logout dialog (337x184 at (431,308), Broadway client 1 of xfce4-session)
PASS Log Out in the dialog ends the session: the XSMP client got SaveYourself (shutdown) and Die and exited (code 0), xfce4-panel answered QueryEndSession and EndSession over D-Bus, got Stop and exited with code 0, xfce4-session exited with status 0 (kernel exit code 0) and no toplevel is left on the display
PASS 8 checks passed, 0 failed in Chrome/159.0.8154.6 (headless, CDP port 9416)
```

## Log lines that remain

- `No GPG agent found`, `No SSH authentication agent found`: xfce4-session's
  agent checks; there are no agents.
- `Failed to get a ConsoleKit proxy: Unable to create socket`: no system bus.
- `g_module_symbol: assertion 'module != NULL'` from xfce4-session: it does
  not link `wasm/xfce/self-dlsym`, so `g_module_open (NULL)` fails.
- `_IceTransTransNoListen: unable to find transport: tcp`: the wasm ICE build
  has only the wasm transport, as intended.
- `GetConnectionUnixProcessID() failed` and the failed `ps -p 0` spawn in the
  verbose log: GDBusDaemon does not know peer pids, so xfce4-session cannot
  name the D-Bus client's program; the kernel answers `ENOENT` for `ps`.
- `liblauncher-CRITICAL: Failed to start file monitor`: no local file monitor
  in GIO on wasm32 (see XFCE_PANEL_WASM.md).

## Files

- `wasm/xfce/xfce-desktop-wasm/build-xfce-desktop-wasm.sh`: staging.
- `wasm/xfce/xfce-desktop-wasm/www/desktop.html`, `desktop-page.mjs`,
  `vibeos-desktop-session.xml`: the page and the vibeOS session layer.
- `wasm/xfce/xfce-desktop-wasm/smoke-xfce-desktop.mjs`: the Chromium proof.

Output: `.parity/xfce-native-desktop/www` (102 MB, entry `desktop.html`).
