#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
VIBEOS_ROOT="$(cd "${HERE}/../.." && pwd)"
WASM_OUT="${VIBEOS_ROOT}/public/vibedos-wasm"
OUT_DIR="${HERE}/out"
OBJ_DIR="${OUT_DIR}/obj"
OVERLAY="${OUT_DIR}/overlay"
LLD="/home/dev/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/rust-lld"

mkdir -p "${OBJ_DIR}" "${WASM_OUT}"

# Stage clean read-only overlay (strips DOS 0x1A EOF bytes, adds lowercase header symlinks)
node "${HERE}/prepare_msdos_overlay.mjs"

CFLAGS=(
  --target=wasm32-unknown-unknown
  -std=gnu89
  -Os
  -nostdinc
  -fno-builtin
  -fms-extensions
  -include "${HERE}/shim/msdos_preinc.h"
  -I"${HERE}/shim"
  -I"${OVERLAY}/H"
  -I"${OVERLAY}/INC"
  -Wno-deprecated-non-prototype
  -Wno-implicit-function-declaration
  -Wno-implicit-int
  -Wno-return-type
  -Wno-pointer-sign
  -Wno-int-conversion
  -Wno-incompatible-pointer-types
  -Wno-parentheses
  -Wno-comment
  -Wno-format
  -Wno-dangling-else
  -Wno-switch
  -Wno-unused-value
  -Wno-logical-op-parentheses
  -Wno-bitwise-op-parentheses
  -Wno-extra-tokens
  -Wno-macro-redefined
  -Wno-pointer-to-int-cast
  -Wno-int-to-pointer-cast
  -Wno-implicit-fallthrough
  -Wno-empty-body
  -Wno-missing-braces
  -Wno-gcc-compat
)

# 1. Assemble native wasm32 asm helpers -> standalone msdos-wasm-asm.wasm (0 imports)
echo "[msdos-wasm] assembling msdos_wasm_asm.S -> msdos-wasm-asm.wasm"
clang-19 --target=wasm32-unknown-unknown -c "${HERE}/msdos_wasm_asm.S" -o "${OBJ_DIR}/msdos_wasm_asm.o"
"${LLD}" -flavor wasm \
  --no-entry \
  --export-all \
  -o "${WASM_OUT}/msdos-wasm-asm.wasm" \
  "${OBJ_DIR}/msdos_wasm_asm.o"

# 2. Compile shared DOS/CRT runtime
echo "[msdos-wasm] compiling msdos_crt.c"
clang-19 "${CFLAGS[@]}" -c "${HERE}/msdos_crt.c" -o "${OBJ_DIR}/msdos_crt.o"

# Helper to build a target from a list of C source files + optional extra -I / -D flags
build_target() {
  local name="$1"
  local extra_flags_str="$2"
  shift 2
  local srcs=("$@")
  local tdir="${OBJ_DIR}/${name}"
  rm -rf "${tdir}"
  mkdir -p "${tdir}"
  local objs=("${OBJ_DIR}/msdos_wasm_asm.o" "${OBJ_DIR}/msdos_crt.o")
  local extra_flags=()
  if [[ -n "${extra_flags_str}" ]]; then
    # shellcheck disable=SC2206
    extra_flags=(${extra_flags_str})
  fi
  local ok=1
  for src in "${srcs[@]}"; do
    local base
    base="$(basename "${src}" .C)"
    base="$(basename "${base}" .c)"
    local obj="${tdir}/${base}.o"
    if ! clang-19 "${CFLAGS[@]}" "${extra_flags[@]}" -x c -c "${src}" -o "${obj}" 2>"${tdir}/${base}.err"; then
      echo "[msdos-wasm] SKIP ${name}: failed compiling ${src}"
      head -n 8 "${tdir}/${base}.err"
      ok=0
      break
    fi
    objs+=("${obj}")
  done
  if [[ "${ok}" -eq 1 ]]; then
    if "${LLD}" -flavor wasm \
      --no-entry \
      --export-all \
      --allow-undefined \
      -o "${WASM_OUT}/msdos-${name}.wasm" \
      "${objs[@]}" 2>"${tdir}/link.err"; then
      local sz
      sz="$(stat -c%s "${WASM_OUT}/msdos-${name}.wasm")"
      echo "[msdos-wasm] OK   msdos-${name}.wasm (${sz} bytes)"
    else
      echo "[msdos-wasm] SKIP ${name}: link failed"
      head -n 10 "${tdir}/link.err"
    fi
  fi
}

# 3. Real MS-DOS v4.0 INC library modules (CDS, DPB, ERRTST, SYSVAR)
build_target "inc-lib" "-I${OVERLAY}/INC" \
  "${OVERLAY}/INC/CDS.C" \
  "${OVERLAY}/INC/DPB.C" \
  "${OVERLAY}/INC/ERRTST.C" \
  "${OVERLAY}/INC/SYSVAR.C"

# 3b. Real MS-DOS v4.0 KSTRING international string helper
build_target "kstring" "-I${OVERLAY}/INC" \
  "${OVERLAY}/INC/KSTRING.C"

# 4. Real MS-DOS v4.0 FC (File Compare)
build_target "fc" "-I${OVERLAY}/CMD/FC" \
  "${OVERLAY}/CMD/FC/FC.C" \
  "${OVERLAY}/CMD/FC/ERROR.C" \
  "${OVERLAY}/CMD/FC/FGETL.C" \
  "${OVERLAY}/CMD/FC/NTOI.C" \
  "${OVERLAY}/CMD/FC/UPDATE.C"

# 5. Single-file CMD utilities
for cmd in ATTRIB JOIN SUBST MEM REPLACE FILESYS BACKUP; do
  lower="$(echo "${cmd}" | tr '[:upper:]' '[:lower:]')"
  build_target "${lower}" "-I${OVERLAY}/CMD/${cmd}" \
    "${OVERLAY}/CMD/${cmd}/${cmd}.C"
done

# 6. RESTORE (multi-file)
build_target "restore" "-I${OVERLAY}/CMD/RESTORE" \
  "${OVERLAY}/CMD/RESTORE"/R*.C

# 7. FDISK (multi-file)
build_target "fdisk" "-I${OVERLAY}/CMD/FDISK" \
  "${OVERLAY}/CMD/FDISK"/*.C

# 8. MEMM/EMM & SMARTDRV C modules
build_target "emm" "-I${OVERLAY}/MEMM/EMM" \
  "${OVERLAY}/MEMM/EMM/EMM40.C" \
  "${OVERLAY}/MEMM/EMM/EMMFUNCT.C"

build_target "mapdma" "-I${OVERLAY}/MEMM/MEMM" \
  "${OVERLAY}/MEMM/MEMM/MAPDMA.C"

build_target "smartdrv" "-I${OVERLAY}/DEV/SMARTDRV" \
  "${OVERLAY}/DEV/SMARTDRV/FLUSH13.C"

echo "=== BUILT MSDOS WASM BINARIES ==="
ls -lh "${WASM_OUT}"/msdos-*.wasm
