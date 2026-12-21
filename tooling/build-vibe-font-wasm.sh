#!/usr/bin/env bash
# Builds rust/crates/vibe-font-wasm into public/vibedos-wasm/vibe-font.wasm
# (plain wasm32, zero host imports, C ABI over linear memory for glyph/metric rasterization).
#
# Usage: tooling/build-vibe-font-wasm.sh
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
target=${CARGO_TARGET_DIR:-/home/dev/.cache/vibeos-cargo-target}
out="$root/public/vibedos-wasm"
export CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-8}
mkdir -p "$out"
cd "$root/rust"

CARGO_TARGET_DIR="$target" cargo build --profile wasm-release -p vibe-font-wasm --target wasm32-unknown-unknown
cp "$target/wasm32-unknown-unknown/wasm-release/vibe_font_wasm.wasm" "$out/vibe-font.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
	wasm-opt -Oz --enable-bulk-memory "$out/vibe-font.wasm" -o "$out/vibe-font.wasm"
fi
ls -lh "$out/vibe-font.wasm"
