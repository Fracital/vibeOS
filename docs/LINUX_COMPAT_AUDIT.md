# vibeOS browser kernel Linux compatibility audit

First audit 2026-11-21 (UTC); updated 2026-11-22. Runner:
`node --experimental-websocket tooling/smoke-linux-compat.mjs`. The latest run
used an Astro dev server on `http://127.0.0.1:4353/` and a scratch Chromium
profile with CDP on `127.0.0.1:9363`.

## Scope and interpretation

vibeOS runs Dusk worker processes with a browser-backed filesystem and a JavaScript shell.
It is not a Linux kernel. A command succeeding proves that particular user-facing
behavior in this browser session, not Linux syscall or POSIX certification. Similarly,
`uname`, `id`, `ps`, and `kill` are shell commands: a missing command is not proof
that the underlying process-manager API lacks all corresponding functionality.

The runner uses a disposable CDP page and an exclusive child folder under
`/home/user/workspace/vibeos-linux-audit/probe-*`, refusing to overwrite an
existing child. It deletes only its own child on exit. If it created the empty
parent folder in that same invocation, it also deletes that parent; pre-existing
parents are kept. The final observed run removed its child successfully.

## Observed commands and outputs

| Capability | Real observation | Interpretation |
| --- | --- | --- |
| Identity | `whoami` prints `user`; `pwd` prints audit cwd; `env` contains `HOME=/home/user` and `PATH=...` | Supported shell-level identity, cwd and environment |
| `uname` and `id` | `uname -a` identifies the virtual vibeOS browser userspace; `id` gives `uid=1000(user) gid=1000(user) groups=1000(user)`; `id -u` prints `1000` | User-facing compatibility commands, not evidence of a real Linux kernel or enforced identity |
| `hostname` and `groups` | Current shell commands print `vibeos` and `user` respectively; direct host identity helpers return the same values | Supported virtual guest identity on the latest browser run |
| Process listing | `ps` returns `PID PPID PGID COMMAND`; `ps aux` returns a live guest command row | Supported basic guest-process listing, not a host OS process list |
| Process control | `kill -l` lists supported signal names; `kill -0 999999` exits 1, `No such guest process` | Signal-name listing and nonexistent PID handling supported |
| Process manager | Own spawned child appeared in `kernel.pids()`; `kernel.kill(pid)` returned true and the child exited | Kernel API can terminate its own child |
| Job control | `jobs` exits 0; interactive `^C` gives `$?` 130, `^Z` prints `[1]+  Stopped ...` with `$?` 148, then `jobs`, `fg` and `^C` work (`fg=130`) | Supported for real child processes started from an interactive shell |
| Signals | `sh -c 'kill -TERM $$'` gives 143, `kill -9` gives 137, `kill -USR1` gives 138; a Node `process.on('SIGUSR1')` handler runs and exits 7; a busy loop gets 143 from `SIGTERM`; `SIGINT` to `dsh -c "sleep 5; echo after"` gives 130 with no output | Linux default dispositions and handlers |
| Stop and continue | `SIGSTOP` shows `State: T` in `/proc/<pid>/status`, file ticks stop; `SIGCONT` shows `S` and ticks resume | Supported at IPC granularity (see limits) |
| `$$` and `$PPID` | `sh -c 'echo $PPID'; echo $$` prints the same real guest PID twice | Real guest PIDs, not just-bash's constant 1 |
| `/proc` | `ls /proc` lists PIDs, `cpuinfo`, `meminfo`, `mounts`, `self`, `stat`, `uptime`, `version`, `sys`; `cat /proc/self/status` prints `Name`, `Umask`, `State`, `Pid`, `PPid`, `Uid`, `Gid` | Synthetic process views built from the guest process table |
| `/dev` | `ls -l /dev/null` prints `crw-rw-rw- 1 root root`; `null`, `zero`, `full`, `random`, `urandom`, `tty`, `stdin`, `stdout`, `stderr` exist | Synthetic character devices |
| `/dev/zero` | `head -c 3 /dev/zero \| wc -c` prints `3` | Supported |
| `/sys` | `ls /sys` prints `block bus class devices firmware fs kernel power` | Small synthetic tree, not host sysfs |
| `/etc` | Lists `group`, `hostname`, `os-release`, `passwd`, `profile`; `/etc/passwd` has `user:x:1000:1000:user:/home/user:/bin/dsh`; `printf x > /etc/hostname` prints `bash: /etc/hostname: Permission denied`, status 1 | Root-owned system files are enforced against uid 1000 |
| `stat` | `stat sample.txt` after `chmod 600` prints `Access: (0600/-rw-------)` | Persisted modes |
| `chmod`, `umask` | `chmod 600` exits 0; `umask 077` then a new file is `-rw------- 1 user user`, and `umask` prints `0077` | Supported |
| Symlink | `ln -s sample.txt sample-link`, `readlink` prints `sample.txt`, `cat` follows it, `ls -l` prints `lrwxrwxrwx ... sample-link -> sample.txt` | Supported, with `ELOOP` after 40 hops |
| Pipeline | `printf "alpha\\nbeta\\n" \| grep beta` prints `beta` | Supported |
| Redirection | `>` and `>>` work; `printf x > missing/f` prints `bash: .../missing/f: No such file or directory` and the script continues with status 1 | Supported, including failure status |
| Shell syntax | `true && ...`, `false \|\| ...`, variable assignment, glob expansion, subshell `cd`, and `$?` all produced expected output | Supported for tested expressions |
| Shell entry | `kernel.execFile('/bin/sh',['-c','printf NATIVE_SH_OK'])` and `sh -c "printf POSIX_SH_OK"` both work | Not broad POSIX shell certification |
| Cwd isolation | Independent `kernel.exec('pwd',{cwd:...})` calls return nested and parent directories respectively | Supported per-process cwd |
| Guest Node | `chmodSync(0o400)` then `accessSync(W_OK)` gives `EACCES`; `statSync().uid` is 1000; `realpathSync` and `lstatSync().isSymbolicLink()` follow links; `/dev/null` is a character device; binary `writeFileSync`/`appendFileSync` round-trip `00ff0afe`; `base64` encoding works | Supported |
| Concurrent writers | Six guest Node processes each write a private file 40 times and append 40 lines to one shared log: all files end at `:39` and the log has all 240 lines | Atomic appends and consistent metadata under contention |

