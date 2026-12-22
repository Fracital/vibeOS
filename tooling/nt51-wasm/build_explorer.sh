#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
NT51="/home/dev/src/NT5.1/Source/XPSP1/NT"
EXP="${NT51}/shell/explorer"
OUT_DIR="${HERE}/out"
OBJ_DIR="${OUT_DIR}/obj_explorer"
LLD="/home/dev/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/rust-lld"

node "${HERE}/prepare_sdk_overlay.mjs"
node "${HERE}/prepare_atl_overlay.mjs"
mkdir -p "${OBJ_DIR}" "${OUT_DIR}/obj"
clang-19 --target=wasm32-unknown-unknown -c "${HERE}/nt51_wasm_asm.S" -o "${OUT_DIR}/obj/nt51_wasm_asm.o"
ln -sf "${NT51}/public/sdk/inc/schemadef.h" "${OUT_DIR}/sdk_overlay/SchemaDef.h"
# Align g_fCleanBoot linkage between runonce.h and cabinet.h without editing NT5.1.
sed 's/^extern BOOL g_fCleanBoot;/#ifdef __cplusplus\nextern "C" BOOL g_fCleanBoot;\n#else\nextern BOOL g_fCleanBoot;\n#endif/' "${NT51}/shell/inc/runonce.h" > "${OUT_DIR}/sdk_overlay/runonce.h"
# Stage explorer_src with symlinks so #include "cabinet.h" resolves to our patched overlay.
EXP_SRC="${OUT_DIR}/explorer_src"
rm -rf "${EXP_SRC}"
mkdir -p "${EXP_SRC}"
for hf in "${EXP}"/*.h "${EXP}"/*.c "${EXP}"/*.cpp; do
  ln -sf "${hf}" "${EXP_SRC}/$(basename "${hf}")"
done
# Inject shlwapi.h/shlwapip.h (QITAB, OS_WIN2000ORGREATER), shlapip.h (NISP_*), and comctrlp.h (ToolBar_*).
rm -f "${EXP_SRC}/cabinet.h"
{
  echo '#define __COMMCTRL_DA_DEFINED__'
  cat "${NT51}/shell/explorer/cabinet.h"
  echo '#include <shlwapi.h>'
  echo '#include <shlwapip.h>'
  echo '#include <shlapip.h>'
  echo '#include <comctrlp.h>'
} > "${EXP_SRC}/cabinet.h"
# MSVC 6 for-loop scoping compatibility in util.cpp:753 and NT internal types without editing NT5.1.
rm -f "${EXP_SRC}/util.cpp"
{
  echo '#include <nt.h>'
  echo '#include <ntrtl.h>'
  echo '#include <nturtl.h>'
  echo 'typedef WCHAR TBYTE;'
  sed 's/^    for (i = 0; i < iCount; i++)$/    for (int i = 0; i < iCount; i++)/' "${EXP}/util.cpp"
} > "${EXP_SRC}/util.cpp"
# Real NT5.1 headers for HARDERRORDATA (winuserp.h), RNC_LOGON (winuserp.h), IDM_MU_DISCONNECT (startids.h),
# DCX_USESTYLE/DCX_NODELETERGN (winuserp.h), dwExStyleRTLMirrorWnd (ccstock.h),
# and IOrderList2/PORDERITEM (shlobjp.h with __COMMCTRL_DA_DEFINED__).
rm -f "${EXP_SRC}/taskbar.cpp" "${EXP_SRC}/startmnu.cpp" "${EXP_SRC}/bandsite.cpp" "${EXP_SRC}/taskband.cpp" "${EXP_SRC}/tray.cpp" "${EXP_SRC}/trayprop.cpp"
sed 's/^#include "cabinet\.h"/#include "cabinet.h"\n#include <winuserp.h>/' "${EXP}/taskbar.cpp" > "${EXP_SRC}/taskbar.cpp"
sed 's/^#include "cabinet\.h"/#include "cabinet.h"\n#include <winuserp.h>/' "${EXP}/bandsite.cpp" > "${EXP_SRC}/bandsite.cpp"
sed -e 's/^#include "cabinet\.h"/#include "cabinet.h"\n#include <winuserp.h>/' \
    -e 's/^        int cVisible = 0;$/        int cVisible = 0;\n        int i;/' \
    -e 's/^        for (int i = 0; i < iItem; i++)$/        for (i = 0; i < iItem; i++)/' \
    -e 's/^    for (int i = _tb\.GetButtonCount() - 1; i >= 0; i--)$/    int i;\n    for (i = _tb.GetButtonCount() - 1; i >= 0; i--)/' \
    "${EXP}/taskband.cpp" > "${EXP_SRC}/taskband.cpp"
sed 's/^#include "cabinet\.h"/#include "cabinet.h"\n#include <winuserp.h>\nextern const DWORD dwExStyleRTLMirrorWnd;/' "${EXP}/tray.cpp" > "${EXP_SRC}/tray.cpp"
sed 's/^#include "cabinet\.h"/#include "cabinet.h"\n#include <winuserp.h>\n#include <startids.h>/' "${EXP}/startmnu.cpp" > "${EXP_SRC}/startmnu.cpp"
sed 's/^#include "cabinet\.h"/#include "cabinet.h"\n#include <comctrlp.h>\n#define __COMMCTRL_DA_DEFINED__\n#include <shlobjp.h>/' "${EXP}/trayprop.cpp" > "${EXP_SRC}/trayprop.cpp"

CLANG_INC="$(clang-19 -print-resource-dir)/include"

COMMON_FLAGS=(
  --target=wasm32-unknown-unknown
  -fms-extensions
  -fms-compatibility
  -fdelayed-template-parsing
  -fshort-wchar
  -Os
  -nostdinc
  -isystem "${CLANG_INC}"
  -fno-builtin
  -D_X86_ -D_M_IX86 -D_MSC_VER=1300
  -D_WIN32 -DWIN32 -DNT -DWINNT -D_WIN32_WINNT=0x0501 -DWINVER=0x0501 -D_WIN32_IE=0x0600
  -DUXCTRL_VERSION=0x0100 -D_USRDLL
  -D_ATL_NO_UUIDOF
  -DUNICODE -D_UNICODE
  '-D__try=if(1)'
  '-D__except(x)=else if(0)'
  '-D__finally=if(1)'
  '-D__leave=break'
  -Wno-everything
  -include "${HERE}/sdk_preinc.h"
  -I"${OUT_DIR}/sdk_overlay"
  -I"${EXP}"
  -I"${NT51}/shell/inc"
  -I"${NT51}/public/sdk/inc"
  -I"${NT51}/public/sdk/inc/crt"
  -I"${NT51}/public/sdk/inc/atl30"
  -I"${NT51}/public/sdk/inc/wtl10"
  -I"${NT51}/public/internal/shell/inc"
  -I"${NT51}/public/internal/base/inc"
  -I"${NT51}/public/internal/windows/inc"
  -I"${NT51}/public/internal/com/inc"
  -I"${NT51}/public/internal/ds/inc"
  -I"${NT51}/public/internal/termsrv/inc"
  -I"${NT51}/public/internal/multimedia/inc"
)

SRCS=(
  muext.c
  dllload.c
  libx.cpp
  debug.cpp
  classfac.cpp
  ssomgr.cpp
  traycmn.cpp
  trayitem.cpp
  trayclok.cpp
  trayreg.cpp
  taskbar.cpp
  startmnu.cpp
  util.cpp
  bandsite.cpp
  initcab.cpp
  mixer.cpp
  taskband.cpp
  tray.cpp
  traynot.cpp
  trayprop.cpp
)

OK=()
FAIL=()
for f in "${SRCS[@]}"; do
  extra=()
  if [[ "${f}" == *.cpp ]]; then
    extra=(-fno-rtti -fno-exceptions)
  fi
  echo "[nt51-explorer] compiling ${f}"
  if clang-19 "${COMMON_FLAGS[@]}" -iquote "${OUT_DIR}/sdk_overlay" "${extra[@]}" -c "${EXP_SRC}/${f}" -o "${OBJ_DIR}/${f%.*}.o"; then
    echo "  -> OK: ${f}"
    OK+=("${f}")
  else
    echo "  -> FAIL: ${f}"
    FAIL+=("${f}")
  fi
done

echo "[nt51-explorer] summary: OK=${#OK[@]} (${OK[*]:-none}) FAIL=${#FAIL[@]} (${FAIL[*]:-none})"

OK_OBJS=()
for f in "${OK[@]}"; do
  OK_OBJS+=("${OBJ_DIR}/${f%.*}.o")
done
if [[ ${#OK_OBJS[@]} -gt 0 ]]; then
  OK_OBJS+=("${OUT_DIR}/obj/nt51_wasm_asm.o")
  echo "[nt51-explorer] linking ${#OK_OBJS[@]} compiled object files -> out/nt51_explorer.wasm"
  "${LLD}" -flavor wasm \
    --no-entry \
    --export-all \
    --allow-undefined \
    --allow-multiple-definition \
    -o "${OUT_DIR}/nt51_explorer.wasm" \
    "${OK_OBJS[@]}"
  cp "${OUT_DIR}/nt51_explorer.wasm" "${HERE}/../../public/vibedos-wasm/nt51-explorer.wasm"
  ls -lh "${OUT_DIR}/nt51_explorer.wasm" "${HERE}/../../public/vibedos-wasm/nt51-explorer.wasm"
fi
