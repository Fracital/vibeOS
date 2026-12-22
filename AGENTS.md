# AGENTS.md

Rules for anyone, human or agent, working in the vibeOS repository. Read this file and
STYLE.md before changing anything. When a rule here conflicts with a tool default, this file wins.

## Git policy

- Never commit, amend, rebase, tag, push, or open a pull request without explicit authorization
  from the maintainer in the current conversation. "Fix X" is not authorization to commit.
  Authorization for one commit does not carry over to the next.
- Leave the working tree for the maintainer to review. Report what changed and stop.
- Never rewrite history on `master`.
- No `Co-Authored-By` or other AI attribution trailers in commit messages. Commits carry the
  maintainer's identity only.

## Writing rules

- No em dashes anywhere: not in code, comments, documentation, commit messages, or chat
  replies. Use a comma, a period, a colon, or parentheses instead. The same goes for en dashes
  used as punctuation.
- Do not edit `README.md`. It is maintained by hand, and the Credits section in particular is
  the maintainer's to curate. If something needs documenting, say so in your reply and let the
  maintainer decide where it goes.
- Third-party attribution lives next to the vendored code (for example `scripts/v86/LICENSE`
  and `scripts/net/LICENSE`), never in `README.md`.

## How the project is built

- Astro builds a static single-page app. Install with `npm install`, develop with `npm run dev`,
  validate with `npm run check`, and produce a Cloudflare Pages build using `npm run build`
  (output directory: `dist/`). `src/pages/index.astro` is the single HTML application entry.
- The active desktop is native HTML and CSS in `src/dom/`, built as a typed ES module by Astro.
  `tsconfig.dom.json` runs strict TypeScript checking. `src/dom/desktop.ts` owns the window
  manager, menu, wallpaper, clock and sizing; `src/dom/apps.ts` implements desktop apps;
  `src/dom/browser.ts` and `src/dom/emulator.ts` integrate the vendored proxy and v86.
  The CSS lives beside these source files.
- `src/desktop/*.ts` and `tsconfig.desktop.json` contain a compatibility copy of the
  historical canvas desktop for reference. These files are no longer the production entry.
  The detached `.worktrees/original` also holds the untouched JavaScript original.
- The three vendored browser transport and emulator libraries load in `src/pages/index.astro`
  before the native desktop module. Keep them available at their historic static URLs.
- `public/` exposes historic static URL paths using symlinks to `tango/`, `appfiles/`,
  `scripts/net/`, `scripts/stomp/`, and `scripts/v86/`. Astro copies them into `dist/`.
  Keep references root-relative so they also work on nested SPA routes.
- The desktop uses actual DOM elements for the panel, applications menu, windows, app content,
  controls, selections and input. Do not introduce a canvas desktop or a second parallel shell.
  Use the native `DesktopAPI` in `src/dom/types.ts` to open apps and windows.
- Keep window dimensions, taskbar, title bars, menus, fonts, wallpaper scaling, interactions and
  content close to the original. Check the original visually and functionally before redesigning
  controls, and avoid new features that displace existing controls.
- HTML or third-party web apps run in an iframe through `DesktopAPI.openWebApp` and live under
  `appfiles/`. Keep their upstream code as is apart from the smallest fix needed; vibeOS
  specific tweaks go in a clearly commented block.
- Windows must fit inside the desktop, including on small viewports. The taskbar is 26px and
  the title bar is 30px. Preserve keyboard input, browser clipboard behavior, selection, resize,
  focus, scroll and unsaved editor close confirmation.

## Vendored code

- `scripts/v86/` holds the v86 emulator build, BIOS files and small disk images from
  https://copy.sh/v86/ (BSD 2-Clause). `scripts/net/` holds libcurl.js (LGPL v3). Do not edit
  these files. Update them by replacing them with a newer upstream build and say which version.
- `scripts/stomp/` holds the Stomp web proxy (GPL-3.0), copied from the `dist/` folder of the
  npm package `@sysce/stomp` (built from https://github.com/Fracital/powerMouse; `SOURCE`
  names the package version and the commit it was built from), and
  `scripts/stomp/epoxy/` the patched epoxy transport it uses (AGPL-3.0, `UPSTREAM` lists the
  revisions and patches). Same rule: replace, never edit. `src/dom/browser.ts` integrates
  Stomp, using the public wisp relay; proxied webviews must also use the transport.
  Stomp's same-origin mode is not a security
  boundary between a proxied page and the desktop.
- Larger systems are not vendored. They stream from `i.copy.sh` through the wisp relay
  because copy.sh sends no CORS headers. `src/dom/emulator.ts` owns the relay configuration.
