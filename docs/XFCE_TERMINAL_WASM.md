# xfce4-terminal in WebAssembly

Upstream xfce4-terminal 1.2.0 runs with upstream GNOME VTE 0.76.6 (vte-2.91, GTK 3) on the
GTK Broadway display in Chromium. Its shell is BusyBox 1.37.0 `sh` (hush), a separate wasm
module in its own Web Worker. The two are connected through a real pty in the vibeOS process
kernel. VTE opens the master with `posix_openpt ()` and starts the shell with its own spawn
code (`vfork ()`, `setsid ()`, the slave as controlling terminal, `execve ()`). After that it
reads and writes the master exactly as on Linux. The line discipline, job control signals
and the window size all live in the kernel.

Everything below is upstream code, apart from the pinned patches listed under "Patches"
and the terminal runtime (`wasm/xfce/terminal-wasm/proc`, `www/proc-kernel.mjs`,
`www/kernel-tty.mjs`). The terminal runtime is a copy of the session port's process runtime
(`wasm/xfce/session-wasm`), extended with kernel file descriptors, ptys, pipes between
processes, sessions and process groups, `vfork ()` and `execve ()`. The session port's own
files are untouched.

## Layout

| Path | What it is |
| --- | --- |
| `wasm/xfce/terminal-wasm/build-terminal-wasm.sh` | the runtime, the pty test and BusyBox (stages 1 to 3) |
| `wasm/xfce/terminal-wasm/build-vte-terminal.sh` | lz4, VTE, vte-demo, xfce4-terminal and the page (stages 1 to 5) |
| `wasm/xfce/terminal-wasm/proc/` | process runtime: inbox, spawn, wait4, kill, kernel fds, vfork, execve |
| `wasm/xfce/terminal-wasm/www/proc-kernel.mjs` | the kernel: processes, sessions, groups, signals, fds |
| `wasm/xfce/terminal-wasm/www/kernel-tty.mjs` | ptys (line discipline) and pipes |
| `wasm/xfce/terminal-wasm/www/proc-worker.js` | one worker per process |
| `wasm/xfce/terminal-wasm/www/terminal.html`, `terminal-page.mjs` | the xfce4-terminal page |
| `wasm/xfce/terminal-wasm/www/pty.html`, `pty-page.mjs` | the pty test page and a bare shell page |
| `wasm/xfce/terminal-wasm/tests/pty-test.c`, `pty-child.c` | the two-module pty test |
| `wasm/xfce/terminal-wasm/busybox/` | the BusyBox config fragment and `/etc/profile` |
| `wasm/xfce/terminal-wasm/vte-demo/` | a VteTerminal fed with escape sequences, no process |
| `wasm/xfce/terminal-wasm/smoke-terminal.mjs`, `smoke-terminal-gtk.mjs` | Chromium smoke (CDP 9428) |
| `wasm/xfce/terminal-wasm/smoke-vte-terminal.mjs` | the vte-demo render smoke |
| `wasm/xfce/patches/vte-0.76.6-wasm.patch` | the VTE patch |
| `wasm/xfce/patches/xfce4-terminal-bcc92696-broadway.patch` | the xfce4-terminal patch |
| `.parity/terminal-wasm/` | build outputs, logs, `www/`, screenshots and smoke results |

## Build and run

```sh
bash wasm/xfce/terminal-wasm/build-terminal-wasm.sh       # runtime, pty test, BusyBox
bash wasm/xfce/terminal-wasm/build-vte-terminal.sh        # lz4, VTE, xfce4-terminal, page
node wasm/xfce/terminal-wasm/smoke-terminal.mjs           # pty, shell and terminal checks
node wasm/xfce/terminal-wasm/smoke-terminal.mjs --only=terminal
```

Both scripts take `--stage=N`. `build-vte-terminal.sh` stage 5 links the runtime objects of
`build-terminal-wasm.sh` stage 1 and copies BusyBox's program descriptors into the data
package, so the runtime script runs first. Native builds use `-j4`. Every link is parsed and
validated by `wasm-opt` (see "wasm-ld and --wrap").

The page for vibeOS integration is `.parity/terminal-wasm/www/terminal.html`. It must be
served with cross-origin isolation (COOP `same-origin`, COEP `require-corp`), because every
module uses shared memory. `?fresh=1` clears the xfconf store first, and `?apps=a,b` picks the
programs (default `xfce4-terminal`).

