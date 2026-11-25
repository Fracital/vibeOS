# fastfetch 2.71.0 native port

Base: d8f6bd5. Upstream source: fastfetch-2.71.0, with
wasm/xfce/fastfetch-wasm/patches/fastfetch-2.71.0-vibeos.patch.
The port is NOT registered and does not replace the wasm binary yet.
The CLI entry ffRun receives arguments (without argv[0]) and an injected
Guest; stdout/stderr and exit code are returned to the future CLI adapter.

## Default structure and data sources

| Module | Guest source | Status |
| --- | --- | --- |
| Title | process identity, uname | default text and JSON |
| Separator | title length | default text |
| OS | /etc/os-release, /etc/lsb-release, /usr/lib/os-release | vibeOS path |
| Host | /sys/devices/virtual/dmi/id, /sys/class/dmi/id | vibeOS DMI |
| Kernel | uname, guest page size | default text and JSON |
| Uptime | /proc/uptime, guest clock and timezone | default text and JSON |
| Packages | no supported package DB | empty session result only |
| Shell | /proc/PID/stat, cmdline, exe, SHELL, passwd identity | parent traversal partial |
| Display | /sys/class/drm/card*-*/enabled, modes | sysfs fallback only |
| DE | xfce4-session --version | Xfce only |
| WM | /proc/PID/comm, XDG_CURRENT_DESKTOP, DESKTOP_SESSION | Xfce path partial |
| WMTheme | xfconf xfwm4 /general/theme | Xfwm4 only |
| Theme | xfconf xsettings /Net/ThemeName, GTK config | Xfce path partial |
| Icons | xfconf xsettings /Net/IconThemeName, GTK config | Xfce path partial |
| Font | xfconf xsettings /Gtk/FontName, GTK config | Xfce path partial |
| Cursor | xfconf xsettings /Gtk/CursorThemeName, /Gtk/CursorThemeSize, XCURSOR_* | partial |
| Terminal | /proc/PID/stat, cmdline, exe, TERM, TERM_PROGRAM | parent traversal partial |
| TerminalFont | Xfce terminalrc/XML, Xfconf monospace font | positive path unit-tested; WASM parity pending |
| CPU | /proc/cpuinfo | wasm32 branch |
| GPU | /sys/class/drm/card*/device/modalias | patched WebGL branch; positive path unit-tested; WASM parity pending |
| Memory | /proc/meminfo, optional /proc/spl/kstat/zfs/arcstats | default |
| Swap | /proc/swaps, /proc/meminfo fallback | empty session verified in replay |
| Disk | /proc/mounts, guest statvfs | patched vkfs path |
| LocalIp | guest getifaddrs unsupported | error path only |
| Battery | no /sys/class/power_supply | error path only |
| PowerAdapter | no /sys/class/power_supply | error path only |
| Locale | LC_ALL, LANG | partial |
| Break, Colors | output configuration | default only |

## Verification

Private wasm oracle SHA256:
f33ee0b302e32ddaa5311db959cd78d90d65547985ce87afeb495fef1a66cbc3.
Captured unmodified existing session wasm through actual guest pipes/PTY in
Chromium and headed Firefox. Nine cases each: default pipe/TTY, logo none,
pipe flag, JSON, neofetch preset, version, invalid list-structure, NO_COLOR.
Raw stdout/stderr, process exit status, and argv are in private
.parity/fastfetch-oracle/{Chromium,Firefox}.json. The artifact came from the
existing main checkout staging directory; its exact build commit is not
independently established.

Run from the worktree root:
```sh
mkdir -p .parity/fastfetch-js
node node_modules/typescript/bin/tsc --target ES2022 --module commonjs --moduleResolution node --strict --skipLibCheck --outDir .parity/fastfetch-js $(find src/xfce/fastfetch -name '*.ts')
printf '{"type":"commonjs"}\n' > .parity/fastfetch-js/package.json
node src/xfce/fastfetch/tests/replay.mjs
```

18/18 matches (stdout, stderr and exit code). Replay reconstructs guest
inputs from reported reference facts, including rounded text-mode memory
and uptime. This is a formatting regression check, NOT independent live
detection or a terminal screenshot comparison.

The expanded oracle captures actual procfs/sysfs opened bytes, directory
entries, links and statvfs replies for each invocation. Rootfs input comes
from the same staged artifact; Xfconf and DE version are obtained using
guest commands. Identity uses the guest passwd file and process metadata;
the environment is reconstructed from the session defaults and test options.
The clock is sampled at the uptime file open, not the WASM clock import.
An attempted JS glue clock probe recorded no calls and was removed.

Run:
```sh
node src/xfce/fastfetch/tests/replay-trace.mjs
node --test src/xfce/fastfetch/tests/detection.test.mjs
```

