#!/usr/bin/env bash
# Builds rust/crates/vibe-hle-wasm to public/vibedos-wasm/vibe-hle.wasm (wasm32-unknown-unknown).
# Uses CARGO_TARGET_DIR=/home/dev/.cache/vibeos-cargo-target-wasm by default.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
target=${CARGO_TARGET_DIR:-/home/dev/.cache/vibeos-cargo-target-wasm}
out="$root/public/vibedos-wasm"
mkdir -p "$out"
cd "$root/rust"

rustflags="${RUSTFLAGS:+$RUSTFLAGS }-C target-feature=+bulk-memory,+mutable-globals,+sign-ext,+nontrapping-fptoint,+simd128"

CARGO_TARGET_DIR="$target" \
RUSTFLAGS="$rustflags" \
	cargo build --profile wasm-release -p vibe-hle-wasm --target wasm32-unknown-unknown

src="$target/wasm32-unknown-unknown/wasm-release/vibe_hle_wasm.wasm"
dst="$out/vibe-hle.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
	wasm-opt -O3 \
		--enable-simd \
		--enable-bulk-memory \
		--enable-sign-ext \
		--enable-nontrapping-float-to-int \
		--enable-mutable-globals \
		--enable-multivalue \
		--enable-reference-types \
		"$src" -o "$dst"
else
	cp "$src" "$dst"
fi
ls -lh "$dst"
