#!/usr/bin/env bash
# Builds rust/crates/vibe-calc-wasm into public/vibedos-wasm/vibe-calc.wasm
# (plain wasm32, zero host imports, C ABI over linear memory for Windows XP calc.exe).
#
# Usage: tooling/build-vibe-calc-wasm.sh
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
target=${CARGO_TARGET_DIR:-/home/dev/.cache/vibeos-cargo-target}
out="$root/public/vibedos-wasm"
export CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-8}
mkdir -p "$out"
cd "$root/rust"

CARGO_TARGET_DIR="$target" cargo build --profile wasm-release -p vibe-calc-wasm --target wasm32-unknown-unknown
cp "$target/wasm32-unknown-unknown/wasm-release/vibe_calc_wasm.wasm" "$out/vibe-calc.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
	wasm-opt -Oz --enable-bulk-memory "$out/vibe-calc.wasm" -o "$out/vibe-calc.wasm"
fi
ls -lh "$out/vibe-calc.wasm"
