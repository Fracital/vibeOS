# GNU and Linux dsh userland ports

Base: 0dea1dc, 2026-11-26. Scope is GNU/Linux dsh, not the native BusyBox
applets. du, dd, yes belong to port-coreutils-du; top to port-procps-top;
block commands to block-devices; env to native-port-plan. No push.

Source: https://ftp.gnu.org/gnu/coreutils/coreutils-9.7.tar.xz
SHA256: e8bb26ad0293f9b5a1fc43fb42ba970e312c66ce92c1b0b16713d7500db251bf
Reused read-only .claude/upstream-src/coreutils-9.7. Devbox GNU version 9.7.

## Ranked missing commands

Rank is estimated interactive Linux usage, not measured telemetry. Inventory
from Dusk 1.0.1 bundled command names, builtin-binaries and vibeOS host
registrations at base. Existing command names do not establish GNU parity.

| Rank | Command | Upstream | State / dependency |
| --- | --- | --- | --- |
| 1 | df | coreutils src/df.c | mount-specific statfs and mount metadata needed; current fsPromises.statfs returns same origin quota for every mount |
| 2 | free | procps src/free.c | real memory counters; current guest meminfo has estimated/fallback values and lacks fields |
| 3 | uptime | procps src/uptime.c | guest uptime exists; real load and login accounting missing |
| 4 | realpath | coreutils src/realpath.c | missing in dsh; BusyBox native applet stays BusyBox |
| 5 | nproc | coreutils src/nproc.c | installed vs effective processor counts and OMP handling |
| 6 | watch | procps src/watch.c | live child pipes, tty, signals, resize |
| 7 | install | coreutils src/install.c | file metadata and ownership |
| 8 | truncate | coreutils src/truncate.c | sparse files, truncate and stat |
| 9 | shuf | coreutils src/shuf.c | random input and byte streams |
| 10 | chown, chgrp | coreutils src/chown.c, chown-core.c | real ownership permissions |
| 11 | vmstat | procps src/vmstat.c | proc counters |
| 12 | pkill, pidof | procps src/pgrep.c, pidof.c | process matching and real signals |
| 13 | whereis | util-linux misc-utils/whereis.c | guest search paths |
| 14 | more | util-linux text-utils/more.c | tty and signals |
| 15 | hexdump | util-linux text-utils/hexdump.c | byte streams; BusyBox native applet stays BusyBox |
| 16 | sha224sum, sha384sum, sha512sum, b2sum, cksum | coreutils src/digest.c, cksum.c | byte streams |
| 17 | numfmt, factor, tsort, pathchk | coreutils src/numfmt.c, factor.c, tsort.c, pathchk.c | pure computation / paths |
| 18 | mktemp, link, unlink, sync | coreutils src/mktemp.c, link.c, unlink.c, sync.c | kernel operations |
| 19 | logname, users, who, pinky, hostid | coreutils src/ | real user/session metadata |
| 19a | xdg-user-dirs-update | xdg-user-dirs 0.18 | Thunar relay; safe exclusive mode create and rename required |
| 20 | flock, taskset, ionice, prlimit, setsid | util-linux | kernel locks, scheduler, limits, sessions |
| 21 | lslocks, lscpu, lsmem, dmesg, sysctl | util-linux/procps | kernel data |
| 22 | logger, script, scriptreplay, uuidgen, cal | util-linux | tty, log service, random bytes |
| 23 | nice, renice, nohup, stdbuf | coreutils/util-linux | process signals, priorities, I/O |
| 24 | shred, mkfifo, mknod, stty | coreutils | real device and FIFO semantics; no fake devices |
| 25 | runcon, chcon, chroot, unshare, nsenter, setpriv | coreutils/util-linux | kernel capabilities; do not pretend supported |

Existing dsh commands needing GNU option/behavior audit after missing commands:
head, tail (especially -f), sort, uniq, wc, cut, tr, tee, xargs (findutils),
find (findutils), stat, seq, timeout, whoami, id, uname, base64, comm, split,
fold, paste, nl, tac, join, readlink, chmod, cp, mv, rm, ln, mkdir, touch,
printenv, date, sleep, od, expand, unexpand, basename, dirname, md5sum,
sha1sum, sha256sum, expr. GNU coreutils is distinct from BusyBox native
applets. Existing shell commands must not be silently replaced before parity.

## Function coverage

No completed commands yet. Source-specific coverage, exact oracle invocations,
and unresolved differences will be added here per step. Browser RGBA against
ref-aefc3ef is pending integration and coordinator approval. Commands absent
from the reference require comparison to real Linux output separately.

## 2026-11-26 checkpoint

- `realpath.c`: usage, realpath_canon, path_prefix, isdir, process_path,
  main translated in source order. `lib/canonicalize.c` POSIX functions
  and `src/relpath.c` functions translated. C allocation/fallback and non-POSIX
  branches excluded. 52 named C-locale invocations pass, including links,
  loops, all option forms, missing and non-directory operands, relative paths,
  help, version and NUL output. Absolute argv[0] diagnostics, arbitrary
  non-ASCII byte filenames and C quoting still need full audit. Real guest
  caller/PID integration and browser parity not yet verified.
- `nproc.c`: usage/main and `lib/nproc.c` Linux query/OMP functions translated;
  non-Linux platform branches excluded. 68 recorded invocations pass using
  real devbox getconf/affinity, including OMP overrides, overflow and all CLI
  options. Awaiting guest effective/online/configured CPU ABI for registration.
- Registry ownership assigned by lil xan at 01:44Z. Shared PORT_STATUS moved
  to src/userland/PORT_STATUS.md to avoid port-coreutils-du's status file.
- `df.c`: option parsing, mount filtering, field selection, usage accounting,
  formatting and totals ported. 47 native invocations compare bytes/status
  using devbox mountinfo and statfs. Full locale/tty behavior, mount-table
  failure fallback and exhaustive human-readable rounding are not yet proven.
- `free.c` and `library/meminfo.c`: options, derived counters and output
  scaling ported. 26 native comparisons plus a counter fixture pass. Full
  live guest memory accounting is blocked.
- `uptime.c` and `library/uptime.c`: regular, pretty and since output plus
  CLI parsing ported. 17 native comparisons and one fixture pass. Real
  guest load averages and login accounting are blocked.
- `watch.c`: usage, option parsing and main loop scheduling ported; 13 native
  noninteractive invocations and two scheduling fixtures pass. Child pipe,
  curses rendering, terminal restoration and resize handling remain pending
  the shared foreground PTY ABI. Not registered.
- Procps source: https://sourceforge.net/projects/procps-ng/files/Production/procps-ng-4.0.4.tar.xz/download
  SHA256 22870d6feb2478adb617ce4f09a787addaf2d260c5a8aa7b17d889a962c5e42e.
  Reused the read-only source from port-procps-top.
- Shared userland registry: executable files, IPC caller context, byte I/O,
  status and abort lifecycle. Three VM tests pass; actual guest process and
  pipe behavior not yet verified. `realpath.command.ts` is the first adapter.
  Appfinder tree hook and guest exec precedence still pending. The other
  commands remain unregistered per lil xan's 01:51Z relay.
- `install.c`: first three functions, have_same_content, extra_mode and
  need_copy, translated in order. Five native install -C cases pass;
  comparison uses real file descriptors and file metadata. Full install
  still needs copy.c, modechange, backupfile, directory creation, fd-relative
  metadata updates and real strip child process semantics. Not registered.
- `truncate.c`: usage, do_ftruncate and main translated with 64-bit sizes.
  45 native invocations match stdout, stderr, status and resulting file
  contents. The base guest backend uses dense Uint8Array buffers and defers
  writes until close; it also accepts device ftruncate without EINVAL.
  Real sparse storage, block size, seek and descriptor identity are pending.
  Not registered.