- Guest networking in the emulator uses the same relay as a wisp network backend
  (`network_relay_url` in `src/dom/emulator.ts`). The emulator connects to
  destination IP addresses, not hostnames, so the relay must run with `allow_direct_ip`
  enabled or every outbound connection is closed with wisp reason 0x48.
- Keep the repository deployable on Cloudflare Pages: no single file over 25 MiB and well
  under 20,000 files.

## Testing

- Run `npm run build` to compile the desktop, build the Astro site and compare static assets
  by SHA-256. Use `npm run dev` to serve the desktop. The emulator and proxy require an HTTP
  server; the proxy service worker requires a secure context (localhost or HTTPS).
- For side-by-side parity, the old app lives in `.worktrees/original` at commit `81fde71`.
  Serve the original on port 4322 and the Astro app on port 4321, then run
  `node tooling/parity-browser.mjs` to compare the desktop and open representative apps.
  The comparison script recognizes the legacy canvas and native DOM implementations.
- After changing anything in `src/dom/`, open at least one window, one game and the
  emulator and check the browser console. Validate a narrow and a wide viewport.
- Do not add further dependencies, build tooling, or test frameworks without asking first.

## Never build fake apps

- Never build, mock, stub, or invent a fake app, fake shell, fake desktop, fake
  viewport, or placeholder UI for any program (Roblox Player, Roblox Studio,
  Windows apps, IDEs, browsers, or anything else).
- Always execute the real binary through the real guest OS or real
  compatibility layer (`vibe-win` / `vibe-kernel` / `vibebox` PE execution).
- If a real binary is not staged or hits missing DLLs/imports/APIs, report the
  exact missing binary or exact missing DLLs/imports and fix the real
  compatibility layer instead of fabricating a substitute.
- When delegating to subagents, state this rule explicitly in every brief.

## vibeBox Native as the test harness

Agents run vibeDOS machines with `vibebox run` (rust/crates/vibe-box) instead of the Node
scripts. One binary runs both engines on the same snapshot and steps: `--engine=rust` (vibe-dev
on vibe-cpu, the default) and `--engine=legacy` (the TypeScript engine in src/dos, bundled by
rolldown and run in an embedded V8 isolate). `--engine=node` keeps the old Node path for
comparison only.

Build: `CARGO_TARGET_DIR=/home/dev/.cache/vibeos-cargo-target cargo build --release -p vibe-box`
in `rust/`; the binary is `/home/dev/.cache/vibeos-cargo-target/release/vibebox`. The first
legacy run bundles src/dos into `~/.cache/vibebox/legacy/vibedos.mjs` (about 0.6 s); later
runs rebuild only when a bundled source is newer.

Measured on devbox 2026-12-11 (load average 5 to 8, three rotated rounds), command to first
PNG: msdos 14 ms rust, 95 ms legacy, 446 ms node; winxp 46 ms rust, 328 ms legacy, 1073 ms node.
The legacy engine runs the TypeScript code 5 to 25 percent faster than node (msdos 19.9 against
16.0 MIPS, winxp 10.6 against 10.1).

```
vibebox list                                  # presets, states and disks
vibebox run msdos --run 2000000 --type 'dir\r' --run 20000000 --png out.png
vibebox run --engine=legacy winxp --ms 5000 --png xp.png
vibebox run --window winxp                    # GTK4 window, keyboard and mouse, F12 perf overlay
vibebox run --window --html-ui winxp          # the VM window chrome drawn by vibe-html
vibebox ui all --diff                         # vibeBox UI scenes against browser references
```

Steps run in order: `--run N` (instructions), `--ms N` (real time), `--frames N` (60 Hz frames
with render timing), `--type TEXT` (`\r` is Enter), `--png PATH`, `--save PATH` (VDS1 snapshot,
legacy engine). Options:

- `--disk N=img`, `--vext PATH|URL|none`, `--cpus N`: presets set these; streamed disks read
  packs from `~/.cache/vibeos-vpack`.
- `--breakpoint 0xADDR`: stop when ip reaches ADDR and print the registers; on a terminal,
  `c` continue, `s` step, `r [N]` rewind, `w PATH` save, `p PATH` png, `d` delete, `q` stop.
- `--rewind`: a checkpoint every 5 s that keeps only the changed 4 KiB pages of the snapshot
  (18.9 MB against a 111 MB base on Windows XP); a crash rewinds to the newest one. Legacy
  engine only until vibe-dev can save a running machine.
- `--trace-dll NAME`: log every guest kernel HLE call (src/dos/guestKernelHle.ts) whose
  `module.dll!Export` name contains NAME, with its arguments, and the per-trap counts at the end.
- `--diff`: restore the snapshot on both engines, run them in 100,000-instruction slices and
  report the first CPU state and frame divergence, with MIPS for each.
