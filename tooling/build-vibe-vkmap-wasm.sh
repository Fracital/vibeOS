#!/usr/bin/env bash
# Builds rust/crates/vibe-vkmap-wasm into public/vibedos-wasm/vibe-vkmap.wasm
# (plain wasm32, zero host imports, C ABI for Win32 US-QWERTY key mapping).
#
# Usage: tooling/build-vibe-vkmap-wasm.sh
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
target=${CARGO_TARGET_DIR:-/home/dev/.cache/vibeos-cargo-target}
out="$root/public/vibedos-wasm"
export CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-8}
mkdir -p "$out"
cd "$root/rust"

CARGO_TARGET_DIR="$target" cargo build --profile wasm-release -p vibe-vkmap-wasm --target wasm32-unknown-unknown
cp "$target/wasm32-unknown-unknown/wasm-release/vibe_vkmap_wasm.wasm" "$out/vibe-vkmap.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
	wasm-opt -Oz --enable-bulk-memory "$out/vibe-vkmap.wasm" -o "$out/vibe-vkmap.wasm"
fi
ls -lh "$out/vibe-vkmap.wasm"
