#!/usr/bin/env bash
# Builds rust/crates/vibe-surface-wasm into public/vibedos-wasm/vibe-surface.wasm
# (wasm32 + SIMD128, zero host imports, C ABI over linear memory for DIBSection,
# surface blit, and layered window composition).
#
# Usage: tooling/build-vibe-surface-wasm.sh
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
target=${CARGO_TARGET_DIR:-/home/dev/.cache/vibeos-cargo-target-wasm}
out="$root/public/vibedos-wasm"
export CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-8}
mkdir -p "$out"
cd "$root/rust"

RUSTFLAGS="-C target-feature=+simd128" \
	CARGO_TARGET_DIR="$target" \
	cargo build --profile wasm-release -p vibe-surface-wasm --target wasm32-unknown-unknown
cp "$target/wasm32-unknown-unknown/wasm-release/vibe_surface_wasm.wasm" "$out/vibe-surface.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
	wasm-opt -O3 --enable-bulk-memory --enable-simd "$out/vibe-surface.wasm" -o "$out/vibe-surface.wasm"
fi
ls -lh "$out/vibe-surface.wasm"
