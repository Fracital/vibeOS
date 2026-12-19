# Installing the vibeDOS, vibeOS, and vibebox CLIs

One command installs `vibedos` (vibeDOS CLI), `vibeos` (vibeOS desktop CLI), and `vibebox` (daemon, MCP server, and VM manager) from `https://vibeos.fracit.al`:

## One-line install

### macOS, Linux, WSL, BSD, and Windows Git Bash / MSYS2 / Cygwin (`/bin/sh`)

```sh
# Install via any equivalent URL (all three install vibebox, vibedos, and vibeos):
curl -fsSL https://vibeos.fracit.al/vibedos.sh | sh
curl -fsSL https://vibeos.fracit.al/vibeos.sh | sh
curl -fsSL https://vibeos.fracit.al/install.sh | sh
```

Pass installer flags after `sh -s --`:

```sh
curl -fsSL https://vibeos.fracit.al/vibedos.sh | sh -s -- --prefix ~/.local --no-service
```

### Windows PowerShell (Windows 10/11 PowerShell 5.1 & PowerShell 7+)

```powershell
# vibeDOS CLI
irm https://vibeos.fracit.al/vibedos.ps1 | iex

# vibeOS CLI (installs the exact same suite: vibedos.exe, vibeos.exe, vibebox.exe)
irm https://vibeos.fracit.al/vibeos.ps1 | iex
```

With parameters (download and run):

```powershell
& ([scriptblock]::Create((irm https://vibeos.fracit.al/install.ps1))) -NoService -Dir "$env:LOCALAPPDATA\vibeos\bin"
```

### Windows Command Prompt (`cmd.exe`)

```bat
curl -fsSL https://vibeos.fracit.al/vibedos.cmd -o "%TEMP%\vibe.cmd" && "%TEMP%\vibe.cmd"
```

## Available commands after install

Once installed, all three commands run from the same native binary:

- `vibedos list` / `vibedos <preset> --ms 2000 --png out.png`: run vibeDOS VMs directly (passing a preset name like `vibedos winxp --ms 2000` dispatches straight into `run`).
- `vibeos`: launch the full vibeNative desktop (`vibeos --help` for flags).
- `vibebox`: run the VM manager GUI, `vibebox daemon`, `vibebox mcp`, `vibebox service <install|uninstall|status|start|stop>`, and `vibebox update` (`upgrade` alias).

## Updating installed CLIs

`vibebox update`, `vibedos update`, and `vibeos update` check `${base_url}/manifest.json`, compare the running binary's SHA-256 against `targets["<os>-<arch>"].binarySha256`, re-run the installer into the current install directory, clear `~/.cache/vibebox/ui` so fresh embedded icons and fonts extract on next launch, and restart the daemon service when running:

```sh
vibebox update --check      # check without installing
vibebox update              # download, verify, reinstall, and refresh UI assets
vibebox update --force      # reinstall even when SHA-256 already matches
vibebox update --clear-cache # also clear cached snapshots and extent packs
```

Additional flags: `--base-url <URL>`, `--no-service`, and `--no-desktop` (Linux `.desktop` shortcuts).

## What the installers do

1. Detect the host OS and CPU architecture (`darwin-arm64` including Rosetta 2 detection on Apple Silicon, `darwin-x86_64`, `linux-x86_64`, `linux-aarch64`, `windows-x86_64`, `windows-arm64`, `freebsd-*`, `openbsd-*`, `netbsd-*`, and WSL).
2. Fetch `/vibebox/bin/<os>-<arch>/manifest.sha256` from `https://vibeos.fracit.al/vibebox` (rejecting HTML single-page fallback responses when a target archive has not been published yet).
3. Download `/vibebox/bin/<os>-<arch>/vibebox.tar.xz` (POSIX) or `vibebox.zip` (Windows), reassembling chunked `.part-*` segments when present and verifying every SHA-256 checksum (`sha256sum`, `shasum -a 256`, `sha256 -q`, `openssl`, or `Get-FileHash`).
4. When no prebuilt archive exists for `<os>-<arch>`, shallow-clone `https://github.com/Fracital/vibeOS.git` (`--depth 1`) and build `cargo build --release --manifest-path rust/Cargo.toml -p vibe-box`, printing platform package-manager hints if build tools are missing.
5. Atomically install `vibebox` plus `vibedos` and `vibeos` links (POSIX symlinks in `/usr/local/bin` or `~/.local/bin`; `.exe` copies in `%LOCALAPPDATA%\vibeos\bin` plus User `PATH` registration on Windows).
6. Verify `--version` and `list` across `vibebox`, `vibedos`, and `vibeos`, then register userspace daemon autostart via `vibebox service install` unless `--no-service` / `-NoService` is set.