- `shuf.c`, `lib/randint.c` and `lib/randperm.c`: byte lines, reservoir
  sampling, cached-entropy rejection, sparse permutations, repeat and
  ranges implemented. 36 deterministic native cases pass, including NUL,
  non-UTF-8 input and source exhaustion. Default randread/ISAAC64, exact
  close and write failure behavior, guest stream/FD integration and large
  file memory limits are not complete. Not registered.
- `chown.c`, `chown-core.c`, `lib/userspec.c`: shared chown/chgrp CLI,
  account parsing, diagnostics, restricted descriptor-based ownership
  checks and post-order traversal. Native tests compare 34 deterministic
  invocations; dangling referent with -v checks stderr/status and a stable
  diagnostic rather than the upstream uninitialized stat buffer's random
  old UID. Debian 9.7-3 uses group-oriented diagnostics for :GROUP.
  One extra fixture verifies inode replacement never results in fchown.
  Full gnulib FTS and race-safe fd-relative traversal, guest user/group
  databases, fchown and real ownership enforcement remain pending.
- Ranks 11 and 12: vmstat needs real guest /proc/stat, vmstat, diskstats,
  slabinfo, meminfo and uptime counters. pkill/pidof need guest process
  credentials, command line, executable identity, PGID/SID/TTY, namespaces
  and real signal dispatch. Provider requirements sent to lil xan.
- util-linux 2.41.5 source: https://www.kernel.org/pub/linux/utils/util-linux/v2.41/util-linux-2.41.5.tar.xz
  SHA256 f586e35d320ff537aab3ffeca37e9ecd482ccbe013590db4429a414d8aa6a728.
  Reused shared read-only upstream tree.
- `misc-utils/whereis.c`: static and environment lookup paths, inode
  deduplication, wildcard subdirectories, user-specified paths, unusual
  matches, glob hook, filename matching, lookup masks and CLI ported.
  28 native byte comparisons pass; the test adapter obtains actual devbox
  directory entry order. Guest POSIX fnmatch, directory metadata and live
  command integration remain pending. Not registered.

### Validation checkpoint

391/391 Node tests pass (including nested suites and fixtures). DOM tsc
and git diff --check pass. 37 new files, 247933 bytes before this checkpoint,
plus two kernel.ts lines. All new TS/MJS/MD source is ASCII. No build or
browser slots used; no RGBA parity claimed. All temporary test directories
removed by teardown; no retained capture/build output. The remaining ranked
source ports and live integration are not complete. Work remains uncommitted
under the coordinator's hold.

### Registry ABI checkpoint (03:24Z)

Native descriptors are manifest-validated and never use JS launchers.
Full-screen commands use guestSource with the common foreground PTY ABI.
Appfinder must pass the staged manifest to userlandCommandFiles; native
exec dispatch remains native-port-plan's responsibility. Four registry
unit tests pass. No live PTY or browser parity claimed by this branch.

- Rank 11 `vmstat.c`: usage, normal/wide headers, initial and delta rates,
  periodic rows, disk/partition/slab output, disk/event summaries, forks
  and CLI dispatch ported. 18 exact native CLI comparisons, 9 live native
  heading/stable-field comparisons (dynamic counters sampled independently),
  and 2 source-derived fixtures pass. Full libprocps read/error semantics,
  signed/unsigned overflow cases, real guest samples, timestamps and tty
  window size remain unverified; no registration until providers exist.
- Rank 12 `pgrep.c` (pkill and pgrep): CLI, process selection, ancestor
  exclusion, credential/namespace/state/cgroup/tty filters, start-time
  ordering, signal conversion and dispatch ported. 24 exact native CLI
  cases plus six native matches on a private child, including signal 0,
  and a source fixture pass. Regex compilation is a POSIX ERE provider
  (native grep in tests), not a JS approximation. PID file lock checking,
  real credentials, namespaces, queued signal delivery and full process
  accounting remain provider requirements. Not registered.
- Rank 12 `pidof.c`: procps 4.0.4 option parsing, omit list, root and exe
  matching, scripts/workers/threads and output order ported. Source fixture
  and four shared-subset native comparisons pass. Devbox /usr/bin/pidof
  is SysV killall5, so a true procps 4.0.4 oracle is still needed for all
  options and help. Real guest process and symlink providers pending.
- Procps pidof 4.0.4 native oracle built out of tree under coordinator's
  0.1G/0.5G/2min build approval, using the shared read-only source. Twenty
  additional exact comparisons pass on a private child and CLI diagnostics.
  Optional PIDOF_PROCPS_ORACLE test takes the matching executable. Build
  scratch removed (4812 KiB allocated at last measurement).
- Rank 14 `more.c`: CLI options, noninteractive file/stdin display, file
  banners, no-libmagic signature detection and diagnostic paths. 22 native
  byte comparisons pass. Full-screen terminfo, startup BRE search with tty
  input, job control, key commands, prompt and line folding are pending.
  Not registered.
- Rank 15 `hexdump.c`, `hexdump-parse.c`, `hexdump-display.c` and
  `hexdump-conv.c`: built-in format rules, integer/custom format units,
  final addresses, repeated-block suppression, partial blocks, multi-file
  skip/length and format-file handling. 52 exact C-locale native byte
  comparisons pass. Floating-point printf rounding/flags, size parser edge
  cases, color condition rendering and live seek/read providers still need
  completion. Not registered.
- Rank 16 `digest.c`, `cksum.c` and lib digest algorithms: streaming scalar
  BSD, SYSV, CRC, CRC32B, MD5, SHA1, SHA224, SHA256, SHA384, SHA512,
  BLAKE2b and SM3; tagged/untagged printing, raw/base64 and check mode.
  210 native digest byte comparisons and 247 native CLI comparisons pass.
  Arbitrary non-UTF8 filename bytes, full quoting/overflow edge cases,
  hardware-specific --debug output and live guest stream/handle parity
  remain unverified. Scalar debug reports the scalar implementation.
  Not registered pending live guest stream integration.
- Rank 17 `numfmt.c`, `factor.c`, `tsort.c` and `pathchk.c`: number
  conversion/rounding/formatting, trial division and arbitrary-precision
  primality proof/Pollard rho, graph ordering/cycle removal, and POSIX
  portability/length checks. 62, 11, 85 and 98 native invocations pass.
  Numfmt uses exact rational arithmetic (not x87 long double); locale,
  long-double boundary behavior, developer --debug, and complete field
  diagnostics remain unverified. Factor uses BigInt instead of GMP and
  unbounded input cost is cancellable but not benchmarked. Raw non-UTF8
  graph/path names and actual mount pathconf remain unverified.
- Registry adapters now expose factor, numfmt, tsort, sha224sum, sha384sum,
  sha512sum, b2sum, cksum and hexdump through run(ctx). 15 native
  comparisons through caller-scoped handle/stream test adapters pass.
  These do not replace the existing md5sum/sha1sum/sha256sum or native
  BusyBox applets. Real guest execution and RGBA are still pending the
  appfinder tree integration and approved kernel snapshot. Current JS
  filesystem handles are whole-file snapshots, not a Linux fd; seek on
  nonregular files remains unsupported. No claim of full live parity.
- Rank 18 `mktemp.c`, `lib/tempname.c`, `link.c`, `unlink.c`, `sync.c` and
  GNU standard option dispatch: 21 native link/unlink cases with inode and
  symlink identity checks, 14 mktemp exact error/help cases and 10 native
  name/mode/dry-run comparisons (random names compared structurally), 10
  native sync cases. Collision retry and output-failure cleanup fixtures
  pass. Global and mount sync dispatch are fixture-only; no system-wide
  host sync performed. High-quality random64 provider required, no clock
  entropy fallback. Not registered: require actual atomic exclusive create
  with mode, mkdir with mode, lstat, unlink, hard link, fcntl flag changes,
  fdatasync/fsync/syncfs/global sync and output flush failure semantics.
  Requests sent to coordinator. No pathname-check-then-create shortcut.

