# The unified kernel

In the full build the native XFCE programs (the session of
`docs/VIBEOS_SESSION.md`) and vibeOS run on one system: one file system,
one shell (dsh), one pid space and one process list. The native session's
process kernel (`wasm/xfce/session-wasm/www/proc-kernel.mjs`) still runs the
wasm programs, but everything a user sees as "the system" belongs to the
vibeOS kernel (`src/dom/kernel.ts`, Dusk).

- Page side: `src/dom/nativeHost.ts` (the bridge, installed as
  `window.vibeosNativeHost` before the session frame loads) and
  `src/dom/nativeFs.ts` (the file server).
- Session side: `wasm/xfce/vibeos-session-wasm/www/vibeos-session.mjs`
  looks for `window.parent.vibeosNativeHost`; without it (the session's own
  smoke) it runs standalone as before, with its own `kernel-fs.mjs` home in
  IndexedDB and BusyBox `sh`.
- The lite build has no session, no bridge and no native commands: the
  imports of `nativeHost` are behind inline `__VIBEOS_NATIVE__` guards so
  the bundler drops the code (`tooling/check-build.mjs --lite` checks it).

## One file system

**Who owns the store.** The vibeOS kernel's layout (`kernel.fs`, the guest
VFS of `src/dom/guestVfs.ts`). `/home/user` is its Origin Private File
System backend (`src/dom/guestFs.ts`: Web Locks, a journal, write on
close); `/tmp` is Dusk's memory backend. The native session has no store of
its own in this mode: nothing is copied or synced between two stores.

**How native processes reach it.** Every wasm process mounts `/home/user` and
`/tmp` with the `VKFILES` file system type
(`wasm/xfce/session-wasm/proc/vibeos-kfd.js`). Each file operation is a
synchronous request: the process blocks on a `SharedArrayBuffer` while the
session page forwards it (kernel request `K.FS`) to `nativeFs.ts` on the
vibeOS page, which answers from the layout.

- Requests are served one at a time in arrival order, so each native
  operation is atomic against the other native ones, and a `CLOSE` (sent
  without waiting for the reply) is ordered before the next request.
- The protocol names files by inode; the server numbers paths and
  renumbers them on rename and removal (native or from vibeOS:
  `layout.subscribe` reports both).
- An open file is one object per path shared by every native handle on it.
  Writes land in its bytes at once and reach the layout 40 ms later
  (write behind), on `fsync`, on the last close, and on `pagehide`.
- Before vibeOS reads, writes, stats, renames or removes a path, the
  wrapped layout methods flush a dirty native file at that path first: dsh,
  the HTML Terminal and the file manager see what Mousepad wrote as soon as
  Mousepad wrote it.
- A write from the vibeOS side to a file a native process holds open marks
  it stale; the next native read loads it again.
- Every change, native or not, moves a counter that the processes stamp
  their lookup and attribute caches with, so no process sees a stale name
  or size after a change completed. A write, a setattr or a new or
  removed entry moves the slot of that inode and of its directory (4096
  slots, by inode number); a rename, an rmdir, or a rename or removal
  from the vibeOS side moves the one shared counter, since paths and
  their numbers change under them. A process trusts a cached name while
  the shared counter, the directory's slot and the inode's slot are the
  ones it read with it, and an absent name (ENOENT, or not in a READDIR)
  while the shared counter and the directory's slot are. The C kernel
  (`?kernel=c`) has only the shared counter, which every change moves;
  the processes then compare that one.
- New files get mode `0666 & ~022` (and `0777 & ~022` for directories).
  A rename across `/home/user` and `/tmp` is `EXDEV`, as across two mounts.

**Persistence.** `/home/user` persists through the guest file system's OPFS
store, the same as everything else vibeOS writes there. `/tmp` is in memory
in both kernels and never persisted (xfce4-terminal's VTE relies on that for
its scrollback files); it is empty after every load.

