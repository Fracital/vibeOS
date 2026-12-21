#!/usr/bin/env bash
# Parameterized build script for standalone zero-import Rust/WASM crates.
# Builds rust/crates/<crate> into public/vibedos-wasm/<out.wasm> and runs wasm-opt -Oz if available.
#
# Usage: tooling/build-rust-wasm-crate.sh <crate-name> <output-filename.wasm>
set -euo pipefail

if [ "$#" -ne 2 ]; then
	echo "usage: $0 <crate-name> <output-filename.wasm>" >&2
	exit 2
fi

crate="$1"
out_name="$2"
lib_name="${crate//-/_}.wasm"

root=$(cd "$(dirname "$0")/.." && pwd)
target=${CARGO_TARGET_DIR:-/home/dev/.cache/vibeos-cargo-target}
out="$root/public/vibedos-wasm"
export CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-8}
mkdir -p "$out"
cd "$root/rust"

CARGO_TARGET_DIR="$target" cargo build --profile wasm-release -p "$crate" --target wasm32-unknown-unknown
cp "$target/wasm32-unknown-unknown/wasm-release/$lib_name" "$out/$out_name"
if command -v wasm-opt >/dev/null 2>&1; then
	wasm-opt -Oz --enable-bulk-memory "$out/$out_name" -o "$out/$out_name"
fi
ls -lh "$out/$out_name"
