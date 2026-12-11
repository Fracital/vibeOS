# vibeNative roadmap

Drafted 2026-12-11 from vida's direction. vibeNative is vibeOS as a real operating system: a Rust
kernel and Rust userland that boot on a modern PC and inside vibeBox/vibeDOS, render the XFCE desktop
with pixel parity, run JavaScript on V8 and run Electron apps smoothly, without carrying Chromium.
It shares its crates with the Windows runtime in docs/RUST_RUNTIME_ROADMAP.md.

## What vibeNative is

```
                  apps: XFCE desktop (src/dom), Electron apps, Win32 apps (vibe-win32), Linux apps
                                              |
        vibe-shell: Node-like runtime on V8 (modules, fs, net, child_process, timers, IPC)
                    + Electron API layer (BrowserWindow, ipcMain/ipcRenderer, menus, dialogs, tray)
                                              |
        vibe-html: HTML/CSS engine (KrunkNative design: Lexbor DOM, cascade, block/inline/flex/grid/
                   table layout, FreeType text, display lists, GL or software compositing)
                   + WebIDL DOM bindings for V8
                                              |
        vibe-kernel (Rust): processes, threads, virtual memory, VFS, sockets, POSIX-shaped syscalls
                   + drivers: virtio (gpu, blk, net, input, sound), vibeDOS devices, UEFI GOP, NVMe,
                     AHCI, xHCI/HID, e1000/rtl8139, HDA
                                              |
        hardware: a real PC (UEFI) | QEMU/KVM | vibeDOS inside vibeBox (browser or native)
```

## The HTML engine

KrunkNative (~/src/KrunkNative, client/src/html/engine/, about 60,000 lines of C11) already has the
architecture vibeNative needs, proven against pixel references (tools/uidiff):

- Lexbor for HTML parsing and the DOM; an in-house CSS cascade with @font-face, @keyframes and
  container queries; block, inline, flex, grid and table layout; FreeType text with a glyph atlas;
  display lists in CSS 2.1 Appendix E paint order with per-stacking-context caches; one GL program
  for compositing; form widgets, selection, events, animations.
- One UI-logic API (html_dom.h) with two backends: the native engine, and the browser's own DOM
  through a thin shim for the web build. That is exactly the split vibeNative needs on the web
  (below).

Plan:

1. Phase A: link KrunkNative's engine into vibeNative unchanged through a C ABI (it is vida's own
   code, so reuse is clear), add a software rasterizer backend next to the GL backend (needed on
   bare metal with only a framebuffer, and for the canvas variant on the web).
