# vibeOS

<div align="center">
  <a href="https://www.npmjs.com/package/vibedos"><img src="https://img.shields.io/npm/v/vibedos?maxAge=3600&label=vibedos" alt="vibedos on npm" /></a>
  <a href="https://www.npmjs.com/package/@sysce/vibebox"><img src="https://img.shields.io/npm/v/@sysce/vibebox?maxAge=3600&label=%40sysce%2Fvibebox" alt="@sysce/vibebox on npm" /></a>
  <a href="https://www.npmjs.com/package/@sysce/vibeos"><img src="https://img.shields.io/npm/v/@sysce/vibeos?maxAge=3600&label=%40sysce%2Fvibeos" alt="@sysce/vibeos on npm" /></a>
  <a href="https://github.com/Fracital/vibeOS/actions/workflows/deploy-pages.yml"><img src="https://github.com/Fracital/vibeOS/actions/workflows/deploy-pages.yml/badge.svg?branch=master" alt="Deploy Cloudflare Pages" /></a>
  <a href="https://github.com/Fracital/vibeOS/issues"><img src="https://img.shields.io/github/issues/Fracital/vibeOS?style=flat&color=orange" alt="GitHub issues" /></a>
  <a href="https://github.com/Fracital/vibeOS/stargazers"><img src="https://img.shields.io/github/stars/Fracital/vibeOS?style=flat&color=orange" alt="GitHub stars" /></a>
</div>

<p align="center">
  <img src="preview/readmecover.png?raw=true" alt="vibeOS PrD running at 1080p" />
</p>
<p align="center"><em>Pictured: vibeOS PrD running at 1080p.</em></p>

---

vibeOS is a browser-native desktop environment and x86/x86-64 virtualization platform (see [docs/CLI-INSTALL.md](docs/CLI-INSTALL.md) for deployment and CLI setup). It combines an Astro static single-page app (`src/dom/`), 79 Rust crates (`rust/crates/`), compiled WebAssembly modules (`public/vibedos-wasm/`), and a native Rust CLI, daemon, and MCP server (`vibebox`).

Build and develop from a checkout with Node.js and Rust:

```sh
npm install
npm run dev
npm run check
npm run build
```

`npm run build` outputs the static site to `dist/` for Cloudflare Pages deployment.

| Prod. Codename | Description         | Status       |
| -------------- | ------------------- | ------------ |
| PrD            | Private Development | Finished     |
| PrB1           | Private Beta 1      | Finished     |
| PrB2           | Private Beta 2      | Finished     |
| PuB            | Public Beta         | Current      |
| PuPre          | Public Pre-Release  | Not in Scope |
| Pure           | Public Release      | Not in Scope |

---

## vibeDOS

vibeDOS is the x86 and x86-64 DOS and Windows virtualization engine behind vibeOS and `vibebox`.

- **Core crates**: `vibe-cpu` (CPU execution), `vibe-dev` (chipset, timers, video, storage, and audio devices), and `vibe-jit` (dynamic translation).
- **WebAssembly builds**: `public/vibedos-wasm/vibe-core.wasm` (2.8 MB) and `public/vibedos-wasm/vibe-core-mt.wasm` (2.8 MB, multithreaded).
- **Legacy engine**: TypeScript implementation in `src/dos/`, bundled by rolldown into `~/.cache/vibebox/legacy/vibedos.mjs` when running `vibebox run --engine=legacy`.
- **Guest presets**: MS-DOS 4.0 (`msdos`), MS-DOS 6.22 (`msdos622`), FreeDOS (`freedos`), FreeGEM (`freegem`), DR-DOS (`drdos`), PsychDOS (`psychdos`), CP/M-386 (`cpm386`), Windows 1.01 (`win101`) through Windows 11 (`tiny11`, including `win203`, `win30`, `win31`, `win95`, `win98`, `winme`, `winnt31`, `winnt35`, `winnt4`, `win2k`, `win2k-smp`, `winxp`, `winxp-x64`, `tiny7`, `tiny81`, `tiny10`), ReactOS (`reactos`), ELKS (`elks`), and OpenBSD (`openbsd`).
- **VDS1 snapshots**: Pre-booted guest memory and CPU states stored as `.vds.br` files under `public/vibedos-states/`.
- **Streamed disk images**: Copy-on-write `.vext.br` disk extent maps fetched on demand and cached in `~/.cache/vibeos-vpack`.
- **VLAN networking**: Guest networking runs over the relay configured in `src/dom/emulator.ts`, allowing outbound IP connections without CORS headers.

