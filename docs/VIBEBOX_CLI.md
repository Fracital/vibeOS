# Installing the vibebox CLI

`vibebox` (also installed as the `vibeos` symlink) runs vibeDOS machines on the Rust engine (`vibe-dev` + `vibe-jit`), the embedded V8 legacy engine (`--engine=legacy`), the headless multi-VM daemon (`vibebox daemon`), the MCP stdio server (`vibebox mcp`), and the vibeNative desktop (`vibeos` / `vibebox desktop`).

## One-line install

Install on Linux or macOS with POSIX `/bin/sh`:

```sh
curl -fsSL https://vibeos.fracit.al/vibebox/install.sh | sh
```

Two root aliases serve the identical installer script:

```sh
curl -fsSL https://vibeos.fracit.al/vibebox.sh | sh
curl -fsSL https://vibeos.fracit.al/install.sh | sh
```

Pass flags after `sh -s --`:

```sh
curl -fsSL https://vibeos.fracit.al/vibebox/install.sh | sh -s -- --prefix ~/.local --no-service
```

## What the installer does

1. Detects the host OS (`Linux`, `Darwin`) and CPU architecture (`x86_64`/`amd64`, `aarch64`/`arm64`).
2. Fetches `/vibebox/bin/<os>-<arch>/manifest.sha256` from `https://vibeos.fracit.al/vibebox` (rejecting HTML single-page fallback responses when a target directory has not been published yet).
3. Downloads `/vibebox/bin/<os>-<arch>/vibebox.tar.xz` (or reassembles `vibebox.tar.xz.part-*` chunks in manifest order, verifying each chunk's SHA-256), verifies the archive SHA-256 with `sha256sum` (Linux), `shasum -a 256` (macOS), or `openssl dgst -sha256`, extracts `vibebox`, and verifies the extracted binary SHA-256.
4. When no prebuilt archive exists for `<os>-<arch>` (such as `darwin-arm64`, `darwin-x86_64`, or `linux-aarch64` before cross-built archives are staged), clones `https://github.com/Fracital/vibeOS.git` with `--depth 1` and compiles `cargo build --release --manifest-path rust/Cargo.toml -p vibe-box`.
5. Installs `vibebox` and the `vibeos -> vibebox` symlink atomically (temporary file + `mv -f`, preventing `ETXTBSY` if `vibebox daemon` is already running) into `/usr/local/bin` when writable or via `sudo` on an interactive terminal, otherwise into `~/.local/bin` with `PATH` instructions.
6. Runs `vibebox --version`, `vibebox --help`, and `vibebox list` smoke checks, then registers the userspace daemon via `vibebox service install` unless `--no-service` or `VIBEBOX_NO_SERVICE=1` is set.

## Installer flags and environment variables

| Flag | Environment variable | Default | Purpose |
| --- | --- | --- | --- |
| `--dir <DIR>` | `VIBEBOX_INSTALL_DIR` | auto (`/usr/local/bin` or `~/.local/bin`) | Install `vibebox` and `vibeos` directly into `DIR` |
| `--prefix <PREFIX>` | `VIBEBOX_PREFIX` | unset | Install binaries into `<PREFIX>/bin` |
| `--base-url <URL>` | `VIBEBOX_BASE_URL` | `https://vibeos.fracit.al/vibebox` | Override the static host URL (accepts either `<site>` or `<site>/vibebox`) |
| `--no-service` | `VIBEBOX_NO_SERVICE=1` | `auto` | Skip `vibebox service install` |
| `--service` | unset | `auto` | Fail the install if `vibebox service install` cannot register autostart |
| `--from-source` | `VIBEBOX_FROM_SOURCE=1` | `0` | Skip prebuilt download and compile from git with `cargo` |
| `--no-source-fallback` | unset | fallback enabled | Exit with an error instead of compiling when no prebuilt archive exists |
| `--no-symlink` | unset | symlink enabled | Install `vibebox` without creating the `vibeos` symlink |
| `--repo <GIT_URL>` | `VIBEBOX_GIT_URL` | `https://github.com/Fracital/vibeOS.git` | Override the git repository used by `--from-source` and source fallback |

## Staging prebuilt binaries for Cloudflare Pages

Cloudflare Pages and Cloudflare Workers Static Assets enforce a 25 MiB per-file limit (`tooling/check-build.mjs`, `tooling/deploy.mjs`). `tooling/stage-vibebox-cli.mjs` packages the release binary into `public/vibebox/`:

```sh
CARGO_TARGET_DIR=/home/dev/.cache/vibeos-cargo-target cargo build --release --manifest-path rust/Cargo.toml -p vibe-box
node tooling/stage-vibebox-cli.mjs
```

To stage a cross-built binary for another platform without overwriting existing targets:

```sh
node tooling/stage-vibebox-cli.mjs --target darwin-arm64 --bin /path/to/darwin-arm64/vibebox
node tooling/stage-vibebox-cli.mjs --target linux-aarch64 --bin /path/to/linux-aarch64/vibebox
```

What `tooling/stage-vibebox-cli.mjs` writes:

- `public/vibebox/install.sh` (plus byte-identical copies at `public/vibebox.sh` and `public/install.sh`)
- `public/vibebox/manifest.json` (version, installer SHA-256, per-target sizes and SHA-256 digests)
- `public/vibebox/bin/linux-x86_64/vibebox.tar.xz` (`strip --strip-unneeded` reduces the 97 MiB release ELF to 75.03 MiB; `xz -9` compresses the deterministic tar archive to 18.91 MiB, below the 20 MiB single-file threshold and 25 MiB Pages cap)
- `public/vibebox/bin/linux-x86_64/manifest.sha256` (`sha256sum`-compatible digests for `vibebox.tar.xz`, any `vibebox.tar.xz.part-*` chunks when an archive exceeds 20 MiB, and the extracted `vibebox` binary)

On every run `tooling/stage-vibebox-cli.mjs` also checks `sh -n` and `dash -n` on `public/vibebox/install.sh`, confirms every file under `public/vibebox/` is below 25 MiB, and runs `estrogen` plus `tooling/leak-gate.mjs` on a scratch build containing the staged files.

## Daemon service and MCP server

Once installed, verify presets and daemon status:

```sh
vibebox --version
vibebox list
vibebox service status
```

Register `vibebox mcp` in an MCP client configuration (`~/.gemini/config/mcp_config.json` or Claude Desktop):

```json
{
  "mcpServers": {
    "vibebox": {
      "command": "vibebox",
      "args": ["mcp"]
    }
  }
}
```
