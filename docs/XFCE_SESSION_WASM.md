# xfce4-session in WebAssembly

Upstream xfce4-session (commit `f6e8535b698fa8ade9ba8c304920131bbf4b1b4e`, from
`xfce-demo/upstream/xfce4-session`) runs its real session lifecycle in Chromium. It reads
its settings from upstream xfconfd over the wasm D-Bus bus. It listens for session clients
over XSMP, using the real X.Org libICE and libSM, and starts a minimal session with one XSMP
client in another worker. When asked to log out it shows its own logout dialog on the GTK
Broadway display. After a click on Log Out it sends SaveYourself (shutdown) and Die to the
client and exits with status 0.

Everything below is upstream code apart from the pinned patches listed under "Patches" and
the vibeOS process runtime (`wasm/xfce/session-wasm/proc`, `www/proc-*.{js,mjs}`). The
runtime gives wasm modules what a Unix kernel gives processes: spawn, wait, signals, pipes
and a transport between processes.

## Layout

| Path | What it is |
| --- | --- |
| `wasm/xfce/session-wasm/build-session-wasm.sh` | the build, four stages, every input pinned |
| `wasm/xfce/session-wasm/xtrans/Xtranswasm.c` | the Xtrans transport for wasm processes |
| `wasm/xfce/session-wasm/patches/` | xtrans, libICE and GLib gspawn patches |
| `wasm/xfce/patches/xfce4-session-f6e8535b-broadway.patch` | the xfce4-session patch |
| `wasm/xfce/session-wasm/proc/` | process runtime: inbox, spawn, wait4, kill, poll, exit |
| `wasm/xfce/session-wasm/www/proc-kernel.mjs` | the page side of the runtime (the "kernel") |
| `wasm/xfce/session-wasm/www/proc-worker.js` | one worker per process |
| `wasm/xfce/session-wasm/www/session.html`, `session-page.mjs` | the live session page |
| `wasm/xfce/session-wasm/www/vibeos-session.xml` | the vibeOS layer of the xfce4-session channel |
| `wasm/xfce/session-wasm/www/xsmp.html`, `tests/xsmp-*.c` | the two-process XSMP smoke |
| `wasm/xfce/session-wasm/smoke-session-browser.mjs` | Chromium smokes (CDP port 9415) |
| `wasm/xfce/session-wasm/smoke-session-scenario.mjs` | the live session scenario |
| `.parity/xfce-session-wasm/` | build outputs, logs, `www/`, screenshots and smoke results |

## Build

```sh
bash wasm/xfce/session-wasm/build-session-wasm.sh            # all stages
bash wasm/xfce/session-wasm/build-session-wasm.sh --stage=4  # one stage
bash wasm/xfce/session-wasm/build-session-wasm.sh --dry-run  # check pins only
```

Native jobs are limited to 4 (`make -j4`, `ninja -j4`, `BINARYEN_CORES=4`).

1. **X.Org.** xorgproto 2026.1, xtrans 1.6.0, libICE 1.1.2, libSM 1.2.6 and iceauth
   1.0.11, from signed release tarballs (SHA-256 pins in the script). The libraries are
   configured with no socket transports and with `-DWASMCONN`, so `Xtranswasm.c` is the
   only transport. The stage fails if libICE contains a socket transport or lacks the wasm
   one. libSM is built without libuuid; `SmsGenerateClientID ()` then returns NULL, which
   upstream documents and xfce4-session handles with its own ids.
2. **Runtime.** `vibeos-proc.c`, `vibeos-proc-poll.c`, GLib 2.86.0 `gspawn-posix.c` with
   the gspawn patch (compiled with the exact command of the GLib build, linked ahead of
   `libglib-2.0.a`), iceauth linked as a process, and the XSMP test programs. It also
   compiles musl's user and group database (`src/passwd`: `getpw_r.c`, `getpw_a.c`,
   `getpwent_a.c`, `getpwent.c`, `nscd_query.c`, `getgr_a.c`, `getgr_r.c`, `getgrent.c`,
   `getgrent_a.c`) from the same Emscripten 7.0.1 tree with the flags Emscripten uses for
   its own musl. Emscripten leaves that directory out of its libc and links stubs that
   answer "no such user". The `_r` functions and the group functions replace weak stubs;
   `getpwuid ()`, `getpwnam ()` and `getpwent ()` have strong stubs, so `getpwent.c` is
   compiled with them renamed to `__wrap_*` and every program links with
   `-Wl,--wrap=getpwuid,--wrap=getpwnam,--wrap=getpwent` (as it already wraps `exit ()`).
