# vibeOS session runtime

One page runs one XFCE session: one GTK Broadway display, one D-Bus session
bus, one xfconfd and one process kernel. Every native program is a process
of that kernel, in its own Web Worker, and every process sees the same
`/home/user` and `/tmp`.

Inside vibeOS (the full build) the session runs on the vibeOS kernel:
`/home/user` and `/tmp` are the vibeOS kernel's own files, the user's shell
is dsh, and every vibeOS command is a program in the session's `/bin`
(`docs/UNIFIED_KERNEL.md`). This document describes the session itself;
standalone (its own smoke, no `window.parent.vibeosNativeHost`) it keeps its
own home in IndexedDB and runs BusyBox `sh`.

- Build: `bash wasm/xfce/vibeos-session-wasm/build-vibeos-session-wasm.sh`
  (output `.parity/vibeos-session-wasm/www`)
- Smoke: `node wasm/xfce/vibeos-session-wasm/smoke-vibeos-session.mjs`
- Staged by `node tooling/stage-native.mjs` as `public/native/session`
  (manifest, `NOTICE.txt`, `SOURCE-OFFER.txt`, `licenses/`)
- In vibeOS: the menu's Thunar, Mousepad, Terminal, Application Finder, Xfce
  Settings and Notifications (native) entries spawn into one shared session
  frame with `?wm=1`, every GTK window a vibeOS window
  (`docs/VIBEOS_NATIVE_SESSION.md`). The six per-app runtimes these
  programs came from are no longer staged.

## Layout

```
page (index.html, vibeos-session.mjs)
  broadwayd.wasm + broadway.js      the one display (broadway-split.js)
  gdbus-wasm-bus.wasm               GLib's GDBusDaemon at wasm:bus=session
  proc-kernel.mjs                   the process kernel
    kernel-tty.mjs                  ptys (N_TTY), pipes
    kernel-fs.mjs                   /home/user (IndexedDB) and /tmp, standalone
  rootfs.data + rootfs.json         the read-only root file system
workers (proc-worker.js), one per process
  xfconfd, xfce4-notifyd            started with the session
  thunar, mousepad, xfce4-terminal, sh (BusyBox, standalone), ...
```

At load the page fetches the root file system, opens the home directory
(inside vibeOS: attaches to the vibeOS kernel's file system; standalone:
IndexedDB database `vibeos-session-home`, or `/etc/skel` for a new one),
starts the bus, the kernel, then `xfconfd` and, once xfconfd owns
`org.xfce.Xfconf`, `xfce4-notifyd`, then the programs of `?apps=`
(see "Startup").

### D-Bus off the page

The bus (`gdbus-wasm-bus.wasm`) runs in a Worker of its own,
`dbus-wasm-bus-worker.mjs`, started by `startBusWorker ()` in
`dbus-wasm-host.mjs`. When a process connects to `wasm:bus=session`,
`ProcKernel` creates a MessageChannel, gives one port to the bus Worker and
transfers the other to the process worker (`dbus-port`). `proc-worker.js`
then sends the connection's bytes on that port and writes what arrives into
the transport's pipe (`_gdbus_wasm_fd_write`), so D-Bus traffic between
processes never passes through the page's main thread. Bytes the transport
sends before the port arrives wait in the worker, in order. When a process
ends, the page tells the bus Worker (`disconnect`), which ends the
connection as an `eof` from the process would, and the bus drops the peer
and its names. If the bus Worker does not start within 30 s, or with
`?bus=page`, the bus runs on the page as before: the kernel relays the
bytes (`dbus-relay`, `dbus-output`, the inbox).

Before this, the bus's own pipe syscalls, its port handlers and every
relayed message were tasks on the page's main thread, together with
broadwayd and the window manager.

### pthread Workers from the page

The page makes every pthread Worker of the processes and of the bus
Worker (`pthread-port.js`). A process or bus Worker gets the script's URL
(`pthreadUrl` in its start message), and `vibeosPageThreads ()` replaces its
`Worker` with a stand-in: Emscripten's `new Worker ()` sends one end of a
MessageChannel to the page (`pthread-worker`), the kernel or
`startBusWorker ()` makes a Worker named `em-pthread` from
`pthread-port.js` and passes the port on, and that Worker loads the
program's script with `postMessage` and `onmessage` bound to the port.
`terminate ()` is `pthread-terminate`; the page reports a pthread
Worker's errors back as `pthread-error`. The kernel ends a process's
pthread Workers when it reaps the process or the process calls execve ().

Before this, each process and the bus Worker made its own pool. Firefox
153.7.0esr driven over WebDriver BiDi can block forever in such a nested
`new Worker ()` under heavy CPU load. On devbox (28 cores) with 16 CPU
burners on 2026-11-25, 3 of 10 BiDi-driven boots stalled this way (0 of
10 plain headless boots, same load): one process worker (xfce4-panel,
xfdesktop or xfconfd) stuck in `PThread.init ()`, which makes the 8 pool
Workers before `main ()`, while the page's own thread still made a Worker
in 3 ms. A stuck bus pool cost 30 s before the page bus took over, and a
stuck xfconfd left the session without processes until vibeOS gave up on
it after 120 s. With the page making the Workers, 24 of 24 BiDi-driven
boots under the same load came up.

## The kernel: what was merged

Before this runtime there were two kernels:

- the session kernel (`wasm/xfce/session-wasm`): process table, spawn, exit,
  wait, signals, D-Bus routing, ICE, and a content sync of the home
  directory (each process had its own copy; the page copied changed files
  between them when a process exited or on a timer);
- the terminal kernel (`wasm/xfce/terminal-wasm`, itself a copy of the
  first): the same plus kernel file descriptors (`vibeos-kfd.c`,
  `vibeos-kfd.js`), ptys and the N_TTY line discipline, pipes between
  processes (`vibeos-kpipe.c`), sessions, process groups, the controlling
  tty, `vfork ()` and `execve ()`.

They are now one implementation in `wasm/xfce/session-wasm`:

| Side | Files |
| --- | --- |
| C (linked into every process) | `proc/vibeos-proc.c`, `vibeos-proc.h`, `vibeos-kfd.c`, `vibeos-kfd.js`, `vibeos-kfd-internal.h`, `vibeos-kpipe.c` and `vibeos-proc-poll.c` (processes without a display), `vibeos-vfork.h`, `vibeos-user.c` |
| Page | `www/proc-kernel.mjs`, `www/kernel-tty.mjs`, `www/kernel-fs.mjs` (new), `www/proc-worker.js`, `www/pthread-port.js` |

The terminal kernel was the superset, so it became the base, with these
changes:

- the content sync is gone (`sharedFiles`, `collect`, the `shared` message,
  `collectShared` in the worker). It cannot be made correct: two running
  processes each held a copy, so a write was invisible to the other until
  one exited, and the last writer won. The shared file system below
  replaces it;
- a new kernel request `VIBEOS_K_FS` (18) carries every file system
  operation on the shared mounts;
