#!/usr/bin/env bash
# Link-only helper: run through the coordinator build slot with the same
# Emscripten environment and merged-prefix archives as the guest GTK build.
# Arguments are an existing merged-prefix directory, output .mjs path,
# and optional additional emcc arguments for a private test font preload.
set -euo pipefail
prefix="$(realpath "$1")"
out="$(realpath -m "$2")"
shift 2
[[ "$out" == *.mjs ]] || { echo 'Output must end in .mjs' >&2; exit 1; }
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig"
export PKG_CONFIG_PATH=''
mkdir -p "$(dirname "$out")"
# fpcast-emu must run before the standalone optimizer, as in the actual
# session link. emcc -O2 in combination with fpcast can produce invalid WASM.
emcc "$here/textRasterizer.c" -o "$out" --no-entry -O0 -pthread \
  -sPTHREAD_POOL_SIZE=4 -sALLOW_MEMORY_GROWTH=1 \
  -sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@24 \
  --profiling-funcs -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=web,worker,node \
  -sEXPORTED_RUNTIME_METHODS=ccall,HEAPU8,HEAP32,FS,ENV,PThread -sEXPORTED_FUNCTIONS=_malloc,_free \
  $(pkg-config --cflags --static --libs pangocairo) "$@"
binaryen="${EMSDK:?source emsdk_env.sh}/upstream/bin/wasm-opt"
BINARYEN_CORES=4 "$binaryen" "${out%.mjs}.wasm" -O2 -g -o "${out%.mjs}.wasm"