### Accounting adapter checkpoint (05:18Z)
- Manifest collision: valid native keys now win the registered /usr/bin
  path with one native descriptor rather than dropping the path or
  emitting a JS wrapper. Malformed/cyclic manifest keys remain omitted.
- df, free, uptime, nproc registered using caller-scoped native provider
  operations, with Dusk's actual mount table and guest sysfs CPU list.
  df reads the held statfs byte counts, preserving unknown capacities
  and inode counts as null (including totals). OPFS capacity is origin
  scoped, not Linux disk capacity. --sync requires a real sync provider.
- Verified held-13 patch SHA256
  2e5f40cf3893a21e2d9328af37b952d82933167dbeaf6d2dc2c6296e3d1f9f8c.
  Its procAvailable explicitly says false for /proc/meminfo and loadavg,
  and setpriority is ENOSYS (newer live source has get/setPriority, not
  present in this held patch). free refuses unavailable fields; uptime
  -p/-s use measured uptime, default requires actual login and load
  accounting. No estimated memory, idle time or load zero is substituted.
  nproc counts guest online/possible CPU list, not host installed CPUs;
  affinity provider still absent, GNU falls back to online.
- New adapter tests use explicit fixtures, not live browser captures.
  Prior native comparison suites still run unchanged. Exact browser
  parity needs the separate held appfinder/kernel integration.
- Rank 19: GNU logname.c, users.c, who.c, pinky.c, hostid.c and the
  Linux utmpx32 branch of lib/readutmp.c. 56 native invocations plus
  utmp/PID and guest adapter fixtures; who/users tested on a private
  binary utmp including boot, clock, runlevel, login/dead/init/user
  records and trailing incomplete data. Native getlogin and hostid
  are test oracles only; no host account data ships.
  Registered users/who/pinky/hostid: actual guest utmp file, passwd,
  group, and /etc/hostid; no synthetic sessions. Missing live utmp
  and missing hostid produce an explicit unavailable diagnostic.
  logname still needs real getlogin; who -m needs actual ttyname;
  --lookup needs guest DNS and idle times need measured PTY atime.
  utmp byte decoding and C time formatting do not yet cover non-UTF8,
  alternate time zones or systemd's default session backend.
  Uptime shares the same actual utmp reader for count_users.

- Rank 23 reprioritized: renice.c wired to held 14-15 caller-scoped
  getpriority/setpriority, including actual guest passwd name lookup.
  Native diagnostic, private child priority and ABI permission tests pass.
  Live guest dispatch not yet exercised.
- Rank 19a (Thunar relay): upstream xdg-user-dirs-update.c 0.18,
  https://user-dirs.freedesktop.org/releases/xdg-user-dirs-0.18.tar.gz,
  SHA256 ec6f06d7495cdba37a732039f9b5e1578bcb296576fde0da40edb2f52220df3c.
  Function by function port over byte strings, registered as
  xdg-user-dirs-update (xdg-user-dirs/xdg-user-dirs.command.ts). Save is
  same-directory mkstemp (O_CREAT|O_EXCL 0600 through the atomic open
  mode, 0f059c94), write, close and rename. 78 invocations match devbox
  0.18 byte for byte (stdout, stderr, status, tree with modes) in both the
  memory and persistent guest areas. C locale only: gettext returns the
  msgid, and only the C codeset converts (other iconv names fail as
  without gconv modules). The guest image ships no
  /etc/xdg/user-dirs.defaults, so a default run fails with "No default
  user directories" as upstream does; --set (what Thunar calls) works.
- Rank 20: util-linux 2.41.5 flock.c, taskset.c, ionice.c, prlimit.c,
  setsid.c and cpuset.c command models; six test groups pass including
  isolated native child affinity, ioprio and soft rlimit changes, and
  inherited open-description locking. No registration: actual OFD locks,
  sched affinity, ioprio, resource limits and fork/session/exec semantics
  are required. Table layout is C-locale non-tty; terminal widths and
  complete getopt/timeout edge cases remain unverified.
- Private lite integration: held 14-15 applied to dfa92d51, appfinder
  read-only snapshot merged in disposable copy, DOM tsc and Astro lite
  build pass. Four sequential real shell smoke runs (Chromium and headed
  Firefox, 1x and 2x): 14 asserted checks each, 56/56. Checks: which df,
  free, uptime, nproc, renice, users, pinky; factor 42; realpath;
  nproc --ignore=999999; df -P /home/user status 0; free/uptime/renice
  version output. Observed free, uptime -p, renice each exit 1 in lite
  when native providers unavailable. Screenshots are smoke evidence,
  not exact ref-aefc3ef RGBA comparisons. Native/full reference test
  remains pending; coordinator delegated appfinder reference captures.
- Rank 21: live lslocks/lscpu/lsmem/dmesg/sysctl blocked on genuine
  lock inventory, CPU topology/architecture, memory block inventory,
  kernel ring buffer, and /proc/sys enumeration/read/write. Held 14-15
  does not publish these data; do not render host or placeholder values.
- Rank 22: uuidgen.c and libuuid random/hash/time-v7 formatting. 50 native
  deterministic invocations pass (hashes, errors, help, permutation);
  random and v7 format/count and version/variant/timestamp checks pass.
  Registered with Web Crypto random bytes and real clock. v1/v6 return
  an explicit unavailable error pending persistent UUID clock provider.
- Rank 22: cal.c calendar arithmetic, reform, day-of-year, week numbers,
  horizontal/vertical layout, C-locale output, explicit color. Coordinator
  approved native 2.41.5 cal oracle, privately built with configure and
  make cal; 22 exact byte comparisons pass plus source-derived fixtures.
  Registered with actual clock and ISO calendar dates; full native
  timestamp grammar, locale and terminal-width/color auto detection
  still require providers. Other rank 22 commands require real kernel
  logging and terminal recording/playback with timed byte streams.

### Rank 21-25 checkpoint (06:33Z)
- Rank 21: lslocks, lscpu, lsmem, dmesg and sysctl models with a
  shared C-locale non-tty smartcols formatter. All five registered.
  Six native test groups (58 individual command comparisons, plus
  fixtures): read-only sysctl and private config/glob/symlink tests;
  lsmem private sysroot blocks; lscpu real CPU online/present lists;
  lslocks isolated open-description lock; dmesg private syslog/kmsg
  files and level/facility/time filters. No host setting or ring
  mutation. Caller-scoped guest filesystem adapter only.
  Live /proc/locks and /sys/devices/system/memory remain absent;
  explicit file/sysroot input works. lscpu uses guest CPU lists and
  available cpuinfo/sysfs fields; physical architecture/cache topology,
  full summary/hierarchical output and full smartcols parity remain
  incomplete. dmesg live ring/control and absolute timestamps require
  genuine providers. sysctl writes go through actual guest FS permission
  checks; config globs and path traversal use a confined proc/sys tree.
  No synthetic kernel counters or host data shipped.
- Rank 22 logger/script/scriptreplay: RFC3164/5424 message headers,
  priority/structured-data parsing, no-act/stderr byte output; classic
  and advanced binary timing replay, stream selection and CR conversion;
  recording engine with actual native PTY provider adapter, log headers,
  byte/event timing, flush, signal/resize routing and return status.
  All three registered. Four focused native test groups pass (including
  real PTY capture bytes, normalized dates, raw timing comparison).
  logger actual socket/journald send requires guest transport, not
  browser fetch; --no-act and file formatting work. script needs
  held-14-15-v2 native session PTY plus caller tty IPC; non-tty pipe
  recording and live resize/end/cancellation remain unverified.
  scriptreplay reads actual guest files; interactive key controls,
  streaming file reads and full error/locale edges not yet complete.
