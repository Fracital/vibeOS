#!/usr/bin/env bash
# Builds rust/crates/vibe-crt-num into public/vibedos-wasm/vibe-crt-num.wasm (plain wasm32, zero
# imports, C ABI over linear memory). Same pipeline as tooling/build-vibe-hot-wasm.sh.
#
# Usage: tooling/build-vibe-crt-num-wasm.sh
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
target=${CARGO_TARGET_DIR:-/home/dev/.cache/vibeos-cargo-target}
out="$root/public/vibedos-wasm"
export CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-4}
mkdir -p "$out"
cd "$root/rust"

CARGO_TARGET_DIR="$target" cargo build --profile wasm-release -p vibe-crt-num --target wasm32-unknown-unknown
cp "$target/wasm32-unknown-unknown/wasm-release/vibe_crt_num.wasm" "$out/vibe-crt-num.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
	wasm-opt -O3 --enable-bulk-memory "$out/vibe-crt-num.wasm" -o "$out/vibe-crt-num.wasm"
fi
ls -lh "$out/vibe-crt-num.wasm"
