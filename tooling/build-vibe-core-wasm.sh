#!/usr/bin/env bash
# Builds the vibeDOS RS engine (rust/crates/vibe-wasm) for the browser into public/vibedos-wasm/:
#
#   vibe-core.wasm     plain wasm32 on stable, one thread, exports its memory. The fallback when
#                      the page is not cross-origin isolated (no SharedArrayBuffer).
#   vibe-core-mt.wasm  atomics and shared memory on nightly with -Z build-std, imports env.memory
#                      and env.vibe_spawn_worker; tile conversion runs on a pool of Web Workers
#                      (vibe_dev::pool, src/dom/vibebox/vibeRustWorker.ts).
#
# The .wasm files are committed, so `npm run build` and the deploy use them as they are; run this
# after changing vibe-wasm, vibe-dev or vibe-cpu. Uses the installed `nightly` toolchain with its
# rust-src component; it installs nothing.
#
#   tooling/build-vibe-core-wasm.sh               all builds (st, mt, native-win)
#   tooling/build-vibe-core-wasm.sh st|mt|native-win  one of them
#   tooling/build-vibe-core-wasm.sh --fast        single st vibe-core.wasm, skip wasm-opt -O3
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
target=${CARGO_TARGET_DIR:-/home/dev/.cache/vibeos-cargo-target}
out="$root/public/vibedos-wasm"
fast=0
which=all
for arg in "$@"; do
	case "$arg" in
		--fast) fast=1 ;;
		all|st|mt|native-win) which="$arg" ;;
		*) echo "usage: $0 [--fast] [all|st|mt|native-win]" >&2; exit 2 ;;
	esac
done
if [ "$fast" -eq 1 ] && [ "$which" = all ]; then
	which=st
fi
export CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-8}
mkdir -p "$out"
cd "$root/rust"

st_rustflags="${RUSTFLAGS:+$RUSTFLAGS }-C target-feature=+bulk-memory,+mutable-globals,+sign-ext,+nontrapping-fptoint,+simd128"
mt_rustflags="${RUSTFLAGS:+$RUSTFLAGS }-C target-feature=+atomics,+bulk-memory,+mutable-globals,+sign-ext,+nontrapping-fptoint,+simd128 -C link-arg=--shared-memory -C link-arg=--import-memory -C link-arg=--initial-memory=33554432 -C link-arg=--max-memory=4294967296 -C link-arg=--export=__stack_pointer -C link-arg=--export=__wasm_init_tls -C link-arg=--export=__tls_size -C link-arg=--export=__tls_align"

run_wasm_opt() {
	local src="$1"
	local dst="$2"
	local extra="${3:-}"
	if [ "$fast" -eq 0 ] && command -v wasm-opt >/dev/null 2>&1; then
		local flags=(
			-O3
			--enable-simd
			--enable-bulk-memory
			--enable-sign-ext
			--enable-nontrapping-float-to-int
			--enable-mutable-globals
			--enable-multivalue
			--enable-reference-types
		)
		if [ -n "$extra" ]; then
			flags+=("$extra")
		fi
		wasm-opt "${flags[@]}" "$src" -o "$dst"
	else
		cp "$src" "$dst"
	fi
}

if [ "$which" = all ]; then
	CARGO_TARGET_DIR="$target" \
	RUSTFLAGS="$st_rustflags" \
		cargo build --profile wasm-release -p vibe-wasm --target wasm32-unknown-unknown &
	pid_st=$!
	CARGO_TARGET_DIR="$target/wasm-mt" \
	RUSTFLAGS="$mt_rustflags" \
		cargo +nightly build --profile wasm-release -p vibe-wasm --target wasm32-unknown-unknown -Z build-std=std,panic_abort &
	pid_mt=$!
	CARGO_TARGET_DIR="$target/wasm-native-win" \
	RUSTFLAGS="$st_rustflags" \
		cargo build --profile wasm-release -p vibe-wasm --features native-win --target wasm32-unknown-unknown &
	pid_nw=$!
	st_rc=0
	mt_rc=0
	nw_rc=0
	wait "$pid_st" || st_rc=$?
	wait "$pid_mt" || mt_rc=$?
	wait "$pid_nw" || nw_rc=$?
	if [ "$st_rc" -ne 0 ] || [ "$mt_rc" -ne 0 ] || [ "$nw_rc" -ne 0 ]; then
		echo "build-vibe-core-wasm: failed (st=$st_rc, mt=$mt_rc, native-win=$nw_rc)" >&2
		exit 1
	fi
	run_wasm_opt "$target/wasm32-unknown-unknown/wasm-release/vibe_wasm.wasm" "$out/vibe-core.wasm"
	node "$root/tooling/strip-wasm-name.mjs" "$out/vibe-core.wasm"
	run_wasm_opt "$target/wasm-mt/wasm32-unknown-unknown/wasm-release/vibe_wasm.wasm" "$out/vibe-core-mt.wasm" --enable-threads
	node "$root/tooling/strip-wasm-name.mjs" "$out/vibe-core-mt.wasm"
	run_wasm_opt "$target/wasm-native-win/wasm32-unknown-unknown/wasm-release/vibe_wasm.wasm" "$out/vibe-native-win.wasm"
else
	if [ "$which" = st ]; then
		CARGO_TARGET_DIR="$target" \
		RUSTFLAGS="$st_rustflags" \
			cargo build --profile wasm-release -p vibe-wasm --target wasm32-unknown-unknown
		run_wasm_opt "$target/wasm32-unknown-unknown/wasm-release/vibe_wasm.wasm" "$out/vibe-core.wasm"
		node "$root/tooling/strip-wasm-name.mjs" "$out/vibe-core.wasm"
	fi
	if [ "$which" = mt ]; then
		# its own target dir: build-std with different target features would otherwise rebuild std
		# and every crate each time the plain build runs. 4 GiB maximum so XP's 2.7 GB disk and
		# 256 MB of RAM fit; 32 MiB initial covers the data segments and the 1 MiB main stack.
		CARGO_TARGET_DIR="$target/wasm-mt" \
		RUSTFLAGS="$mt_rustflags" \
			cargo +nightly build --profile wasm-release -p vibe-wasm --target wasm32-unknown-unknown -Z build-std=std,panic_abort
		run_wasm_opt "$target/wasm-mt/wasm32-unknown-unknown/wasm-release/vibe_wasm.wasm" "$out/vibe-core-mt.wasm" --enable-threads
		node "$root/tooling/strip-wasm-name.mjs" "$out/vibe-core-mt.wasm"
	fi
	if [ "$which" = native-win ]; then
		CARGO_TARGET_DIR="$target/wasm-native-win" \
		RUSTFLAGS="$st_rustflags" \
			cargo build --profile wasm-release -p vibe-wasm --features native-win --target wasm32-unknown-unknown
		run_wasm_opt "$target/wasm-native-win/wasm32-unknown-unknown/wasm-release/vibe_wasm.wasm" "$out/vibe-native-win.wasm"
	fi
fi
ls -l "$out"