Expanded traces in .parity/fastfetch-oracle/{Chromium,Firefox}-expanded.json:
29/30 exact stdout/stderr/exit comparisons, including 15/15 Firefox and
14/15 Chromium. Chromium JSON differs only in bootTime by -1 ms. The
diagnostic identifies this difference but the strict test still exits
nonzero; there is no accepted normalization. An earlier expanded capture
had the same one-ms discrepancy in Firefox instead. Five detection unit
tests pass (GPU, memory fallback, Pango, terminal and font). Strict
TypeScript compilation and all 18 formatting regressions pass.

## Remaining

- Complete mechanical translation, including omitted upstream functions,
  real process parent/version discovery, positive GPU and terminal font,
  general module formats, color options, help, configuration validation,
  other logos and optional modules.
- Resolve exact WASM clock sampling and independently exercise positive GPU,
  terminal/font and other remaining detector branches. No output normalization
  should hide formatting or detection differences.
- CLI host/registry seam pending from port-vgtk and native-port-plan.
  The requested switch stays off until actual per-invocation integration,
  live output/exit comparison, and terminal pixel smokes at 1x/2x in
  Chromium and headed Firefox pass. No descriptor claiming a replacement
  is registered at this stage.

## Follow-up, 2026-11-25

The immutable ref-aefc3ef fastfetch.wasm has the same SHA256 as the private
reference. BroadcastChannel records the actual Emscripten realtime import
value, including pthread calls; replay requires one sample per uptime read.
44/44 exact comparisons, 22 each in Chromium and headed Firefox, no output
normalization. Positive GPU fixture supplies a renderer at the guest kernel
DRM modalias generator; terminal-font uses an actual Xfce terminal and its
BusyBox shell parent. Both GPU text/JSON and terminal-font JSON match.
Translated non-Lua format grammar, help and module listing, JSON alias,
raw version, structure-disabled, right padding and module-option rejection.
9/9 isolated tests; 18/18 original formatting regression tests pass.
Full option set and additional logo sources remain incomplete. Kernel CLI
dispatch and extra guest system services are not present at bc8a7ee.

## Common flags and ASCII logo verification (2026-11-25)

Additional actual WASM captures in Chromium and headed Firefox use the
same exact reference binary and opened guest inputs, including a guest
custom logo file and JSONC config. All 46/46 cases pass raw stdout,
stderr and exit comparisons: display colors, hidden keys, key padding
and width, bright color, cursor/linewrap, size and duration units,
percentage flags and basic bar, Linux/Debian/small logo, left/top/right
placement, padding, custom data/file logos, config constants and format,
JSON alias and disabled structure. Source-derived ASCII table contains
546 upstream logo entries including unknown; the vibeOS patch remains
a separate entry. All 44/44 earlier positive/clock cases and 18/18
formatting regression cases still pass, with 9/9 isolated unit tests.
Replay uses captured WASM realtime import, never output normalization.

Run the additional replay:
```sh
FASTFETCH_TRACE_SUFFIX=-flags node src/xfce/fastfetch/tests/replay-trace.mjs
```

Remaining: image/terminal graphics, comprehensive alternate logo
selection and cell widths, full option/config validation, bar thresholds
and colors, optional modules, complete per-module format arguments and
non-vibeOS detection branches. Live native process execution and actual
RGBA comparison are still gated on kernel CLI dispatch/guest services.

## Default module format arguments and exact libc clock arithmetic

The modules oracle uses a real Xfce terminal parent, WebGL fixture and
guest JSONC configuration with the upstream format argument lists for
19 modules. All 4/4 Chromium/headed Firefox (pipe and TTY) outputs match.
The new disk age format case exposed the exact Emscripten clock conversion:
`Math.round(rawMilliseconds * 1e6)` is stored as i64 nanoseconds, then libc
truncates it to milliseconds. At 1795647824538 ms the resulting timestamp
is 1795647824537 ms. The native calculation now duplicates the conversion
rather than adjusting output or sampling adjacent times. Replay consumes
each actual imported clock sample in sequence and asserts sample count.

94/94 strict trace comparisons total (44 positive/default + 46 flags +
4 module format), 18/18 legacy format replay, 11/11 isolated unit tests.
```sh
FASTFETCH_TRACE_SUFFIX=-modules node src/xfce/fastfetch/tests/replay-trace.mjs
node --test src/xfce/fastfetch/tests/{detection,format,time}.test.mjs
```

Remaining advanced format work: integer vs floating argument distinction
for conditional formats, configurable fractional precision, more per-module
options and optional modules, non-vibeOS detector branches, full option
validation, image logos and comprehensive cell width. No native process or
RGBA success claimed.

## Private CLI integration

Merged bc8a7ee into claude/port-fastfetch-integration only. The descriptor
uses the existing v1 NativeCliInvocation, stdout/stderr writeAll and exit
result, and the scoped PlatformServices fs/xfconf. It resolves passwd and
procfs identity from the actual PID. Missing guestSystem provider is a
hard failure, not synthetic facts or a second process. Required API
requested in .handoff/vgtk-api-requests.md. Four wire tests pass: switch
routing, partial writes and separate fds, concurrent invocations with
child capture and xfconf, and missing-provider failure. This uses a test
kernel peer; actual kernel dispatch and terminal pixels remain blocked.