**Home directory and user.** The session's `/etc/passwd`, `/etc/group` and
`/etc/profile` (`wasm/xfce/vibeos-session-wasm/rootfs/etc/`) name user
`user` (uid 1000, gid 1000), home `/home/user` and shell `/bin/dsh`, so
GLib, GTK and the programs agree with vibeOS (`$HOME`, `g_get_home_dir ()`,
`~` in file choosers, Thunar's "user" title). The first session gives the
home directory the XDG directories of `/etc/skel` that it does not have yet
(`Desktop`, `Documents`, `Downloads`, `Music`, `Pictures`, `Templates`,
`Videos`, with the sample files `/etc/skel` has in them) and
`.config/user-dirs.dirs`, once: the stamp
`/home/user/.config/vibeos/native-skel` keeps a directory the user removed
removed. The old standalone home (IndexedDB `vibeos-session-home`,
`/home/xfce`) is not migrated.

## dsh is the shell

`/bin/dsh` in the session's root file system is a host descriptor
(`#!vibeos-wasm vibeos-host`): the session kernel does not start a wasm
program for it but a **host process**, a process of the session kernel
(pid, parent, session, controlling terminal, file descriptors) whose code
runs on the vibeOS page. `nativeHost.ts` starts it as a Dusk process with the
same pid (`spawnWithPid`: the vibeOS and session pid counters are one
counter, `allocPid`), so `$$` in dsh, `ps` in either kernel and the window's
pid all agree.

On a terminal (xfce4-terminal's VTE opens a pty and starts `$SHELL`):

1. The bridge asks the session pty for its size (`TIOCGWINSZ`) and puts it
   in raw mode (`TCSETS`); the line discipline that matters is Dusk's.
2. It starts dsh in the vibeOS kernel on a Dusk pty of that size, marked
   interactive for job control (`src/dom/jobControl.ts`).
3. Dusk pty output goes to the session pty (`K.WRITE`, in order); what
   VTE sends (`K.READ` in a loop) goes to the Dusk pty's master. Dusk's
   cooked mode does the line editing, echo, `^C`, `^Z` and `^\`, and the
   colors are dsh's own escape sequences.
4. A window resize is `SIGWINCH` in the session; the bridge resizes the Dusk
   pty.
5. When the terminal hangs up (VTE closed: `K.READ` ends, or the session
   sends `SIGHUP`), dsh gets `SIGHUP`. As bash does, an interactive dsh
   passes the hangup to its jobs (woken with `SIGCONT` if stopped) and then
   ends; the host process exits with dsh's status (129).

Without a terminal (a native program running `dsh -c ...` with pipes), the
bridge pumps stdin from the session descriptor and stdout and stderr back to
it (a pipe, a file, or the session log).

## Native program names in dsh

`installNativeCommands` registers every program of the session's
`programs.json` (except `busybox`, `xfconfd` and `xfce4-notifyd`) as a
streaming host binary of the vibeOS kernel, with a `/bin/NAME` alias. dsh
finds them through its command adapter (`resolveCommand` asks
`vibe.commands.host`). Running one:

- starts the session if it is not running (`startNativeSession`),
- spawns the program in the session with the argv, the cwd (when it is
  under `/home/user` or `/tmp`, else `$HOME`), the environment (minus
  private variables) and the pid of its Dusk record, so the Dusk process and
  the native process are one process,
- relays its output (stdout and stderr) to dsh, and returns its exit status
  (or 128 + signal),
- turns signals to the Dusk pid (`^C` in the foreground, `kill`, `kill %N`)
  into session signals (`jobControl.setForeign`).

`cmd &` in dsh is a job: the statement runs as `dsh -c` in a child of the
shell (`vibe.jobs.spawn`), so `jobs`, `fg`, `bg`, `kill %N`, `wait %N` and
`$!` work for native programs too. `mousepad $HOME/y.txt &` prints `[1] PID`,
and `wait %1` returns Mousepad's exit status when its window closes.

The HTML Terminal runs the same dsh and gets the same commands. In the lite
build the commands are never registered, and `mousepad` is
`command not found` (127).

## One PATH for native programs

The session's `/bin` holds, besides the wasm programs, a host descriptor for
every command of the vibeOS kernel (`window.vibeosNativeHost.commands()`,
from Dusk's binary list: `sh`, `ls`, `cat`, `node`, `git`, `ps`,
`vibeos-open`, `xfce-open` and the rest). The session's own BusyBox applets
are replaced by them. So when a native program starts a command
(`g_spawn`, `execvp`, Thunar's "Open Terminal Here", the application
finder's run dialog), the name resolves once, in one PATH: a native wasm
program starts in the session, anything else starts in the vibeOS kernel as
a host process with the caller's pid tree, descriptors, cwd and environment.

- `vibeos-open APP` (registered by `src/dom/appRegistry.ts`) opens a vibeOS
  application through `window.vibeosApps`; dsh also has it as a built-in
  command adapter.
- `xfce-open` and `exo-open` (registered here unless the registry already
  provides them): `--launch TerminalEmulator` and `--working-directory`
  start the native xfce4-terminal, `FileManager` or a directory starts
  Thunar, a file starts Mousepad, and a URL or `WebBrowser` goes to
  `window.vibeosApps.launch` (an error says so when the registry is
  missing).

## ps and kill across both kernels

`src/dom/processTools.ts` takes a foreign process source
(`setForeignProcessSource`): the session's processes that are not host
processes. `ps`, `pgrep` and the process list merge them with the Dusk
records (a pid that has both, like a native command, is listed once), with
their parent pids, so `ps -o pid,ppid,args` shows
`xfce4-terminal -> dsh -> dsh -c mousepad -> mousepad`. `kill` and
`kill -SIG -PGID` send to session pids and groups through the session
(`session.kill`). Signals for a host process (dsh) that the session sends
(a `SIGHUP` on hangup, `kill` from a native program) reach the Dusk process.

## A Dusk worker fix this needed

Dusk's native worker loader waits for a kernel call's reply with one
`Atomics.wait` on the shared length word. When a reply lands before the
worker waits, the wait returns at once and the worker goes on; the host's
`Atomics.notify` for that reply can then wake the worker's next call with no
reply in the word (length 0). The worker parses an empty reply
(`SyntaxError: Unexpected end of JSON input`) and dies. A loaded machine
makes the window wide enough to hit it: dsh on xfce4-terminal died this way
(status 1), and `notify-send` typed in the terminal printed the error.
`tooling/patch-dusk-loader.mjs` (applied by `tooling/stage-dusk.mjs`, never to
`node_modules`) makes the worker wait until the word is nonzero; every real
reply is at least `{}`. An unknown upstream loader fails the staging.

## Smoke

`VIBEOS_CDP_PORT=9476 node tooling/smoke-unified-kernel.mjs` (its own
headless Chromium; `VIBEOS_TEST_URL` defaults to the dev server, and
`VIBEOS_LITE_URL` adds the lite build check):

1. the HTML Terminal's dsh writes `$HOME/y.txt` and runs `xfconf-query`
   (a native program) with exit statuses 0 and 1;
2. xfce4-terminal's shell is dsh (`$SHELL` is `/bin/dsh`, `$$` is the host
   process's pid, ps lists it) and reads the HTML Terminal's file;
3. `mousepad $HOME/y.txt &` prints `[1] PID`, `jobs` and `ps` list it,
   Mousepad saves a line, and both dsh shells `cat` it; the HTML Terminal's
   `ps` lists `mousepad` and `xfce4-terminal`;
4. `wait %1` returns Mousepad's status 0 when its window closes;
5. `^C` ends `sleep 60` (status 130) and a foreground `xfce4-about`
   (killed by `SIGINT` in the session, status 130);
6. a file the HTML Terminal writes shows in Thunar after View > Reload
   (Select by Pattern, then F2 renames it);
7. after a page reload both shells read all the files, and closing
   xfce4-terminal ends its dsh;
8. no uncaught exception on the page or in any worker, and no FAIL in the
   session log;
9. with `VIBEOS_LITE_URL`: `mousepad` is not found (127), `ps` runs, and
   there is no session frame.

## What does not work

- Stop signals (`^Z`, `SIGSTOP`) are not delivered to native programs: the
  session kernel has no stopped state for wasm processes. `^Z` on a
  foreground native program stops the dsh job, not the program.
- A native command started by dsh gets no stdin from dsh (its stdin is
  closed); programs that read stdin (`xfconf-query` does not) see EOF.
- A background job (`cmd &`) is a new `dsh -c`: it does not inherit the
  shell's functions or unexported variables.
- Mousepad catches `SIGINT` to quit, and its quit action crashes in wasm
  (`g_action_get_state` on a missing action in
  `mousepad_application_action_quit`); use its window's close button.
- The old standalone home (IndexedDB `vibeos-session-home`) is not moved
  into `/home/user`.
- Right after a cold session start `notify-send` can fail with
  `ServiceUnknown` for a moment: the session is ready once xfconfd answers,
  before xfce4-notifyd owns `org.freedesktop.Notifications`.
- xfconfd exits after a long idle period (seen once after several idle
  minutes in a long-lived page); later `xfconf-query` calls then fail until
  the session restarts.
