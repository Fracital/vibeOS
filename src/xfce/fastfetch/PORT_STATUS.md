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
| Display | /sys/class/drm/card*-*/status, modes | sysfs fallback only |
| DE | xfce4-session --version | Xfce only |
| WM | /proc/PID/comm, XDG_CURRENT_DESKTOP, DESKTOP_SESSION | Xfce path partial |
| WMTheme | xfconf xfwm4 /general/theme | Xfwm4 only |
| Theme | xfconf xsettings /Net/ThemeName, GTK config | Xfce path partial |
| Icons | xfconf xsettings /Net/IconThemeName, GTK config | Xfce path partial |
| Font | xfconf xsettings /Gtk/FontName, GTK config | Xfce path partial |
| Cursor | xfconf xsettings /Gtk/CursorThemeName, /Gtk/CursorThemeSize, XCURSOR_* | partial |
| Terminal | /proc/PID/stat, cmdline, exe, TERM, TERM_PROGRAM | parent traversal partial |
| TerminalFont | Xfce terminalrc FontName | partial; JSON schema not yet verified |
| CPU | /proc/cpuinfo | wasm32 branch |
| GPU | /sys/class/drm/card*/device/modalias | patched WebGL branch; positive path unverified |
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

## Remaining

- Complete mechanical translation, including omitted upstream functions,
  real process parent/version discovery, positive GPU and terminal font,
  general module formats, color options, help, configuration validation,
  other logos and optional modules.
- Capture independent guest inputs from actual wasm reads, then compare.
  Dynamic uptime and memory must be accounted for; no output normalization
  should hide formatting or detection differences.
- CLI host/registry seam pending from port-vgtk and native-port-plan.
  The requested switch stays off until actual per-invocation integration,
  live output/exit comparison, and terminal pixel smokes at 1x/2x in
  Chromium and headed Firefox pass. No descriptor claiming a replacement
  is registered at this stage.
