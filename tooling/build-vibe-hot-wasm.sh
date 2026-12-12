#!/usr/bin/env bash
# Builds rust/crates/vibe-hot into public/vibedos-wasm/vibe-hot.wasm (plain wasm32, zero imports,
# C ABI over linear memory for Brotli decode and GDI bulk raster kernels).
#
# Usage: tooling/build-vibe-hot-wasm.sh
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
target=${CARGO_TARGET_DIR:-/home/dev/.cache/vibeos-cargo-target}
out="$root/public/vibedos-wasm"
export CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-8}
mkdir -p "$out"
cd "$root/rust"

CARGO_TARGET_DIR="$target" cargo build --release -p vibe-hot --target wasm32-unknown-unknown
cp "$target/wasm32-unknown-unknown/release/vibe_hot.wasm" "$out/vibe-hot.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
	wasm-opt -O3 --enable-bulk-memory "$out/vibe-hot.wasm" -o "$out/vibe-hot.wasm"
fi
ls -lh "$out/vibe-hot.wasm"