- open files of the shared file system are kernel handles (`kh`) that pass
  through `spawn` and `execve ()` like the other kernel descriptors;
- the worker builds each process's root file system from the page's one
  read-only package (`rootfs`), so programs are linked without a data
  package;
- `ProcKernel` takes `fs` (a started `KernelFs`), `rootfs` and `resolve`
  (path to program name through the `#!vibeos-wasm NAME` descriptor), and
  `subscribe (cb)` for kernel events;
- the inbox pump of each process no longer waits for its own writes into
  local pipes (D-Bus streams, a child's stdout): it hands them to the main
  runtime thread in order and goes on. Waiting deadlocked a process whose
  main runtime thread was itself waiting for a kernel reply inside a call
  proxied from another thread (Emscripten does not run a second queued call
  while it runs one, so the reply the pump carried never arrived).

`wasm/xfce/terminal-wasm/proc` and `terminal-wasm/www/{proc-kernel.mjs,
kernel-tty.mjs,proc-worker.js}` are superseded: `build-terminal-wasm.sh` and
`build-vte-terminal.sh` compile and stage the session-wasm files. They are
left on disk because `wasm/` is not under version control here.

Every process of this runtime links the same kernel objects, compiled once
in stage 1 of the build: `vibeos-proc.o`, `vibeos-kfd.o`, GLib's patched
`gspawn-posix.o`, `vibeos-user.o` and musl's passwd and group lookup, with
`--wrap` for `exit _exit _Exit ioctl fcntl dup dup2 dup3 close open chdir
__sigaction sigaction __ptsname_r ptsname_r write writev` and `--js-library
vibeos-kfd.js`. BusyBox also links `vibeos-kpipe.o` (`--wrap=pipe,pipe2`) and
`vibeos-proc-poll.o`.

`vibeos-proc-write.o` wraps `write` and `writev`, and `vibeos-kfd.c`'s
`close`, so that each advances the process's change word
(`vibeos_proc_fd_changed ()`). A pthread cannot block in `poll ()` on its
descriptors, because they live on the main runtime thread. So
`vibeos-proc-poll.c` and the Broadway client's `poll ()`
(`broadway-wasm-host.c`) probe and then wait on that word, capped by the
old backoff from 1 ms to 250 ms. A write by any thread of the process, or
an inbox frame, ends the wait at once. Before, the wait was a plain sleep,
and a reader that had been idle noticed new bytes only at its next probe.
Every D-Bus round trip crosses several such readers (the GDBus worker
thread, the transport's pump thread, the caller's main loop), and after a
quiet moment each one took about 500 ms.

Round trips measured with a test program (`GetId` on the bus, and
`GetProperty` on xfconfd through the bus), 30 calls each, medians in ms,
Chromium, host load 18 to 23. "busy page" keeps the page's main thread
busy 7 ms of every 10 ms.

| | bus, back to back | bus, 50 ms between calls | xfconfd, back to back | xfconfd, 50 ms between | xfconfd, busy page |
|---|---|---|---|---|---|
| before | 32.0 | 506.3 | 32.0 | 506.3 | 255.9 |
| bus Worker only | 31.9 | 506.8 | 17.4 | 506.5 | 68.8 |
| wakeups only | 8.3 | 7.3 | 7.4 | 15.4 | 27.6 |
| both | 2.8 | 4.4 | 6.0 | 8.3 | 7.0 |

Firefox ESR 153 shows the same: xfconfd after 50 ms between calls, 507.2 ms
before and 7.1 ms with both.

## The shared file system and its consistency model

`kernel-fs.mjs` keeps one inode tree on the page (standalone; inside
vibeOS `src/dom/nativeFs.ts` answers the same requests from the vibeOS
kernel, `docs/UNIFIED_KERNEL.md`). Processes mount it at
`/home/user` and `/tmp` with the Emscripten file system type `VKFILES`
(`vibeos-kfd.js`); everything else is the process's own MEMFS.

- **One copy.** File data live only in the kernel. Every `read`, `write`,
  `truncate`, `rename`, `unlink`, `mkdir`, `symlink`, `readdir` and
  `stat` is a synchronous kernel request from the process. A write is
  visible to every other process as soon as the call returns
  (`cat > /tmp/f` in one shell, `cat /tmp/f` in another, a Mousepad save
  read by Thunar and `ls`).
- **Caches.** A process caches lookups and attributes, and the contents of
  small files it opened read only. A
  shared generation counter (a `SharedArrayBuffer` word) and 4096 slot
  counters (`slotBuffer`, one per inode number modulo 4096) count changes:
  a change to an inode moves its slot, a new or removed entry moves the
  directory's slot, and under the vibeOS kernel (nativeFs.ts, where
  inode numbers follow paths) a rename or rmdir moves the shared counter;
  kernel-fs.mjs keeps an inode's number across a rename and moves only
  slots. A cached entry is used only while the shared counter, its own
  slot and its directory's slot have not moved, so a stale name or size
  is never seen after a change completed, and one program writing a file
  leaves the other programs' caches of other files alone. A process also
  remembers the names a directory did not have (an ENOENT lookup, and
  every name a READDIR did not list) with the shared counter and the
  directory's slot read before it asked; a new entry moves that slot, so
  garcon's repeated probes of absent menu and .directory files are
  answered without a request.
- **Small files read whole.** Under the vibeOS kernel an `O_RDONLY` OPEN
  of a file of up to 60 KB returns the file and its attributes in the
  reply (nativeFs.ts), and the process answers READ, SEEK, fstat and
  mmap of that handle itself (vibeos-kfd.js). The copy is used only while
  the shared counter and the file's slot stand where they stood when the
  server read the file; once either moves, or the handle is passed to a
  child, the process sends the copy's offset to the server with a SEEK
  and goes back to asking. garcon reads every .desktop file twice at
  panel start, so this takes the READ, SEEK and HSTAT requests out of the
  panel's boot.
- **Open files.** An open file description is a kernel handle with a
  kernel offset, shared by every descriptor that came from it (`dup`, a
  child's inherited stdout, `>>` appends: `O_APPEND` writes land at the
  end in the kernel). A file unlinked while open stays readable and
  writable until its last close.
- **mmap.** A mapping is a private copy; `msync` writes it back.
- **Persistence.** Standalone, `/home/user` is written to IndexedDB 150 ms after a
  change (write behind) and when the page is hidden (`pagehide`); closing
  the tab within that window can lose the last change. `/tmp` lives in
  memory and starts empty at every load. Only one page owns the store (a
  Web Lock): a second tab gets a home directory in memory and says so in
  its log.
- **Change notifications.** GLib has no file monitor backend on wasm32, so
  every relinked program gets a directory monitor that rescans the folder
  once a second (`gio-dir-monitor.c`, below): xfdesktop and Thunar show a
  file another process made, renamed or removed within about a second.
- **What it is not.** There are no hard links, devices or FIFOs in the
  shared mounts. Mode bits are kept and reported but not enforced; every
  process is uid 1000. The limits are 512 MiB per file and 1 GiB in total.
