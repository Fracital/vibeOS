# Terminal shell editing regression (2026-11-25)

The embedded XFCE Terminal is not running BusyBox ash. Its session's
nativeHost creates /bin/dsh (Dusk 1.0.1). The standalone session uses
BusyBox 1.37 hush as sh. The Dusk line discipline originally buffered
escape bytes as literal characters until Enter.

## Trace and fix

On the read-only ref-aefc3ef Chromium desktop, trusted key presses
delivered the following bytes to the native PTY slave:
Up 1b 5b 41, Left 1b 5b 44, Right 1b 5b 43, Home 1b 5b 48,
End 1b 5b 46, Ctrl+R 12. The slave lflag was 2608 (ICANON off);
VTE and the PTY bridge were functioning. Two Up presses followed by
Enter attempted to run the literal escape bytes as a shell command.

Re-anchor abulxt's LINE_EDITING patch on Dusk 1.0.1 at staging time.
Use one editor in Dusk's own line discipline, activated by a shell
prompt IPC; preserve the original cooked/raw input path during commands.
The HTML terminal's separate pipe editor remains only for the Node REPL.
Read and write history using the guest filesystem, in HISTFILE; the
latest prompt reloads the file, and consecutive identical commands
are stored once. Ctrl+D on an empty prompt exits. The prompt uses
USER, HOSTNAME and current directory, with color when TERM contains
color and U+2B22 before the user name. Keep the existing job-control
signal routing for foreground children. No VTE keymap or wasm kernel
changes.

The standalone reference's BusyBox pid 103 successfully called
TCGETS (0x5401), then TCSETS (0x5402) changed lflag 35387 to 35376;
its slave read the Up sequence as three separate bytes. It restored
cooked mode for each command and reentered editing afterward.
Up twice reran the first command, and cursor edits worked in both
browsers. CONFIG_FEATURE_REVERSE_SEARCH is disabled in the shipped
BusyBox configuration. Ctrl+R therefore does not search in standalone
hush; it is implemented for Dsh by this patch.

## Tests

- tooling/smoke-dusk-shell-patch.mjs exercises the actual patched
  vendor PTY, with CSI/SS3, split escape and UTF-8 packets, history,
  cursor, control keys, and original foreground input paths.
- tooling/smoke-terminal-shell.mjs drives real keyboard events and
  checks document focus, output lines, prompt, restart history,
  foreground interruption and EOF. It accepts full, lite and
  standalone roots, browser, and SCALE=1/2.
- 8/8 Dsh browser/terminal/scale combinations passed. Standalone
  reference arrow/cursor/termios checks passed in Chromium and
  headed Firefox at 1x and 2x (reverse search excluded as above).
- TypeScript, full/lite protected builds, XFCE shell 18/18,
  standalone session 12/12, production check 28 passed, 0 failed
  (5 warnings). Private build reused the staged native session
  and C filesystem module; neither wasm component was rebuilt.
- Screenshots and raw PTY traces in the private worktree
  .parity/history. The matching 1280x800 Chromium 1x before/after
  screenshots differ in 10861 of 1024000 RGBA pixels. This is an
  intentional behavior and prompt change, not an exact visual match
  to the broken reference. No exact RGBA parity claim.

Remaining gaps: no complete GNU readline port. Tab completion,
additional readline bindings and PS2 continuation are not implemented
by this patch. Incremental search selects a history match in the
existing prompt rather than rendering Bash's separate search prompt.
The JavaScript BusyBox port is a separate unfinished component.