2. Phase B: grow it from "Krunker's menu" to "the vibeOS desktop": the CSS and DOM features that
   src/dom/*.css and the XFCE ports use, measured by a feature census of those files and pixel diffs.
3. Phase C: JavaScript. KrunkNative runs no JavaScript; vibeOS's desktop is TypeScript. vibeNative
   adds V8 with WebIDL-generated DOM bindings (Document, Element, events, CSSOM, timers, fetch,
   canvas 2D, WebGL later) so the existing src/dom code runs unchanged.
4. Phase D: port the engine to Rust module by module behind pixel-diff gates (vida: "rust
   everything"); C stays only until each Rust module matches it.

## JavaScript: V8

- Native builds (bare metal and Linux-hosted) embed V8 through the rusty_v8 crate (the binding Deno
  uses). V8 needs threads, mmap with executable pages, signals for its JIT and GC, and a monotonic
  clock, so vibe-kernel must offer those (a POSIX-shaped syscall layer, a libc for it such as
  relibc or our own) before V8 can run on the Rust kernel. Until then V8 runs in the Linux-hosted
  build.
- The web builds do not embed V8: V8 cannot JIT inside wasm. They use the host browser's JS engine,
  which is V8 in Chromium anyway.
- vibe-shell is a Node-like runtime (modules, fs, net, child_process, worker threads) built on V8
  and vibe-kernel syscalls, plus an Electron API layer so Electron apps (VSCodium, Vesktop, the
  catalog in public/electron-apps/) run on vibe-html instead of Chromium. Coverage is driven by a
  census of the Electron and Node APIs those apps call, the same method as the Win32 binding census.

## The kernel

Rust, x86_64 first (64-bit native, with a 32-bit compatibility path for Win32 and old binaries),
`#![no_std]` on the x86_64-unknown-none target.

- Boot: UEFI (the primary path on modern PCs) and Multiboot2 (QEMU, GRUB, and vibeDOS, which
  already boots kernels directly; see src/dos/ntDirectBoot.ts for the pattern).
- Core: physical and virtual memory (4-level paging, later 5-level), SMP with per-CPU scheduling,
  processes and threads, futexes, a VFS with ext2/FAT/ISO 9660 and a tmpfs, pipes, sockets with a
  small TCP/IP stack (or the Wisp stack from src/dos/wispNet.ts ported to Rust), timers (HPET, APIC,
  TSC), ACPI tables for shutdown and power.
- Drivers, in order: serial and the UEFI GOP framebuffer; the vibeDOS devices (src/dos/svga.ts Bochs
  VBE, ide.ts/ahci.ts, the PS/2 and USB tablet, ne2000.ts, audioHardware.ts); virtio (gpu, blk, net,
  input, sound) for QEMU/KVM and a future vibeDOS virtio set; then real hardware: NVMe, AHCI, xHCI
  with HID, Intel HDA, e1000/RTL8139.

### Real PCs: the honest part

Booting and drawing on any modern PC is achievable: UEFI hands every kernel a GOP framebuffer, and a
software rasterizer on many cores can draw the XFCE desktop at 60 fps at 1080p. GPU acceleration on
real hardware is not achievable from scratch in any reasonable time: modern AMD, Intel and NVIDIA
drivers are hundreds of thousands of lines each. So vibeNative has two ways onto real hardware:

1. vibe-kernel with GOP plus software rendering: boots anywhere, no GPU acceleration.
2. A Linux-hosted vibeNative: the same userland (vibe-shell, vibe-html, the desktop) as the only
   userspace on a stock Linux kernel with DRM/KMS and Mesa, booting straight into vibeNative like
   ChromeOS boots into Chrome. This is the fast path to GPU-accelerated, buttery smooth rendering on
   real machines while vibe-kernel matures.

## vibeNative inside vibeBox, in the browser

vibeNative must also boot as a guest inside vibeBox/vibeDOS on the web, with as little main-thread
work as possible. Two builds, as vida asked:

| | Host-DOM vibeNative | Canvas vibeNative |
|---|---|---|
| Rendering | the browser's DOM renders the desktop; vibeNative sends batched DOM mutations | vibe-html compiled to wasm renders into an OffscreenCanvas |
| Where code runs | kernel and userland in Workers; one command buffer applied per animation frame on the main thread | everything in Workers, including layout and paint; the main thread only presents frames |
| Speed | fastest (the browser's own engine) | slower, expected |
| Purpose | the daily-use build | pixel parity proof of vibe-html against the browser, and the same code path as bare metal |

The host-DOM build mirrors KrunkNative's web backend: the UI logic is identical, only the DOM backend
changes. Both builds are pixel-diffed against XFCE references (the native XFCE wasm ports and real
XFCE screenshots) with the same tooling.

## Nested vibeBox

vibeBox inside vibeBox, to any depth, through three mechanisms:

1. Recursive emulation: the guest runs vibeDOS like any program. Always works; each level multiplies
   the slowdown.
2. Paravirtual nesting (the main path): a hypercall device (vibe-hv, virtio-shaped) lets a guest's
   vibeBox ask the outermost host to create the nested VM as a sibling (a Worker in the browser, a
   thread or process natively). The outer host runs it at full speed and streams its framebuffer and
   input into the guest's window. Depth costs almost nothing.
3. Hardware virtualization emulation: VMX/SVM (and EPT/NPT) emulated in the vibeDOS CPU so unmodified
   nested hypervisors (Hyper-V, KVM, VirtualBox) run. Most expensive; last.

## vibeBox Native: the native vibeDOS application

vibeBox Native is a standalone desktop application (Linux first, Windows and macOS later) that runs
vibeDOS at near-native speed with a GUI, using the KrunkNative HTML engine for the UI and V8 for the
JavaScript desktop code.

### Why not just Node

Node runs vibeDOS at about 5-10 MIPS on the interpreter. The wasm JIT (dosWasmJit.ts, x64WasmJit.ts)
brings it to 10-12 MIPS by compiling hot blocks to WebAssembly, but V8 then JIT-compiles that
WebAssembly, adding two compilation layers. A native Rust CPU with a Cranelift JIT backend compiles
x86 blocks directly to host machine code in one step, with no WASM intermediate. Expected throughput:
50-200 MIPS on the Ryzen 9 7950X, depending on the workload and how much is JIT-compiled versus
interpreted. That is 10-20x faster than Node and closes the gap with real hardware speed.

### Architecture

```
vibeBox Native (one binary)
  |
  +-- vibe-cpu (Rust): x86 interpreter + Cranelift JIT, runs the guest
  |     directly on the host CPU as native code, no WASM layer
  +-- vibe-dev (Rust): device models (VGA/SVGA, IDE/AHCI, PIC, PIT, APIC,
  |     PS/2, USB, NE2000, SB16, DMA, PCI), ported from src/dos/*.ts
  +-- vibe-html (C/Rust): KrunkNative HTML engine for the vibeBox UI
  |     (VM manager, settings, boot splash, status bar)
  +-- V8 (via rusty_v8): runs the vibeOS desktop JS (src/dom/) when a
  |     Windows HLE session is opened inside a VM
  +-- GTK4 (via gtk4-rs): native windows on Wayland/X11
  +-- PipeWire: audio
  +-- Wisp: guest networking
```

The 79,435 lines of vibeDOS TypeScript (src/dos/) become about 50,000 lines of Rust across vibe-cpu
and vibe-dev. The port follows the same differential testing rule as everything else: each device and
each instruction runs against the TypeScript version on the same inputs until it matches, then the
TypeScript one is retired behind a flag.

### Native JIT: x86 to host assembly

The Cranelift JIT backend in vibe-jit compiles x86 basic blocks to native x86_64 host code:
- One compilation step: x86 guest -> Cranelift IR -> host x86_64 (no WASM intermediate)
- Register allocation: guest EAX-EDI and XMM0-XMM15 map to host registers across a block
- Lazy flags: only compute CF/PF/AF/ZF/SF/OF when a Jcc/SETcc/CMOVcc/ADC/SBB/PUSHF reads them
- Block linking: compiled blocks jump directly to each other with no dispatch overhead
- Thread-per-vCPU: each AP runs on its own OS thread with shared guest memory
- Later: direct execution of 32/64-bit guest user code on the host CPU (like Wine), with signal
  handlers for privileged instructions, keeping the JIT for 16-bit code and non-x86 hosts

### CLI

```
vibebox run winxp.vds.br                  # resume a snapshot in a window
vibebox run --headless --screenshot out.png winxp.vds.br   # headless capture
vibebox run --os msdos --disk a.img       # cold boot from an image
vibebox list                              # list available VMs
vibebox snapshot save winxp running.vds   # save state
```

## Phases

| Phase | Work | Gate |
|---|---|---|
| N0 | rust/crates/vibe-kernel boots via Multiboot2 and UEFI in QEMU: serial log, GOP framebuffer, memory map, paging, interrupts, a timer | boots in QEMU and in vibeDOS (vibeBox preset) to a framebuffer console |
| N1 | KrunkNative engine extracted behind a C ABI with a software raster backend; renders the vibeOS desktop's static HTML/CSS headless to PNG | pixel diff against Chromium's rendering of the same page under an agreed threshold |
| N2 | kernel: processes, threads, VFS, virtio and vibeDOS drivers, a syscall layer | a userland ELF runs and draws to the framebuffer |
| N3 | Linux-hosted vibeNative: vibe-html + V8 (rusty_v8) + vibe-shell running the src/dom desktop natively in a window | the XFCE desktop runs on V8 natively with pixel parity against the browser build |
| N4 | web: host-DOM build and canvas build of vibeNative booting inside vibeBox | both boot in vibeBox on vibeos.fracit.al; canvas build pixel-matches host-DOM build |
| N5 | V8 on vibe-kernel (libc, mmap exec, signals, threads) | the desktop runs on vibe-kernel in QEMU and on a real PC via GOP |
| N6 | Electron API layer | VSCodium and Vesktop run on vibe-shell |
| N7 | paravirtual nested vibeBox (vibe-hv) | vibeBox inside vibeBox inside vibeBox at near full speed |
| N8 | engine and remaining C modules ported to Rust | no C left in vibeNative outside vendored libraries |

## Rust ports of what vibeOS already has

Everything written in TypeScript for vibeOS that is not UI moves to Rust crates over time (vida: the
DLLs and systems we made, too): the NT boot daemons (src/nt/smss.ts, csrss.ts, services.ts, lsass.ts,
winlogon), the NT utilities (cmdProcessor.ts, msiexec.ts, mmc.ts, controlPanelHost.ts logic),
the ntdll port, registry and object manager, the Win32 DLL modules, the guest kernel HLE layer, the
vibeDOS devices, and the userland ports. Each follows the rule in RUST_RUNTIME_ROADMAP.md: a
differential test against the TypeScript version first, then the switch, then deleting the
TypeScript.