## Filling the frame (`?fill=1`)

vibeOS opens the page as `terminal.html?fill=1`. The page then adds
`VIBEOS_FILL_FRAME=1` to `programEnv` and gives the page Adwaita's window
background (`#f6f5f4`). `xfce4-terminal.wasm` links
`wasm/xfce/session-wasm/proc/vibeos-gtk-frame.c` with
`-Wl,--wrap=gtk_init,--wrap=gtk_init_check,--wrap=gtk_init_with_args`
(stage 5 of `build-vte-terminal.sh` compiles it and passes it to
`browser_link` for xfce4-terminal only; `vte-demo` is not linked with it).
xfce4-terminal calls `gtk_init ()`; the wrapper then installs the hook and
removes the variable, so the shell VTE starts does not inherit it. The
terminal window is undecorated and maximized before it is realized, so it
sits at (0,0) over the whole frame instead of an 872x577 window at
(100,100), and follows the frame's size; Preferences, Find and the other
dialogs keep their titlebar and float. Without `?fill=1` nothing changes;
the standalone smoke does not pass it. The design is in
`docs/NATIVE_INTEGRATION.md`, "Filling the frame".

Checked on 2026-11-23: relinked with `build-vte-terminal.sh --stage=5`
(exit 0). The
standalone smoke (without `?fill=1`) still exits 0 with 16 PASS, and
`tooling/smoke-native-xfce.mjs` checks the filled window inside vibeOS.

## Pins

| Input | Pin | License |
| --- | --- | --- |
| xfce4-terminal | tag `xfce4-terminal-1.2.0`, commit `bcc92696a1526b85875f03c21b265bd376bce00d` | GPL-2.0-or-later |
| VTE 0.76.6 | `vte-0.76.6.tar.xz` SHA-256 `9ac739ad73b63e109269088a6d27029b6d45700b0993977c1e00ed1bcb1a3d39` | LGPL-3.0-or-later (some files GPL-3.0-or-later, CC-BY-4.0, XTERM) |
| lz4 1.10.0 | `lz4-1.10.0.tar.gz` SHA-256 `537512904744b35e232912055ccf8ec66d768639ff3abe5788d90d792ec5f48b` | BSD-2-Clause (lib) |
| BusyBox 1.37.0 | `busybox-1.37.0.tar.bz2` SHA-256 `3311dff32e746499f4df0d5df04d7eb396382d7e108bb9250e7b519b837043a4` | GPL-2.0-only |
| GTK broadway.js | SHA-256 `736e9237b8f2a1b3cdc1d2b0d9ff11433f6d452a78ddd6e452acda17477f1064` | LGPL-2.1-or-later |
| rawinflate.min.js | SHA-256 `eecc22badfd43885c141c4b906ef9cd60bfe56044ffd657e816f1e891fc1bc82` | MIT |

The BusyBox SHA-256 matches upstream's published `busybox-1.37.0.tar.bz2.sha256`. PCRE2,
fribidi, GTK, GLib, libxfce4ui and xfconf come from the shared prefixes, and are only read.
The license texts are staged next to the page (`COPYING.*`).

## Patches

`wasm/xfce/patches/vte-0.76.6-wasm.patch` (SHA-256 recorded in `build-vte-terminal.sh`)
makes five narrow changes. None of them touches VTE's terminal logic.

1. `src/meson.build`: `library ()` instead of `shared_library ()`, so a static library
   builds. wasm-ld has no shared libraries.
2. `src/widget.cc`: a `W_EXITCODE` fallback with glibc's definition. musl lacks it.
3. `src/vtestream-file.h`: no hole punching on Emscripten. Its libc has no `fallocate ()`.
4. `src/spawn.cc`: when `<vibeos-vfork.h>` is on the include path, the child is started
   with the runtime's `vfork ()` instead of `fork ()`. The child closes the error pipe's read
   end by number, so it does not reset the parent's FD object, which shares the same memory.
5. `src/missing.cc`: `fdwalk ()` bounds its loop by `getrlimit (RLIMIT_NOFILE)` on
   Emscripten as well as glibc. Emscripten answers 4096 (`FS.MAX_OPEN_FDS`). Without the
   bound, `fdwalk ()` failed with ENFILE.

