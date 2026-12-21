#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
NT51="/home/dev/src/NT5.1/Source/XPSP1/NT"
CMD="${NT51}/base/cmd"
OUT_DIR="${HERE}/out"
OBJ_DIR="${OUT_DIR}/obj_cmd"
CMD_INC="${OUT_DIR}/cmd_inc"
LLD="/home/dev/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/rust-lld"

node "${HERE}/prepare_sdk_overlay.mjs"
mkdir -p "${OBJ_DIR}" "${CMD_INC}"

# Assemble real native wasm32 replacements for NT5.1 x86 inline __asm routines.
mkdir -p "${OUT_DIR}/obj"
clang-19 --target=wasm32-unknown-unknown -c "${HERE}/nt51_wasm_asm.S" -o "${OUT_DIR}/obj/nt51_wasm_asm.o"

# Generate cmdmsg.h from real NT5.1 base/cmd/cmdmsg.mc (message compiler output).
python3 - "${CMD}/cmdmsg.mc" "${CMD_INC}/cmdmsg.h" << 'PY'
import re, sys
src = open(sys.argv[1], 'r', errors='replace').read()
lines = ['#ifndef VIBEOS_NT51_CMDMSG_H', '#define VIBEOS_NT51_CMDMSG_H']
cur_id = 1
seen = set()
for m in re.finditer(r'MessageId\s*=\s*([0-9]+|0x[0-9a-fA-F]+|\+1)?[\s\S]*?SymbolicName\s*=\s*([A-Za-z0-9_]+)', src, re.I):
    raw_id = (m.group(1) or '').strip()
    if raw_id and raw_id != '+1':
        cur_id = int(raw_id, 0)
    sym = m.group(2)
    if sym not in seen:
        seen.add(sym)
        lines.append(f'#define {sym} ((unsigned long){cur_id})')
    cur_id += 1
lines.append('#ifndef MSG_FIRST_CMD_MSG_ID')
lines.append('#define MSG_FIRST_CMD_MSG_ID ((unsigned long)10000)')
lines.append('#endif')
lines.append('#endif')
open(sys.argv[2], 'w').write('\n'.join(lines) + '\n')
print(f'[nt51-cmd] generated {sys.argv[2]} with {len(seen)} message IDs')
PY

CLANG_INC="$(clang-19 -print-resource-dir)/include"

CFLAGS=(
  --target=wasm32-unknown-unknown
  -fms-extensions
  -fms-compatibility
  -fshort-wchar
  -fcommon
  -Os
  -nostdinc
  -isystem "${CLANG_INC}"
  -fno-builtin
  -D_X86_ -D_M_IX86 -D_MSC_VER=1300
  -D_WIN32 -DWIN32 -DNT -D_WIN32_WINNT=0x0501 -DWINVER=0x0501 -DUNICODE -D_UNICODE
  '-Dtry=for(int _nt_try=1;_nt_try;_nt_try=0)'
  '-Dexcept(...)=if(0)'
  '-Dfinally=for(int _nt_fin=1;_nt_fin;_nt_fin=0)'
  '-Dleave=break'
  -DWIN32_LEAN_AND_MEAN=0
  -Wno-everything
  -include "${HERE}/sdk_preinc.h"
  -I"${OUT_DIR}/sdk_overlay"
  -I"${CMD_INC}"
  -I"${CMD}"
  -I"${NT51}/public/sdk/inc"
  -I"${NT51}/public/sdk/inc/crt"
  -I"${NT51}/public/internal/shell/inc"
  -I"${NT51}/public/internal/base/inc"
  -I"${NT51}/public/internal/windows/inc"
  -I"${NT51}/shell/inc"
)

SRCS=(
  cbatch.c cchcp.c cclock.c cdata.c cdebug.c cenv.c cext.c cfile.c
  cinfo.c cinit.c ckeys.c clex.c cmd.c cmem.c cop.c console.c
  cother.c cparse.c cpath.c cpparse.c cpwork.c csig.c ctools1.c
  ctools2.c ctools3.c del.c dir.c display.c ffirst.c hstoi.c
  start.c string.c tree.c uipriv.c readcon.c complete.c
)

OBJS=()
OK=()
FAIL=()
for f in "${SRCS[@]}"; do
  src_file="${CMD}/${f}"
  if [[ "${f}" == "cbatch.c" ]]; then
    src_file="${OUT_DIR}/cmd_inc/cbatch.c"
    sed 's/(pch - AnsiBuf)/((char *)pch - (char *)AnsiBuf)/' "${CMD}/${f}" > "${src_file}"
  fi
  if clang-19 "${CFLAGS[@]}" -c "${src_file}" -o "${OBJ_DIR}/${f%.c}.o" 2>"${OBJ_DIR}/${f%.c}.err"; then
    OK+=("${f}")
    OBJS+=("${OBJ_DIR}/${f%.c}.o")
  else
    FAIL+=("${f}")
  fi
done

echo "[nt51-cmd] summary: OK=${#OK[@]} / ${#SRCS[@]}  FAIL=${#FAIL[@]}"
if [[ ${#FAIL[@]} -gt 0 ]]; then
  echo "[nt51-cmd] failed: ${FAIL[*]}"
  head -n 8 "${OBJ_DIR}/${FAIL[0]%.c}.err"
fi
if [[ ${#OBJS[@]} -gt 0 ]]; then
  OBJS+=("${OUT_DIR}/obj/nt51_wasm_asm.o")
  "${LLD}" -flavor wasm --no-entry --export-all --allow-undefined --allow-multiple-definition -o "${OUT_DIR}/nt51_cmd.wasm" "${OBJS[@]}"
  ls -lh "${OUT_DIR}/nt51_cmd.wasm"
fi
