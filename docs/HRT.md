# vibeOS HRT (High-level Runtime)

HRT (High-level Runtime) is the vibeOS user-facing name for the compatibility and guest-trap layers that execute Windows PE/NE binaries, Windows shells, and selected guest kernel entry points without booting a full virtual machine (or by accelerating hot calls inside one).

Historically these layers were called "HLE" (high-level emulation). User-facing labels and documentation now use **HRT**. Internal identifiers, file paths, crate names, and preset/app IDs keep their legacy `hle` / `Hle` spelling for compatibility.

## Architecture overview

| Layer | Location | Purpose |
| --- | --- | --- |
| Browser TypeScript HRT | `src/nt/x86hle/`, `src/nt/x86hle/runner.ts` (`X86HleKernel`), `src/dom/win32Runner.ts` | Loads real PE32/PE32+ executables and DLLs in the browser (or headless via Node) with Win32/NT/CRT/GDI API dispatch. |
| Guest kernel HRT traps | `src/dos/guestKernelHle.ts` | Patches verified guest exports (`ntoskrnl.exe`, `hal.dll`, and user-mode images) with `0xFE 0x38 <id>` callback traps so hot calls run as host code. Snapshots run inside `withUnpatched` and never persist trap bytes. |
| `win32k.sys` HRT | `src/dos/win32kHle.ts` | Uses `guestKernelHle.ts` to trap session-space `win32k.sys` cursor and GDI entry points (`EngSetPointerShape`, `EngMovePointer`, and related draw calls) with per-trap kill switches and differential checking mode. |
| Rust Win32/NT HRT | `rust/crates/vibe-win` | Rust implementations of Windows subsystems: NT boot daemons, Win32k/GDI/DWM/themes/fonts, Explorer/CMD/Control/MSI/MMC, NTDLL/Kernel32/pipes/COM/security, DirectDraw/audio, and Win16/HRT modules. |
| Rust WASM PE32 HRT | `rust/crates/vibe-hle-wasm` | `wasm32-unknown-unknown` x86-32 PE32 execution engine combining `vibe-cpu`, WASM-owned guest RAM, in-WASM Win32/CRT dispatch, and WASM-owned RGBA8888 framebuffer egress. |

### Guest kernel trap safety rules

`src/dos/guestKernelHle.ts` only installs a trap when all of the following hold:
- The entry bytes match one of the spec signatures.
- The entry resides in an executable, non-discardable section.
- The target page is present.

Guest page faults raised inside a trap handler are restartable: the engine rewinds EIP/RIP to the trap instruction, delivers the fault, and re-runs the handler after the guest pages in the buffer. Handlers probe pages before mutating guest state. Disabling the layer restores the original bytes.

In `src/dos/win32kHle.ts`, `win32k.sys` lives in session space (`0xbf800000` on XP and Server 2003, `0xa0000000` on NT 4.0 and 2000). Discovery and revalidation run only when the active CR3 maps the image header.

## HRT Sessions in the Applications menu

The Applications menu defines an **HRT Sessions** submenu (`xfce-windows-hle.directory`, category `X-vibeOS-WindowsHle`) in `src/dom/xdgMenu.ts`. Menu entries are registered in `src/dom/apps.ts`:

- `winxp-hle-desktop`: Windows XP (HRT Session)
- `win2k-hle-desktop`: Windows 2000 (HRT Session)
- `win98-hle-desktop`: Windows 98 (HRT Session)
- `winme-hle-desktop`: Windows ME (HRT Session)
- `winnt4-hle-desktop`: Windows NT 4.0 (HRT Session)
- `win95-hle-desktop`: Windows 95 (HRT Session)
- `win31-hle-desktop`: Windows 3.1 (HRT Session)

`reactos-desktop` also launches ReactOS `explorer.exe`, `shell32`, `comctl32`, and `browseui` on the Win32 HRT.

## WinCE 1.0 and 2.0 dual-process HRT

`src/dom/emulator.ts` defines `WINCE_HLE_SPECS` and `maybeLaunchWinCeHle()` for presets without a saved VM snapshot:

- `vibedos-wince100` (`id: 'wince100'`): launches `/wince/ce100/shell32.exe.gz` alongside `filesys.exe` and `coredll.dll` / `wceobstr.dat`.
- `vibedos-wince200` (`id: 'wince200'`): launches `/wince/ce200/Explorem.exe.gz` alongside `filesys.exe`, `ceshell.dll`, `coredll.dll`, `krnl32em.dll`, and supporting DLLs (skipped if the preset already has a `stateImageUrl`).

Both paths run through the Win32 HRT runner in `src/dom/win32Runner.ts`, which also dispatches 16-bit DOS MZ/COM binaries through the in-process DOS HRT loader accelerated by `vibe-hot.wasm`.

## `vibebox app` CLI and MCP tooling

`vibebox` exposes headless HRT app inspection and testing via both CLI subcommands and MCP tools (`rust/crates/vibe-box/src/mcp.rs`, backed by `tooling/mcp-app-runner.mjs` running `X86HleKernel`):

| CLI subcommand | MCP tool | Behavior |
| --- | --- | --- |
| `vibebox app list` | `app_list` | Parses `src/dom/apps.ts` and reports staging status, `extraFiles`, `env`, `args`, and memory budgets. |
| `vibebox app run --app-id ID` | `app_run` | Runs a bundled app (or explicit `exe_path`) headlessly on `X86HleKernel` with configurable `jit_tiering` (`eager` by default) and optional PNG screenshot capture. |
| `vibebox app verify-menu` | `app_verify_menu` | Audits `Applications -> Games` icons, `extraFiles`, and required Qt plugin env vars. |
| `vibebox app smoke-test` | `app_smoke_test` | Runs `verify-menu` plus headless `app_run` checks for selected apps (or `all` staged apps). |

Direct Node execution of TypeScript modules under `src/nt/x86hle/` requires `node --experimental-transform-types`.

## Legacy internal identifiers

The rename from HLE to HRT applies to docs, comments, logs, and UI labels. The following internal names intentionally keep their legacy spelling so imports, build configs, saved snapshots, and external references continue to work:

- `X86HleKernel` (`src/nt/x86hle/runner.ts`)
- `src/nt/x86hle/`
- `src/dos/guestKernelHle.ts` and `src/dos/win32kHle.ts`
- `rust/crates/vibe-hle-wasm`
- `winxp-hle-desktop` (and the other `*-hle-desktop` IDs in `src/dom/apps.ts`)
- `xfce-windows-hle.directory` and category `X-vibeOS-WindowsHle` (`src/dom/xdgMenu.ts`)
- `WINCE_HLE_SPECS` and `maybeLaunchWinCeHle` (`src/dom/emulator.ts`)

Note: `RTM/HLE` in `rust/crates/vibe-cpu/src/sysexec.rs:219` refers to Intel TSX Hardware Lock Elision (a CPUID feature bit), not vibeOS HRT.
