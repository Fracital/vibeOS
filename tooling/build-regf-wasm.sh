#!/usr/bin/env bash
# Builds the freestanding Windows NT registry hive (regf) parser into
# public/vibedos-wasm/vibe-regf.wasm using Emscripten.
#
# Usage: tooling/build-regf-wasm.sh
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
src="$root/src/nt/regf/wasm/regf_core.c"
out_dir="$root/public/vibedos-wasm"
out="$out_dir/vibe-regf.wasm"

EMCC="${EMCC:-/home/dev/emsdk/upstream/emscripten/emcc}"
if [ ! -x "$EMCC" ]; then
    EMCC=$(command -v emcc)
fi

mkdir -p "$out_dir"

"$EMCC" \
    -O3 \
    -Wall -Wextra \
    -s STANDALONE_WASM=1 \
    --no-entry \
    -s INITIAL_MEMORY=4194304 \
    -s MAXIMUM_MEMORY=16777216 \
    -s EXPORTED_FUNCTIONS='["_regf_get_version","_regf_buf_ptr","_regf_buf_cap","_regf_set_buf_len","_regf_offsets_ptr","_regf_data_ptr","_regf_header_out_ptr","_regf_cell_out_ptr","_regf_nk_out_ptr","_regf_vk_out_ptr","_regf_get_skipped_cells","_regf_is_hive","_regf_parse_header","_regf_get_cell_payload","_regf_read_nk","_regf_collect_subkey_offsets","_regf_read_vk","_regf_decode_dword_le","_regf_decode_dword_be"]' \
    "$src" \
    -o "$out"

if command -v wasm-opt >/dev/null 2>&1; then
    wasm-opt -Oz --enable-bulk-memory "$out" -o "$out"
fi

ls -lh "$out"