- Rank 23: nice, nohup and stdbuf registered; native parsing/diagnostics
  and isolated child execution plans tested. nice query uses caller-scoped
  priority IPC; changing priority and executing a command requires actual
  exec inheritance. nohup needs inherited HUP disposition and descriptor
  redirection; stdbuf needs real libc preload support. Unsupported paths
  fail before claiming success.
- Rank 24: shred, mkfifo, mknod and stty registered. Native isolated
  temporary-file overwrite, FIFO creation and PTY termios tests pass.
  shred guest adapter uses caller-scoped handle writes and sync; no
  guarantee of physical erasure or atomic inode identity/removal. It
  refuses unsupported random-source, force/chmod, stdout and removal
  operations. mkfifo/mknod require actual special inode creation; no
  regular-file stand-ins. stty uses actual 60-byte Linux termios and
  caller PTY ioctl; live provider remains blocked (below).
- Rank 25: runcon, chcon, chroot, unshare, nsenter and setpriv registered.
  Native safe CLI diagnostics and privilege/namespace request-plan tests
  pass; actual SELinux, root, namespace and capability transitions need
  kernel providers. Unsupported requests fail; no fake privilege changes.
- Aggregate regression at cd3d8e5: 1163 pass, 0 fail, 2 optional native
  oracle skips (cal and pidof); DOM tsc and git diff --check pass.
- Full private candidate: dfa92d51 + held-14-15-v2 patch SHA256
  f55982b6787bbd3e18a9fa03750963481a78970d92335afdce505c7f1bdec7ee
  + read-only appfinder snapshot + userland cd3d8e5. Full Astro build
  and DOM tsc pass. Approved browser slots, fresh profiles, real keys,
  native terminal, 1280x800 CSS viewport, echo parity-ready, focused
  vo-gtk-holder, no running animations, two identical consecutive
  terminal crops. Exact unmasked ref-aefc3ef pixel diff:
  Chromium 1x terminal 24681/417069; viewport 498700/1024000.
  Chromium 2x terminal 94835/1668276; viewport 1893372/4096000.
  Firefox 1x terminal 24648/417069; viewport 475328/1024000.
  Firefox 2x terminal 94838/1668276; viewport 1893360/4096000.
  All eight comparisons fail; all dimensions equal, max channel delta
  255. Terminal placement ref (234,144), candidate (0,27) CSS px.
  Original runtime smoke all four: which nice/shred/stty/setpriv and
  nice query pass; stty size fails with missing vibe.pty.ioctl.
- Approved follow-up private composition of dsh-readline 576fb93,
  including matching staged Dusk and native session host routing:
  DOM tsc and full Astro build pass. Real native Chromium 1x: all 21
  newly registered paths resolve; nice, sysctl -n kernel.hostname
  (vibeos), logger --no-act exit 0. stty still lacks vibe.pty.ioctl;
  script fails to create pseudo-terminal ENOSYS. setpriv and mkfifo
  report provider unavailable as intended, but foreground shell $? is
  incorrectly raw wait status (127 -> 32512, 1 -> 256). The overlay
  smoke harness continued after assertion failures; its exit 0 is not
  a pass. Relayed to coordinator for foreground shell/native PTY owners.
  No owner files changed, no provider bypass. Exact parity remains open.

### 08:29Z foreground status and first-map follow-up
- ac47f50: shared shellExitStatus decoder for final POSIX waitpid
  statuses; WEXITSTATUS for normal termination, 128+WTERMSIG for signals.
  Stops/continued and invalid statuses are rejected. Native PTY API
  continues to return raw statuses. script's child wait now uses the
  same decoder. All 256 normal values, signals and actual isolated Linux
  waitpid results pass.
- Shell owner delta (no owner worktree mutation):
  .parity/held-shell-wait-status.patch
  SHA256 73007c96c4a7ac4099c59ecde2522e63faabc87b771e427743d2a402c095e52c
  applies to dsh-readline 285feba; copy src/dom/waitStatus.ts from
  ac47f50. Decodes only launchForeground's raw result in runChild.
  Ten real job-control IPC/transport test groups pass, including
  exit 1/127/255, signals, and unchanged nonforeground fallback.
  Coordinator notified for owner integration.
- a2faf14: install userland IPC on final engineFactory worker table
  rather than buildFuncs table copied by Dusk. The native foreground
  wrapper attaches tty operations to the final object. Old captured
  table caused ENOSYS despite provider installed. Regression test
  exercises Dusk spread and native wrapper order, per-PID scope and
  PID0 exclusion. a116e76: fix mktemp test's flaky regex, which could
  match literal prefix when random suffix was all lowercase; normalize
  only exact template X-run. Full suite 1167 pass, 0 fail, 2 optional
  skips; DOM tsc, git diff --check pass.
- Private approved full build: dfa92d51 + held14-15-v2 + appfinder
  snapshot + dsh-readline 576fb93 + held shell wait fix + xfwm-parity
  placement 52de0af0beebd18b98ff23ac223cabefda0421a118313b33bec55379fa4f2218
  and focus a56efe3ebc0577753aa8239c0016847bfb365d3d78d961373f008df84d9b95cd.
  Composed source/tooling only; reconciled types.ts setSize signature
  and startResize focus hunk against held version, no behavioral changes
  to placement algorithm. Full tsc/build pass. Sequential fresh-origin
  real native terminal Chromium/Firefox at 1x/2x, exact same 1280x800
  CSS viewport and echo parity-ready; trusted titlebar focus,
  vo-gtk-holder, no running animations and two identical app crops.
  All 4 geometries now EXACT: x234 y144 813x513 CSS px, before x0 y27.
  Real foreground status assertions 16/16: nice 0, mkfifo 1, setpriv 127,
  invalid shred option 1. stty still unavailable in this pre-a2faf14
  build; status now 1 rather than 256.
- Unmasked frozen ref-aefc3ef RGBA (zero pass threshold):
  Chromium1/Firefox1 terminal 3476/417069; viewport 8137/1024000.
  Chromium2/Firefox2 terminal 11789/1668276; viewport 28209/4096000.
  Every comparison fails; max delta 255. At both scales all differences
  in terminal confined to three text rows. Outside three rows zero.
  Frozen prompt dsh$ differs from intentional colored U+2B22 prompt
  (dsh-readline owner decision); do not change prompt for pixel pass.
  Independent region diagnostics, not normalized parity: translated
  typed echo 0/0, output row 0/36, translated cursor 0/7 at 1x/2x.
  Outside terminal 4661/16420 pixels confined to dock launcher icons
  (reference terminal, drawer, globe; candidate blue generic gears).
  Coordinator relayed to panel/appfinder owners. No masking or hardcoded
  coordinates, no source changes in owner worktrees.
- Approved final Chromium1 private rebuild with a2faf14: tsc/build
  pass; foreground 0/1/127/1 still passes. stty size outputs "24 79",
  speed outputs "38400", both status 0. sysctl hostname status 0.
  script -q -e -c "echo recorded" returns 0 but the expected echo is
  absent from parent transcript; script -q -e -c "exit 7" returns 0,
  not 7. PTY IPC is now present but nested shell output/exit behavior
  is not verified. Do not mark script recording complete. Need native
  session/dsh nested argv and status trace before changing the decoder.

