#!/usr/bin/env bash
# Builds rust/crates/vibe-ico-wasm into public/vibedos-wasm/vibe-ico.wasm
# (plain wasm32, zero host imports, C ABI over linear memory for ICO/CUR/DIB+AND decoding).
#
# Usage: tooling/build-vibe-ico-wasm.sh
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
target=${CARGO_TARGET_DIR:-/home/dev/.cache/vibeos-cargo-target}
out="$root/public/vibedos-wasm"
export CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-8}
mkdir -p "$out"
cd "$root/rust"

CARGO_TARGET_DIR="$target" cargo build --profile wasm-release -p vibe-ico-wasm --target wasm32-unknown-unknown
cp "$target/wasm32-unknown-unknown/wasm-release/vibe_ico_wasm.wasm" "$out/vibe-ico.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
	wasm-opt -Oz --enable-bulk-memory "$out/vibe-ico.wasm" -o "$out/vibe-ico.wasm"
fi
ls -lh "$out/vibe-ico.wasm"