- **A program's own data package.** A program linked with its own
  package (the runtimes that have no `rootfs.data`) may put files under
  `/home/user` or `/tmp`; when the shared mounts are set up, those that the
  shared file system does not have yet are copied into it, and the shared
  copy wins from then on.
- **The root file system** (`rootfs.data`) is read only and shared: every
  process maps the same bytes. A process that writes such a file (for
  example under `/etc`) gets a private copy first; other processes never
  see that change and it ends with the process.
- **How the root file system loads.** tooling/stage-native.mjs stages
  `rootfs.data.gz` (gzip -9, 6.12 MB for 13.03 MB) next to `rootfs.data`,
  because Cloudflare compresses only listed Content-Types and sends
  `rootfs.data` as it is. Inside vibeOS, src/dom/nativeApplications.ts
  fetches the `.gz`, decodes it with `DecompressionStream`, reads the
  .desktop files and icons from it and leaves the bytes as
  `window.vibeosNativeRootfs`; vibeos-session.mjs takes them from its parent
  page instead of fetching the file again. Standalone, the session page
  fetches the `.gz` itself. Both fall back to `rootfs.data`.

## /proc, /sys and uname

The kernel serves two more read-only trees over the same `VKFILES`
requests: `/proc` and `/sys` (`www/kernel-proc.mjs`, class `ProcFs`). Its
inode numbers start at 0x40000000 and its file handles too, far above the
numbers of `kernel-fs.mjs` and `nativeFs.ts`, so `proc-kernel.mjs` sends a
request to `ProcFs` when its inode or handle is in that range and to the
shared file system otherwise. A file's content is made when it is opened
(one snapshot per open file, like Linux's seq files). Every attribute
carries `g: -1`, which never equals the shared counter, and `v: 1`, which
tells `vibeos-kfd.js` not to remember absent names, so no process caches
anything from these trees.

| Path | Content |
| --- | --- |
| `/proc/PID/stat`, `cmdline`, `comm`, `status`, `exe`, `loginuid` | every session and Dusk process in one pid space. `stat` includes measured guest execution/service ticks, waited-child ticks, nice and priority, live assigned thread count, start ticks, and declared WASM heap limit and current memory where observable. Use `procAvailable` to distinguish unavailable browser metrics from real zero; see below. |
| `/proc/stat` | the `cpu` line in clock ticks (100 a second): `user` is the CPU time of every process of this kernel, the ones that ended included, `idle` the rest of uptime times the processors; one `cpuN` line per processor with an equal share (a browser does not say which core ran a Worker); `btime`, `processes`, `procs_running` |
| `/proc/self` | a link to the caller's pid; Emscripten's own `/proc/self/fd` (the descriptors only the process knows) is mounted again at `/proc/PID/fd` |
| `/proc/uptime` | seconds since the vibeOS page loaded (the top window's `performance.timeOrigin`) |
| `/proc/meminfo` | `MemTotal` from `navigator.deviceMemory` (Chromium). Firefox and Safari have none; there it is the sum of the running processes' heap limits (`emscripten_get_heap_max ()`, which `vibeos-proc.c` sends with its inbox, 2 GiB each by default). Used memory is the sum of the processes' wasm memories and the page's JS heap where the browser reports it (`performance.memory`, Chromium); no swap |
| `/proc/cpuinfo` | `navigator.hardwareConcurrency` processors, model name "Wasm (V8)", "Wasm (SpiderMonkey)" or "Wasm (JavaScriptCore)" (short enough for fastfetch's CPU line beside its logo in 80 columns) |
| `/proc/version`, `/proc/swaps` | the uname values; an empty swap table |
| `/proc/mounts` | `rootfs` at `/` (the process's own memory copy of the root image), `vkfs` at the home, `tmpfs` at `/tmp`, `proc`, `sysfs` and `devpts` |
| `/sys/class/drm/card0-Virtual-1/{status,enabled,modes}` | the display: the vibeOS page's viewport in CSS pixels |
| `/sys/class/drm/card0/device/modalias` | the GPU: `of:NgpuTwebglC` and the browser's WebGL renderer (`RENDERER` in Firefox, `WEBGL_debug_renderer_info` in Chromium); empty without WebGL |
| `/sys/devices/virtual/dmi/id/{product_name,product_version,sys_vendor}` | the browser, its version and vendor |

Process accounting uses 100 clock ticks per second. No browser API exposes
a Worker's host OS CPU clock or private virtual address space. Native
WASM user ticks measure time between completed futex waits on the
application's threads, via `proc/vibeos-cpu.c`; they exclude the main
runtime thread, time before the first wait, and the currently unfinished
interval. Dusk user ticks measure synchronous worker task execution
intervals, with synchronous IPC waits excluded. They do not include every
async continuation. System ticks measure synchronous guest kernel service
intervals, not host kernel-mode CPU time. All such measurements are
elapsed-time proxies and may include browser scheduling delays.

Native child ticks accumulate when the parent consumes a child status
with waitpid; Dusk uses its child-exit accounting. Exec retains the
previous image's accumulated user ticks. Thread counts refer to the
runtime thread and assigned WASM pthreads, not unused worker pool slots.
WASM vsize is the declared linear-memory limit, not a host virtual
address space; RSS is current linear memory in 65536-byte pages. The
browser does not provide per-process JS vsize/RSS. For unobservable
fields, numeric stat slots remain zero for compatibility, but
`procAvailable(path, field, callerPid)` is false; clients must not
interpret those zero slots as measurements. Native callers use
`vibeos_proc_available`, and Dusk uses `vibe.proc.available`.

`setpriority` and `getpriority` are supported for guest process, process
group and user selectors. Nice is inherited, clamped to [-20, 19], and
an ordinary guest cannot decrease its nice value (EACCES). Nice weights
queued cooperative guest kernel service requests; it cannot preempt a
busy browser Worker or change host OS thread priorities. For Dusk IPC,
`vibe.proc.setpriority` accepts `{pid, nice, which?}` and returns 0 or
an errno error. `vibe.proc.getpriority` accepts `{pid, which?}` and
returns the signed nice value. PID 0 selects the calling process.
The session kernel's lower-level getPriority returns nice+20 to avoid
ambiguity with negative errno values.

`kill ()` of a pid that `/proc` lists as a vibeOS kernel process goes to
that kernel (`system.hostSignal`, `window.vibeosNativeHost.signal ()`,
which delivers it through `jobs.deliver ()` as dsh's `kill` does), so
xfce4-taskmanager ends a dsh like a program of this kernel.

`statvfs ()` on a mount of the kernel is a request too (`STATFS`, 19),
which `ProcFs` answers for every tree, since only the page knows the
browser's storage. The home has what `navigator.storage.estimate ()`
grants the origin (quota, and quota minus usage free), within
`kernel-fs.mjs`'s own 1 GiB quota where that file system serves; `/proc`
and `/sys` have nothing, as on Linux; `/tmp` has `kernel-fs.mjs`'s quota,
and inside vibeOS (`nativeFs.ts`, Dusk's memory) no figure, so the process
keeps Emscripten's. `vibeos-kfd.js` asks from `FS.statfsNode`.

`uname ()` is a kernel request too (`VIBEOS_K_UNAME`, answered with
`this.uname`: vibeOS, vibeos, 0.1.0, `#1 Browser Worker Userspace`,
wasm32; the values dsh's `uname` prints). `vibeos-uname.c` defines
`uname ()` and replaces Emscripten's JS one in every program (it is one of
the runtime objects); musl's `gethostname ()` calls it, so GLib's
`g_get_host_name ()` and the ICE network ids of xfce4-session name the host
`vibeos`, where they named it `emscripten` before. A process started from a host command gets its host parent from
`getppid ()` (`init.ppid` is the `hostPpid` when it has no parent here).

The root file system has `/etc/os-release` (`rootfs/etc/os-release`:
`ID=vibeos`, `VERSION_ID=0.1.0`).

The window manager and the pointer are vibeOS's (`src/dom/xfwmTheme.ts`,
the page's cursors), and their settings live in the page's xfconf store
(`src/dom/xfconf.ts`). Once the session is ready, `src/dom/nativeSession.ts`
sets `xfwm4 /general/theme`, `xsettings /Gtk/CursorThemeName` and
`/Gtk/CursorThemeSize` in the session's xfconfd too, and again on every
change (one `xfconf-query -n` at a time), so programs that read xfconf see
the theme and cursor vibeOS shows.

## Programs

| Program | Display | Notes |
| --- | --- | --- |
| `thunar` | yes | its plugins linked in; Open Terminal Here needs `xfce-open`, not built |
| `mousepad` | yes | shortcuts plugin; keyfile GSettings in `~/.config` |
| `xfce4-terminal` | yes | VTE; starts `/bin/sh` on a kernel pty |
| `busybox` | no | `sh` and its applets (`/bin`, `/usr/bin` descriptors) |
| `xfce4-appfinder` | yes | also `xfrun4` (collapsed mode) |
| `gtk-client` | yes | the GTK demo program as a process |
| `xfce4-settings-manager` | yes | starts its dialogs with `g_spawn` |
| `xfce4-appearance-settings`, `xfce4-mime-settings`, `xfce4-settings-editor`, `xfce4-mime-helper` | yes | |
| `xfce4-notifyd` | yes | started with the session |
| `xfce4-notifyd-config` | yes | |
| `notify-send` | no | |
| `xfce4-about` | yes | |
| `xfconfd` | no | started with the session; channels in `~/.config/xfce4/xfconf` |
| `xfconf-query` | no | |
| `fastfetch` | no | fastfetch 2.71.0, a command of dsh (`wasm/xfce/fastfetch-wasm`); presets in `/usr/share/fastfetch/presets` |
| `xfwm4` | no | `xfwm4.c`: xfwm4 4.20.0's options and `--version`; a start or `--replace` exits 0, because the HTML window manager manages the display. xfce4-appearance-settings shows "Set matching Xfwm4 theme" only when an xfwm4 is in `PATH` (docs/XFWM4_SETTINGS.md) |
| `xfdesktop-settings` | yes | Desktop (Background, Menus, Icons) of xfdesktop 4.21.1, from the same Meson build as `xfdesktop` (`build-xfdesktop-wasm.sh` saves its link); it writes the `xfce4-desktop` channel of the session's xfconfd, and the running `xfdesktop` applies each change as it is made |
| `xfce4-taskmanager` | yes | xfce4-taskmanager 1.6.0 (`wasm/xfce/taskmanager-wasm`), its Linux backend on this kernel's `/proc`: every process of the session and of the vibeOS kernel, the CPU time and memory of the session's own; End, Kill, Stop and Continue are `kill ()`. No X11 or libwnck, so no window picker and no window names in the tree |

Each program is one `.js` and one `.wasm`, relinked (stage 3) from the
objects and the saved link script of its own build
(`wasm/xfce/vibeos-session-wasm/relink.py`, which reads every `.parity`
input from this checkout's `.parity`, and the xfce4-session diagnostic's
client library from the published `xfce-deps/diagnostic` link instead of
the timestamped run the link was made against); xfce4-about, xfconfd,
xfconf-query, BusyBox and fastfetch are linked from their builds' objects
by the script itself, and xfwm4 is compiled and linked from `xfwm4.c` there. fastfetch also links `vibeos-spawn.c`
(`posix_spawn ()` on the runtime's `vfork ()` and `execve ()`; Emscripten's
libc has only a stub that fails with ENOSYS).
fastfetch prints no Packages line: vibeOS and Dusk have no package
manager or package database for it to count.
Nothing is compiled except the kernel objects, a patched copy of one
libxfconf file and three link-time shims (stage 1,
`docs/VIBEOS_NATIVE_SESSION.md`):
`gdbus-no-fd-passing.c`, linked into every relinked program with
`--wrap=g_dbus_connection_call_with_unix_fd_list[_sync]`, sends a D-Bus
call's fd list only on a connection that can pass fds, so a second
`thunar` or `mousepad` hands its command line to the running instance
instead of losing its bus connection; `gio-dir-monitor.c`, linked into
every relinked program with `--wrap=g_local_file_monitor_new_for_path`,
gives a directory the monitor GLib's build lacks (a rescan in a GLib worker
thread every second, slower for a folder whose scan takes over 20 ms), so
`g_file_monitor_directory ()` no longer returns NULL and xfdesktop shows a
document made by Create Document at once instead of after a reload;
`vte-after-dispose.c`, linked into
xfce4-terminal only with `--wrap=gtk_widget_destroy,g_object_set`, keeps
GtkScrolledWindow from setting properties on a disposed VteTerminal, whose
setters throw and, without C++ exception catching, aborted xfce4-terminal
whenever its window closed.

A program that is a command of dsh (src/dom/nativeHost.ts), started from
a shell on a native terminal (xfce4-terminal) with its output going to
that terminal, gets a terminal of its own for stdin, stdout and stderr:
the page opens a pty
(`window.vibeosSession.spawn (argv, { tty: { rows, cols, onData } })`) the
size of the shell's terminal, with output processing off, and its bytes go
to the shell's output as they are written. `isatty ()` and `TIOCGWINSZ`
then answer as they do for a command run from a shell on Linux, so
fastfetch prints colors and sizes its logo to the terminal. dsh starts a
command whose output goes to the terminal through `vibe.child.start` (the
last command of a line, no `>` redirect, no `$(...)`), and jobControl.ts
answers `startsToTerminal (shell pid)` while that spawn runs. A command
earlier in a pipe (`fastfetch | cat`), redirected or substituted gets
kernel pipes for stdout and stderr instead (`spawn (argv, { pipe (fd,
bytes) })`, `ProcKernel.openPipe ()`, the page holding the read ends), so
`isatty (1)` is 0 and fastfetch prints no colors. Without either option
(a shell of the HTML terminal, `run ()`) a process keeps Emscripten's
default stdout, a tty whose lines go to `onOutput`.

Every program that links libxfconf-0 also gets `xfconf-cache.o`, ahead of
`libxfconf-0.a`: xfconf 4.21.2's `xfconf/xfconf-cache.c` with
`wasm/xfce/patches/xfconf-4.21.2-cache-prefetched-misses.patch`, compiled
with the command Meson recorded for the archive's copy. A channel fetches
all of its properties when it is created (`GetAllProperties`); upstream
then still sent a blocking `GetProperty` for each property that is not
set, and each answered "not found". With the patch the cache answers such
a miss itself until a reset, after which it asks xfconfd again as before
(a reset can bring a property back with a system default). Properties set
later reach the cache through `PropertyChanged`, as changed values always
did. Thunar sent 33 `GetProperty` calls at start and now sends none
(counted with `G_DBUS_DEBUG=message`); in a CPU profile of a Thunar start
they were about 1.2 s of 2 s, each one a round trip through the page to
xfconfd's worker.
`xfsettingsd` is not built for wasm32, so it is not part of the session;
its GTK module takes its place ("Live settings" below).

### Shared GTK modules

Every GTK program above links GTK, GDK, GLib, GIO, cairo, pango,
harfbuzz, fontconfig, freetype, pixman and the Xfce libraries statically,
so each `.wasm` is about 13 MB of the same code plus the program. Two
groups of programs share one module each instead (table `shared` in
`build-vibeos-session-wasm.sh`):

- `gtk-shell.wasm`: `xfce4-panel`, `xfdesktop` and `xfce4-notifyd`, the
  programs the session starts at login;
- `gtk-apps.wasm`: `xfce4-settings-manager`, `xfce4-appearance-settings`,
  `xfce4-mime-settings`, `xfce4-settings-editor`, `xfce4-mime-helper`,
  `xfce4-notifyd-config`, `xfce4-appfinder` and `xfce4-session-logout`,
  fetched when the first of them starts.

Every other program keeps its own module and is fetched only when it
starts. A module is one program for licensing, so a group only holds
programs whose licenses combine: `xfce4-terminal` links VTE, which has
GPL-3.0-or-later files, and xfce4-settings has GPL-2.0-only ones, so the
terminal stays alone. Mousepad and Thunar have their own `dlopen ()` for
their linked plugins (`mousepad-dlfcn.c`, `thunarx-module-dlfcn.c`), which
the merge does not combine. The rows of a grouped program in
`programs.json` name the module's `.js` as the script and the program as
`entry`; the kernel passes the entry to the process as `VIBEOS_PROGRAM`,
and the module's `main ()` removes it from the environment and calls that
program's own `main ()`. Each process is still its own instance with its
own memory, pid and windows; only the code is shared.

Nothing in GTK or the programs is rebuilt. `multicall.py` merges the
programs' session links (the `relink.py` scripts): objects with the same
bytes and archives with the same path are linked once, and each program's
`main ()` is renamed in a copy of its object (the symbol table of the
object's `linking` section; relocations name symbols by index). It
generates the dispatching `main ()` and one self-dlsym table, the union of
the programs' `gen-self-symbols.py` tables. A program whose own link had no
GTK frame (`xfce4-notifyd`) loses `VIBEOS_GTK_WM` and `VIBEOS_FILL_FRAME`
before its `main ()`, the only variables `vibeos-gtk-frame.c` acts on, so
it behaves as without the frame. The merge refuses two different objects
that define one symbol, a symbol defined for two programs by objects or
archives that no program's own link put together, a `dlopen ()` other than
`self-dlfcn.o` or one `gtk-module-dlfcn.o` shared by every program that
has it, and `-s` settings that differ, except the memory and stack sizes
(the largest wins, so xfce4-notifyd now starts with 256 MiB like the
panel) and the export and module API lists (the union).
`gtk-module-dlfcn.c` is `self-dlfcn.c` plus the GTK settings sync module
linked into the settings dialogs. The other programs get the same module
through `gtk-settings-sync-loader.o` and `--wrap=dlopen,__dlsym,dlclose`
("Live settings"), which leaves each program's own `dlopen ()` as it was.

Why not Emscripten dynamic linking (one GTK side module for every
program): `docs/XFCE_PANEL_WASM.md`, "Why static plugins". The archives
are not all position independent (`libexpat.a`, `libffi.a` and `libpng16.a`
have absolute memory and table relocations in 3 of 3, 5 of 7 and 14 of 15
members; GTK, GLib, cairo and the rest are), so a side module means
rebuilding those, and dynamic linking
with pthreads and function pointer cast emulation is not proven in this
toolchain. A shared module needs neither.

### Optional panel plugins: Whisker Menu and Docklike

Two upstream panel plugins ship with the session but are not on the
default panel: Whisker Menu 2.10.1 (`whiskermenu`) and Docklike Taskbar
0.5.1 (`docklike`). Both are listed in the panel's Panel > Add New Items
dialog, and App Manager's "Panel plugins" section (`src/dom/apps.ts`)
runs the stock `xfce4-panel --add=NAME` for them. A plugin is removed from
its own right-click menu (Remove) or from Panel Preferences > Items.
`build-xfce-panel-wasm.sh` fetches the release tarballs (SHA-256 pinned),
compiles their sources from the file lists of their `meson.build` files
without Meson, and builds their `.desktop` files with `msgfmt`. Neither
plugin's source is changed.

- Whisker Menu (GPL-2.0-or-later) is linked into xfce4-panel, so it is
  in `gtk-shell.wasm`, and runs internal. It registers with
  `XFCE_PANEL_PLUGIN_REGISTER`, whose `xfce_panel_module_construct` is
  renamed at compile time to `whiskermenu_xfce_panel_module_construct`
  and found through a second table of the static plugin registry
  (`panel-module-static.c`).
- Docklike (GPL-3.0-or-later) cannot join `gtk-shell.wasm`, which has
  GPL-2.0-only code (xfce4-notifyd). It runs as upstream runs any
  external plugin: the panel spawns `/usr/lib/xfce4/panel/wrapper-2.0`
  (its own module, `wrapper-2.0.wasm`, about 14 MB) with
  `/usr/lib/xfce4/panel/plugins/libdocklike.so` as the module path. That
  path is a text file in the rootfs, there for the panel's existence
  check; the wrapper finds Docklike's construct function in its own
  static table. The wrapper exports the `_vibeos_native_shell_*`
  functions, and the Broadway screen of libxfce4windowing
  (`xfw-screen-broadway.c`, `native_shell_start`) subscribes to the
  page's window list in `xfce4-panel` and `wrapper-2.0`, so Docklike sees
  the same windows as the panel's tasklist, HTML windows included. The
  wrapper links this checkout's `xfw-screen-broadway.c`, compiled with the
  deps build's command, because the archive in `.parity/xfce-deps` may
  predate `wrapper-2.0` in that list.
- Broadway has no XEmbed and no layer shell. The patch
  `xfce4-panel-e801d6e2-external-plugins.patch` adds a Broadway variant
  of the Wayland external wrapper: the plugin's window is an undecorated
  DOCK window kept above, and the panel sends it the root position of
  the plugin's slot (the slot's allocation plus the panel window's
  origin) whenever either changes. `src/dom/gtkWm.ts` keeps the
  wrapper's DOCK windows stacked above the panel's.

- The plug window is the size of its slot (`get_preferred_width` and
  `get_preferred_height` of `wrapper-plug-broadway.c`), as an X11 socket
  sizes its plug. Without that, GtkWindow sized the surface to the
  plugin's minimum: a Docklike button in an Adwaita-like theme is 34 px
  tall, and the plug covered 7 px below the 27 px panel.
- Docklike takes a group's icon from the `.desktop` file whose id matches
  the window's class id, as upstream does. An HTML window's class id is
  the desktop id of the vibeOS application that opened it
  (`vibeos-app-manager`, from `windowDesktopId ()` in
  `src/dom/appRegistry.ts`), so Docklike and the panel's tasklist find
  `vibeos-<app-id>.desktop` and its `Icon`. A window that no application
  opened keeps its app id or window id.
- `xfce4-popup-whiskermenu` is built from Whisker's
  `panel-plugin/xfce4-popup-whiskermenu.cpp` (gio, glib and xfconf, no
  GTK) and is a program of the session (`/usr/bin`). It finds the
  Whisker Menu plugins in the `xfce4-panel` channel and calls
  `PluginEvent` on `org.xfce.Panel`, so the menu opens as on XFCE. The
  keyboard shortcut "Show Whisker Menu" (Settings > Keyboard,
  `/commands/custom/show-whisker-menu`) runs it; it is unbound by
  default, as on XFCE, where Whisker Menu is not on the default panel.
  As its README says, the command opens the menu and, pressed again,
  closes it.
- `xfce4-popup-applicationsmenu` opens the panel's Applications Menu.
  Upstream installs it as a `/bin/sh` script
  (`plugins/applicationsmenu/xfce4-popup-applicationsmenu.sh`) that runs
  `xfce4-panel --plugin-event=applicationsmenu:popup:bool:false` and falls
  back to `xfdesktop --menu`. A session process cannot run a script, and
  a second `xfce4-panel` process would start GTK for one D-Bus call, so
  `wasm/xfce/xfce-panel-wasm/xfce4-popup-applicationsmenu.c` is that
  script as a program: the same options (`-p`, `-h`, `-V`), the event
  sent by the panel's own `panel/panel-dbus-client.c`, and the same
  fallback. Where `xfce4-panel` shows an error dialog, it prints the
  error. As upstream, a second event while the menu is open does nothing.
- Keys (`src/dom/desktop.ts`, channel `xfce4-keyboard-shortcuts` in
  `src/dom/xfconf.ts`). libxfce4ui 4.20's `xfce4-keyboard-shortcuts.xml`
  binds `<Alt>F1` to `xfce4-popup-applicationsmenu` and
  `<Primary>Escape` to `xfdesktop --menu`, and nothing to `Super_L`.
  vibeOS has the two upstream bindings as defaults
  (`/commands/custom/popup-applications-menu` Alt+F1,
  `/commands/custom/desktop-menu` Ctrl+Escape), and Super, released with
  no other key pressed, runs `xfce4-popup-applicationsmenu` too: a vibeOS
  binding, as Super opens the legacy menu in the HTML shell.

What does not work: the standalone `xfce-panel` page has no
`wrapper-2.0` program, so Docklike is listed there but does not start
(those per-program pages are being retired).

Every program, shared or not, is compiled once per page:
`proc-worker.js` gives the Emscripten loader an `instantiateWasm` hook
that asks the kernel for the program's module, and `proc-kernel.mjs`
fetches and compiles each `.wasm` once (`compiled ()`) and posts the
`WebAssembly.Module` to every process of it. A program linked before
`instantiateWasm` was in its `INCOMING_MODULE_JS_API` (relink.py,
`proc_link`) compiles its own copy as before.

The session page (`vibeos-session.mjs`) starts the compiles of the boot
programs at its first line: `xfconfd.wasm`, `gtk-shell.wasm` (xfdesktop,
xfce4-panel and xfce4-notifyd) and `xfconf-query.wasm`. It hands the
pending modules to the kernel once the kernel exists, so the first process
of each waits 1 to 30 ms for its module instead of 160 to 430 ms.

The session links also drop `-Wl,--export-dynamic` (Meson links
xfce4-panel with it for its plugins' shared objects): a session process
loads no other module and finds its own functions through the self-dlsym
table, and the flag made the panel export every function, with a
JavaScript wrapper for each in its 3 MB loader.

### Live settings

On X11, xfsettingsd owns the XSETTINGS selection, and every GTK program
reads the `xsettings` channel (theme, icon theme, fonts, DPI) from it.
GDK's Broadway backend has no XSETTINGS. xfce4-settings has a GTK module
for displays without it, `xfsettingsd-gtk-settings-sync`
(`xfsettingsd/gtk-settings-module.c`): loaded through `GTK_MODULES`, it
reads the channel from xfconfd into `GtkSettings` and follows
`PropertyChanged`. The session gives it to every GTK program:

- Stage 3 links `gtk-settings-module.o`, `libsettings-common.a` and
  `gtk-settings-sync-loader.o` into every program whose link has libxfconf-0
  and the Broadway client (`relink_saved`, `link_about`): Thunar, Mousepad,
  xfce4-terminal, the panel, xfdesktop, xfce4-notifyd, the settings
  dialogs, the application finder, xfce4-session and xfce4-about.
  `gtk-client` has no xfconf and no module.
- wasm32 has no dynamic loader. GTK opens
  `/usr/lib/gtk-3.0/modules/libxfsettingsd-gtk-settings-sync.so`, a text
  descriptor whose first line is `#!vibeos-linked-gtk-module`. The link
  wraps `dlopen ()`, `__dlsym ()` and `dlclose ()` with the loader, which
  answers for that descriptor with the module's renamed entry points
  (`gtk_module_init`, `g_module_check_init`) and passes every other call to
  the program's own `dlopen ()` (`self-dlfcn.o`, `thunarx-module-dlfcn.o`,
  `mousepad-dlfcn.o` or `gtk-module-dlfcn.o`).
- `vibeos-session.mjs` sets `GTK_MODULES=xfsettingsd-gtk-settings-sync`
  for every display program it starts, except `gtk-client`, unless the
  caller set `GTK_MODULES`. Programs started by the panel, xfdesktop, the
  settings manager or a shell in the terminal inherit it.

Appearance (`xfce4-appearance-settings`) writes `/Net/ThemeName`,
`/Net/IconThemeName`, `/Gtk/FontName` and the rest to xfconfd, and the
running panel, xfdesktop, Thunar, the terminal, Mousepad and the dialogs
restyle within a second, without a restart.

Inside vibeOS (`src/dom/nativeXsettings.ts`), the page runs one
`xfconf-query -c xsettings -m -v` in the session and copies each change of
a property both sides mean the same way (theme, icon theme, fonts,
antialiasing, hinting, DPI, button and menu images, header bars, event
sounds, scaling factor; not the cursor properties or `/Mouse/Speed`) into
the HTML `xsettings` channel (`src/dom/xfconf.ts`), which
`src/dom/gtkTheme.ts` applies to the HTML windows and
`data-gtk-theme` on `<html>`. A reset property reads its system default
with `xfconf-query -p`. The monitor is started again up to 3 times, 1 s
apart, when it exits. Only changes travel: at the first start the HTML
windows keep their stored theme until Appearance changes the native one.

### Themes and icons

The root file system has these GTK 3 themes: Adwaita, Adwaita-dark and
HighContrast (GTK's builtin ones) and Arc, Arc-Dark, Arc-Darker and
Arc-Lighter (stage 2 copies `gtk-3.0/` of Debian's arc-theme from the
build host). The HTML theme palettes (`src/dom/gtkTheme.ts`) cover the
same names. The icon themes are Tango (the default), HighContrast and
hicolor; Adwaita is installed hidden, as upstream, for the fallback chain.

The wasm gdk-pixbuf has no SVG loader, so GTK skips every `.svg` in an
icon theme. `icon-data.mjs` (stage 2) installs:

- hicolor application icons where each component's meson.build puts them
  (`hicolor/NxN/apps`), PNGs from the upstream checkouts and SVGs rendered
  with sharp at 16, 24, 32, 48, 64, 96 and 128 px: Thunar, xfwm4
  (`org.xfce.xfwm4`, `org.xfce.workspaces`, `org.xfce.xfwm4-tweaks`; the
  16, 48 and 128 px PNGs that `build-xfwm4-settings-wasm.sh` installs stay,
  and the other sizes are rendered from the same xfwm4 4.20.0 tarball),
  xfce4-notifyd, garcon and every xfce4-settings icon. A size a program's
  own tree installed is never replaced. thunar-volman and
  tumbler are not built, so `org.xfce.volman` and `org.xfce.tumbler` come
  from the build host's Debian packages. xfce4-about's component list names
  all of these.
- xfce4-notifyd's symbolic status icons, encoded with
  `gtk-encode-symbolic-svg` into `.symbolic.png` at 16, 24, 32 and 48 px.
- Adwaita: GTK 3 looks up a name in the selected theme, then Adwaita,
  gnome and hicolor, and on a stock system the symbolic icons of Thunar's
  toolbar, the panel and the dialogs come from Adwaita. Debian's
  adwaita-icon-theme (48.1) ships SVGs only; they are rendered at 16, 24,
  32, 48 and 64 px (full color) and encoded at 16, 24, 32 and 48 px
  (symbolic), with an index.theme listing those fixed size directories.

Thunar's own build used to copy its icons to `hicolor/NxN/NAME.png`, a
directory no index.theme lists, so its window and About icons were
missing; `build-thunar-wasm.sh` now installs them in `apps` and
`stock/navigation`.

### Startup

xfconfd is linked with `xfconfd-ready.c` (`--wrap=g_bus_own_name`): when
it owns `org.xfce.Xfconf` it writes `vibeos-xfconfd: owns org.xfce.Xfconf`
to stdout, and the page waits for that line (`waitForXfconfd ()`, at most
30 s, and it fails at once if xfconfd exits). The page used to run
`xfconf-query` every 100 ms, up to 200 times, until one answered, and each
try was a new process with its own worker, pthread pool and compile of
`xfconf-query.wasm`.

## Page API: `window.vibeosSession`

| Member | Meaning |
| --- | --- |
| `ready` | a promise, resolved with the API once xfconfd owns `org.xfce.Xfconf` and xfce4-notifyd started |
| `spawn (argv, { cwd, env, onOutput })` | starts `argv[0]` (a name in `PATH` or a path to a descriptor) as a new session leader; `env` is added to the session environment; `onOutput (fd, line)` gets its stdout and stderr lines. Returns `{ pid }` |
| `run (argv, options)` | `spawn`, then a promise of `{ pid, code, signal, stdout, stderr }` at its end |
| `processes ()` | the live processes: `{ pid, ppid, pgid, sid, name, argv, display }` |
| `kill (pid, signal)` | `signal` a number or a name (`'TERM'`, `'SIGINT'`); `pid < -1` a process group |
| `onExit (cb)` | `cb ({ pid, name, code, signal })` for every process that ends; returns the remover. The same detail is the window event `vibeos-session-exit` |
| `fs (op, path, data)` | the kernel file system: `read` (bytes), `text`, `write`, `append` (string or bytes, creates parent directories), `list`, `lstat` (never follows the final symlink), `stat` (legacy no-follow unless `data.follow` is true), `exists`, `mkdir`, `unlink`, `rmdir`, `rename` (`data` is the new path) |
| `xfconfQuery (args)` | runs `xfconf-query args` as a process; `{ code, stdout, stderr }` |
| `kernel`, `services`, `lines` | the `ProcKernel`, the session's service pids, the log |

Query parameters:

The outer desktop's `?native-kernel=1` enables the extended native window
identity and foreground command routing without selecting an application
port. An explicit `native-*=1` port selection also enables these helpers;
`native-kernel=0` overrides that selection for the helpers. No native
application port is enabled by default. File and process ABI compatibility
operations remain available to callers, and block devices only exist when
an explicit registry supplies them.

- `?apps=a,b:arg` starts programs once the session is up (arguments after
  `:`).
- `?fresh=1` deletes the stored home directory first.
- `?wm=1` makes vibeOS the window manager (docs/GTK_WINDOW_MANAGER.md): the
  page calls `window.parent.vibeosGtkWm.attach (window)` before any program
  starts, and every process gets `VIBEOS_GTK_WM=1`. `src/dom/nativeSession.ts`
  opens the page this way.

## Display

The page loads exactly one `broadway.js`, next to `index.html`, through
`broadway-socket.js`. The build copies it from `$VIBEOS_BROADWAY_JS`
(default: the pinned upstream GTK file), so another build of it is one file
to swap. The page has no margins and hides overflow, so the Broadway screen
is the size of the page.

## Sizes

Measured on the build of 2026-11-24:

- `.parity/vibeos-session-wasm/www`: 44 files, 144,804,697 bytes. Staged
  as `public/native/session`: 115 files (with `licenses/`), 139.09 MiB, of
  which 15 `.wasm` files are 128,226,857 bytes (before the shared modules:
  24 files, 261,405,811 bytes). The largest file is `gtk-shell.wasm`,
  16,413,304 bytes (under the 25 MiB limit of Cloudflare Pages).
- Shared modules: `gtk-shell.wasm` (3 programs) is 16,413,304 bytes where
  their own links were 46,367,744; `gtk-apps.wasm` (8 programs) is
  14,204,863 bytes where their own links were 108,207,567. Dropping
  `--export-dynamic` (relink.py) took about 3 MB of wasm and 2.8 MB of
  loader off each of Mousepad, Thunar and xfce4-session.
- At boot (`?apps=xfdesktop,xfce4-panel`) the page fetches 4 `.wasm` files
  (broadwayd, the bus, xfconfd, `gtk-shell`), 25.1 MB, where it fetched 7
  (with `xfconf-query`, `xfce4-notifyd`, `xfdesktop` and `xfce4-panel`),
  57.2 MB.
- `rootfs.data`: 7,065 files and 188 directories, 13,200,157 bytes of
  content stored as 10,448,722 bytes (each distinct content once). The data
  packages of the separate runtimes hold about 48.6 MB for the same
  programs.
  On 2026-11-25 the Arc themes, the Adwaita fallback icons and the Xfce
  component icons ("Themes and icons") took it from 13,131,506 to
  16,922,823 bytes (gzip -9: 6,125,570 to 8,061,127 bytes): 11,861 files
  and 309 directories, 23,999,912 bytes of content.
- The six runtimes whose programs the session runs (Thunar 40.76 MiB,
  Mousepad 36.29 MiB, xfce4-appfinder 50.06 MiB, xfce4-notifyd 54.72 MiB,
  xfce4-terminal 32.79 MiB, xfce4-settings 116.91 MiB) take 331.53 MiB
  together: the session runtime is 118.6 MiB (36 %) smaller, because
  broadwayd, the bus, xfconfd, xfconf-query, BusyBox and the root file
  system exist once. The separate runtimes are no longer staged, so
  `public/native` went from 901,447,446 to 553,808,109 bytes
  (`docs/VIBEOS_NATIVE_SESSION.md`).

## Smoke

`smoke-vibeos-session.mjs` (CDP port 9440, profile `/tmp/vbsess-PID`, real
mouse and keyboard input; `VIBEOS_SESSION_SLOW=2` doubles its timeouts on a
loaded machine) checks, in one session started with
`?fresh=1&apps=xfce4-terminal`:

1. one broadwayd, one bus, one xfconfd, xfce4-notifyd, the terminal window;
2. in the terminal: `echo`, `echo abc def | tr a-z A-Z` (two processes over
   a kernel pipe), Ctrl+C ends `cat` with SIGINT, `id` prints uid 1000;
3. `cat > /tmp/f`, Ctrl+D, then `cat /tmp/f`; `echo hi > $HOME/x.txt` read
   by the page and by `cat`;
4. `notify-send` from the shell: an xfce4-notifyd popup;
5. `mousepad $HOME/notes.txt &`: typing and Ctrl+S, the file seen by the
   page, `cat` and `ls`; its title bar close button ends the process and
   its worker;
6. `thunar $HOME &`: View > Reload, the Mousepad file found (Select by
   Pattern, F2 opens its Rename dialog), File > Create Folder, the folder
   seen by `ls -d`, Ctrl+Q ends Thunar;
7. `xfrun4 &` runs xfce4-about as a new process of the same kernel; its
   window closes, the process and its worker end; the settings manager
   (started with `window.vibeosSession.spawn ()`) starts Appearance as its
   child; both close and end;
8. after a reload, `x.txt`, `notes.txt` and the folder come back from
   IndexedDB and `/tmp` is empty;
9. no exception in the page or any worker and no FAIL line in the log.

Run on 2026-11-23 after the shims (`VIBEOS_SESSION_CDP_PORT=9454`): 12 PASS,
exit 0. The same programs inside the vibeOS page are checked by
`tooling/smoke-vibeos-native.mjs`.

## What does not work

- `xfsettingsd` does not exist here; its GTK module applies the xsettings
  channel in each program ("Live settings"). Its other parts (keyboard
  shortcuts, displays, pointers, the xfwm4 theme sync of `/Xfce/SyncThemes`)
  are not there.
- Standalone, Thunar's Open Terminal Here runs `xfce-open`, which is not part of the
  session (libxfce4ui's xfce-open is not linked as a process; inside vibeOS
  `xfce-open` is a vibeOS command in the session's `/bin`,
  `docs/UNIFIED_KERNEL.md`), and there is
  no `.desktop` file for Mousepad, so Thunar cannot open a text file in
  Mousepad by double click. Mousepad, Thunar and the terminal still share
  the files, and the shell starts any program.
- No file change notifications (see above).
- The wasm bus passes no file descriptors: a second instance's stdin does
  not reach the primary instance.
- VTE has no C++ exception catching in this build. `vte-after-dispose.c`
  covers the close path; any other VTE path that throws (natively caught
  and logged) still aborts xfce4-terminal.
- Mousepad's File > Quit (Ctrl+Q) crashes the Mousepad process (memory
  access out of bounds): its quit action (`mousepad_application_action_quit
  ()`, Mousepad 0.6) reads the window's close action after closing the
  window freed it. Closing the window (title bar, File > Close Window)
  works and ends the process.
- Standalone, the shell is BusyBox's hush, which has no tilde expansion: `echo hi >
  ~/x.txt` fails with "can't open '~/x.txt'"; `$HOME/x.txt` works.
- Programs started from the terminal write their GLib warnings to it (their
  stderr is the pty), as on a desktop.
- A GTK program gets `GTK_MODULES=xfsettingsd-gtk-settings-sync` from the
  page or from its parent's environment; one started with `env -i` or a
  cleared `GTK_MODULES` does not follow theme changes live.
- Icons of programs the session does not have (gvim, the display settings
  dialog's `xfce-display-*`) are not installed. An audit of the icon names
  in the Thunar, xfdesktop, xfce4-panel, xfce4-settings, Mousepad and
  libxfce4ui sources against the root file system (Tango, Adwaita, gnome,
  hicolor, PNG only) found no other full color name that Debian's Tango,
  Adwaita or hicolor has and the session lacks.
- The other runtimes in `public/native` (GTK, xfce4-panel, xfce4-session,
  the combined desktop, xfdesktop) keep their own pages and the kernel
  copies they were built with until they are rebuilt. Their build scripts
  already compile `wasm/xfce/session-wasm`, so a rebuild picks up the one
  kernel; xfce4-terminal is rebuilt with it. Before the others are rebuilt,
  their links need `vibeos-kfd.o`, the `--wrap` list above and
  `--js-library vibeos-kfd.js` (done, but not yet run, in
  `build-session-wasm.sh`), and the places that use the retired content
  sync (`kernel.sharedFiles`, `kernel.collect ()`) need to read the kernel
  file system instead: `appfinder-wasm/www/appfinder-page.mjs`,
  `session-wasm/smoke-session-scenario.mjs` and
  `smclient-wasm/smoke-smclient-browser.mjs`.
