# Rust runtime roadmap

Drafted 2026-12-11 from vida's direction for the vibeOS Windows runtime. This is the plan the stream
agents build against. It covers the instruction census ("instruction rammer"), the move of the CPU,
PE loading and the Win32 runtime from TypeScript to Rust, native hosts for Linux and Windows, and a
firejail-style CLI for running Windows programs in isolation.

## Goals

1. Find every broken or missing x86 instruction and every missing Win32/NT binding across every
   program we ship, by sweeping them mechanically instead of waiting for a user to hit each one.
2. A runtime fast enough that a program runs to its first window or its first crash almost
   instantly: compile every block on first touch, no interpreter on the hot path.
3. One core that runs in three places: the browser (wasm32, inside vibeOS), a Linux desktop
   (Fedora 44, Debian) with real native windows, and Windows (to run 16-bit programs on 64-bit
   Windows, or as an isolation layer).
4. A command line tool in the spirit of firejail: `vjail run app.exe` with a profile that decides what
   the program can see (files, network, registry, clipboard, display).
5. x64 is first-class from day one: PE32+ parsing, 64-bit long mode and compatibility mode (WOW64),
   x64 calling conventions in the HLE, and 64-bit programs in every census and differential run.
   The CPU core is 64-bit native with 32-bit and 16-bit as modes of it.
6. Keep the TypeScript desktop (src/dom/) as the UI. Rust takes the parts that are hot, parse
   untrusted input, or must also run outside the browser.

## Language decision: Rust, C, or stay in TypeScript

The codebase is about 790,000 lines of TypeScript (src/), of which about 63,000 are the CPU, JITs and
Win32 HLE core (src/dos/cpu16.ts, x64.ts, dosWasmJit.ts, x64WasmJit.ts, src/nt/x86hle/win32Hle.ts,
peLoader.ts and friends).

| | Rust | C | TypeScript (today) |
|---|---|---|---|
| Speed, browser | wasm32, near native for the CPU core, SIMD128 | wasm32 via Emscripten, same | V8 JIT, plus our own wasm JIT; GC pauses and deopts in hot loops |
| Speed, native | native code, Cranelift or dynasm JIT backends | native code, hand-rolled JIT | needs Node; no native windows |
| Parsing untrusted PE/NE/registry/fonts | bounds checked by default | every parser is a memory-safety risk | safe but slow |
| Libraries we would use | iced-x86 (decoder/encoder, MIT), object/goblin (PE), cranelift, wasm-bindgen, gtk4-rs, windows-rs | few; write most of it | npm, but nothing for x86 or PE worth using |
| Large codebase refactoring | compiler-checked | hard past about 100k lines | fine |
| Build cost | slow compiles, large target dirs | fast | fast |
| holyWisp precedent | | holyWisp is C and small (a relay) | |

Recommendation: Rust for the new core, TypeScript for the UI, C only where an existing C codebase
already exists (holyWisp, the GTK/XFCE wasm ports). C fits holyWisp because it is one small,
long-lived network daemon. A CPU emulator, a PE loader, an NT object model and a few thousand Win32
functions are the opposite: very large, full of parsers fed untrusted binaries, and refactored
constantly. In C that is where memory bugs and slow progress come from. The Rust push is not
delusional for this project as long as the move is incremental (one subsystem at a time behind a
differential test against the TypeScript version) and nothing is rewritten that is not hot, unsafe
or needed natively.

### On legal exposure

Writing in Rust does not by itself make code clean. A line-by-line translation of leaked Windows
source, or of LGPL/GPL code from ReactOS or Wine, into Rust is still a derivative of that code. What
keeps the project clear is process:

- Implement from public documentation (Microsoft Learn/MSDN, the PE/COFF specification, the
  published NT structures in the Windows SDK and DDK headers) and observed behavior of real
  binaries under our own tests.
- Never open leaked Microsoft source while working on vibeOS.
- Treat ReactOS and Wine as license-bound sources: porting their code brings LGPL/GPL obligations.
  src/nt/ntdll/ is described as a ReactOS/LibreNT port, so its license terms apply to it and to its
  Rust successor; docs/LICENSE_AUDIT.md should record that. New Rust code is written fresh, not
  translated from those files, unless we accept the license.

## Architecture

A Cargo workspace at rust/ with these crates. Every crate builds for x86_64 (Linux and Windows) and
wasm32-unknown-unknown.