`wasm/xfce/patches/vte-0.76.6-wasm-notices.patch` (applied after it, SHA-256 also in
`build-vte-terminal.sh`) drops two start-up notices on Emscripten only: the red
`WARNING: GnuTLS not enabled; data will be written to disk unencrypted!` that VTE feeds
into every terminal (its scrollback files are in `/tmp`, which is memory here) and
`PCRE2 library was built without JIT support` (no PCRE2 JIT exists for wasm). The
evidence and the options weighed are in `docs/NATIVE_INTEGRATION.md`, "Warnings".

`wasm/xfce/patches/xfce4-terminal-bcc92696-broadway.patch` is the build patch for Broadway
(see its header).

BusyBox and the shell need no patch. BusyBox builds with its own NOMMU support: hush instead
of ash, and `vfork ()` plus re-exec of `/bin/busybox` for subshells. The build force-includes
`vibeos-vfork.h`, which supplies `vfork ()`. The config is
`wasm/xfce/terminal-wasm/busybox/busybox-1.37.0.config`, applied over `allnoconfig`. The
build checks that every option survives `oldconfig`.

### GDK keymap fix (shared GTK)

GTK 3's Broadway keymap (`gdk/broadway/gdkkeys-broadway.c`,
`gdk_broadway_keymap_translate_keyboard_state ()`) never wrote `*consumed_modifiers`.
GtkWindow looks up mnemonics and accelerators for every key press with
`_gtk_key_hash_lookup ()` (`gtk/gtkkeyhash.c`), which passes an uninitialized local for it
and then compares `entry modifiers & ~consumed` with `event state & ~consumed`. The result
depended on whatever an earlier call left in that stack slot. When the slot held
`GDK_MOD1_MASK`, a plain key press matched the window's `<Alt>` mnemonics: typing `h` in
xfce4-terminal opened the Help menu, `f` the File menu, `a` the Tabs menu. The menu grabbed
the pointer and keyboard, and the keys after it never reached VTE.

The fix is now part of the shared Broadway GTK build that every vibeOS program links:
`wasm/xfce/patches/gtk-3.24.53-broadway-keymap-consumed-modifiers.patch` (sha256
`77b03f4e39af89fbcb8137e62c846dcca6eaaceee2da95ab6a9a40c6e4ad1c21`, applied by
`build-gtk3-broadway.sh`, see `docs/XFCE_DEPS_WASM.md`) sets `*consumed_modifiers` to 0. 0
is the right value for Broadway: its keymap maps a key code to the keyval of the same number
whatever the state, so it consumes no modifier. The terminal's earlier link time workaround
(`proc/vibeos-gdk-keymap.c` and `-Wl,--wrap=gdk_keymap_translate_keyboard_state` in
`build-vte-terminal.sh`) is gone. `smoke-terminal-gtk.mjs` types 60 lines that each hold all
26 letters into xfce4-terminal and checks that no menu or dialog opens and that the shell
receives every line.

## The pty design

### Processes and kernel file descriptors

Each process is one module instance in its own worker. The page kernel (`proc-kernel.mjs`)
owns every open file that more than one process can see: pty masters and slaves, and pipes
between processes. Inside a process, such a file is a "kernel fd". It is an Emscripten FS
stream whose `stream_ops` (`proc/vibeos-kfd.js`) call `vibeos_kfd_read`, `vibeos_kfd_write`
and the ioctl path in `vibeos-kfd.c`. Those calls post a request to the kernel
(`vibeos_k_call`) and wait for the reply frame in the process inbox. Blocking requests wait
in the kernel and can be cancelled when a signal arrives (EINTR, or a restart for
`SA_RESTART`).

The kernel sends readiness changes as `FRAME_KSTATE` to every process that holds the file.
`poll ()` and GLib's main loop read readiness from a table in the process, and the FS
stream's listeners are notified, so a GTK main loop wakes on pty output.
A process applies its frames in order, so after every read, write or ioctl the kernel sends
the new readiness first and the reply after it (`changed ()` in `proc-kernel.mjs`). With
the reply first, the thread that read could call `poll ()` again before the new mask
arrived, see POLLIN on a master it had just drained, and block in `read ()`. The pty test
hung that way in 2 of 5 full smoke runs (after "the child read the line hello") until the
order was fixed.

The kernel keeps a holder count per file and per process. `vfork ()`, spawn, inheritance
on exec and the last close in a process adjust it. A pty master whose holders are gone
hangs up the slave side. A slave whose last holder closed makes the master read EIO, as
on Linux.

