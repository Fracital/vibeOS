# BusyBox 1.37.0 native port

## How busybox.wasm runs on master a7fa4c5d (surveyed 2026-11-28)

Base a7fa4c5d with the three mp/port-busybox commits (d4d182f7, 5a171e5d,
ae5be7eb on claude/small-ports-181897): 20/20 Node tests, strict tsc clean.

Two session shapes use BusyBox very differently.

1. The default URL (vibeOS kernel attached, `nativeHost` present). The
   terminal shell is dsh: /etc/passwd gives user the shell /bin/dsh, and
   vibeos-session.mjs logs "the shell is dsh". `publishHostCommands`
   (wasm/xfce/vibeos-session-wasm/www/vibeos-session.mjs:234) replaces every
   session root path whose name is also a vibeOS kernel command with the
   host-command descriptor. The release logs record "93 commands of the
   vibeOS kernel are host programs (... 47 BusyBox applets replaced)"
   (.handoff/lane-a/release-composition-5 and -8 startup logs). dsh
   registers `sh` as an alias of /bin/sh (src/dom/kernel.ts:745), so the
   session's /bin/sh is dsh too. What still runs as busybox.wasm there:
   - from dsh, the two launchers src/dom/nativeHost.ts:63 publishes:
     `/bin/busybox` (any `busybox APPLET ...`, including `busybox sh`) and
     `/bin/stty` (unless opt-in coreutils stty already owns the name,
     nativeHost.ts:915). Both start program `busybox` in the session kernel
     through `nativeCommand(kernel, name, 'busybox')`, argv[0] `busybox` or
     `stty`.
   - inside the session kernel, a spawn of one of the 14 descriptor paths
     that no vibeOS command shadows (61 BusyBox descriptor paths in
     rootfs.json minus the 47 replaced; /bin/hush is one). No file of the
     session root is a shell script (every `#!` in rootfs.data is a
     vibeos-wasm or vibeos-linked descriptor), so no session program reaches
     BusyBox through a script.
   The exact 14 names still need a browser probe on the default URL.
2. The standalone session page (.parity/vibeos-session-wasm/www without the
   vibeOS kernel; wasm/xfce/vibeos-session-wasm/smoke-vibeos-session.mjs).
   xfce4-terminal runs BusyBox hush as the interactive shell on the pty and
   every applet name is busybox.wasm. Smoke steps 2 to 8 type `echo`,
   `echo abc def | tr a-z A-Z`, `cat` then Ctrl+C (exit event name busybox,
   signal 2), `id`, `cat > /tmp/f` then Ctrl+D, `cat /tmp/f`,
   `echo hi > $HOME/x.txt`, `notify-send ...; echo $?`,
   `mousepad $HOME/notes.txt &`, `thunar $HOME &`, `xfrun4 &`, and the page
   runs `window.vibeosSession.run(["cat", ...])`.
   src/xfce/session/tests/main-browser.mjs runs `busybox cat /proc/PID/status`.

Names the JS userland already replaces: on the default URL dsh owns the 47
names above. src/userland (unix-commands, local_bb253dac) publishes GNU ports
behind native-coreutils=1 only, in the vibeOS kernel, and its PORT_STATUS
says realpath and hexdump "stay BusyBox". No JS userland command runs inside
the session kernel.

Order that follows: the multicall dispatcher (appletlib.c, `busybox APPLET`)
and stty first (default URL); then hush with job control and the applets of
the session smoke (standalone page); then the other applets.

## Oracle (2026-11-28)