### 12:00Z dsh v5 and idle winsize recheck
- GO mcp-20261126T120115-337c49: 4 GiB disk, 5 GiB RAM, eight
  minutes, sequential browser slots. Private source base dfa92d51,
  held14-15-v2 f55982b6, appfinder tree, dsh-readline 3c1a4744
  (includes 576fb93 and 7d8a428), prior shell wait decoder, and
  first-map/focus patches 52de0af0/a56efe3e. Used the older staged
  native binaries from port-terminal/.parity/top-owner-sync/dist,
  not the now-held17 stage. Terminal WASM SHA256
  95a2c12662c81584c7fa3e4cc75dc5ba4bd6120fd44824aa3c6613bbd0577675.
  Restaged the composed held14-15 JS modules and v5 Dusk bundle.
  Dusk stage hash b0fe2d7422c818b3d708ffde51ba74b328cb59eab9ea61bef571d50a8a410d69.
  Kept held scheduler/stop handling and added owner completion
  IPC; prior two placement context conflicts resolved as before.
  No owner source changes or kernel rebuild. Native stage provenance
  differs from the discarded earlier private snapshot; counts are
  measurements of this composed candidate, not a one-variable A/B.
- port-terminal/.parity/held13-grid/.parity/nativeHost-live-winsize-idle.diff
  SHA256 2288327f11e367f66da8646671ae212336b953172ecddbadb07ee52d9cccecca.
  Applied both nativeHost hunks and the companion terminalPty.ts
  (SHA256 9764f8cef80fe0b88bb0a5a56391094963b943db9e2289413f4d2766ba66d3c3).
  Full DOM tsc, stage-dusk, full Astro build pass. Actual staged Dusk
  shell test passes (Readline, Tab, inputrc/vi, legacy bare Node
  shortcut removed); PTY transport tests 9/9 (idle input refresh,
  foreground refresh, newer resize wins); foreground IPC tests 2/2
  with raw wait code fixture and held scheduler stand-in.
  Userland tests 1167 pass, 0 fail, 2 optional skips.
- Trusted titlebar click, real native terminal, echo parity-ready,
  1280x800 CSS px, actual browser DPR 1/2. Every captured geometry
  x234 y144 813x513, focus owner vo-gtk-holder, no running page or
  frame animation, two byte-identical consecutive terminal crops.
  No synthetic app focus, no prompt change, no pixel masks.
- Corrected the earlier diagnostic row attribution: at 2x the actual
  union ink spans of first, output and last rows are y116..148,
  y156..186, y188..225 in physical terminal-crop pixels. Nominal
  y148..185 "output" region counted 36 changed pixels on the LAST
  scanline of the first row; nominal y186..227 cursor region
  included the last scanline of actual output. The 36/7 apparent
  residuals are not output or cursor raster mismatches. With complete
  actual ink spans, translated typed echo and cursor are EXACT, and
  raw actual output region is EXACT in Chromium2/Firefox2.
  First/last row raw counts 6963/4826, all 11789 differing pixels.
  Chromium1 actual spans y58..73, y78..92, y94..112, first/last
  2112/1364, output/translated echo/cursor/outside zero.
  This is a correction to diagnostic classification, not a newly
  eliminated raw RGBA difference, nor a claim about all native glyphs.
  tooling/compare-coreutils-rgba.mjs retains both nominal and actual
  diagnostics and checks region accounting against raw RGBA.
- Exact unmasked RGBA and owner split (physical pixels). All four
  terminal and viewport gates FAIL; all four geometry gates PASS.
  Each row accounts for every changed pixel, including live clock.
  | Engine/DPR | Terminal | Viewport | dsh-readline prompt | port-terminal/vgtk-render actual output/echo/cursor | panel/appfinder dock | clock |
  | --- | ---: | ---: | ---: | ---: | ---: | ---: |
  | Chromium 1x | 3476/417069 | 31537/1024000 | 3476 | 0 | 28061 | 0 |
  | Chromium 2x | 11789/1668276 | 123121/4096000 | 11789 | 0 | 111195 | 137 |
  | Firefox 1x | 3476/417069 | 8137/1024000 | 3476 | 0 | 4661 | 0 |
  | Firefox 2x | 11789/1668276 | 28209/4096000 | 11789 | 0 | 16420 | 0 |

  * dsh-readline / coordinator: frozen dsh$ versus deliberate U+2B22
    colored user@vibeos prompt; all terminal raw differences confined
    to prompt-bearing lines. Preserve approved prompt; exact full
    frozen comparison remains failed. No further coreutils pixel
    action on these lines. Both actual command output and independently
    translated echo/cursor byte-identical in all four cells.
  * port-terminal / vgtk-render: zero residual actual output, echo,
    cursor or other terminal pixels in this specific frozen cell;
    old 36/7 counts were region-boundary error. Not a resolution of
    separate native Linux font/grid oracle or other VTE cells.
  * panel / appfinder: Chromium reference dock was auto-hidden while
    candidate visible at both scales, so the 28061/111195 counts
    include dock visibility/geometry and are NOT icon-only counts.
    Firefox dock visible in both; 4661/16420 pixels isolate three
    launcher icons (terminal, file-manager/drawer, web browser/globe)
    replaced by generic blue gears. Investigate helper .desktop Icon
    and native mirror/icon-theme lookup, not compensating artwork.
    Chrome dock bounds x458 y719 364x81 at 1x; x917 y1439 726x161
    at 2x. Firefox icon bounds x547 y756 137x40 at 1x; x1097 y1509
    274x86 at 2x. Full viewport included even when dock not settled
    to equivalent state. Firefox is the matching-visible-dock diagnostic.
  * panel clock/live timing: Chrome 2x 137 at x2331 y28 12x16
    (different captured minutes); counted, never masked.
  * xfwm-parity: x234 y144 813x513 exact, no residual frame pixels.
- Runtime checks after captures: nice, mkfifo expected ENOSYS,
  setpriv expected ENOSYS, stty size/speed and sysctl hostname
  statuses 0/1/127/0/0/0 all pass in all four cells (24/24).
  All four script -e exit 7 checks fail (outer status 0).
  The zero-status echo recording check was insufficient: no child
  output appeared. Additional Firefox1 diagnostic after capture:
  direct dsh -c "echo nested-check" emits nested-check and exits 0;
  direct dsh -c "exit 7" returns 7. Actual cat of script log shows
  COMMAND="echo recorded", TERM="xterm-256color", COLUMNS="79",
  LINES="24", empty output, COMMAND_EXIT_CODE="129" (SIGHUP).
  Thus nested PTY lifecycle/return status remains a distinct blocker
  for native-port-plan and script adapter; bare shell dispatch is
  not the failing path. Need actual PTY close/hangup and wait trace;
  no speculative wait decoder changes. Candidate smoke exit 1 in
  each cell is intentional reporting of failure, not a pass.
- Comparator source validated on this entire real matrix (default
  exit 1, --report-only emits all four reports) and identical-reference
  positive control (4/4 exact); diagnostics never mask raw comparison.
  All capture artifacts/private stage removed per coordinator.

### 12:55Z production opt-in and launcher publication (Lane B)
- Lane B merged 1beca48 on master 9388e75 as eeddaf3. Previous
  private parity stacks had appfinder and held kernel/PTY providers;
  the production tree had neither a flag nor a caller of
  userlandCommandFiles(). This delta deliberately uses the master
  process manager and filesystem, not those overlays.
- native-coreutils=1 or native-all=1 enables the port; an explicit
  native-coreutils=0 overrides native-all. Default off. The coreutils
  port is not a window/service descriptor in NativePortRegistry.
  Kernel bootstrap dynamically imports the registry only on enable,
  consumes userlandCommandFiles(staged programs.json), installs IPC on
  final worker tables, then publishes root:root 0755 launchers in the
  ephemeral /usr/bin directory and /bin manager aliases. Native WASM
  collisions remain with the existing native manifest/command installer.
  No writes, registry initialization, or shell resolver patch when off.
  Refuse pre-existing files/symlinks and unsafe launcher directories;
  no user or persistent filesystem takeover.