### The pty

`kernel-tty.mjs` implements an N_TTY style line discipline, with Linux's default termios
(including `IUTF8`):

- input processing: `ICRNL`, `INLCR`, `IGNCR` and `ISTRIP`;
- canonical mode with `VERASE`, `VWERASE`, `VKILL`, `VEOF`, `VEOL`, `VEOL2`, `VLNEXT` and
  `VREPRINT`, UTF-8 aware erase, and echo with `ECHOE`, `ECHOK`, `ECHOKE`, `ECHOCTL` and
  `ECHONL`;
- non-canonical mode with `VMIN` (`VTIME` is not timed, see "Gaps");
- `ISIG`: `VINTR`, `VQUIT` and `VSUSP` send SIGINT, SIGQUIT and SIGTSTP to the foreground
  process group and flush input unless `NOFLSH` is set;
- output `OPOST` with `ONLCR`;
- packet mode (`TIOCPKT`, which VTE turns on), with data packets.

The ioctls are `TCGETS`, `TCSETS`, `TCSETSW`, `TCSETSF`, `TIOCGWINSZ`, `TIOCSWINSZ` (sends
SIGWINCH to the foreground group), `TIOCGPGRP`, `TIOCSPGRP`, `TIOCGSID`, `TIOCSCTTY`,
`TIOCNOTTY`, `TIOCGPTN`, `TIOCSPTLCK`, `TIOCGPTPEER`, `TIOCPKT`, `FIONREAD`, `TIOCOUTQ`,
`TCFLSH`, `TCXONC`, `TCSBRK` and `TIOCEXCL`.

Each process has `/dev/ptmx`, `/dev/pts/N` (a small FS that looks up pty numbers in the
kernel) and `/dev/tty` (the controlling terminal). So `posix_openpt ()`, `grantpt ()`,
`unlockpt ()`, `ptsname ()` and `open ()` of the slave work unchanged.

### Sessions, process groups and signals

The kernel keeps `pgid`, `sid` and the controlling terminal for every process. It
implements `setsid ()`, `setpgid ()`, `getpgid ()`, `getsid ()`, `tcsetpgrp ()` and
`tcgetpgrp ()`, and `kill ()` for a pid, a group or `-1`. A session leader that opens a
slave without `O_NOCTTY` acquires it as controlling terminal. When the leader exits, the
terminal hangs up.

Signals: a process reports each handler disposition to the kernel through its wrapped
`sigaction ()`. The kernel applies the default and ignore dispositions itself (terminate,
core, ignore). Caught signals are delivered as a frame, and the pump thread raises them in
the process, so `SA_RESTART` and EINTR behave as usual. When a child exits, the kernel
sends SIGCHLD to its parent.

### vfork () and execve ()

A wasm function cannot return twice, so `vfork ()` (`proc/vibeos-vfork.h`) is a macro. It
does a `setjmp ()` in the caller's own frame. `vibeos_vfork_enter ()` reserves the child's
pid in the kernel. The child then runs on the parent's stack and thread, with its own
virtual fd table, signal dispositions, signal mask and working directory. The wrapped
`dup2`, `close`, `fcntl`, `open`, `chdir` and `sigaction` edit those copies. `setsid ()`,
`setpgid ()` and `TIOCSCTTY` act on the child's pid in the kernel.

The child's `execve ()` resolves the program descriptor (`#!vibeos-wasm NAME`, one level of
`#!` scripts). It sends the image to the kernel with the child's fd table, and the kernel
starts the new module in a new worker under the reserved pid. Then it `longjmp ()`s back:
the parent continues with the pid, exactly as after a real `vfork ()`. `_exit ()` in the
child does the same, with an exit status. This is the contract of POSIX `vfork ()`, and it
is what VTE (patch 4) and BusyBox's NOMMU code are written for.

### Pipes and BusyBox

In CLI programs (the shell and the pty test), `pipe ()` and `pipe2 ()` create kernel pipes,
so a pipeline crosses workers. GTK programs keep Emscripten's local pipes for GLib's wakeup
pipes.

## Results

`node wasm/xfce/terminal-wasm/smoke-terminal.mjs` in the Playwright Chromium (results in
`.parity/terminal-wasm/smoke.txt`):

