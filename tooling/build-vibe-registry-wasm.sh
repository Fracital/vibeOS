#!/usr/bin/env bash
# Builds rust/crates/vibe-registry-wasm into public/vibedos-wasm/vibe-registry.wasm
# (plain wasm32, zero host imports, C ABI over linear memory for registry codecs and path parsing).
#
# Usage: tooling/build-vibe-registry-wasm.sh
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
target=${CARGO_TARGET_DIR:-/home/dev/.cache/vibeos-cargo-target}
out="$root/public/vibedos-wasm"
export CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-8}
mkdir -p "$out"
cd "$root/rust"

CARGO_TARGET_DIR="$target" cargo build --profile wasm-release -p vibe-registry-wasm --target wasm32-unknown-unknown
cp "$target/wasm32-unknown-unknown/wasm-release/vibe_registry_wasm.wasm" "$out/vibe-registry.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
	wasm-opt -Oz --enable-bulk-memory "$out/vibe-registry.wasm" -o "$out/vibe-registry.wasm"
fi
ls -lh "$out/vibe-registry.wasm"