Latest audit tally: **75 supported, 0 missing or incomplete, 75 probes**, with
zero regressions, zero browser exceptions and successful cleanup. The audit
started at 48 of 57. That is a count of narrow tests, not a percentage of
Linux compatibility.

The nine probes that failed at the start of this work, with exact output
before and after:

| Probe | Before | After |
| --- | --- | --- |
| `jobs` | exit 127, `bash: jobs: command not found` | exit 0, empty output (no jobs) |
| `ls /sys` | exit 2, `ls: /sys: No such file or directory` | exit 0, `block bus class devices firmware fs kernel power` |
| `cat /proc/self/status` | exit 1, `cat: /proc/self/status: No such file or directory` | exit 0, `Name: dsh`, `Umask: 0022`, `State: R (running)`, `Pid: 27`, `PPid: 0`, `Uid: 1000 1000 1000 1000` ... |
| `head -c 3 /dev/zero \| wc -c` | `0` | `3` |
| `chmod 600 sample.txt` | exit 1, `chmod: ENOTSUP: Unix permission changes are not supported by this browser filesystem` | exit 0 |
| `stat sample.txt` after chmod | `Access: (0644/-rw-r--r--)` | `Access: (0600/-rw-------)` |
| `ln -s sample.txt sample-link` | exit 1, `ln: ENOTSUP: TFS does not support symlinks` | exit 0 |
| `readlink sample-link` | exit 1, empty | `sample.txt` |
| `cat sample-link` | `cat: sample-link: No such file or directory` | `AUDIT_SAMPLE_OK` |

