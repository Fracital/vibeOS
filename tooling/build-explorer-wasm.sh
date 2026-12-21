#!/usr/bin/env bash
# Builds the independent freestanding Explorer core into
# public/vibedos-wasm/vibe-explorer.wasm using Emscripten.
#
# Usage: tooling/build-explorer-wasm.sh
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
src="$root/src/nt/explorer/wasm/explorer_core.c"
out_dir="$root/public/vibedos-wasm"
out="$out_dir/vibe-explorer.wasm"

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
    -s INITIAL_MEMORY=16777216 \
    -s MAXIMUM_MEMORY=33554432 \
    -s EXPORTED_FUNCTIONS='["_explorer_get_version","_explorer_scratch_ptr","_explorer_scratch_cap","_explorer_create","_explorer_destroy","_explorer_set_root","_explorer_clear_items","_explorer_add_item","_explorer_get_item_count","_explorer_get_selected_index","_explorer_get_root_ptr","_explorer_get_root_len","_explorer_get_item_name_ptr","_explorer_get_item_name_len","_explorer_get_item_kind","_explorer_get_item_size","_explorer_get_last_activated_index","_explorer_get_scroll_y","_explorer_get_focus_pane","_explorer_get_view_mode","_explorer_get_max_scroll_y","_explorer_set_scroll_y","_explorer_get_scrollbar_visible","_explorer_get_scrollbar_thumb_y","_explorer_get_scrollbar_thumb_h","_explorer_hit_test_item","_explorer_rename_item","_explorer_remove_item","_explorer_handle_wheel","_explorer_handle_scroll_drag","_explorer_resize","_explorer_set_view_mode","_explorer_handle_key","_explorer_handle_click","_explorer_handle_dblclick","_explorer_render","_explorer_fb_ptr","_explorer_fb_len","_explorer_width","_explorer_height","_explorer_get_dirty","_explorer_clear_dirty"]' \
    "$src" \
    -o "$out"

if command -v wasm-opt >/dev/null 2>&1; then
    wasm-opt -O3 --enable-bulk-memory "$out" -o "$out"
fi

ls -lh "$out"
