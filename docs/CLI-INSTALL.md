# Install the CLI

`vibebox` is the native Rust command-line runner, daemon, MCP server, and VM manager for vibeOS presets and VDS1 snapshots (installed with `vibedos` and `vibeos` aliases pointing to the same binary).

## Quick start

```sh
curl -fsSL https://vibeos.fracit.al/vibebox/install.sh | sh
vibebox list
vibebox run msdos --run 2000000 --type 'dir\r' --run 20000000 --png out.png
```

On Linux, `install.sh` installs `vibebox` (plus `vibedos` and `vibeos` symlinks) to `/usr/local/bin` when writable or via `sudo`, otherwise `~/.local/bin` (pass `--prefix ~/.local` to skip `sudo`). `vibebox run msdos ... --png out.png` boots the `msdos` preset (`MS-DOS 4.0`), runs `dir`, and writes a 720x400 RGBA PNG to any writable `--png` path.

## Published targets

As of 2026-12-21, `https://vibeos.fracit.al/vibebox/manifest.json` publishes a prebuilt archive only for `linux-x86_64` (version `0.1.0`, chunked into `vibebox.tar.xz.part-aa` and `vibebox.tar.xz.part-ab` under the 25 MiB Cloudflare Pages file limit). Prebuilt archives are not yet published for `linux-aarch64`, `darwin-arm64`, `darwin-x86_64`, `windows-x86_64`, or `windows-arm64`.

## Linux x86_64 (installer script)

```sh
curl -fsSL https://vibeos.fracit.al/vibebox/install.sh | sh
vibebox --version
```

`https://vibeos.fracit.al/vibedos.sh`, `https://vibeos.fracit.al/vibeos.sh`, and `https://vibeos.fracit.al/install.sh` serve the same script. Pass installer flags after `sh -s --`, for example `--prefix ~/.local --no-service`.

## Linux x86_64 (manual download and SHA-256 verification)

The unchunked `/vibebox/bin/linux-x86_64/vibebox.tar.xz` path returns HTTP 404; download the parts listed in `manifest.json`, verify them against `manifest.sha256`, concatenate, and extract the single `vibebox` binary:

```sh
BASE=https://vibeos.fracit.al/vibebox/bin/linux-x86_64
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

Current manifest hashes (`https://vibeos.fracit.al/vibebox/manifest.json`, version `0.1.0`):

- `archiveBytes`: `26577948`, `archiveSha256`: `9d15e52d025b8b66414bc0518195ce336ce7254afdbf53c753277e5951bcc0ed`
- `binaryBytes`: `116100488`, `binarySha256`: `3b8aded12bc7809e50f94028566d8ad336c020f6c3e2b5a78dc485ea27b93fbb`
- `sourceSha256`: `8a92fb444e207c871dddbae8c392bd5058d35132123f23f762692445fc1662e5`
- `installersSha256.sh`: `00657859c0e21c24d5f032b0df33c3728e8bec14fee342332d02d1b36c39c7b8`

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