- The existing Dusk child IPC is the actual execution route. Direct
  registered executable argv is [executable,...args], whereas the Node
  shebang argv is [node,script,...args]; launcher handles both. Shell
  resolution retains PATH and mode checks; the final refinement uses a
  per-lookup command map so /tmp/factor is not captured by an earlier
  coreutils dispatch. No new kernel, fake output, or provider stubs.
- Unit gate/publication tests, native collision and unsafe-directory
  tests, per-lookup resolver and both argv shapes pass. Full userland
  suite 1172 pass, 0 fail, 2 optional native-oracle skips. DOM tsc
  passes on detached eeddaf3 + final delta + pending 37eb4bd lstat.
- GO mcp-20261126T125714-9ebbca (5 GiB disk, 5 GiB RAM, ten minutes)
  and extension mcp-20261126T130212-a0c609. Baseline source exact
  9388e75; detached candidate eeddaf3 plus this delta and 37eb4bd.
  Both builds use identical read-only copies of integration-native
  staged native assets (3cc01b5, with pending lstat); restage Dusk and
  build full Astro, no appfinder, held scheduler, placement, focus or
  terminal overlay. Real native terminal, trusted titlebar focus,
  no running animations, two equal consecutive app crops, fresh
  browser origins, 1280x800 CSS px. Frozen ref-aefc3ef recaptured.
  Flags-off baseline comparison is distinct from frozen parity.
- Initial gate/publication build: all 16 settled captures (master,
  flag-off, flag-on, frozen; four cells each). Both master and off
  have no /usr/bin/factor and factor returns 127, 8/8 checks per
  configuration across four cells. Enabled actual keyboard smokes:
  factor 42 -> 42: 2 3 7; /usr/bin/factor 84 -> 84: 2 2 3 7;
  /bin/factor 105 -> 105: 3 5 7; numfmt --to=iec 2048 -> 2.0K;
  invalid factor option exit 1; which factor -> /bin/factor; actual
  /usr/bin/factor shebang. Each native session s.run(["factor","99"])
  returned PID24, code0, signal0, stdout "99: 3 3 11", stderr empty.
  Eight live assertions per cell, 32/32; real output from existing
  worker/process manager, not mocks.
- Raw RGBA counts, no masking, physical pixels. Terminal dimensions
  813x513 at 1x, 1626x1026 at 2x. Viewport 1280x800/2560x1600.
  | Browser/DPR | master/off terminal | master/off viewport | master/on terminal | master/on viewport | frozen/master terminal | frozen/off terminal | frozen/on terminal |
  | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
  | Chromium 1x | 0 | 0 | 0 | 44 | 24681 | 24681 | 24681 |
  | Chromium 2x | 0 | 138 | 0 | 138 | 94835 | 94835 | 94835 |
  | Firefox 1x | 0 | 0 | 0 | 37 | 24648 | 24648 | 24648 |
  | Firefox 2x | 0 | 153 | 0 | 153 | 94838 | 94838 | 94838 |
  | Browser/DPR | frozen/master viewport | frozen/off viewport | frozen/on viewport |
  | --- | ---: | ---: | ---: |
  | Chromium 1x | 470675 | 470675 | 470687 |
  | Chromium 2x | 1877097 | 1877080 | 1877080 |
  | Firefox 1x | 470704 | 470704 | 470667 |
  | Firefox 2x | 1877072 | 1877094 | 1877094 |

  Master/off/on all x0 y27, ref x234 y144, geometry 813x513 CSS.
  Both flag-on and flag-off terminal crops identical to master in
  all four cells; raw off viewport 2/4 exact, remaining differences
  solely live clock x2331 y28 w12 h16 at 2x (different minutes).
  Flag-on viewport differences also clock only (1x x1165 y14).
  Frozen master itself fails 4/4; no new terminal differences from
  this port. Placement and intentional prompt remain existing owner
  issues, not fixed by this isolated production gate delta. Exact
  frozen RGBA 0/4 remains, not a pass. Do not claim missing provider
  operations work on master merely because the launchers publish.
- Final scoped-resolver refinement (6a375a1), rebuilt under extension
  mcp-20261126T130811-556954: Chromium 1x and Firefox 2x flag-on
  both 9/9 live checks, including execution of unrelated /tmp/factor
  after invoking registered factor. Native session output remains
  correct. Firefox 1x with no query string: both disabled checks pass.
  Final master-relative terminal pixels: 0 in all three retests;
  viewport 45, 150, 45 respectively, confined to live clock digits.
  No query means genuinely disabled, not just explicit =0.
- Production change 6a375a1 sent to Lane B. Full initial four-cell
  matrix and final refinement retests are distinct. Detached build
  scratch 1398512 KiB removed, no push or changes to owner worktrees.

### 13:54Z landed-provider and WM decomposition
- GO mcp-20261126T135531-7738d7: 4 GiB disk, 5 GiB RAM, 15 min,
  sequential slots, one private dist. Detached c41f9a9 (parent
  37eb4bd on 9388e75), applied the Lane B eeddaf3 net merge of
  1beca48 and 1beca48..1bb1892. Reused read-only copied stage from
  integration-native 4b2edc8; six staged kernel JS modules match
  c41f9a9 source byte for byte. proc-kernel.mjs SHA256
  f6cd0668c3820bd77d750a79548602688430b2d32bef8b0b8562c4acba5091be.
  No appfinder, dsh-readline, port-terminal or other private held
  provider overlay. Restaged Dusk once, built full Astro for each
  successive stage, DOM tsc passed.
- Stage A c41f9a9; stage B adds 044a486; stage C adds 79e7971.
  Resolved only types.ts independent interface conflict in private
  tree: keep setAppId(appId, identity?) and setSize(width,height,
  options?: {initial?: boolean}). No changes to owner branches.
  All 16 settled screenshots (A/B/C/ref, four each), real native
  terminal, echo parity-ready, trusted frame click, document and
  client focus, no running animations, two identical consecutive
  crops. Firefox viewport reapplied after focus; asserted exact PNG
  sizes 1280x800 / 2560x1600. Terminal crop 813x513 / 1626x1026.
- Raw RGBA differences vs frozen ref-aefc3ef, no masks. Master values
  from prior 12:55Z matrix, same short fixture. No claim that the
  independent live clock or dock state is constant across captures.
  | Cell | master crop | A crop | B crop | C crop | A removed | B removed | C removed |
  | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
  | C1 | 24681 | 24681 | 24681 | 3476 | 0 | 0 | 21205 |
  | C2 | 94835 | 94835 | 94835 | 11789 | 0 | 0 | 83046 |
  | F1 | 24648 | 24648 | 24648 | 3476 | 0 | 0 | 21172 |
  | F2 | 94838 | 94838 | 94838 | 11789 | 0 | 0 | 83049 |

  | Cell | A viewport | B viewport | C viewport | prompt | dock | clock |
  | --- | ---: | ---: | ---: | ---: | ---: | ---: |
  | C1 | 470685 | 498832 | 31670 | 3476 | 28062 | 132 |
  | C2 | 1988309 | 1988555 | 123414 | 11789 | 111217 | 408 |
  | F1 | 470713 | 470798 | 3610 | 3476 | 0 | 134 |
  | F2 | 1877083 | 1877326 | 12197 | 11789 | 0 | 408 |

  A/B x0 y27 vs ref x234 y144; C exact x234 y144 in all four
  cells. c41f9a9 and 044a486 do not change this legacy short-output
  fixture's crop, not evidence their font/lstat/geometry fixes are
  ineffective elsewhere. 044a486 focused winsize tests 5/5 pass.
  XFWM removes 86-88% of master's terminal differences.
