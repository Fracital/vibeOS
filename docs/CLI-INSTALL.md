# Install the CLI

`vibebox` is the native Rust command-line runner, daemon, MCP server, and VM manager for vibeOS presets and VDS1 snapshots (installed with `vibedos` and `vibeos` aliases pointing to the same binary).

## Quick start

```sh
holywisp add vibebox
# or run the real installer script directly:
curl -fsSL https://vibeos.fracit.al/vibebox/install.sh | sh
vibebox list
vibebox run msdos --run 2000000 --type 'dir\r' --run 20000000 --png out.png
```

On Linux, `install.sh` installs `vibebox` (plus `vibedos` and `vibeos` symlinks) to `/usr/local/bin` when writable or via `sudo`, otherwise `~/.local/bin` (pass `--prefix ~/.local` to skip `sudo`). `vibebox run msdos ... --png out.png` boots the `msdos` preset (`MS-DOS 4.0`), runs `dir`, and writes a 720x400 RGBA PNG to any writable `--png` path.

## Published targets

As of 2026-12-30, `https://vibeos.fracit.al/vibebox/manifest.json` publishes a prebuilt single archive (`vibebox.tar.xz`, 19.17 MiB, includes all 9 Windows CE presets `wince100` through `wince800`) for `linux-x86_64` (version `0.1.0`). Prebuilt archives are not yet published for `linux-aarch64`, `darwin-arm64`, `darwin-x86_64`, `windows-x86_64`, or `windows-arm64`.

## Linux x86_64 (holyWisp or installer script)

```sh
holywisp add vibebox
# or:
curl -fsSL https://vibeos.fracit.al/vibebox/install.sh | sh
vibebox --version
```

`https://vibeos.fracit.al/vibedos.sh`, `https://vibeos.fracit.al/vibeos.sh`, and `https://vibeos.fracit.al/install.sh` serve the same script. Pass installer flags after `sh -s --`, for example `--prefix ~/.local --no-service`.

## Linux x86_64 (manual download and SHA-256 verification)

Download `vibebox.tar.xz` and `manifest.sha256` from `https://vibeos.fracit.al/vibebox/bin/linux-x86_64`, verify SHA-256, and extract the single `vibebox` binary:

```sh
BASE=https://vibeos.fracit.al/vibebox/bin/linux-x86_64
curl -fsSL "$BASE/manifest.sha256" -o manifest.sha256
curl -fsSL "$BASE/vibebox.tar.xz" -o vibebox.tar.xz
grep '  vibebox.tar.xz$' manifest.sha256 | sha256sum -c -
tar -xJf vibebox.tar.xz
grep '  vibebox$' manifest.sha256 | sha256sum -c -
chmod +x vibebox
mv vibebox ~/.local/bin/vibebox
vibebox --version
```

Current manifest hashes (`https://vibeos.fracit.al/vibebox/manifest.json`, version `0.1.0`):

- `archiveBytes`: `20096780`, `archiveSha256`: `0926d96e872a60a4d364e127179b0d80f0750296739854aaef18df547115922a`
- `binaryBytes`: `79770744`, `binarySha256`: `dcbce4e22d19007787cea7a18b6cd2c7f32809a6825af981aadd430ff985aef9`
- `sourceSha256`: `b07238355c8a71cf2033fa249bf7ea760c348ecb49bd34e8fc8c6bc52ad4602e`

## macOS, Windows, and Linux arm64

Prebuilt archives are not yet published for macOS, Windows, or `linux-aarch64`. The installer scripts (`install.sh`, `install.ps1`, `install.cmd`) fall back to building from source with `cargo` when no prebuilt archive exists for the host target. You can also build directly from a checkout:

```sh
cargo build --release --manifest-path rust/Cargo.toml -p vibe-box
```

Set `CARGO_TARGET_DIR` to reuse a build cache directory. The release binary is written to `$CARGO_TARGET_DIR/release/vibebox` when set, or `rust/target/release/vibebox` otherwise.

## Engines and run steps

See the quick start above for the shortest path to a running guest. Pass `--engine=rust` (default), `--engine=kvm`, `--engine=native`, `--engine=legacy`, or `--engine=node` to `vibebox run`. Common steps are `--run N`, `--ms N`, `--frames N`, `--type TEXT`, `--key CHORD`, `--mouse DX,DY,B`, `--abs X,Y,B`, `--resize WxH`, `--png PATH`, and `--save PATH`. Other common commands are `vibebox service install` and `vibebox mcp`.

## State snapshots

Run `vibebox list` to see available presets, state sizes, and attached disks. Presets reference local or remote `.vds.br` snapshots (under `public/vibedos-states/` in this repository) and streamed `.vext.br` disk extent maps (cached in `~/.cache/vibeos-vpack`). Pass a preset name (for example `msdos`, `win31`, `win95`, `win98`, `winxp`, `reactos`) or a direct path to a `.vds` or `.vds.br` file to `vibebox run`.

## Verifying the download and related docs

Check `https://vibeos.fracit.al/vibebox/manifest.json` or `https://vibeos.fracit.al/vibebox/bin/linux-x86_64/manifest.sha256` after downloading. See [docs/VIBEBOX_CLI.md](VIBEBOX_CLI.md) for installer flags, environment variables, completions, and MCP configuration; [windows-drivers/INSTALL.md](../windows-drivers/INSTALL.md) for guest drivers; and [tooling/driver-signing/SIGNING.md](../tooling/driver-signing/SIGNING.md) for driver signing.
