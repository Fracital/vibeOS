#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
NT51="/home/dev/src/NT5.1/Source/XPSP1/NT"
ACC="${NT51}/shell/osshell/accesory"
OUT_DIR="${HERE}/out"
LLD="/home/dev/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/rust-lld"

node "${HERE}/prepare_sdk_overlay.mjs"
CLANG_INC="$(clang-19 -print-resource-dir)/include"

BASE_CFLAGS=(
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
  -I"${NT51}/shell/osshell/inc"
  -I"${NT51}/public/sdk/inc"
  -I"${NT51}/public/sdk/inc/crt"
  -I"${NT51}/public/internal/shell/inc"
  -I"${NT51}/public/internal/base/inc"
  -I"${NT51}/public/internal/windows/inc"
  -I"${NT51}/shell/inc"
)

# --- 1. NT5.1 clock.exe ---
CLOCK_DIR="${ACC}/clock"
CLOCK_OBJ="${OUT_DIR}/obj_clock"
mkdir -p "${CLOCK_OBJ}"
echo "[nt51-clock] compiling clock.c (verbatim NT5.1)"
clang-19 "${BASE_CFLAGS[@]}" -I"${CLOCK_DIR}" -c "${CLOCK_DIR}/clock.c" -o "${CLOCK_OBJ}/clock.o"
echo "[nt51-clock] linking out/nt51_clock.wasm"
"${LLD}" -flavor wasm \
  --no-entry \
  --export-all \
  --allow-undefined \
  -o "${OUT_DIR}/nt51_clock.wasm" \
  "${CLOCK_OBJ}/clock.o"
ls -lh "${OUT_DIR}/nt51_clock.wasm"

# --- 2. NT5.1 clipbrd.exe ---
CLIP_DIR="${ACC}/clipbrd"
CLIP_OBJ="${OUT_DIR}/obj_clipbrd"
mkdir -p "${CLIP_OBJ}"
CLIP_OBJS=()
for f in clipbrd.c clipfile.c clipinit.c dib.c wndproc.c; do
  echo "[nt51-clipbrd] compiling ${f} (verbatim NT5.1 ANSI)"
  clang-19 "${BASE_CFLAGS[@]}" -UUNICODE -U_UNICODE -fcommon -I"${CLIP_DIR}" -c "${CLIP_DIR}/${f}" -o "${CLIP_OBJ}/${f%.c}.o"
  CLIP_OBJS+=("${CLIP_OBJ}/${f%.c}.o")
done
echo "[nt51-clipbrd] linking out/nt51_clipbrd.wasm"
"${LLD}" -flavor wasm \
  --no-entry \
  --export-all \
  --allow-undefined \
  -o "${OUT_DIR}/nt51_clipbrd.wasm" \
  "${CLIP_OBJS[@]}"
ls -lh "${OUT_DIR}/nt51_clipbrd.wasm"

# --- 3. NT5.1 reversi.exe ---
REV_DIR="${NT51}/shell/osshell/games/reversi"
REV_OBJ="${OUT_DIR}/obj_reversi"
mkdir -p "${REV_OBJ}"
REV_OBJS=()
for f in rev.c reversi.c; do
  echo "[nt51-reversi] compiling ${f} (verbatim NT5.1)"
  clang-19 "${BASE_CFLAGS[@]}" -fcommon -I"${REV_DIR}" -c "${REV_DIR}/${f}" -o "${REV_OBJ}/${f%.c}.o"
  REV_OBJS+=("${REV_OBJ}/${f%.c}.o")
done
"${LLD}" -flavor wasm --no-entry --export-all --allow-undefined -o "${OUT_DIR}/nt51_reversi.wasm" "${REV_OBJS[@]}"
ls -lh "${OUT_DIR}/nt51_reversi.wasm"

# --- 4. NT5.1 sol.exe (Solitaire) ---
SOL_DIR="${NT51}/shell/osshell/games/sol"
SOL_OBJ="${OUT_DIR}/obj_sol"
mkdir -p "${SOL_OBJ}"
SOL_OBJS=()
for f in back.c cards.c col.c debug.c game.c klond.c marq.c sol.c stat.c undo.c util.c; do
  echo "[nt51-sol] compiling ${f} (verbatim NT5.1)"
  if clang-19 "${BASE_CFLAGS[@]}" -UUNICODE -U_UNICODE -fcommon -DWIN -I"${SOL_DIR}" -c "${SOL_DIR}/${f}" -o "${SOL_OBJ}/${f%.c}.o"; then
    SOL_OBJS+=("${SOL_OBJ}/${f%.c}.o")
  else
    echo "  -> SKIP: ${f}"
  fi
done
if [[ ${#SOL_OBJS[@]} -eq 11 ]]; then
  "${LLD}" -flavor wasm --no-entry --export-all --allow-undefined -o "${OUT_DIR}/nt51_sol.wasm" "${SOL_OBJS[@]}"
  ls -lh "${OUT_DIR}/nt51_sol.wasm"
fi

# --- 5. NT5.1 winchat.exe ---
CHAT_DIR="${ACC}/winchat"
CHAT_OBJ="${OUT_DIR}/obj_winchat"
mkdir -p "${CHAT_OBJ}"
CHAT_OBJS=()
for f in dde.c dialogs.c globals.c wcinit.c winchat.c; do
  echo "[nt51-winchat] compiling ${f} (verbatim NT5.1)"
  if clang-19 "${BASE_CFLAGS[@]}" -fcommon -I"${CHAT_DIR}" -c "${CHAT_DIR}/${f}" -o "${CHAT_OBJ}/${f%.c}.o"; then
    CHAT_OBJS+=("${CHAT_OBJ}/${f%.c}.o")
  else
    echo "  -> SKIP: ${f}"
  fi
done
if [[ ${#CHAT_OBJS[@]} -eq 5 ]]; then
  "${LLD}" -flavor wasm --no-entry --export-all --allow-undefined -o "${OUT_DIR}/nt51_winchat.wasm" "${CHAT_OBJS[@]}"
  ls -lh "${OUT_DIR}/nt51_winchat.wasm"
fi