- Owner split, exhaustive raw pixel accounting in C:
  * dsh-readline/coordinator: deliberate colored U+2B22 user@vibeos
    prompt vs frozen dsh$. Actual first/last ink rows 2112/1364 at
    1x and 6963/4826 at 2x. Output, translated echo and cursor, and
    outside-ink regions all zero in every cell. Do not alter approved
    prompt or mask pixels to claim a pass.
  * XFWM / terminal / vgtk-render: geometry, frame, actual output and
    translated echo/cursor exact in this fixture. No pixel work
    remains for coreutils. Not a claim about other VTE/native GTK
    cells.
  * panel: Chrome ref dock hidden, candidate visible; screenshot
    inspected, differences x458 y719 364x81 at 1x and x917 y1439
    726x161 at 2x. Firefox matching visible/hidden dock state has
    zero residual pixels outside prompt and clock; no fallback-icon
    mismatch here (prior appfinder private overlay not included).
    Clock 132/408/134/408, region x1147 y14 w25 h8 at 1x,
    x2295 y28 w48 h16 at 2x. All counted, never masked.
  * raw frozen exact gate remains 0/4 because of prompt and live
    panel state. No synthetic focus or comparator compensation.
- Integration compatibility: newer c41f9a9 shell resolves via
  vibe.commands.resolve with caller cwd/PATH. Existing legacy
  patchUserlandShellResolver called __vibeHostCommand without its
  now-required context. Bare factor 42 pre-fix F2 still returned
  correct output and status0 through shell/shebang fallback. The
  owned delta restores registered direct launch routing, not a claim
  bare factor previously failed: modern helper passes actual name,
  context and PATH override, extends only the authoritative null
  result for actual registered launchers selected on the caller
  PATH, leaves existing results/errors and unrelated executables
  intact. Legacy master path remains supported and flags-off source
  unchanged. Tests 1173 passed, 0 failed, 2 optional skips.
- Owned fixes 2476961 and 462d2ae: modern resolver also bypasses the
  stale shell command hash for a selected registered name when a
  caller PATH override is present. Actual PATH=/tmp:/bin factor
  runs the unrelated local script, not the registered launcher.
  Tested C1/F2, including /tmp/factor, /bin/factor, /usr/bin/factor,
  factor 99, numfmt, and invalid-option status 1.
- Direct authenticated native PTY probes isolated a second owned
  fault: script's detached async launcher exited 0 before its
  nested child completed, causing a premature PTY hangup and
  SIGHUP. The Dusk registered worker now reserves its main promise
  through provider completion; legacy Node shebang route is not
  changed. Delayed-provider regression test plus actual C1/F2 live
  probes pass: stty size returns 24 79, nested dsh output arrives,
  script echo recorded emits and records recorded CRLF with status
  0, script -e exit 7 returns raw wait status 1792, actual log
  footer COMMAND_EXIT_CODE=7. Kernel events prove child exit before
  parent exit, no premature SIGHUP. COREUTILS_LANDED=1 smoke mode
  asserts output, statuses, recording files and process ordering.
- Remaining functional owners: typed shell stty/script need the
  dsh-readline foreground dispatch seam (3c1a4744 not in requested
  stack); direct PTY launches now work. free fails closed with
  status 1, "Unable to create meminfo structure", because native
  proc meminfo is unavailable (native-port-plan provider). nice=0,
  sysctl kernel.hostname, df -P /home/user and uptime -p pass live.
  No fake memory or PTY data.
- Final full stack plus both owned fixes, recaptured all four cells:
  | Cell | terminal | dock | clock | viewport |
  | --- | ---: | ---: | ---: | ---: |
  | C1 | 3476 | 0 | 131 | 3607 |
  | C2 | 11789 | 111217 | 409 | 123415 |
  | F1 | 3476 | 0 | 87 | 3563 |
  | F2 | 11789 | 0 | 409 | 12198 |

  Same exact frame geometry and output/echo/cursor accounting as C.
  C1 dock matched on recapture; C2 still differs in visibility.
  These are live panel state changes, not attributed to coreutils.
  All counts unmasked; exact frozen RGBA remains 0/4. No owned pixel
  residual. Final userland tests 1174 passed, 0 failed, 2 optional
  skips; DOM tsc, Astro builds and 5/5 winsize tests passed. No new
  full flags-off matrix this turn; legacy/default-off invariant
  covered by regression tests and the prior baseline matrix.
- Private stage/capture scratch: 732876 KiB removed after verification.

### 17:22Z matched dock endpoint follow-up (Lane B)
- Recovered the 15:25Z private trace before cleanup. Exact previous
  stack 9388e75 + c41f9a9 + 044a486 + 79e7971 + 97b4d3b.
  Actual Chromium2 reference/on/off captures all had the same shown
  dock x487 y751 306x49 CSS, backing 612x98. Ref/on raw terminal
  11789, viewport11943 (154 clock); ref/off terminal11789,
  viewport11929 (140 clock). Dock zero for both. After actual pointer
  reveal and departure, all three remained shown for 11 seconds.
  The legacy native xfce4-panel uses intelligent autohide (value1);
  frozen/candidate panel XML identical SHA256
  54dbf7527908ddced49ff4f0121a1f140d4ad18e624237152cc4cda0a14e0e9f.
  Upstream e801d6e2 panel-window.c uses GLib timeout and window
  geometry callbacks, not DOM animations. Earlier 111217 C2 pixels
  were mismatched live visibility states, not icon or paint changes.
  Frozen reference itself can show either state across runs.
  Owner: port-panel, legacy native panel autohide/shared Broadway
  window state; no coreutils ownership. Coordinator classified
  visibility nondeterminism as named panel difference, not a
  coreutils blocker when comparing matching endpoints.
- GO mcp-20261126T172340-bbb704: 0.3 GiB additional disk, 4 GiB
  RAM, 8 min, eight sequential isolated Xvfb browser runs, no rebuild.
  Reused exact prior private dist. COREUTILS_MATCH_DOCK capture mode
  follows xfwm-parity f5ef5453 geometry/backing endpoint rule; real
  pointer parked (100,100) away from dock, reference endpoint chosen
  first, candidate must match; two byte-identical FULL viewport
  frames 1s apart, recheck panel rects after capture. No setting
  change, synthetic focus, crop normalization or pixel masking.
  All eight settled with shown dock, rect x487 y751 306x49 and
  backing 306x49 / 612x98. Top panel x0 y0 1280x27 and correct
  backing, terminal x234 y144 813x513, holder focus, no running DOM
  animations. Comparator checks matching panel metadata independently
  of raw RGBA gate.
- Final fresh matched-state raw RGBA counts, physical pixels:
  | Cell | Coreutils-owned | Prompt/terminal | Dock | Clock | Full viewport |
  | --- | ---: | ---: | ---: | ---: | ---: |
  | C1 | 0 | 3476/417069 | 0 | 0 | 3476/1024000 |
  | C2 | 0 | 11789/1668276 | 0 | 138 | 11927/4096000 |
  | F1 | 0 | 3476/417069 | 0 | 0 | 3476/1024000 |
  | F2 | 0 | 11789/1668276 | 0 | 0 | 11789/4096000 |

  In every cell actual output, translated echo, translated cursor,
  outside-ink terminal, window frame and dock are byte-identical.
  Prompt first/last 2112/1364 at 1x, 6963/4826 at 2x. C2 clock
  only outside-terminal difference, x2331 y28 w12 h16.
  Matched capture precondition 4/4; owned residual zero 4/4.
  Full raw frozen RGBA exact still 0/4 because intentional prompt
  and C2 live clock, not silently passed. Lane B release decision
  belongs to coordinator. No new production changes. Comparator
  exact gate fails real matrix, passes identical-reference control
  4/4, rejects mismatched endpoint metadata even on identical
  images. Prior provider tests remain unchanged; no new provider
  run or full build requested.