- `--screenshot-diff DIR`: compare every `--png` with `DIR/<same name>` (the first run saves it).
- `--perf`: FPS, MIPS, render time and RSS once a second, the V8 heap for the legacy engine.

### MCP-first and CLI-first dev, testing, and live kernel HMR

Drive all future development, testing, visual verification, bugcheck catching, and live kernel
iteration through the **`vibebox` MCP server** (`vibebox mcp` backed by the `vibebox daemon`
userspace service on `$XDG_RUNTIME_DIR/vibebox/vibebox.sock`, configured in
`~/.gemini/config/mcp_config.json`), falling back to `/usr/local/bin/vibebox` (symlinked as
`vibeos`) only when MCP tools are unavailable. Do not spin up or drive a website or browser dev
server for development or testing:

```
vibebox service install|status|start|stop|uninstall  # userspace daemon autostart (systemd/launchd/Windows)
vibebox daemon [--socket PATH]                       # headless multi-VM daemon (Unix socket / Named Pipe)
vibebox mcp [--socket PATH]                          # native MCP JSON-RPC 2.0 server over stdio (32 tools)
vibebox test [all|rust|win|kernel|jit|dev|hot|ts|ui] # run Rust, TS, and UI test suites from the CLI
vibebox hmr <preset> [--window] [--engine=rust|legacy] [--wasm]  # live kernel hot reload
vibebox watch [--wasm] [--hot] [--core] [--once]     # watch rust/crates/ and rebuild WASM on save
vibeos --hot                                         # vibeNative desktop with live CSS/JS/WASM HMR
```

When using the `vibebox` MCP server:
- VMs default to headless (`window=false`) and keep ephemeral snapshots/screenshots strictly under
  `~/.cache/vibebox/snapshots/ephemeral/` (never `/tmp` tmpfs). Always call `vm_destroy`
  (`delete_snapshots=true` by default) when done so local files are disposed cleanly.
- Use `instance_spawn(tree_path)` and `instance_hot_rebuild(instance_id)` to build and test
  patches in an isolated agent-owned worktree daemon with structured `cargo --message-format=json`
  diagnostics and live snapshot handoff.
- Use `ssh host-bench` (second Ryzen 9 7950X, keep runs under 12G RAM) for heavy parallel `.vds`
  snapshot builds and emulator runs.

Every layer of vibeOS supports live hot updating without losing guest state:

1. **Rust engine & kernel (`vibebox run --hot <preset>` / `vibebox hmr <preset>`)**:
   Polls `rust/crates/{vibe-dev,vibe-cpu,vibe-jit,vibe-win,vibe-kernel,vibe-hot,vibe-box}/src/**`
   every 300 ms (both headless and `--window`). On a change it saves the live Rust machine state
   to `~/.cache/vibebox/hot/live-<pid>.vds`, runs `cargo build -p vibe-box` with
   `CARGO_TARGET_DIR=/home/dev/.cache/vibeos-cargo-target`, and atomically swaps into the new
   binary via `exec()` with `--restore-hot <path>` so the guest resumes from the exact live
   snapshot. A compile error prints diagnostics and keeps the running VM alive.
2. **Legacy TS engine (`vibebox run --engine=legacy --hot <preset>`)**:
   Watches `src/dos/` and `legacy/engine.ts` every 300 ms, saves the running machine, rebuilds the
   bundle, starts a fresh V8 isolate, and restores the machine (about 340 ms save, 350 ms bundle,
   280 ms restore on Windows XP). A bundle or load error keeps the old engine running.
3. **vibeNative desktop (`vibeos --hot` / `vibebox desktop --hot`)**:
   Watches `src/dom/`, `src/nt/`, `src/vgtk/`, `rust/crates/vibe-box/native/`, and
   `public/vibedos-wasm/*.wasm` every 300 ms. CSS-only edits hot-inject into `vibe-html` without
   restarting V8; WASM edits invoke `globalThis.__vibeNativeWasmHotReload(filename)` in place;
   JS/TS edits re-bundle via rolldown and reload the runtime while keeping the GTK window open.
4. **Web browser (`npm run dev` + `vibebox watch --wasm`)**:
   `tooling/vite-kernel-hmr.mjs` (wired into `astro.config.mjs`) watches `public/vibedos-wasm/*.wasm`,
   `src/dos/**/*.ts`, and `src/nt/**/*.ts`. When `vibe-hot.wasm` rebuilds, `src/dos/kernelHmr.ts`
   and `src/dos/vibeHot.ts` (`reloadVibeHot`) hot-swap the `WebAssembly.Instance` in place with
   zero page reload. When `vibe-core.wasm` or `src/dos/` changes, `KernelHmrController` runs an
   in-memory VDS1 save, worker reload, and restore on active VM sessions while CSS updates pass
   through standard Vite CSS HMR.
