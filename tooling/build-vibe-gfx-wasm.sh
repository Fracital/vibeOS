#!/usr/bin/env bash
# Builds rust/crates/vibe-gfx-wasm into public/vibedos-wasm/vibe-gfx.wasm
# (plain wasm32, zero host imports, C ABI over linear memory for mat4 math,
# software 3D triangle/line rasterization, and D2D fill/line/blend).
#
# Usage: tooling/build-vibe-gfx-wasm.sh
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
target=${CARGO_TARGET_DIR:-/home/dev/.cache/vibeos-cargo-target}
out="$root/public/vibedos-wasm"
export CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-4}
mkdir -p "$out"
cd "$root/rust"

CARGO_TARGET_DIR="$target" cargo build --profile wasm-release -p vibe-gfx-wasm --target wasm32-unknown-unknown
cp "$target/wasm32-unknown-unknown/wasm-release/vibe_gfx_wasm.wasm" "$out/vibe-gfx.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
	wasm-opt -Oz --enable-bulk-memory "$out/vibe-gfx.wasm" -o "$out/vibe-gfx.wasm"
fi
ls -lh "$out/vibe-gfx.wasm"