## WASM Windows and MS-DOS runtime

Alongside full-system VM presets, vibeOS compiles Windows and MS-DOS subsystems and executables directly to WebAssembly and runs real Win32 PE binaries in user space.

- **`vibe-win` and `vibe-kernel`**: Rust Windows compatibility layer and kernel compiled to `public/vibedos-wasm/vibe-native-win.wasm` (10.8 MB).
- **`nt51-*.wasm` (10 modules)**: Compiled Windows NT 5.1 applets and libraries in `public/vibedos-wasm/`, including `nt51-explorer.wasm`, `nt51-cmd.wasm`, `nt51-calc.wasm`, `nt51-ratpak.wasm`, `nt51-notepad.wasm`, `nt51-clipbrd.wasm`, `nt51-clock.wasm`, `nt51-reversi.wasm`, `nt51-winchat.wasm`, and `nt51-wasm-asm.wasm`.
- **`msdos-*.wasm` (13 modules)**: Compiled MS-DOS utilities and libraries in `public/vibedos-wasm/`, including `msdos-backup.wasm`, `msdos-emm.wasm`, `msdos-fc.wasm`, `msdos-filesys.wasm`, `msdos-inc-lib.wasm`, `msdos-join.wasm`, `msdos-kstring.wasm`, `msdos-mapdma.wasm`, `msdos-mem.wasm`, `msdos-replace.wasm`, `msdos-smartdrv.wasm`, `msdos-subst.wasm`, and `msdos-wasm-asm.wasm`.
- **`vibe-*.wasm` (63 modules total)**: Runtime, graphics, registry, PE/NE loader, and applet modules in `public/vibedos-wasm/`.
- **`vibe-exe2c`**: PE32 x86-32 to C99 to WASM static lifter in `rust/crates/vibe-exe2c`.
- **`X86HleKernel`**: User-space PE32 and PE32+ Win32 execution engine in `src/nt/x86hle/` with `eager`, `aot-first`, `background`, `first-window`, and `interp-only` JIT tiering modes.

## Packages

All three packages are published at version `0.1.0` on npmjs and `https://pm.eli.gift`.

