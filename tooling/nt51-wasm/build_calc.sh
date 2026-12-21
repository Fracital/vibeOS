#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
NT51="/home/dev/src/NT5.1/Source/XPSP1/NT"
CALC="${NT51}/shell/osshell/accesory/calc"
RATPAK="${NT51}/shell/osshell/accesory/ratpak"
OUT_DIR="${HERE}/out"
OBJ_DIR="${OUT_DIR}/obj_calc"
LLD="/home/dev/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/rust-lld"

node "${HERE}/prepare_sdk_overlay.mjs"
mkdir -p "${OBJ_DIR}" "${OUT_DIR}/obj"
cp "${HERE}/shim/CalcErr.h" "${OUT_DIR}/sdk_overlay/CalcErr.h"
clang-19 --target=wasm32-unknown-unknown -c "${HERE}/nt51_wasm_asm.S" -o "${OUT_DIR}/obj/nt51_wasm_asm.o"

CLANG_INC="$(clang-19 -print-resource-dir)/include"

CFLAGS=(
  --target=wasm32-unknown-unknown
  -x c++
  -fno-rtti
  -fno-exceptions
  -fms-extensions
  -fms-compatibility
  -fshort-wchar
  -Os
  -nostdinc
  -isystem "${CLANG_INC}"
  -fno-builtin
  -D_X86_ -D_M_IX86 -D_MSC_VER=1300
  -D_WIN32 -DWIN32 -DNT -D_WIN32_WINNT=0x0501 -DWINVER=0x0501 -DUNICODE -D_UNICODE
  '-Dtry=if(1)'
  '-Dcatch(x)=else if(0)'
  '-D__try=if(1)'
  '-D__except(x)=else if(0)'
  '-D__finally=if(1)'
  '-D__leave=break'
  -Wno-everything
  -include "${HERE}/sdk_preinc.h"
  -I"${OUT_DIR}/sdk_overlay"
  -I"${CALC}"
  -I"${RATPAK}"
  -I"${NT51}/shell/osshell/inc"
  -I"${NT51}/public/sdk/inc"
  -I"${NT51}/public/sdk/inc/crt"
  -I"${NT51}/public/internal/shell/inc"
  -I"${NT51}/public/internal/base/inc"
  -I"${NT51}/public/internal/windows/inc"
  -I"${NT51}/shell/inc"
)

CALC_SRCS=(
  calc.c
  input.c
  scicomm.c
  scidisp.c
  scifunc.c
  scikeys.c
  scimath.c
  scimenu.c
  scioper.c
  sciproc.c
  sciset.c
  scistat.c
  unifunc.c
  wassert.c
)

# Stage calc_src with symlinks so #include "scimath.h" resolves to our patched overlay,
# wrapping ratpak.h in extern "C" so C++ calc links directly to C ratpak objects.
CALC_SRC="${OUT_DIR}/calc_src"
rm -rf "${CALC_SRC}"
mkdir -p "${CALC_SRC}"
for hf in "${CALC}"/*.h "${CALC}"/*.c; do
  ln -sf "${hf}" "${CALC_SRC}/$(basename "${hf}")"
done
{
  echo '#ifdef __cplusplus'
  echo 'extern "C" {'
  echo '#endif'
  cat "${RATPAK}/ratpak.h"
  echo '#ifdef __cplusplus'
  echo '}'
  echo '#endif'
} > "${OUT_DIR}/sdk_overlay/ratpak.h"
rm -f "${CALC_SRC}/scimath.h"
python3 -c "
p = '${CALC}/scimath.h'
s = open(p).read().replace('\"..\\\\ratpak\\\\ratpak.h\"', '\"ratpak.h\"')
assert '\"ratpak.h\"' in s, 'replacement failed'
open('${CALC_SRC}/scimath.h', 'w').write(s)
"

OBJS=()
for f in "${CALC_SRCS[@]}"; do
  src_file="${CALC_SRC}/${f}"
  if [[ "${f}" == "calc.c" ]]; then
    src_file="${CALC_SRC}/calc.c"
    rm -f "${src_file}"
    sed 's/\bthrow;/SetLastError(1);/g' "${CALC}/${f}" > "${src_file}"
  elif [[ "${f}" == "scifunc.c" ]]; then
    src_file="${CALC_SRC}/scifunc.c"
    rm -f "${src_file}"
    sed -e 's/\bthrow nErrCode;/SetLastError(1);/g' -e 's/DisplayError( nErrCode );/DisplayError( (int)GetLastError() );/g' "${CALC}/${f}" > "${src_file}"
  elif [[ "${f}" == "scioper.c" ]]; then
    src_file="${CALC_SRC}/scioper.c"
    rm -f "${src_file}"
    sed -e 's/DisplayError( dwErrCode );/DisplayError( (int)GetLastError() );/g' "${CALC}/${f}" > "${src_file}"
  fi
  echo "[nt51-calc] compiling ${f} (verbatim NT5.1 as C++)"
  clang-19 "${CFLAGS[@]}" -iquote "${OUT_DIR}/sdk_overlay" -c "${src_file}" -o "${OBJ_DIR}/${f%.c}.o"
  OBJS+=("${OBJ_DIR}/${f%.c}.o")
done

# Ensure ratpak object files exist and link them straight into calc!
if [[ ! -f "${OUT_DIR}/obj/support.o" ]]; then
  bash "${HERE}/build.sh"
fi
for rf in basex conv exp fact itrans itransh logic num rat support trans transh; do
  OBJS+=("${OUT_DIR}/obj/${rf}.o")
done
OBJS+=("${OUT_DIR}/obj/wasm_runtime.o")
OBJS+=("${OUT_DIR}/obj/nt51_wasm_asm.o")

echo "[nt51-calc] linking out/nt51_calc.wasm"
"${LLD}" -flavor wasm \
  --no-entry \
  --export-all \
  --allow-undefined \
  -o "${OUT_DIR}/nt51_calc.wasm" \
  "${OBJS[@]}"

ls -lh "${OUT_DIR}/nt51_calc.wasm"