busybox.wasm runs unmodified in Node (tests/oracle/node-kernel.mjs): the
real ProcKernel and KernelFs of the artifact's own session directory, each
kernel Worker emulated by a worker_threads Worker that provides
importScripts, self, location, name and WorkerGlobalScope, with `process`
hidden so the glue takes its worker path. tests/oracle.test.mjs runs 6
cases (`echo`, `sh -c` with a pipe and a redirection into /tmp, `id` and
`uname -a`, and three that read stdin through the kernel's `pageWrite` of a
pipe end: `cat`, `wc -l`, `read x; cat`) and compares raw stdout, stderr and
wait status with tests/oracle-reference.json: 6/6 for both the ref-aefc3ef
artifact (.parity/ref-aefc3ef/native/session, busybox.wasm sha256
958931de...4298, a protected build with an obfuscated kernel) and the
current staged artifact (native-a7fa4c5d session-www, busybox.wasm
7fead360...cf40a, readable glue). Recording (BUSYBOX_ORACLE_RECORD=1) runs
every case twice and fails on a difference; both artifacts gave identical
bytes. A new native-current busybox.wasm is a skip until re-recorded.

Planned JS process shape: a classic-script factory that proc-worker.js
loads exactly like an Emscripten program (programs.busybox script/factory
swapped when native-busybox=1). It posts its inbox ring, speaks the
vibeos-proc request wire with blocking Atomics.wait calls in its own
Worker, and runs proc-worker.js's preRun (populatePackedRoot) on a TS port
of the Emscripten FS, so inode numbers, readdir order and errno match.
The differential then swaps only the program image in the same kernel.

Base d8f6bd5, local branch claude/port-busybox. Scope is the exact
wasm/xfce/terminal-wasm/busybox/busybox-1.37.0.config, not the host BusyBox.
The config and build use NOMMU hush as /bin/sh; ash and ps are not enabled.
lil xan confirmed on 2026-11-25 that ash and ps are out of scope while
the configuration leaves them disabled. The handoff was corrected.

## Costs and order (written before implementation)

Estimates are source/implementation size and peak devbox resources, not
measured performance gains. No build, server or browser without coordinator
approval. All stages retain wasm as the reference and default.

| Stage | Scope | Estimated TS lines | Verification cost |
| --- | --- | ---: | --- |
| 1a | shell/hush.c input, tokenization, parser, shell/match.c, shell/math.c, shell/shell_common.c | 4000-7000 | Node <0.1 GB disk, <1 GB RAM, 2 min; reference browser 0.5 GB disk, 2 GB RAM, 10 min |
| 1b | hush expansion, redirection, builtins, execution, interactive editing (libbb/lineedit.c), jobs and signals | 5000-8000 | Node <0.1 GB disk, <1 GB RAM, 2 min; browser 0.5 GB disk, 3 GB RAM, 15 min per browser |
| 2 | terminal/session applets (ls, cat, echo, tr, wc, sleep, stty, id, whoami, clear, printf, true, false, pwd, test aliases), then common filesystem applets | 4000-6500 | Node <0.1 GB disk, <1 GB RAM, 2 min; browser 0.5 GB disk, 3 GB RAM, 15 min per browser |
| 3 | remaining enabled applets, shared libbb functions, vi, grep/sed/find | 10000-18000 | Node <0.1 GB disk, <1 GB RAM, 5 min; browser 0.5 GB disk, 3 GB RAM, 20 min per browser |
| 4 | native-busybox=1 per-invocation kernel integration, launch/FD/tty/process signals, full parity gates | 1000-2500 | site build 2 GB disk, 4 GB RAM, 5 min; session/terminal/browser smokes 1 GB disk, 4 GB RAM, 20 min per browser |

## Evidence and priority

- programs.json maps busybox to busybox.js/create_busybox, non-display.
  The build installs applet descriptor files, not independent executable
  implementations. /etc/profile sets PATH, HOME, PS1.
- .parity/terminal-wasm/shell-transcript.txt (2026-11-23) records echo,
  ls / (colored), echo one two three | wc -w, sleep 100 interrupted by
  Ctrl+C, and stty size before/after resize. smoke.txt records actual
  terminal typing, id; whoami, prompt, paste and separate shell PIDs.
- smoke-vibeos-session.mjs steps 2-4 add echo | tr, cat blocked on stdin
  interrupted by SIGINT, cat > /tmp/f with EOF, echo > $HOME/x.txt,
  cat file, notify-send followed by echo $?.