3. **xfce4-session.** `git archive` of the pinned commit, the pinned patch, Meson with
   `-Dbroadway=enabled -Dx11=disabled -Dwayland=disabled -Dpolkit=disabled`. Builds
   `xfce4-session`, `xfce4-session-logout`, `xfce4-session-settings` and
   `libxfce4session-client`. The stage fails on any wasm-ld signature mismatch warning,
   because such a call links as a trap.
4. **Browser.** Relinks `xfce4-session` and `xfce4-session-logout` from Meson's own link
   command as worker programs (`-sPROXY_TO_PTHREAD`), with the runtime, the patched gspawn
   and the D-Bus transport objects of `.parity/dbus-wasm`. It also packages a small root file
   system (fontconfig, DejaVu Sans, the Tango and hicolor icon themes, xfce4-session's own
   icons from its `icons/` directory (`org.xfce.session` and the `xfsm-*` actions the logout
   dialog shows), GTK settings, `/etc/passwd` and `/etc/group`, upstream's
   `xfce4-session.xml`) and stages the page into `.parity/xfce-session-wasm/www`.

   `/etc/passwd` holds `root:x:0:0:root:/root:/bin/sh` and
   `xfce:x:1000:1000:vibeOS User:/home/xfce:/bin/sh`, `/etc/group` `root:x:0:` and
   `xfce:x:1000:`. GLib, the logout dialog ("Log out vibeOS User") and libxfce4util's kiosk
   read them. See "User and group" below for the uid that `getuid ()` answers.

   The GTK settings file is `/etc/xdg/gtk-3.0/settings.ini` (Tango icons, DejaVu Sans 9).
   GTK reads `$XDG_CONFIG_DIRS/gtk-3.0/settings.ini` and its compiled-in
   `GTK_SYSCONFDIR/gtk-3.0/settings.ini`, and this GTK build's `GTK_SYSCONFDIR` is a path on
   the build host (`.parity/xfce-gtk3-build/gtk-prefix/etc`), so `/etc/gtk-3.0` is never
   read. The pages set `FONTCONFIG_FILE=/etc/fonts/fonts.conf` and
   `FONTCONFIG_PATH=/etc/fonts`, so fontconfig finds `conf.d` next to `fonts.conf`.

Inputs from other builds (consumed, never modified): GTK 3 Broadway and the merged GLib
prefix (`.parity/xfce-gtk3-build`), the Broadway host archive and
`vibeos-broadway-wasm-client.pc` (`.parity/broadway-wasm`), libxfce4util, libxfce4ui and
xfconf (`.parity/xfce-deps`), and the D-Bus bus, xfconfd and transport objects
(`.parity/dbus-wasm`, see [XFCE_DBUS_WASM.md](XFCE_DBUS_WASM.md)).

## User and group

Every vibeOS native process runs as the regular user `xfce`, uid 1000 and gid 1000
("vibeOS User", home `/home/xfce`), not as root. Emscripten 7.0.1 answers `getuid ()`,
`geteuid ()`, `getgid ()` and `getegid ()` from JavaScript (`src/lib/libsyscall_shared.js`,
0 in a browser) and `getresuid ()`, `getresgid ()` and `getgroups ()` from weak C stubs that
also say 0, so every program used to run as uid 0: Thunar and Mousepad showed "you are using
the root account", BusyBox's prompt ended in `#`, and GLib looked up user 0.

