#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
NT51_RATPAK="/home/dev/src/NT5.1/Source/XPSP1/NT/shell/osshell/accesory/ratpak"
OUT_DIR="${HERE}/out"
OBJ_DIR="${OUT_DIR}/obj"
LLD="/home/dev/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/rust-lld"

mkdir -p "${OBJ_DIR}"

CLANG_INC="$(clang-19 -print-resource-dir)/include"

CFLAGS=(
  --target=wasm32-unknown-unknown
  -std=gnu89
  -fshort-wchar
  -Os
  -nostdinc
  -isystem "${CLANG_INC}"
  -fno-builtin
  -fms-extensions
  -DUNICODE -D_UNICODE
  -DGEN_CONST=1
  -DWASM_NT51=1
  -Wno-pragma-pack
  -Wno-ignored-pragmas
  -Wno-microsoft-include
  -Wno-pointer-sign
  -Wno-incompatible-pointer-types
  -Wno-int-conversion
  -Wno-deprecated-non-prototype
  -I"${HERE}/shim"
  -I"${NT51_RATPAK}"
)

SRCS=(
  basex.c
  conv.c
  exp.c
  fact.c
  itrans.c
  itransh.c
  logic.c
  num.c
  rat.c
  support.c
  trans.c
  transh.c
)

OBJS=()
clang-19 "${CFLAGS[@]}" -c "${HERE}/wasm_runtime.c" -o "${OBJ_DIR}/wasm_runtime.o"
OBJS+=("${OBJ_DIR}/wasm_runtime.o")

clang-19 "${CFLAGS[@]}" -c "${HERE}/ratpak_exports.c" -o "${OBJ_DIR}/ratpak_exports.o"
OBJS+=("${OBJ_DIR}/ratpak_exports.o")

for f in "${SRCS[@]}"; do
  echo "[nt51-wasm] compiling ${f} (verbatim NT5.1)"
  clang-19 "${CFLAGS[@]}" -c "${NT51_RATPAK}/${f}" -o "${OBJ_DIR}/${f%.c}.o"
  OBJS+=("${OBJ_DIR}/${f%.c}.o")
done

echo "[nt51-wasm] linking out/nt51_ratpak.wasm"
"${LLD}" -flavor wasm \
  --no-entry \
  --export-all \
  -o "${OUT_DIR}/nt51_ratpak.wasm" \
  "${OBJS[@]}"

ls -lh "${OUT_DIR}/nt51_ratpak.wasm"
