#!/usr/bin/env bash
# Use the same pinned SQLite engine as wasm/xfce/notifyd-wasm.
# The daemon, bindings, schema and persistence policy live in JS.
set -euo pipefail
source_dir=${1:?path to sqlite-autoconf-3540100}
output_dir=${2:?private or staging output directory}
mkdir -p "$output_dir"
emcc -O2 -DSQLITE_THREADSAFE=0 -DSQLITE_OMIT_LOAD_EXTENSION=1 -DSQLITE_DQS=0 \
    -DSQLITE_TEMP_STORE=3 -s MODULARIZE=1 -s EXPORT_ES6=1 -s ENVIRONMENT=web,worker,node \
    -s ALLOW_MEMORY_GROWTH=1 -s WASM_BIGINT=1 -s FILESYSTEM=0 \
    -s EXPORTED_FUNCTIONS='["_malloc","_free","_sqlite3_open","_sqlite3_close","_sqlite3_errmsg","_sqlite3_prepare_v2","_sqlite3_finalize","_sqlite3_step","_sqlite3_bind_null","_sqlite3_bind_text","_sqlite3_bind_blob","_sqlite3_bind_int64","_sqlite3_column_type","_sqlite3_column_text","_sqlite3_column_blob","_sqlite3_column_bytes","_sqlite3_column_int64","_sqlite3_changes","_sqlite3_malloc64","_sqlite3_free","_sqlite3_deserialize","_sqlite3_serialize"]' \
    -s EXPORTED_RUNTIME_METHODS='["UTF8ToString","stringToUTF8","lengthBytesUTF8","HEAPU8","HEAPU32"]' \
    "$source_dir/sqlite3.c" -o "$output_dir/notifyd-sqlite.mjs"