## What is still not Linux

The guest is a JavaScript, POSIX-like userspace in browser Web Workers over
OPFS. There is no Linux kernel, no syscall layer and no real credentials.

- **Stop and continue.** A stopped process is held at its next kernel IPC
  call. Pure computation keeps running until it touches the kernel, and
  already-queued timers can still fire.
- **In-process commands.** `node` typed inside `dsh` runs in the shell's own
  worker, so it cannot be stopped or backgrounded on its own. Job control
  applies to real child processes such as `sh`, `git` and spawned binaries.
- **Background jobs.** `&` inside a dsh script is just-bash's sequential
  emulation, not concurrency.
- **Unhandled signals.** A process that neither handles nor dies from a fatal
  signal (for example a busy loop) is force-terminated after one second,
  because a JavaScript loop cannot be interrupted any other way.
- **Identity.** There is one guest user, uid 1000, and no `su` or `setuid`.
  Host-side APIs act as root, except that `access()` checks as uid 1000.
  `/root` and system files are only protected from guest processes.
- **Links and devices.**
  - Hard links, `lchmod` and `lutimes` return `ENOSYS`.
  - `ls -l` of a symlink to a directory lists the target.
  - Devices are synthetic byte sources; there are no ioctls and no real
    `/dev/tty` line discipline beyond the PTY.
- **Cross-tab caches.** Symlink and mode caches in another tab can be stale
  until that tab's next locked filesystem call reloads the journal.
- **`/proc` and `/sys`.** Values are built from the browser:
  `hardwareConcurrency`, `deviceMemory`, the JS heap and uptime since page
  load. Idle time is 0, and there is no host data.

## Host Node-style filesystem API work

`src/dom/fsPromises.ts` provides `copyFile` with `COPYFILE_EXCL`. Exclusive
creation is a check followed by a `wx` write, so it is not a locking
primitive.

The facade goes through the guest VFS:

- `stat` and `lstat` return real `mode`, `uid`, `gid`, `nlink`, `ino`,
  `rdev`, `blksize` and `blocks`, with `isSymbolicLink()` and
  `isCharacterDevice()`.
- `chmod`, `chown`, `lchown`, `utimes`, `symlink`, `readlink` and
  `realpath` work and persist.
- `access(path, R_OK | W_OK | X_OK)` checks permission bits as the desktop
  user, uid 1000.
- `statfs` reports `navigator.storage.estimate()`.
- `writeFile` with `mode` applies `mode & ~022` on create, and an invalid
  mode raises `RangeError`.
- `readdir` and recursive `rm` never follow symlinks.
- Hard links, `lchmod` and `lutimes` return `ENOSYS`.

`src/dom/processTools.ts` exports
`runGuestIdentityTool('uname' | 'id' | 'hostname' | 'groups', args?)`.
These are synchronous, typed virtual-guest identity results with `stdout`,
`stderr`, and exit `status`. In the live browser, `uname -a` identifies
`vibeOS`, `id -u` yields `1000`, `hostname` yields `vibeos`, and `groups`
yields `user`. Unsupported identity options and unknown guest users return
nonzero status. They deliberately do **not** inspect or impersonate the host
OS. These commands also work through `kernel.execFile` after registering
a Dusk streaming host process adapter alongside the shell host binary.

## Suggested priorities

1. Preemptive stop. Pausing a worker that never calls the kernel needs
   Atomics-based checkpoints in the guest runtime or worker suspension.
2. Run dsh's in-process `node` as a real child process, so it joins job
   control and gets its own PID.
3. Hard links and `lutimes` in the OPFS journal.
4. Real concurrency for `&` inside dsh scripts.

## How to reproduce

### Direct process adapter and signal regression

