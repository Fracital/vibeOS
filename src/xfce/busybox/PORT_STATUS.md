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