| Package | Version | Install | Description |
| --- | --- | --- | --- |
| [`vibedos`](https://www.npmjs.com/package/vibedos) | `0.1.0` | `npm i vibedos` | vibeDOS x86/x86-64 DOS and Windows virtualization engine for WebAssembly and native hosts. |
| [`@sysce/vibebox`](https://www.npmjs.com/package/@sysce/vibebox) | `0.1.0` | `npm i -g @sysce/vibebox` | vibeBox native CLI, daemon, and MCP server launcher for running vibeOS DOS and Windows VMs. |
| [`@sysce/vibeos`](https://www.npmjs.com/package/@sysce/vibeos) | `0.1.0` | `npm i @sysce/vibeos` | vibeOS desktop and browser-native DOS/Windows virtualization platform. |

---

## Documentation

Some documentation is available inside vibeOS (under System Docs). Repository docs cover the CLI, installers, guest drivers, and driver signing.

### CLI (`vibebox`, `vibedos`, `vibeos`)

Full install and update guide: [docs/VIBEBOX_CLI.md](docs/VIBEBOX_CLI.md).

- Supports one-line installers for Linux/macOS/WSL/BSD/Git Bash (`vibedos.sh`), Windows PowerShell (`vibedos.ps1`), and Windows Command Prompt (`vibedos.cmd`) served from the deployed site root.
- Update later with `vibebox update` (`--check`, `--desktop`, `--clear-cache`, `--force`).
- `vibedos update` and `vibeos update` are aliases for the same command.

```sh
# Replace <origin> with the deployed site URL (see docs/CLI-INSTALL.md for the live URL).
curl -fsSL https://<origin>/vibebox/install.sh | sh
vibebox list
vibebox run msdos --run 2000000 --type 'dir\r' --run 20000000 --png out.png
```

On Linux, `install.sh` installs `vibebox` (plus `vibedos` and `vibeos` symlinks) to `/usr/local/bin` when writable or via `sudo`, otherwise `~/.local/bin` (pass `--prefix ~/.local` to skip `sudo`). `vibebox run msdos ... --png out.png` boots the `msdos` preset (`MS-DOS 4.0`), runs `dir`, and writes a 720x400 RGBA PNG to any writable `--png` path.

### Install the CLI

`vibebox` is the native Rust command-line runner, daemon, MCP server, and VM manager for vibeOS presets and VDS1 snapshots (installed with `vibedos` and `vibeos` aliases pointing to the same binary).

#### Published targets

As of 2026-12-21, `<origin>/vibebox/manifest.json` publishes a prebuilt archive only for `linux-x86_64` (version `0.1.0`, chunked into `vibebox.tar.xz.part-aa` and `vibebox.tar.xz.part-ab` under the 25 MiB Cloudflare Pages file limit). Prebuilt archives are not yet published for `linux-aarch64`, `darwin-arm64`, `darwin-x86_64`, `windows-x86_64`, or `windows-arm64`. See [docs/CLI-INSTALL.md](docs/CLI-INSTALL.md) for the live URL.

#### Linux x86_64 (installer script)

```sh
curl -fsSL https://<origin>/vibebox/install.sh | sh
vibebox --version
```

`https://<origin>/vibedos.sh`, `https://<origin>/vibeos.sh`, and `https://<origin>/install.sh` serve the same script. Pass installer flags after `sh -s --`, for example `--prefix ~/.local --no-service`.

#### Linux x86_64 (manual download and SHA-256 verification)

The unchunked `/vibebox/bin/linux-x86_64/vibebox.tar.xz` path returns HTTP 404; download the parts listed in `manifest.json`, verify them against `manifest.sha256`, concatenate, and extract the single `vibebox` binary:

```sh
BASE=https://<origin>/vibebox/bin/linux-x86_64
curl -fsSL "$BASE/manifest.sha256" -o manifest.sha256
curl -fsSL "$BASE/vibebox.tar.xz.part-aa" -o vibebox.tar.xz.part-aa
curl -fsSL "$BASE/vibebox.tar.xz.part-ab" -o vibebox.tar.xz.part-ab
grep '\.part-' manifest.sha256 | sha256sum -c -
cat vibebox.tar.xz.part-aa vibebox.tar.xz.part-ab > vibebox.tar.xz
grep '  vibebox.tar.xz$' manifest.sha256 | sha256sum -c -
tar -xJf vibebox.tar.xz
grep '  vibebox$' manifest.sha256 | sha256sum -c -
chmod +x vibebox
mv vibebox ~/.local/bin/vibebox
vibebox --version
```

Current manifest hashes (`https://<origin>/vibebox/manifest.json`, version `0.1.0`):

- `archiveBytes`: `26577948`, `archiveSha256`: `9d15e52d025b8b66414bc0518195ce336ce7254afdbf53c753277e5951bcc0ed`
- `binaryBytes`: `116100488`, `binarySha256`: `3b8aded12bc7809e50f94028566d8ad336c020f6c3e2b5a78dc485ea27b93fbb`
- `sourceSha256`: `8a92fb444e207c871dddbae8c392bd5058d35132123f23f762692445fc1662e5`
- `installersSha256.sh`: `00657859c0e21c24d5f032b0df33c3728e8bec14fee342332d02d1b36c39c7b8`

#### macOS, Windows, and Linux arm64

Prebuilt archives are not yet published for macOS, Windows, or `linux-aarch64`. The installer scripts (`install.sh`, `install.ps1`, `install.cmd`) fall back to building from source with `cargo` when no prebuilt archive exists for the host target. You can also build directly from a checkout:

```sh
cargo build --release --manifest-path rust/Cargo.toml -p vibe-box
```

Set `CARGO_TARGET_DIR` to reuse a build cache directory. The release binary is written to `$CARGO_TARGET_DIR/release/vibebox` when set, or `rust/target/release/vibebox` otherwise.

#### Engines and run steps

See the quick start above for the shortest path to a running guest. Pass `--engine=rust` (default), `--engine=kvm`, `--engine=native`, `--engine=legacy`, or `--engine=node` to `vibebox run`. Common steps are `--run N`, `--ms N`, `--frames N`, `--type TEXT`, `--key CHORD`, `--mouse DX,DY,B`, `--abs X,Y,B`, `--resize WxH`, `--png PATH`, and `--save PATH`. Other common commands are `vibebox service install` and `vibebox mcp`.

#### State snapshots

Run `vibebox list` to see available presets, state sizes, and attached disks. Presets reference local or remote `.vds.br` snapshots (under `public/vibedos-states/` in this repository) and streamed `.vext.br` disk extent maps (cached in `~/.cache/vibeos-vpack`). Pass a preset name (for example `msdos`, `win31`, `win95`, `win98`, `winxp`, `reactos`) or a direct path to a `.vds` or `.vds.br` file to `vibebox run`.

#### Verifying the download and related docs

Check `https://<origin>/vibebox/manifest.json` or `https://<origin>/vibebox/bin/linux-x86_64/manifest.sha256` after downloading. See [docs/CLI-INSTALL.md](docs/CLI-INSTALL.md) for the live URL and standalone steps; [docs/VIBEBOX_CLI.md](docs/VIBEBOX_CLI.md) for installer flags, environment variables, completions, and MCP configuration; [windows-drivers/INSTALL.md](windows-drivers/INSTALL.md) for guest drivers; and [tooling/driver-signing/SIGNING.md](tooling/driver-signing/SIGNING.md) for driver signing.

---

## Contributing

If you would like to contribute to vibeOS, feel free to make a Pull Request with your changes and we will take a look. If you want to join our team, get in touch.

## Bug Reports & Feedback

If you encounter a bug or problem with vibeOS, do not hesitate to open an [Issue](https://github.com/vibedivde/vibeOS/issues). If said bug is of a critical nature, please get in touch as soon as possible.

Feedback & Suggestions are welcome!

---

## Contact

The easiest way to get in touch is via Discord. Send a friend request to `ctaetcsh#8411`.

Additionally, you can email `contact@ctaetcsh.xyz`. Communications are managed by ctaetcsh under Divide.

---

## Credits

| | GitHub | Name | Title |
| --- | --- | --- | --- |
| <img src="preview/am%20i%20cool%20yet.png" width="64" alt="e9x's avatar"> | [@e9x](https://github.com/e9x) | David Reed (The Mysterious Divide) | Creator & Lead Developer |
| | [@ctaetcsh](https://github.com/ctaetcsh) | Nathan M. (ctaetcsh) | Developer, Designer & Manager |
| | [@deopdeop](https://github.com/deopdeop) | Ryan W. (LinuxTerm) | Developer |

Additionally, thank you to our Beta Testers:
```
Alfias
ShadowFr0st
IStealYourMemes
Nautica
Hat
```