`wasm/xfce/session-wasm/proc/vibeos-user.c` defines the syscalls behind them
(`__syscall_getuid32 ()`, `__syscall_geteuid32 ()`, `__syscall_getgid32 ()`,
`__syscall_getegid32 ()`, `__syscall_getresuid32 ()`, `__syscall_getresgid32 ()` and
`__syscall_getgroups32 ()`) for uid and gid 1000. A wasm definition takes the place of the
JavaScript library function (Emscripten imports only what the module leaves undefined) and a
strong one replaces the weak stub, so no link flag is needed. `getgroups (0, NULL)` answers 1
(the user's own group); the stub answered `EINVAL`, which libxfce4util's kiosk took as a
broken setup. There is no `setuid ()`: the `set*id ()` calls keep their stubs.

Stage 2 compiles it to `.parity/xfce-session-wasm/obj/vibeos-user.o`, and every native
program links it together with musl's passwd and group lookup (stage 2 above) and the
`/etc/passwd` and `/etc/group` of `session-wasm/rootfs/etc`: the session, smclient, panel,
settings, xfdesktop, Thunar, Mousepad, appfinder, notifyd, the D-Bus modules, the Broadway
demos, xfw-broadway and the terminal (whose runtime build compiles its own copy into
`.parity/terminal-wasm/term-obj`). None of the 128 generated `.js` glue files under `.parity/*/www`
imports a `__syscall_get*id32` function any more (before, the panel, session and broadwayd
glue did). Proof in Chromium: `id; whoami` in xfce4-terminal prints
`uid=1000(xfce) gid=1000(xfce) groups=1000(xfce)` and `xfce`
(`terminal-wasm/smoke-terminal-gtk.mjs`), and the Thunar and Mousepad smokes check that their
windows have no root warning bar.

## Patches

| File | Purpose | SHA-256 |
| --- | --- | --- |
| `session-wasm/patches/xtrans-1.6.0-wasm.patch` | registers `Xtranswasm.c` in `Xtransports[]` under `WASMCONN` | `e90e4d5f7a1f7b52c30ece9a5d01fdf8d3aab7b580c243e92af14e2ccf9040bc` |
| `session-wasm/patches/libICE-1.1.2-wasm.patch` | `IceLockAuthFile ()` creates the lock with `O_EXCL` on Emscripten, whose MEMFS has no hard links | `f363dd212daa286cbb60c0c3b5ed0246a9f3916218e269e74adc4aefedbc0414` |
| `session-wasm/patches/glib-2.86.0-gspawn-wasm.patch` | GLib spawns a new process through `vibeos_proc_spawn ()` instead of `fork ()`/`exec ()`, and through the runtime's `vfork ()`/`execve ()` when the caller passes a child setup function or remapped descriptors (input file pinned at `f89484aa...`, result at `e43a9616...`) | `55cddece72b2297efc383c6c7e4bdbc7b8ab0f766e57065c3216a00c0eb2c25a` |
| `patches/xfce4-session-f6e8535b-broadway.patch` | Broadway backend and XSMP without X11 (below) | `85fce7efc057b93461360d47e3f72d5735edcd6b69201161563bd503d68d93e3` |

The xfce4-session patch:

- adds a `broadway` Meson feature next to x11 and wayland, accepted by the backend check
  at `meson.build:134`;
- defines `ENABLE_XSMP` when libICE and libSM are found (and with X11, so the X11 build is
  unchanged) and moves the XSMP code (`ice-layer.c`, `sm-layer.c`, the `Sms*` calls in
  the manager, client and properties code, iceauth and the `_IceTransNoListen` check) from
  `ENABLE_X11` to `ENABLE_XSMP`. GDK X11 calls (`gdkx.h`,
  `gdk_x11_set_sm_client_id ()`), the fadeout and the legacy session stay X11 only;
- gives `xfce4-session-settings` the libICE/libSM dependency, so `session-editor.c`
  includes the real `<X11/SM/SMlib.h>` from the libSM build (no conditional include);
- adds `WINDOWING_IS_BROADWAY ()`;
- declares `_IceTransNoListen ()` with xtrans's real prototype;
- on Emscripten only, runs `iceauth source FILE` through `g_spawn_command_line_sync ()`
  instead of `system ()`, which needs `/bin/sh`.

## How it runs

`session.html` loads upstream `broadway.js` and the split Broadway layout
([XFCE_BROADWAY_BROWSER.md](XFCE_BROADWAY_BROWSER.md)). Then `session-page.mjs`:

1. starts GLib's GDBusDaemon (`gdbus-wasm-bus`) at `wasm:bus=session` and upstream
   xfconfd. xfconfd reads the xfce4-session channel from two system layers: upstream's
   `settings/xfce4-session.xml` in `/etc/xdg` and `vibeos-session.xml` in
   `/etc/xdg/vibeos`, which comes first in `XDG_CONFIG_DIRS`. The page waits until
   `xfconf-query` reads `/general/FailsafeSessionName=vibeOS` (vibeOS layer) and
   `/sessions/Failsafe/Count=5` (upstream layer);
2. spawns `xfce4-session` through the kernel. It connects to the bus, owns
   `org.xfce.SessionManager`, listens with `IceListenForConnections ()` on the wasm
   transport (`SESSION_MANAGER=wasm/emscripten:/tmp/.ICE-wasm/<id>`), runs `iceauth`
   as a child process to publish its cookies in `~/.ICEauthority`, and starts the
   failsafe session `vibeOS`: one `xsmp-client` (a plain libSM client, `tests/xsmp-client.c`);
3. the client registers, sets its properties and answers the initial SaveYourself;
4. `window.vibeosSession.logout ()` spawns upstream `xfce4-session-logout`, which calls
   `Logout` over D-Bus. xfce4-session shows its real logout dialog on the display;
5. Log Out in the dialog: xfce4-session sends SaveYourself (shutdown); the client saves
   and answers; xfce4-session sends Die; the client closes its connection and exits;
   xfce4-session releases its bus name, removes its ICE authority entries (iceauth again)
   and exits with status 0, which the kernel reports to the page as a wait status.

The upstream failsafe session (xfwm4, xfsettingsd, xfce4-panel, Thunar, xfdesktop) is not
used because none of those run as session processes yet. The vibeOS layer only replaces
`FailsafeSessionName`; it does not edit upstream's file.

### Processes

One Emscripten module instance in one Web Worker is one process, with its own memory, file
descriptors, environment and pid. `proc-kernel.mjs` starts programs from a table
(`{ name: { script, factory, display } }`). It reports exits to parents (SIGCHLD and
`waitpid ()`), delivers signals, routes XSMP connections between processes and joins
processes to the D-Bus bus. A program missing from the table fails the spawn with `ENOENT`
(44: the processes' libc is Emscripten's musl, which numbers errno as WASI does, so the
kernel answers 44 for `ENOENT` and 71 for `ESRCH`, not Linux's 2 and 3). GTK programs
(`display: true`) get their worker from the Broadway
split layout, so their windows appear on the one display. Everything the page sends to a
process goes into an inbox ring in that module's shared memory, drained by one pump thread.
A worker that sleeps in `main ()` never runs its own event loop, so a postMessage would not
reach it.

The home directory and `/tmp` are shared by copy: a process hands the files it changed
there to the kernel before every spawn and at exit, and every process started afterwards
gets them. "Changed" means the bytes differ from what the process was given or last
handed over. An earlier version compared modification times with the time of the last
sync, which counted files written in the same millisecond as that sync (every inherited
file) as changed: xfce4-panel then returned its stale startup copy of xfce4-session's
verbose log at exit, and under load that copy could arrive after xfce4-session's last
update and replace it. That is enough for iceauth and `~/.ICEauthority`. It is not a live shared file
system: two running processes do not see each other's writes.

### The wasm Xtrans transport

`Xtranswasm.c` plays the role of the Unix socket transport. A listener is a name under
`/tmp/.ICE-wasm/`, the address family is `AF_UNIX`, and libICE treats a connection as local,
exactly as it treats a Unix socket. Inside one module a connection is two pipes. Between
modules the kernel routes bytes in order: outgoing bytes leave through `Module.iceWasm.send`,
incoming bytes arrive in a pipe through the inbox. libICE and libSM use it unchanged, so
`IceConnectionNumber ()` gives a pollable descriptor for GLib watches.

### Process exit with -sPROXY_TO_PTHREAD

GTK programs run `main ()` on a pthread so that the worker's own thread stays free for the
Broadway and D-Bus bytes. Emscripten then proxies `exit ()` to that worker thread and runs
the `atexit ()` handlers there (`exitRuntime ()`). That thread also serves every proxied
syscall. xfce4-session's handler `xfconf_shutdown ()` flushes its D-Bus connection and
waits for GDBus's worker thread, whose `poll ()` is proxied to the thread that runs the
handler, so the process deadlocked after logout. Every program therefore links with
`-Wl,--wrap=exit`, and `__wrap_exit ()` in `vibeos-proc.c` runs the handlers on the calling
thread first, as C specifies (musl's `__funcs_on_exit ()` consumes each handler, so
Emscripten's later call finds none). It also tells the worker about the exit, because
Emscripten skips `Module.onExit` while another thread keeps the runtime alive.

### poll ()

`vibeos-proc-poll.c` replaces libc's `poll ()` in programs without a display. On the main
runtime thread it sleeps in `emscripten_futex_wait ()` between probes, which returns as soon
as another thread proxies work to it. It ignores negative descriptors as POSIX requires:
Emscripten reports `POLLNVAL` for them, and `g_spawn_sync ()` polls `{ stdout, -1 }` when it
captures only stdout, which otherwise never sleeps. GTK programs use the Broadway host's
`poll ()` instead, which skips negative descriptors the same way.

`vibeos-proc.c` also defines `__syscall_getgroups32 ()`: a process belongs to one group,
its gid. Emscripten's weak stub answers `EINVAL` to `getgroups (0, NULL)`, the POSIX query
for the number of groups, and libxfce4util's kiosk then disabled every kiosk capability
("Unable to determine the number of groups for your user account").

## Privileged helpers and power actions

`xfsm-shutdown-helper` is not built for the browser: it runs as root through `pkexec` and
calls `poweroff`/`reboot`, and neither exists here. The build uses `-Dpolkit=disabled`, and
there is no logind or ConsoleKit (no system bus). Upstream's own fallback then reports that
Restart and Shut Down are unavailable: `CanRestart`/`CanShutdown` answer false and the
dialog shows both insensitive. By upstream's code path (not exercised by the smoke), a D-Bus
`Restart` or `Shutdown` request still ends the session like a logout, and then `name_lost ()`
logs "Failed to shutdown/restart: Failed to restart (...)" from the fallback. Log Out
works. Suspend and hibernate are unavailable the same way.

## Smokes

```sh
TMPDIR=<scratch dir> node wasm/xfce/session-wasm/smoke-session-browser.mjs                # both
TMPDIR=<scratch dir> node wasm/xfce/session-wasm/smoke-session-browser.mjs --only=session
```

The smoke serves `.parity/xfce-session-wasm/www` with cross-origin isolation and starts its
own headless Playwright Chromium on CDP port 9415 (`XFCE_SESSION_CDP_PORT`). The profile
lives under `TMPDIR` and is deleted afterwards. Chromium itself keeps `/tmp` as its
`TMPDIR`, because its singleton socket path must fit in a `sockaddr_un`. Results go to
`.parity/xfce-session-wasm/browser-smoke-*.txt`, logs to `session-browser-log.txt`,
`session-display-log.txt` and `session-verbose-log.txt` (xfce4-session's own
`XFSM_VERBOSE` trace), and screenshots to `xsmp-smoke.png`, `session-running.png`,
`session-logout-dialog.png` and `session-after-logout.png`.

- `xsmp`: the X.Org stack between two processes (`xsmp-manager` and `xsmp-client`):
  listen, iceauth as a child (stdout captured through a pipe), connect, MIT-MAGIC-COOKIE-1
  authentication, RegisterClient, SetProperties, SaveYourself, SaveYourself (shutdown),
  Die, CloseConnection and exit statuses through `waitpid ()`.
- `session`: the live scenario under "How it runs". The smoke finds the dialog in
  broadwayd's toplevel registry, waits until it is focused and has kept its place for a
  second (GTK maps it, then centers it on the monitor), and clicks Log Out at
  the button's place in it (`XFCE_SESSION_LOGOUT_X`/`_Y`, default 65,92).

The combined desktop, where xfce4-session starts xfce4-panel, is
[XFCE_NATIVE_DESKTOP.md](XFCE_NATIVE_DESKTOP.md).

## Known gaps

- `g_module_open (NULL)` fails in a static wasm program, hence the GModule criticals in the
  log. The panel's `wasm/xfce/self-dlsym` gives static programs `dlsym ()` on their own
  symbols and could be linked here as well.
- The XSMP session client of this page is a plain libSM program. xfce4-panel does not
  need XSMP: libxfce4session-client uses its D-Bus backend (`RegisterClient2`) unless the
  display is X11 or Wayland. libxfce4ui in `.parity/xfce-deps/prefix` now builds
  `XfceSMClient` with libSM and libICE (the deps build's libxfce4ui patch, not this
  build), so `libxfce4ui-2.pc` requires `sm` and `ice`; programs that link it find them in
  this build's `prefix/lib/pkgconfig`.
- `xfce4-session-settings` is built but not linked for the browser.
- Shared files are copies (see "Processes").