Run `node tooling/smoke-process-tools.mjs` using the same dev server and
Chrome CDP endpoint. This new test does **not** write to the guest filesystem:
it opens one disposable browser tab, runs each identity command through direct
`kernel.execFile('/bin/<command>', args)`, launches only its own
`/bin/sh -c 'sleep 20'` child, verifies sanitized `kernel.processes()` fields,
and tests live `ps`, `pgrep`, and `kill -0` against that PID. Its cleanup path
delivers `SIGKILL` if necessary, then confirms that the child PID is gone.

Observed on 2026-11-22 (18 PASS):

- `uname`, `id`, `hostname` and `groups` return the virtual guest identity.
- `chmod` on a missing file reports `No such file or directory`.
- The spawned child appears in `kernel.processes()` with its pid, ppid and
  pgid and no environment object. `ps`, `pgrep` and `kill -0` see it.
- **Stop and continue.** `SIGSTOP` makes `/proc/<pid>/status` show
  `State: T (stopped)` and `ps` STAT show `T`. `SIGCONT` returns it to `S`
  and the child stays alive.
- **Default signal.** `SIGUSR1` to a second child with no handler ends it with
  status 138.
- **Termination.** `SIGTERM` ends the shell child. Its PID then disappears from
  `ps`, `pgrep` and `kill -0`, and its exit promise settles.

`processTools.ts` `kill` always delivers through `src/dom/jobControl.ts`.
There is no ad hoc grace period in `kill` itself, and `CONT` is no longer
refused. `/proc/self/status`, `/proc/<pid>/stat`, `/proc/<pid>/cmdline`
and `/proc/<pid>/cwd` are synthetic views of the guest process table,
not a host procfs mount.

### Synthetic process-environment isolation

The browser regression now starts a disposable guest shell with a randomly
generated **test-only** environment marker. A second, independent guest Node
process attempts to read the first PID's `/proc/<pid>/environ` through
`fs.readFileSync` and `fs.promises.readFile`. Both return `EACCES` rather
than exposing the marker. `fs.openSync` returns `ENOSYS` on the synthetic
mount, so it cannot be used as an alternate read path in this test.

The trusted host-side filesystem facade also returns `EACCES` for text and
byte reads without a caller identity, for `/proc/self/environ` without a
caller, and for normalized traversal spelling `/proc/<pid>/../<pid>/environ`.
A guest shell `cat /proc/<pid>/environ` exits nonzero without exposing the
marker. A process can read its own `/proc/self/environ`; reading another
PID's returns `EACCES`. The test
verifies that the held guest is terminated in `finally`; no real user secrets
or guest files are touched.

Dusk's `fs.readFile` IPC currently omits caller PID while its byte-reading
IPC uses a server-bound caller PID. The kernel integrates a guard on the
actual mounted FS backend before launching guest processes; unscoped
environment reads are denied. This test confirms cross-process isolation for
the listed paths, **not** complete Linux credentials, permission enforcement,
or all possible guest IPC interfaces. Do not remove the guard until upstream
Dusk enforces per-process `/proc` ownership consistently across its read
operations.

### General compatibility audit

Run `node --experimental-websocket tooling/smoke-linux-compat.mjs` from the
vibeOS repository with a dev server and a CDP browser. It defaults to 4342 and
9357; override with `VIBEOS_TEST_URL` and `VIBEOS_CDP_PORT`. Signal, stop and
continue, PTY job-control and concurrent-writer probes drive
`kernel.spawn` and `kernel.jobs` directly because they need timing control. Each probe prints its actual
exit status, stdout, stderr and thrown error when present, followed by
`AUDIT_SUMMARY`. Missing Linux features are informational; the runner exits
nonzero only for setup or cleanup failure, or regression of explicitly confirmed
functionality. The regression set includes chmod and stat, symlinks,
`/dev/zero`, `/proc/self/status`, umask, `/etc` write denial, TERM status,
guest Node metadata and binary I/O, and the concurrent-writer probe. Do not run against a profile with unrelated filesystem
operations in progress if you need a fully isolated reproducible snapshot.
