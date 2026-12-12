#!/usr/bin/env bash
# Installs vibeBox Native systemwide: the release binary in /usr/local/bin, the vibeBox icon in
# the hicolor theme and the desktop entry, so it shows in every user's application menu.
# The binary finds states and the TypeScript engine through the repository it was built from
# (CARGO_MANIFEST_DIR), or VIBEOS_ROOT when set.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
target="${CARGO_TARGET_DIR:-/home/dev/.cache/vibeos-cargo-target}"
bin="$target/release/vibebox"
[ -x "$bin" ] || { echo "no release build at $bin; run: cargo build --release -p vibe-box" >&2; exit 1; }
sudo install -Dm755 "$bin" /usr/local/bin/vibebox
for size in 16 32 64; do
	sudo install -Dm644 "$repo/public/vibebox-icons/VirtualBox_${size}px.png" "/usr/local/share/icons/hicolor/${size}x${size}/apps/vibebox.png"
done
sudo install -Dm644 "$here/vibebox.desktop" /usr/local/share/applications/vibebox.desktop
command -v gtk-update-icon-cache >/dev/null && sudo gtk-update-icon-cache -qtf /usr/local/share/icons/hicolor || true
command -v update-desktop-database >/dev/null && sudo update-desktop-database -q /usr/local/share/applications || true
echo "installed /usr/local/bin/vibebox and /usr/local/share/applications/vibebox.desktop"
