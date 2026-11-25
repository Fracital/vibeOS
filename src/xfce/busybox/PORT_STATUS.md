# BusyBox 1.37.0 native port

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