## Installer flags and environment variables

| POSIX flag | PowerShell flag | Environment variable | Default | Purpose |
| --- | --- | --- | --- | --- |
| `--dir <DIR>` | `-Dir <DIR>` | `VIBEBOX_INSTALL_DIR` / `VIBEDOS_INSTALL_DIR` / `VIBEOS_INSTALL_DIR` | auto | Install binaries directly into `DIR` |
| `--prefix <PREFIX>` | `-Prefix <PREFIX>` | `VIBEBOX_PREFIX` / `VIBEDOS_PREFIX` / `VIBEOS_PREFIX` | unset | Install binaries into `<PREFIX>/bin` |
| `--base-url <URL>` | `-BaseUrl <URL>` | `VIBEBOX_BASE_URL` / `VIBEDOS_BASE_URL` / `VIBEOS_BASE_URL` | `https://vibeos.fracit.al/vibebox` | Override download base URL |
| `--no-service` | `-NoService` | `VIBEBOX_NO_SERVICE=1` / `VIBEDOS_NO_SERVICE=1` | `auto` | Skip `vibebox service install` |
| `--service` | `-Service` | unset | `auto` | Fail if `vibebox service install` fails |
| `--from-source` | `-FromSource` | `VIBEBOX_FROM_SOURCE=1` / `VIBEDOS_FROM_SOURCE=1` | `0` | Build from git via `cargo` |
| `--no-source-fallback` | `-NoSourceFallback` | unset | fallback enabled | Fail if no prebuilt archive exists |
| `--no-symlink` | `-NoSymlink` | unset | links enabled | Install `vibebox` without `vibedos` or `vibeos` |
| `--repo <GIT_URL>` | `-Repo <GIT_URL>` | `VIBEBOX_GIT_URL` / `VIBEDOS_GIT_URL` / `VIBEOS_GIT_URL` | `https://github.com/Fracital/vibeOS.git` | Git URL for source builds |
| `--uninstall` | `-Uninstall` | unset | off | Remove installed binaries and service autostart |

## Staging prebuilt binaries for Cloudflare Pages

Cloudflare Pages and Cloudflare Workers Static Assets enforce a 25 MiB per-file limit (`tooling/check-build.mjs`, `tooling/deploy.mjs`). `tooling/stage-vibebox-cli.mjs` packages release binaries and syncs all `.sh`, `.ps1`, and `.cmd` installer aliases:

```sh
CARGO_TARGET_DIR=/home/dev/.cache/vibeos-cargo-target cargo build --release --manifest-path rust/Cargo.toml -p vibe-box
node tooling/stage-vibebox-cli.mjs
```

Stage cross-built binaries for additional targets without overwriting existing targets:

```sh
node tooling/stage-vibebox-cli.mjs --target darwin-arm64 --bin /path/to/darwin-arm64/vibebox
node tooling/stage-vibebox-cli.mjs --target windows-x86_64 --bin /path/to/windows-x86_64/vibebox.exe
node tooling/stage-vibebox-cli.mjs --target linux-aarch64 --bin /path/to/linux-aarch64/vibebox
```

`tooling/stage-vibebox-cli.mjs` also validates `sh -n` and `dash -n` on `.sh`, brace/token checks on `.ps1`, batch header checks on `.cmd`, verifies all files are below 25 MiB, and runs `estrogen` plus `tooling/leak-gate.mjs` over a scratch build.

## Updating

Check for or install updates across `vibebox`, `vibedos`, `vibeos`, embedded UI assets, and Linux `.desktop` entries:

```sh
vibebox update --check      # compare local binary SHA-256 against remote manifest.json
vibebox update              # update binaries, refresh daemon service, icons, and .desktop entries
vibebox update --desktop    # refresh Linux .desktop shortcuts and icons without network access
vibebox update --clear-cache # also clear cached snapshots and extent packs after updating
```

`vibedos update` and `vibeos update` are aliases for the same command.

## Shell tab completions

Install bash, zsh, and fish completions for `vibebox`, `vibedos`, and `vibeos` (subcommands, presets, engines, and flags):

```sh
vibebox completions --install
```

Or print a script for one shell:

```sh
vibebox completions bash
vibebox completions zsh
vibebox completions fish
```

## Daemon service and MCP server

Once installed, verify presets and daemon status:

```sh
vibedos list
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
