#!/usr/bin/env bash
# Builds rust/crates/vibe-gdi-wasm into public/vibedos-wasm/vibe-gdi.wasm
# (plain wasm32, zero host imports, C ABI over linear memory for GDI region interval algebra).
#
# Usage: tooling/build-vibe-gdi-wasm.sh
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
target=${CARGO_TARGET_DIR:-/home/dev/.cache/vibeos-cargo-target}
out="$root/public/vibedos-wasm"
export CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-8}
mkdir -p "$out"
cd "$root/rust"

CARGO_TARGET_DIR="$target" cargo build --profile wasm-release -p vibe-gdi-wasm --target wasm32-unknown-unknown
cp "$target/wasm32-unknown-unknown/wasm-release/vibe_gdi_wasm.wasm" "$out/vibe-gdi.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
	wasm-opt -Oz --enable-bulk-memory "$out/vibe-gdi.wasm" -o "$out/vibe-gdi.wasm"
fi
ls -lh "$out/vibe-gdi.wasm"
