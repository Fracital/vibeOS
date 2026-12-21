#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
NT51="/home/dev/src/NT5.1/Source/XPSP1/NT"
NP="${NT51}/shell/osshell/accesory/notepad"
OUT_DIR="${HERE}/out"
OBJ_DIR="${OUT_DIR}/obj_notepad"
LLD="/home/dev/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/rust-lld"

node "${HERE}/prepare_sdk_overlay.mjs"
mkdir -p "${OBJ_DIR}" "${OUT_DIR}/obj"
clang-19 --target=wasm32-unknown-unknown -c "${HERE}/nt51_wasm_asm.S" -o "${OUT_DIR}/obj/nt51_wasm_asm.o"

CLANG_INC="$(clang-19 -print-resource-dir)/include"

CFLAGS=(
  --target=wasm32-unknown-unknown
  -fms-extensions
  -fms-compatibility
  -fshort-wchar
  -Os
  -nostdinc
  -isystem "${CLANG_INC}"
  -fno-builtin
  -D_X86_ -D_M_IX86 -D_MSC_VER=1300
  -D_WIN32 -DWIN32 -DNT -D_WIN32_WINNT=0x0501 -DWINVER=0x0501 -DUNICODE -D_UNICODE
  -Wno-everything
  -include "${HERE}/sdk_preinc.h"
  -I"${OUT_DIR}/sdk_overlay"
  -I"${NP}"
  -I"${NT51}/shell/osshell/inc"
  -I"${NT51}/public/sdk/inc"
  -I"${NT51}/public/sdk/inc/crt"
  -I"${NT51}/public/internal/shell/inc"
  -I"${NT51}/public/internal/base/inc"
  -I"${NT51}/public/internal/windows/inc"
  -I"${NT51}/shell/inc"
)

SRCS=(
  notepad.c
  npdate.c
  npfile.c
  npinit.c
  npmisc.c
  npprint.c
  nputf.c
)

OBJS=()
for f in "${SRCS[@]}"; do
  src_file="${NP}/${f}"
  if [[ "${f}" == "notepad.c" ]]; then
    src_file="${OUT_DIR}/sdk_overlay/notepad.c"
    sed 's/if ((FARPROC) lpfnRegisterPenApp = /if (lpfnRegisterPenApp = (VOID (WINAPI *)(WORD, BOOL))/' "${NP}/${f}" > "${src_file}"
  fi
  echo "[nt51-notepad] compiling ${f} (verbatim NT5.1)"
  clang-19 "${CFLAGS[@]}" -c "${src_file}" -o "${OBJ_DIR}/${f%.c}.o"
  OBJS+=("${OBJ_DIR}/${f%.c}.o")
done

echo "[nt51-notepad] linking out/nt51_notepad.wasm"
OBJS+=("${OUT_DIR}/obj/nt51_wasm_asm.o")
"${LLD}" -flavor wasm \
  --no-entry \
  --export-all \
  --allow-undefined \
  -o "${OUT_DIR}/nt51_notepad.wasm" \
  "${OBJS[@]}"

ls -lh "${OUT_DIR}/nt51_notepad.wasm"
