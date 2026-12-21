#!/usr/bin/env bash
# Builds rust/crates/vibe-pe-wasm into public/vibedos-wasm/vibe-pe.wasm
# (plain wasm32, zero host imports, C ABI over linear memory for PE32/PE32+ parsing).
#
# Usage: tooling/build-vibe-pe-wasm.sh
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
target=${CARGO_TARGET_DIR:-/home/dev/.cache/vibeos-cargo-target}
out="$root/public/vibedos-wasm"
export CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-8}
mkdir -p "$out"
cd "$root/rust"

CARGO_TARGET_DIR="$target" cargo build --profile wasm-release -p vibe-pe-wasm --target wasm32-unknown-unknown
cp "$target/wasm32-unknown-unknown/wasm-release/vibe_pe_wasm.wasm" "$out/vibe-pe.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
	wasm-opt -Oz --enable-bulk-memory "$out/vibe-pe.wasm" -o "$out/vibe-pe.wasm"
fi
ls -lh "$out/vibe-pe.wasm"
