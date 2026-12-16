#!/usr/bin/env bash
# Builds rust/crates/vibe-edge-wasm into public/vibedos-wasm/vibe-edge.wasm
# (plain wasm32, zero host imports, length-prefixed UTF-8 JSON C ABI).
#
# Usage: tooling/build-vibe-edge-wasm.sh
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
target=${CARGO_TARGET_DIR:-/home/dev/.cache/vibeos-cargo-target}
out="$root/public/vibedos-wasm"
export CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-8}
mkdir -p "$out"
cd "$root/rust"

CARGO_TARGET_DIR="$target" cargo build --release -p vibe-edge-wasm --target wasm32-unknown-unknown
cp "$target/wasm32-unknown-unknown/release/vibe_edge_wasm.wasm" "$out/vibe-edge.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
	wasm-opt -Oz --enable-bulk-memory "$out/vibe-edge.wasm" -o "$out/vibe-edge.wasm"
fi
ls -lh "$out/vibe-edge.wasm"
