# Native Linux and XFCE4 runtime for vibeOS

Investigation: November 21, 2026. This is the target architecture for
replacing the existing HTML window manager. The Docklike component in
`src/dom/docklike.ts` is a temporary compatibility implementation and should
remain removable.

## Goal and the distinction between the layers

- **Kernel:** Linux provides processes, native executables, the filesystem,
  scheduling, memory management, devices, and C/POSIX system interfaces.
- **Desktop:** xfce4-session, xfdesktop, xfwm4, xfce4-panel, xfconf and related
  GTK/X11 components own the native desktop.
- **Taskbar:** the real `xfce4-docklike-plugin` runs in `xfce4-panel`. Its
  windows are managed by xfwm4. There is no second HTML desktop compositor.
- **Host bridge:** browser HTML/TypeScript hosts the WebAssembly runtime,
  framebuffer, pointer/keyboard input, persistent disk and network relay.

Compiling XFCE alone to WebAssembly does not supply a kernel. Conversely,
booting Linux does not automatically supply a browser display server. We need
both subsystems and a reliable bridge between them.

## The usable short-term proof of concept: v86_64

Repository: https://github.com/portlandhodl/v86_64

Upstream revision inspected locally: `c394574`, in the ignored sparse checkout
`.worktrees/xfce-native-probe/` (not part of the release or npm install).
Relevant profile:
`profiles/debian-live-xfce.json`.

The existing profile boots a **Debian testing AMD64 live image with XFCE**.
It uses 4096 MiB guest memory, a 4,382,429,184-byte ISO, the Linux `bzImage`
and an extracted initrd, currently approximately 216 MiB. Those are upstream
profile values, not measurements of a local successful vibeOS boot.

The v86_64 author reports reaching the Debian XFCE desktop and has a browser
demo at https://portlandhodl.github.io/v86_64/ . The x86-64 JIT compiles hot
guest instructions to WebAssembly. Unlike a direct WebAssembly port, this
approach runs **ordinary x86-64 Linux binaries**, so native C/C++ programs
can be compiled with `gcc` or `clang` in the guest. GTK3 and XFCE do not
need to be cross-compiled into separate Wasm modules. It also inherits
browser CPU-emulation overhead and substantial guest RAM use.

To run the upstream proof of concept independently:

1. Check out the v86_64 repository and its build instructions. It requires
   Rust with the `wasm32-unknown-unknown` target, LLVM/Clang, Java,
   recent Node.js and a compatible `make` toolchain.
2. Fetch the matching Debian XFCE ISO from the upstream profile and stage
   it with `tools/stage-images.sh` to extract the kernel and initrd.
3. Build `libv86.js` and `v86.wasm` with `make all`.
4. Serve through `./tools/serve.mjs --port 8000 --wisp` on localhost,
   or use a dedicated HTTPS image server with byte-range and CORS support.
5. Select `debian-live-xfce`, boot the graphical session, then confirm
   `xfwm4`, `xfce4-panel`, `xfconf`, `dbus`, and a real native test
   application work together.
6. Install `xfce4-docklike-plugin` in the guest and add it to the XFCE panel.
   The same file/window lifecycle then belongs to XFCE, not
   `src/dom/desktop.ts`.

The 4.4 GB ISO is **not** copied into this repository. Cloudflare Pages
rejects files over 25 MiB; the guest must stream its ISO on demand and persist
changed disk blocks in browser storage. Avoid exposing an unrestricted Wisp
proxy on a public deployment.

Once the upstream Debian guest is validated, a leaner guest is worth building.
Alpine Linux packages XFCE4 and the Docklike plugin for x86_64, so a custom
Alpine root filesystem with Xorg, xfwm4, xfce4-panel, the Docklike plugin,
GTK3, a terminal, and a C toolchain is a reasonable candidate. Measure its
actual compressed size and boot time before adopting it; no lean image has
yet been built or booted in vibeOS.

- https://pkgs.alpinelinux.org/package/v3.23/community/x86_64/xfce4
- https://pkgs.alpinelinux.org/packages?name=xfce4-docklike-plugin

## Longer-term: native Wasm Linux

| Approach | Native C applications | Full XFCE today | Main limitation |
| --- | --- | --- | --- |
| v86_64 + Debian XFCE | Existing AMD64 Linux binaries | Upstream reports yes | CPU emulation and large guest image |
| linux-wasm by Joel Severin | Wasm-specific musl/Linux builds | Not provided by original project | Experimental process model and graphical stack |
| WasmLinux (wasmlinux-project) | BusyBox via its experimental ABI | No | NOMMU, missing `fork`/`mmap`/signals, no desktop |
| rvwasm / Plasma on the Web | Debian RISC-V binaries via JIT; Plasma shell native Wasm | KDE Plasma, not stock XFCE | Large runtime, specific Qt/graphics port |

Sources:

- https://joelseverin.github.io/linux-wasm/
- https://wasmlinux-demo.pages.dev/
- https://plasmaontheweb.com/
- https://github.com/portlandhodl/v86_64

Running ELF programs in an emulated Linux guest is practical today. Running
the complete **unmodified** XFCE4 desktop directly as Wasm modules would
require a coordinated port of GLib, GTK/GDK, Pango, Cairo, X11/Wayland,
libxfce4ui, xfconf, D-Bus and session management; it also depends on process
creation, shared memory, signals and graphics. The published WasmLinux demo
does not yet offer those requirements. Native Linux/Wasm projects are rapidly
improving, but direct XFCE compilation should be a later milestone.

## Proposed migration

1. Keep the current Astro desktop functional as the compatibility shell.
   The new Docklike component only consumes window handles and does not own
   applications. Avoid adding more permanent window manager logic.
2. Create an isolated XFCE guest prototype using upstream v86_64. Do not
   include the ISO or unbounded Wisp relay in the main Pages deployment.
   Benchmark boot-to-desktop, memory, keyboard/clipboard, pointer capture,
   screen resolution, file persistence and guest networking.
3. Provide a stable host-to-guest bridge for clipboard, shared files,
   launch requests and postMessage events. Persist the disk in
   OPFS/IndexedDB. Keep VM/display APIs behind a single interface.
4. Replace the DOM window manager and taskbar **together** with the XFCE
   display after the guest is usable. Browser-native apps can launch inside
   a Linux browser/WebKit application or use the bridge for host features.
5. Investigate a native Wasm Linux backend with the same bridge; port XFCE
   there only once GTK/X11 processes and the necessary Linux ABI are viable.

This separation lets us write native C programs immediately in the emulated
Linux guest while researching a faster Wasm-native foundation. It avoids
rewriting a fake operating-system kernel or locking new UI to the old DOM WM.

Docklike upstream reference:
https://docs.xfce.org/panel-plugins/xfce4-docklike-plugin/start

Upstream implementation examined (ignored local checkout
`.worktrees/xfce-docklike-upstream`, revision `1e9d022`):
`src/Dock.cpp` groups windows by application and switches/minimizes them;
`src/Group.cpp` manages pin state, drag order, running indicators and
window menus. These semantics informed our transitional taskbar. The
actual plugin and all its dependencies would run unchanged inside the
Linux XFCE guest.

Docklike 0.5.1 (March 2026):
https://mail.xfce.org/pipermail/xfce-announce/2026-March/001653.html
