#!/usr/bin/env bash
# Builds rust/crates/vibe-pngenc-wasm into public/vibedos-wasm/vibe-pngenc.wasm
# (plain wasm32, zero host imports, C ABI for PNG/base64/CRC32/Adler32 encoding).
#
# Usage: tooling/build-vibe-pngenc-wasm.sh
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
target=${CARGO_TARGET_DIR:-/home/dev/.cache/vibeos-cargo-target}
out="$root/public/vibedos-wasm"
export CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-8}
mkdir -p "$out"
cd "$root/rust"

CARGO_TARGET_DIR="$target" cargo build --profile wasm-release -p vibe-pngenc-wasm --target wasm32-unknown-unknown
cp "$target/wasm32-unknown-unknown/wasm-release/vibe_pngenc_wasm.wasm" "$out/vibe-pngenc.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
	wasm-opt -Oz --enable-bulk-memory "$out/vibe-pngenc.wasm" -o "$out/vibe-pngenc.wasm"
fi
ls -lh "$out/vibe-pngenc.wasm"