- The kernel's session-wasm/www/kernel-tty.mjs already translates VINTR
  to killpg(fg, SIG.INT) when ISIG is set. Native shell must set and
  restore the real foreground process group and wait for real status;
  no synthetic Ctrl+C, no host shell, no separate filesystem.
- The shipped applet list (busybox.links in the existing build):
  basename, cat, chmod, clear, cp, cut, date, dirname, du, echo, env,
  expr, false, find, grep/egrep/fgrep, head, hexdump, hush/sh, id, ln,
  ls, md5sum/sha256sum, mkdir, mv, od, printenv, printf, pwd, readlink,
  realpath, reset, rm, rmdir, sed, seq, sleep, sort, stat, stty, tail,
  tee, test/[/[[, touch, tr, true, tty, uname, uniq, vi, wc, which,
  whoami, xargs, yes, plus the busybox multicall dispatcher.

## Acceptance and current status

All applets need stdout/stderr bytes and exit status compared against the
same wasm artifact, with fixture files, env, cwd and tty recorded.
Interactive cases require real process group SIGINT, shell status and
prompt return within 2 s in Chromium and headed Firefox. UI parity is
terminal's responsibility; coordinate with port-terminal.
No port descriptor activation until a real native process seam exists
and replacement behavior is verified. No edits outside this component
without ownership split. No parity claims on unit fixtures alone.

Stage 1a in progress.

Stage 1a input and quote readers: 8 Node tests pass. Parser, expansion,
job control and execution remain unported. Stage 2 echo_main and its shared
escape/write helpers: 12 Chromium wasm reference cases match stdout, stderr
and encoded wait status byte for byte; failure handling is unit-tested only.
Reference artifact SHA-256 is in tests/wasm-echo-reference.json.

2026-11-25 Stage 1b line-edit slice (before implementation): translate the
non-Unicode cursor, history and decoded-key dispatch portions of
libbb/lineedit.c; ~200 TS lines and 70 test lines, Node <0.1 GB disk,
<1 GB RAM, <2 min. Reference uses captured standalone wasm terminal bytes
from ref-aefc3ef. Not yet a tty reader: read_key.c, termios integration,
completion, prompt expansion, signals and other dispatch remain separate.

Stage 1b follow-on read_key.c (before implementation): ~100 TS lines,
~40 test lines, Node <0.1 GB disk, <1 GB RAM, <2 min. Translate the
non-cursor-report escape table and one-byte reads with 50 ms continuation
timeout; no process/PTY activation. Test against captured raw input.

Stage 1b partial: lineedit.ts cursor/history/redraw and read_key.ts
escape-sequence reader now pass 7 tests (20 total). The captured
ref-aefc3ef standalone BusyBox input/output is identical in Chromium
and headed Firefox at 2x; the port's editor bytes (with ONLCR applied
and known echo command output inserted) reconstruct that transcript.
A second test decodes the actual raw input and checks the resulting
command lines. Ctrl+R is ignored as in the shipped config, which has
CONFIG_FEATURE_REVERSE_SEARCH disabled. No live JS shell, kernel
termios/poll adapter, completion or job-control parity claimed yet.

## Feature table

Every applet enabled by wasm/xfce/terminal-wasm/busybox/busybox-1.37.0.config,
with the config symbols that select it or its features, and the port status.
"checked" means the JS image matches busybox.wasm byte for byte (stdout,
stderr, wait status) over a recorded corpus run under the real session kernel
against both oracle artifacts (ref-aefc3ef and native-current); the corpus and
counts are named in "Differential corpora" below. "not ported" means the
applet main is null in applets/applets.ts and the dispatcher reports it as
upstream does for an unknown applet.

| Applet | Config symbols | Status |
| --- | --- | --- |
| busybox (multicall) | BUSYBOX, SHOW_USAGE, FEATURE_VERBOSE_USAGE, LONG_OPTS | checked (dispatch corpus) |
| echo | ECHO, FEATURE_FANCY_ECHO | checked (dispatch corpus) |
| true | TRUE | checked (dispatch corpus) |
| false | FALSE | checked (dispatch corpus) |
| test, [, [[ | TEST, TEST1, TEST2 | checked (test corpus) |
| stty | STTY | checked (stty corpus) |
| sh, hush | SHELL_HUSH, HUSH, SH_IS_HUSH, all HUSH_* options, FEATURE_SH_MATH, FEATURE_SH_MATH_64, FEATURE_EDITING and its options | not ported (input readers and line-edit primitives only) |
| basename | BASENAME | ported; differential path |
| cat | CAT, FEATURE_CATN, FEATURE_CATV | ported; differential cat |
| chmod | CHMOD | ported; differential chmod |
| clear | CLEAR | ported; differential system-path |
| cp | CP, FEATURE_NON_POSIX_CP | checked (cp corpus) |
| cut | CUT | checked (cut corpus) |
| date | DATE, FEATURE_DATE_ISOFMT | checked (date corpus) |
| dirname | DIRNAME | ported; differential path |
| du | DU, FEATURE_HUMAN_READABLE | checked (du corpus) |
| env | ENV | checked (env corpus) |
| expr | EXPR | checked (expr corpus, ":" and match on runtime/regex.ts) |
| find | FIND, FEATURE_FIND_PRINT0, FEATURE_FIND_TYPE, FEATURE_FIND_PATH, FEATURE_FIND_NOT, FEATURE_FIND_MAXDEPTH | checked (find corpus; the built .config enables only these find features) |
| grep, egrep, fgrep | GREP, EGREP, FGREP, FEATURE_GREP_CONTEXT | checked (grep corpus) |
| head | HEAD, FEATURE_FANCY_HEAD | ported; differential head-uniq |
| hexdump | HEXDUMP | checked (hexdump corpus) |
| id | ID | ported; differential id-tee |
| ln | LN | ported; differential links-rm |
| ls | LS, FEATURE_LS_FILETYPES, FEATURE_LS_FOLLOWLINKS, FEATURE_LS_RECURSIVE, FEATURE_LS_WIDTH, FEATURE_LS_SORTFILES, FEATURE_LS_TIMESTAMPS, FEATURE_LS_USERNAME, FEATURE_LS_COLOR, FEATURE_LS_COLOR_IS_DEFAULT | checked (ls corpus) |
| md5sum | MD5SUM | checked (md5sum corpus) |
| mkdir | MKDIR | ported; differential dirs-which |
| mv | MV | checked (mv corpus) |
| od | OD | checked (od corpus) |
| printenv | PRINTENV | checked (printenv corpus, normal output) |
| printf | PRINTF | checked (printf corpus) |
| pwd | PWD | ported; differential path |
| readlink | READLINK | ported; differential system-path |
| realpath | REALPATH | ported; differential system-path |
| reset | RESET | ported; differential system-path |
| rm | RM | ported; differential links-rm |
| rmdir | RMDIR | ported; differential dirs-which |
| sed | SED | checked (sed corpus) |
| seq | SEQ | checked (seq corpus) |
| sha256sum | SHA256SUM | checked (sha256sum corpus) |
| sleep | SLEEP, FEATURE_FANCY_SLEEP | ported; differential sleep |
| sort | SORT, FEATURE_SORT_BIG | checked (sort corpus) |
| stat | STAT | checked (stat corpus) |
| tail | TAIL, FEATURE_FANCY_TAIL | checked (tail corpus; follow mode only up to its first poll) |
| tee | TEE | ported; differential id-tee |
| touch | TOUCH | checked (touch corpus) |
| tr | TR | ported; differential tr |
| tty | TTY | checked (yes-tty corpus) |
| uname | UNAME | ported; differential system-path |
| uniq | UNIQ | ported; differential head-uniq |
| wc | WC | ported; differential wc-whoami |
| which | WHICH | ported; differential dirs-which |
| whoami | WHOAMI | ported; differential wc-whoami |
| xargs | XARGS | checked (xargs corpus) |
| yes | YES | checked (yes-tty corpus for --help; output by a SIGPIPE probe) |
| vi | VI, FEATURE_VI_COLON, FEATURE_VI_YANKMARK, FEATURE_VI_SEARCH, FEATURE_VI_USE_SIGNALS, FEATURE_VI_DOT_CMD, FEATURE_VI_READONLY, FEATURE_VI_SETOPTS, FEATURE_VI_SET, FEATURE_VI_WIN_RESIZE, FEATURE_VI_ASK_TERMINAL, FEATURE_VI_UNDO | checked (vi corpus on a kernel pty; Ctrl-C and window growth left out) |

Build-wide features already carried by the runtime layer: NOMMU (vfork and
the vfork-return path in runtime/kfd.ts), LFS and 64-bit math types,
FEATURE_DEVPTS (/dev/pts and /dev/ptmx in runtime/kfd.ts), FEATURE_EDITING
primitives (libbb/lineedit.ts, libbb/read_key.ts) and FEATURE_TAB_COMPLETION
(not yet wired to a live shell).

## Differential corpora (2026-11-28)

tests/differential.test.mjs runs each corpus in tests/differential/corpus
under both oracle artifacts' own ProcKernel and KernelFs, with the program
image swapped between busybox.wasm and busybox.ts, and compares raw stdout,
stderr and wait status against references recorded from two separate wasm
runs (tests/differential/ref/CORPUS.ARTIFACT.json). No output is normalized.

| Corpus | Cases | ref-aefc3ef | native-current |
| --- | ---: | --- | --- |
| dispatch (busybox, echo, true, false, usage, --list, --help) | 51 | 51/51 equal | 51/51 equal |
| test ([ and [[ aliases, all operators) | 132 | 132/132 equal | 132/132 equal |
| stty (-a, -g, speed, size, settings round trips on a kernel pty) | 215 | 215/215 equal | 215/215 equal |
| printenv (direct and multicall, all variables, missing and empty values, UTF-8, literal option-like names, help) | 15 | 15/15 equal | 15/15 equal |
| cat (binary, numbering, visible bytes, files and errors) | 30 | 30/30 equal | 30/30 equal |
| path (basename, dirname, pwd) | 58 | 58/58 equal | 58/58 equal |
| wc-whoami (counts, flags, guest identity and errors) | 27 | 27/27 equal | 27/27 equal |
| system-path (clear, reset, uname, readlink, realpath) | 55 | 55/55 equal | 55/55 equal |
| sleep (integer durations and errors) | 19 | 19/19 equal | 19/19 equal |
| id-tee (identity, binary data and guest file effects) | 39 | 39/39 equal | 39/39 equal |
| head-uniq (byte/line counts, grouping, output files) | 57 | 57/57 equal | 57/57 equal |
| dirs-which (creation/removal, modes, executable search) | 51 | 51/51 equal | 51/51 equal |
| chmod (numeric/symbolic modes, recursion) | 34 | 34/34 equal | 34/34 equal |
| tr (ranges, binary escapes, complements, squeeze/delete) | 43 | 43/43 equal | 43/43 equal |
| links-rm (symlinks, backup, force, interactive removal) | 47 | 47/47 equal | 47/47 equal |
| yes-tty | 21 | 21/21 equal | 21/21 equal |
| env | 62 | 62/62 equal | 62/62 equal |
| seq | 83 | 83/83 equal | 83/83 equal |
| printf | 71 | 71/71 equal | 71/71 equal |
| cut | 91 | 91/91 equal | 91/91 equal |
| tail (includes a 1 MB file for the seek-back path; follow mode only to its first poll) | 97 | 97/97 equal | 97/97 equal |
| expr (':' and match on the TRE port) | 247 | 247/247 equal | 247/247 equal |
| touch | 53 | 53/53 equal | 53/53 equal |
| cp | 120 | 120/120 equal | 120/120 equal |
| mv | 97 | 97/97 equal | 97/97 equal |
| stat | 84 | 84/84 equal | 84/84 equal |
| du | 119 | 119/119 equal | 119/119 equal |
| md5sum | 37 | 37/37 equal | 37/37 equal |
| sha256sum | 37 | 37/37 equal | 37/37 equal |
| date | 176 | 176/176 equal | 176/176 equal |
| ls | 208 | 208/208 equal | 208/208 equal |
| sort | 123 | 123/123 equal | 123/123 equal |
| hexdump | 121 | 121/121 equal | 121/121 equal |
| od | 86 | 86/86 equal | 86/86 equal |
| xargs | 78 | 78/78 equal | 78/78 equal |
| find | 282 | 282/282 equal | 282/282 equal |
| grep (grep, egrep, fgrep) | 356 | 356/356 equal | 356/356 equal |
| sed (includes 320 random BRE and ERE patterns through s///g) | 345 | 345/345 equal | 345/345 equal |
| vi (kernel pty) | 179 | 179/179 equal | 179/179 equal |

2026-11-28 resume: printenv references recorded twice per artifact under the
real kernel, then compared with the JS image. Before implementation only
the help case matched (1/15 per artifact); after registration and implementation
all 15 match on both artifacts. Output failure paths are not exercised by
this corpus. Strict standalone BusyBox TypeScript check and 18 hush/echo/line
editor unit tests pass. No shell grammar or production activation change.

## Port progress (2026-11-28, second agent)

Verified and ready to commit: the runtime layer (runtime/), the multicall
dispatcher (busybox.ts, applets/, libbb/appletlib.ts), and the applets echo,
true, false, test/[/[[ and stty, all byte-equal over the corpora above under
strict tsc and 20/20 Node unit tests.

Not reached this run and left for a later run, with estimates from the cost
table above: hush and the shell grammar (owner: main agent), the remaining
coreutils, findutils and util-linux applets, vi, grep, sed, find, and the
musl TRE regcomp/regexec, glob, strftime and localtime the text applets
depend on. The default-on flip is blocked: src/vgtk/platform/nativeDefaults.ts
with defaultNativePorts is not on origin/master a7fa4c5d (checked 2026-11-28),
so no flip commit is made. Browser smokes and the site build were not run
(they need coordinator approval for the ~6G build).

## 2026-11-29 resume slice

Rebased all eight BusyBox commits (including printenv) on 2f70b119.
The native-fe55d565 busybox.wasm SHA-256 still matches the recorded native
oracle. Next stage 2 slice: cat (all configured options, numbered and binary
output), basename, dirname and pwd. Estimate 200-300 TS lines plus corpus;
Node differential under both actual kernels, less than 0.1 GB disk and
1 GB RAM, 2 minutes. No shared kernel edits or production activation.

Next smoke applet slice: wc (no Unicode support, 32-bit counters), whoami
from guest passwd. Estimate 100-150 TS lines, same Node oracle budget.

Implemented all six applets and recorded both real-kernel references twice.
All 115 new cases match each artifact byte-for-byte on stdout, stderr and
wait status (230 comparisons). Strict TypeScript checks and 18 focused
Node tests pass. The native-current busybox.wasm hash is unchanged.
Output write failure paths and live PTY/production integration are not
covered by the new corpora. Shell grammar, remaining applets, browser and
site gates remain open. No default-on switch changed.

## 2026-11-30 resume

Rechecked the 130 previous cases per artifact, 52 focused tests and strict
TypeScript; all passed. Eight new applets above passed all 113 new cases
per artifact. The differential harness can now compare raw guest file bytes
after each invocation (tee append/truncate and binary data). Sleep output and
wait status pass, but signal timing and live Ctrl+C are not certified.
The next slice is head and uniq, including negative counts and output-file
side effects. Large allocation behavior remains to be checked.

Head/uniq now pass 57/57 per artifact after translating fclose_if_not_stdin
and its EIO error mapping (directory read). Total for this resume: ten
new applets, 170 new cases per artifact, 340 exact comparisons. The
negative head count uses a lazily growing ring instead of upfront allocation;
large allocation failure parity remains unverified.

Standalone sleep 100 PTY signal probe: send byte 0x03 after 1500 ms.
Native-fe55d565 WASM and JS each emit ^C and exit with encoded status 2
(1642 ms and 1634 ms including test setup). Frozen ref-aefc3ef WASM and
JS both emit ^C but time out (6659 ms and 6638 ms). The frozen timeout
is not a pass. Real VTE and shell job-control checks remain open.

## 2026-11-30 evening resume

Rechecked the previous system-path, sleep, id-tee and head-uniq corpora:
170/170 exact per artifact. Implemented mkdir, rmdir, which, chmod, tr, ln
and rm with shared permission, directory, executable-search, confirmation
and removal helpers. The 175 new cases per artifact all match after
recording each reference twice; stdout, stderr, wait status, file contents
and inspected guest modes are compared. Successful symlink backup and
interactive removal are explicitly exercised. Both actual reference
kernels reject hard links with Too many links; the JS applet preserves
that kernel error, not a synthetic successful link. Filesystem mutation
tests remain isolated to guest files. Full browser, shell grammar and
production activation remain unverified. More configured applets remain.

## 2026-12-01: default on, applet by applet

The session kernel runs the applets of certified.ts with the JS image and
everything else (sh and hush) with busybox.wasm.
The process keeps the program name busybox; /proc/PID/status reports
VibeosRuntime js or wasm.

- wasm/xfce/session-wasm/www/proc-kernel.mjs: a programImages option
  ({ busybox: { program: 'busybox-js', applets } }); spawn () (which
  execve () also goes through) loads the image's script when argv[0], or
  argv[1] after busybox, names a listed applet. A leading '-' is dropped as
  appletlib.c does.
- wasm/xfce/vibeos-session-wasm/www/vibeos-session.mjs: when the busybox
  native port is selected, fetches busybox-js.json, adds the busybox-js
  program and passes programImages to the kernel (also in its Worker:
  kernel-page.mjs, kernel-worker.mjs). A default-on image that fails to load
  leaves busybox.wasm for every applet; an explicit native-busybox=1 fails.
- tooling/stage-native.mjs: bundles src/xfce/busybox/busybox.ts as the
  classic script busybox-js.js (Vite, IIFE) and certified.ts as
  busybox-js.json into the session runtime.
- src/xfce/busybox/port.ts: the busybox descriptor, on-demand, owning no
  program name; src/vgtk/platform/nativeDefaults.ts lists busybox in
  defaultNativePorts. native-busybox=0 or native-all=0 turns it off. busybox
  is not in kernelFeatureDefaultPorts: it needs no kernel-backed page
  feature.

Where the JS image runs: on the default URL, `busybox APPLET`, the
/bin/busybox and /bin/stty launchers of src/dom/nativeHost.ts, and the
BusyBox descriptor paths dsh does not shadow; dsh's own commands (cat, ls
and the rest of the 47 names) are unchanged. In the session kernel, every
spawn or exec of a certified applet, including the children of the wasm
hush.

Checks: tests/certified.test.mjs (every certified applet has a main and
corpus cases; under the worktree kernel and native-current's programs,
cat, busybox cat, /bin/busybox /bin/cat, -cat and a child of sh -c run as
js, sh itself and busybox expr ':' run as wasm). tests/browser-diff.mjs
runs 64 busybox commands on the production page as served and with
native-busybox=0 and compares code, signal, stdout and stderr.

Not equivalent yet (left on busybox.wasm): sh and hush (stage 1a and 1b:
parser, expansion, execution, job control). Known differences in certified
applets: a regex of 60000 or more characters overflows the JS stack in the
recursive TNFA compile (runtime/regex.ts:1647) where busybox.wasm exits 1,
and regex allocation failure has no REG_ESPACE path (runtime/regex.ts:2107,
:1757, :1902); vi after Ctrl-C restarts its command loop as vi.c intends
while busybox.wasm on native-current hangs (editors/vi.ts:1893). Not
covered by a corpus: vi's Ctrl-Z and $HOME/.exrc (editors/vi.ts:1876,
:2820), tail -f
after its first poll (coreutils/tail.ts:231, :250, :261), the
write-error path of yes (coreutils/yes.ts:20), cp -u with a newer source
(libbb/copy_file.ts:164), hard-linked files in du (the kernels refuse
link () with EMLINK).
