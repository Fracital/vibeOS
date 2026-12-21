#!/usr/bin/env bash
# Builds rust/crates/vibe-creg-wasm into public/vibedos-wasm/vibe-creg.wasm
# (plain wasm32, zero host imports, C ABI over linear memory for Windows 9x CREG parsing).
#
# Usage: tooling/build-vibe-creg-wasm.sh
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
target=${CARGO_TARGET_DIR:-/home/dev/.cache/vibeos-cargo-target}
out="$root/public/vibedos-wasm"
export CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-8}
mkdir -p "$out"
cd "$root/rust"

CARGO_TARGET_DIR="$target" cargo build --profile wasm-release -p vibe-creg-wasm --target wasm32-unknown-unknown
cp "$target/wasm32-unknown-unknown/wasm-release/vibe_creg_wasm.wasm" "$out/vibe-creg.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
	wasm-opt -Oz --enable-bulk-memory "$out/vibe-creg.wasm" -o "$out/vibe-creg.wasm"
fi
ls -lh "$out/vibe-creg.wasm"