- Removed previous private build, traces, and all matched captures: 728124 KiB.

## 2026-11-28 default-on flip (unix-commands)

vida's go: "Flip them live" (.handoff/js-ports-default-on.md, "Go
(2026-11-27)"). Branch claude/unix-commands-release on a7fa4c5d.

- Default on. Every registered userland command that the default URL
  lacked publishes by default. native-coreutils=0, or native-all=0 with
  no native-coreutils, publishes none (opt-out). native-coreutils=1 adds
  the names in publication.ts replacingUserlandNames, today only stty:
  the JS stty needs vibe.pty.ioctl, which the session lacks, so BusyBox
  stty keeps /bin/stty on the default URL.
- Opt-out check, local build: tooling/probe-unix-commands.mjs with
  ?native-coreutils=0 and ?native-all=0 gives the live 4c941554 found
  set exactly. Default on adds 49 names (df, free, uptime, nproc, top,
  realpath, factor, numfmt, tsort, sha224sum, sha384sum, sha512sum,
  b2sum, cksum, hexdump, cal, who, users, pinky, hostid, lsblk, blkid,
  fdisk, sfdisk, losetup, mount, umount, lscpu, lsmem, lslocks, dmesg,
  sysctl, nice, nohup, stdbuf, renice, mkfifo, mknod, shred, script,
  scriptreplay, logger, uuidgen, runcon, chcon, chroot, unshare,
  nsenter, setpriv) and changes no path of a name that existed before.
- free: requires the measured MemTotal, MemFree, MemAvailable and swap
  rows only. The kernel writes Buffers and Cached as 0 rows and reports
  them unavailable (no page cache); those and SReclaimable, Shmem,
  High*, Low* read as 0, as library/meminfo.c's zeroed struct does.
  free -v fails closed (no CommitLimit or Committed_AS source).
- uptime: users counted as library/uptime.c count_users without
  systemd (getutent, no PID check). The guest has no /var/run/utmp, so
  glibc's getutent yields none: "0 user". Load is the kernel's measured
  /proc/loadavg.
- top: memory summary from the measured totals with the page cache rows
  at 0, as above. %Cpu(s) stays "?": the kernel measures user, system
  and idle, not nice, iowait, irq, softirq, steal or guest, and top sums
  all ten. The users field stays "?" (top's guest source has no utmp
  reader).
- /usr/bin is created 1000:1000 0755 as just-bash's own
  initCommonDirectories does; a root-owned /usr/bin made dsh's command
  stub writes fail and hid 56 dsh commands (history, time, sha1sum, tar
  and the rest), also under the earlier opt-in. Launchers stay root:root
  0755 (writing one fails with EACCES).
- Shell fixes in the same release, independent of the switch: command
  -v reports any executable on PATH (was: only dsh's own commands, so
  /bin/btop and /bin/fastfetch were "missing"); ls /bin lists each name
  once (Dusk listed NAME and /bin/NAME, plus /usr/bin/env); BusyBox vi,
  tty and reset linked. yes stays unlinked: a dsh pipeline does not
  close the writer when its reader exits, so yes | head never returns.

Not equivalent yet, kept opt-in or unregistered: stty (vibe.pty.ioctl),
watch (foreground PTY), install (copy.c, ownership), truncate (sparse
files, ftruncate), mktemp (atomic exclusive create with mode),
xdg-user-dirs-update (atomic 0600 create), free -v (commit counters).

Cannot work in a browser, not faked: sudo and su (one guest user, no
setuid or authentication), chown and chgrp to another user (no second
uid), gcc and make (no native toolchain in the guest), tmux (needs a
PTY multiplexer the session does not offer), ping and traceroute (no ICMP
or raw sockets from a page; the Wisp relay carries TCP and UDP only).

## findutils 4.10.0: find and xargs (2026-12-01)

Source: https://ftp.gnu.org/gnu/findutils/findutils-4.10.0.tar.xz
SHA256: 1387e0b67ff247d2abde998f90dfbf70c1491391a59ddfecb8ae698789f0a4f5
Reused read-only .claude/upstream-src/findutils-4.10.0. Devbox GNU
version 4.10.0 (/usr/bin/find, /usr/bin/xargs).

find and xargs replace the Dusk 1.0.1 shell built-ins of the same name,
which returned their whole output only when they finished and did not
implement GNU options (find --version: "unknown predicate"). Translated
in src/userland/findutils/: find/parser.c, pred.c, tree.c, util.c,
print.c, exec.c, fstype.c, ftsfind.c; xargs/xargs.c; lib/buildcmd.c,
listfile.c, regextype.c, printquoted.c, qmark.c, safe-atoi.c; gnulib
fts.c, fnmatch_loop.c, modechange.c, quotearg.c, human.c, filemode.c,
nstrftime.c, parse-datetime.y, regcomp.c (as a translator to JS
matchers); glibc vfprintf and strftime for the formats find builds.

Byte comparisons against GNU in the C locale (node --test
src/userland/findutils/): find 817 cases (every predicate, action,
option, -printf directive, time format, operator error, -D output and
exit status; 14 cases that delete or write files run on fresh fixture
copies), xargs 219, regex 8268, parse_datetime 4919, printf/strftime/
human/filemode/-ls 149629.

Output streams: the guest System coalesces stdout for at most 15 ms
(findutils.command.ts), so find prints while it walks.

Not equivalent:
- Only the C locale: no UTF-8 quoting (curly quotes, multibyte
  printable checks) when LANG names UTF-8.
- The guest readdir has no d_type or d_ino, so every entry is stat'ed
  (GNU skips the stat for most entries); the results are the same.
- fts: no batched reads past 100000 entries and no inode sort of
  directories over 10000 entries (order of huge directories only).
- -exec and xargs children read EOF on stdin instead of sharing the
  descriptor; -ok children get EOF where GNU leaves fd 0 closed (EBADF).
- -context and %Z: SELinux is never enabled (as on devbox).
- regex: four glibc misses with back references to copied groups
  (findutils/regex.ts treeMatch comment) match in the port.

## fastfetch 2.71.0 on by default (2026-12-01)

The JS fastfetch (src/xfce/fastfetch, a line by line translation of all 76
modules) replaces fastfetch.wasm by default; native-fastfetch=0 runs the wasm
program again. Live differential: src/xfce/fastfetch/tests/compare-behavior.mjs
over the cases of live-cases.mjs, wasm and JS back to back in one session
page, both browsers.

Accepted difference (vida, 2026-12-01, function over pixels): the Memory
line and the Memory format arguments. The session kernel's /proc/meminfo
(kernel-proc.mjs meminfoText) sums the heap limit and allocation of every live
wasm process, so fastfetch.wasm counts its own 2 GiB limit and 64 MiB heap
("896 MiB / 10 GiB") and the JS port, which is no wasm process, does not
("832 MiB / 8 GiB"). The port prints the kernel's real answer. Closing it
needs a session-www kernel change, deferred with the pixel parity work.
Of the same kind: Processes counts fastfetch.wasm's own pthreads and Top
lists fastfetch.wasm itself (it has a /proc/PID/statm), which the port's
single-threaded process does not; the differential reports these as the
"self" residual, with Top's CPU rates as "sampling" and the clock reads as
"clock". vida accepted "self" and "sampling" on 2026-12-01 as well.