| Check | Result |
| --- | --- |
| two-module pty test (`pty.html`): 29 checks | PASS |
| BusyBox sh on a page-held pty: `echo hello`, `ls /`, a pipeline, Ctrl+C on `sleep 100`, `stty size` before and after TIOCSWINSZ | PASS (5 checks) |
| xfce4-terminal renders a VTE prompt (VTE's spawn: `vfork ()` and `execve ()` of BusyBox sh) | PASS |
| `echo hello` typed with Chromium key events prints `hello` | PASS |
| `ls /` lists the BusyBox module's file system | PASS |
| Ctrl+C interrupts `sleep 100` (SIGINT to the foreground group) | PASS |
| maximizing the window updates the pty: `stty size` 24 80, then 38 118 | PASS |
| copy and paste through the Edit menu (double click selects a word, Edit > Copy, Edit > Paste) | PASS |
| font and colors in the xfce4-terminal xfconf channel apply live, reach IndexedDB and are back after a page reload | PASS |
| Ctrl+Shift+T opens a second tab with a second shell on a second pty | PASS |
| vte-demo renders (`smoke-vte-terminal.mjs --only=demo`) | PASS |

Notes on the checks:

- What the shell received and printed is read from the kernel's pty transcripts
  (`kernel.transcripts`: the bytes VTE wrote to and read from each master).
- The preferences are written with `xfconf-query` into the channel that the Preferences
  dialog writes. The smoke does not drive the dialog itself. After the reload, the new
  window opens at 80x24 cells with the larger font (1030x711 instead of 872x577), and the
  background is the stored color.
- Paste of text with a newline brings up xfce4-terminal's own "Potentially Unsafe Paste"
  dialog, as upstream does. The smoke copies a single word, so that dialog does not appear.
- Keys still on their way to GTK when a menu opens go to the menu, as on any GTK display.
  So the smoke waits for the shell's echo before it opens a menu.
- Typed keys were lost intermittently (1 to 20 of every 30 to 60 typed lines, with or
  without a resize) until the GDK keymap fix above (then a link time wrap, now in the shared GTK): plain letters opened menubar menus,
  which took the following keys. broadway.js, broadwayd and the delivery into the client's
  pipe passed every key with state 0 (traced byte for byte); GTK dropped them. With the
  fix, 80 of 80 typed lines arrived after a maximize.
- With both fixes, five full smoke runs in a row passed (14 PASS each, exit 0), and the
  pty test alone passed 10 of 10 more runs.

## Gaps

- No stopped state: SIGTSTP, SIGSTOP, SIGTTIN and SIGTTOU are not acted on, so `^Z` does
  not suspend a job. hush runs with job control, but `fg` and `bg` have nothing to resume.
- `IXON` and `IXOFF` (`^S`, `^Q`) are not implemented. Packet mode sends data packets only,
  never flush or stop packets.
- `VTIME` is not timed. A non-canonical read waits for `VMIN` bytes, and with `VMIN` 0
  and `VTIME` set it waits for the first byte.
- Signals are raised on the process's pump thread. A `sigprocmask ()` on another thread
  does not delay delivery, which matters for programs that block signals around critical
  sections.
- Each process has its own copy of the file system (the module's data package plus what it
  writes). Files are not shared between processes, so `ls /` in the shell lists BusyBox's
  file system, not xfce4-terminal's. Only kernel fds (ptys and pipes) are shared.
- In a vfork child, writes to a non-kernel fd (for example VTE's error pipe) go to the
  parent's own file, which is the intended effect for that pipe.
- Each process has its own file system copy, so a redirection to a file that another
  process must open (`cat > /tmp/f`) does not work. The new process cannot reopen a file
  that exists only in the shell's file system: it logs "cannot reopen" and the descriptor
  stays closed (EBADF). Redirections to devices (`/dev/null`, the pty) and shell builtins
  work.
- In the page, the clipboard is GTK's own: copy and paste work inside the GTK display, not
  with the browser's clipboard.
- The shell is not a login shell, so `/etc/profile` is not read and the prompt is hush's
  default (`~ $ `). The user is `xfce`, uid 1000 and gid 1000 ("vibeOS User" in `/etc/passwd`
  of the session port, returned by `getuid ()` through `session-wasm/proc/vibeos-user.c`);
  `id` prints `uid=1000(xfce) gid=1000(xfce) groups=1000(xfce)`.