| Crate | Role | Replaces (TypeScript) |
|---|---|---|
| vibe-x86 | instruction decoding and encoding (iced-x86 underneath), operand and flag metadata | the decoders inside cpu16.ts, x64.ts, sse2Decode.ts, src/nt/x86hle/cpu.ts |
| vibe-cpu | the CPU state machine: real, protected, V86, long and compatibility modes, paging, exceptions, interrupts | cpu16.ts, x64.ts, pmode.ts, mmu.ts, pae.ts, x87Mmx.ts, sse2.ts, avxFmaCrypto.ts |
| vibe-jit | block compiler: a wasm backend for the browser (emits wasm modules like dosWasmJit.ts does today) and a native backend (Cranelift) for Linux/Windows; dead-flag elimination, lazy flags, register promotion, whole-function compilation | dosWasmJit.ts, x64WasmJit.ts, x86Jit.ts, aotWasmCompiler.ts |
| vibe-pe | PE32/PE32+/NE/LE/MZ parsing, resources (icons, dialogs, menus, version, manifests), imports/exports/forwarders/ordinals, relocations, TLS, .pdata | src/nt/pe.ts, peLoader.ts (parsing half), peIconExtractor.ts, resources.ts, neLoader parsing |
| vibe-nt | NT object manager, handles, processes/threads, sync objects, registry hives (regf), VFS with a sandbox policy, NLS tables | objectManager.ts, registry.ts, regfParser.ts, syscalls.ts, parts of win32Hle.ts |
| vibe-win32 | the Win32 HLE: ABI thunks (stdcall/cdecl/fastcall/x64), per-DLL modules (kernel32, user32, gdi32, advapi32, comctl32, shell32, ole32/combase, ...), the binding registry that records what is implemented | win32Hle.ts, modernWin32Dlls.ts, liberntDlls.ts, explorerDlls.ts, winSecurityDlls.ts |
| vibe-gdi | GDI rasterization, regions, font engine and metrics | gdi.ts, gdiPrimitives, fontEngine.ts |
| vibe-dev | vibeDOS device models: PIC, PIT, RTC, APIC, HPET, ACPI, VGA/SVGA, IDE/AHCI, PS/2, USB, NE2000, SB16 | src/dos/*.ts device files |
| vibe-host | traits for Display, Input, Audio, Net, Clipboard, Files, Clock, with backends: web (wasm-bindgen into the DOM desktop), linux (GTK4 on Wayland/X11, PipeWire, a native file sandbox), windows (windows-rs) | the DOM glue in src/dom/ stays; this is the seam |
| vibe-census | the instruction rammer and binding census (below) | new |
| vjail | the CLI (below) | new |

The browser build loads one wasm module (vibe-core.wasm) through a thin TypeScript wrapper; the
existing TypeScript code calls into it subsystem by subsystem as each one reaches parity.

## The instruction rammer (vibe-census)

The fastest way to find what is broken is to run everything, everywhere, at once.

1. Static instruction census. For every PE/NE/MZ binary we ship or host (the catalog in
   src/nt/windowsCatalog.ts and public/catalogs/, the .vapp.br apps, public/win32-games/, and the
   system binaries on every hosted Windows disk image indexed by public/catalogs/vm-dir-index.json.br):
   find code from entry points, exports, relocations, .pdata, call targets and jump tables, decode it
   with iced-x86, and record every distinct encoding (opcode, prefixes, operand size, mode). Diff that
   set against what each of our engines handles (cpu16, x64, both wasm JITs, the HLE cpu/x86Jit),
   using a table each engine exports. Output: every unsupported encoding, ranked by how many binaries
   and how many static sites use it, with an example address.
2. Binding census. Collect every import (DLL!name and DLL!ordinal, resolving forwarders and api-ms-win
   apisets) from the same binaries and diff against the HLE binding registry. Output: missing
   functions ranked by how many programs import them, and functions that exist but are stubs.
3. Dynamic ram. Run each program with every block compiled on first touch and a keep-going policy:
   an unimplemented function returns its documented failure value and is logged instead of
   throwing, and a scripted input driver opens menus and dialogs. Run until exit, crash or a time
   budget. Record crash classes (bad opcode, page fault in HLE, wrong struct layout, deadlock) and the
   path that led there. This finds the bindings static analysis cannot see (GetProcAddress,
   COM vtables, LoadLibrary at run time).
4. Differential execution. Run the same instruction streams (real code from the census plus
   generated sequences) on our CPU and on a reference (natively, under a Linux x86_64 host with a
   reference emulator such as Unicorn or Bochs), compare register, flag and memory state after each
   instruction. This finds wrong semantics, which a crash census cannot.

Every run writes JSON plus a static HTML report so agents can pick the top of each list. The census
runs on every deploy so regressions show up as numbers.

## Native hosts

### Linux (Fedora 44, Debian)

vibeOS already maps much of Windows onto Linux-shaped pieces (a VFS, a registry, a desktop). The
native host runs the same core as a normal Linux program:

- Each top-level HWND becomes a native GTK4 window (Wayland or X11) with the program's real title,
  icon and size; child windows render through vibe-gdi into the native window's surface, so
  programs look exactly like their Windows era but sit on the Linux desktop like native apps.
- Files map through a per-program sandbox root (default ~/.local/share/vjail/<profile>/drive_c) with
  explicit host folder binds, like firejail's whitelist.
- Audio through PipeWire, clipboard through the GTK clipboard, network through the host stack or a
  Wisp relay, filtered by the profile.
- x86 code runs in vibe-cpu with the native Cranelift JIT. On x86_64 hosts a later phase can run
  32-bit and 64-bit user code directly on the host CPU (like Wine does) for speed, keeping the JIT
  for 16-bit code and for non-x86 hosts.

### Windows

- Runs 16-bit Windows and DOS programs on 64-bit Windows, where NTVDM no longer exists.
- Runs any Windows program inside the vibeOS NT emulation as an isolation layer: its registry, files
  and network are the sandbox's, not the host's.
- Same native window mapping as Linux, through windows-rs.

## vjail, the CLI

Modeled on firejail's command shape so it is familiar and portable:

```
vjail run [--profile NAME] [--private] [--net=none|host|wisp:URL] [--bind HOST:GUEST] app.exe [args]
vjail --list
vjail --shutdown NAME
vjail profile new NAME --era win98
vjail census path/to/dir       # run the instruction rammer over a folder of binaries
```

Profiles are TOML files under ~/.config/vjail/ giving the Windows era, the sandbox root, binds,
network policy, registry overlay, display scale and audio. One static binary per platform.

## Phases

Each phase ends with a measurable gate. Phases 1 and 2 run in parallel.

| Phase | Work | Gate |
|---|---|---|
| 0 | Workspace at rust/, CI targets x86_64 + wasm32, shared CARGO_TARGET_DIR on disk, wasm loading wrapper in TypeScript | `cargo build` for both targets, one wasm module loads in vibeOS |
| 1 | vibe-census static instruction census and binding census over every shipped binary | ranked lists for all binaries; the first top-50 missing bindings and top-50 unsupported encodings handed to the Win32 and CPU streams |
| 2 | vibe-pe with differential tests against src/nt/pe.ts and peLoader.ts on every catalog binary; switch the TypeScript loader to call it | identical parse results on 100% of the catalog, faster load |
| 3 | vibe-x86 + vibe-cpu interpreter for 16/32/64-bit with the differential tester against a reference emulator | zero state mismatches over a fixed corpus; Win3.1 and XP HLE apps run on it in Node |
| 4 | vibe-jit wasm backend; dynamic ram mode of vibe-census on top of it | catalog apps reach first window faster than the TypeScript JIT; dynamic ram report per app |
| 5 | vibe-nt and vibe-win32 core DLLs (kernel32, ntdll, advapi32, user32, gdi32) moved behind the binding registry; TypeScript modules become thin until removed | catalog sweep results equal or better than the TypeScript HLE |
| 6 | vibe-host linux backend and vjail run on Fedora 44 and Debian with native windows | Notepad, Paint, Solitaire, Minesweeper and one Win3.1 app open as native windows |
| 7 | vibe-host windows backend; 16-bit apps on Windows 11 x64 | Win3.1 apps run on host Windows via vjail |
| 8 | vibe-dev device models and the vibeDOS machine on vibe-cpu, so full guest VMs run on the Rust core too | winxp.vds.br and tiny10.vds.br resume and run at least as fast as today |

## Integration rules

- A Rust subsystem replaces a TypeScript one only after a differential test shows identical results
  on the catalog; both stay available behind a flag until the TypeScript one is deleted.
- The DOM desktop keeps owning the UI. Rust never touches the DOM except through vibe-host's web
  backend.
- Keep the Cloudflare limits (no file over 25 MiB, under 20,000 files): split wasm modules by
  subsystem if needed.
- One CARGO_TARGET_DIR for all agents on devbox; ask lil xan before anything that writes more than 5G.

## Risks

- wasm-bindgen glue and module size: keep the boundary narrow (shared memory, a few entry points),
  not thousands of exported functions.
- Two implementations drifting during the move: the differential tests are the contract.
- Native direct execution of x86 code on x86_64 hosts needs signal handling and LDT setup per OS
  (Wine's hardest parts); it is a later optimization, not a dependency.
- Compile times and disk: shared target dir, incremental builds, no per-agent target dirs.
