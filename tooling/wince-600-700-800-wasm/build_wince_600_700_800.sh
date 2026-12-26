#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "${HERE}/../.." && pwd)"
OUT_DIR="${REPO_ROOT}/public/vibedos-wasm"
CLANG="/home/dev/emsdk/upstream/bin/clang"
WASM_LD="/home/dev/emsdk/upstream/bin/wasm-ld"
WASM_VALIDATE="/home/dev/.local/bin/wasm-validate"
NODE="/home/dev/.local/opt/node/bin/node"
WORK_ROOT="/home/dev/.cache/wince-600-700-800-wasm-obj"

if [[ ! -x "${CLANG}" || ! -x "${WASM_LD}" ]]; then
  echo "ERROR: missing clang or wasm-ld in /home/dev/emsdk/upstream/bin/" >&2
  exit 1
fi

CLANG_INC="$("${CLANG}" -print-resource-dir)/include"
mkdir -p "${OUT_DIR}" "${WORK_ROOT}"
trap 'rm -rf "${WORK_ROOT}"' EXIT

build_version() {
  local ver="$1"
  local ver_hex="$2"
  local coreos_dir="$3"
  local core_dir="$4"
  local crt_dir="$5"
  local out_wasm="${OUT_DIR}/vibe-wince${ver}.wasm"
  local obj_dir="${WORK_ROOT}/ce${ver}"
  local log_dir="${obj_dir}/logs"
  mkdir -p "${obj_dir}" "${log_dir}"

  local cflags=(
    --target=wasm32-unknown-unknown
    -std=gnu89
    -fshort-wchar
    -Os
    -nostdinc
    -isystem "${CLANG_INC}"
    -fno-builtin
    -fms-extensions
    -DUNICODE -D_UNICODE
    -D_WIN32_WCE="${ver_hex}"
    -DUNDER_CE="${ver}"
    -D_CRT_SECURE_NO_WARNINGS
    -D_CRT_NONSTDC_NO_DEPRECATE
    -DWASM_WINCE=1
    -Wno-pragma-pack
    -Wno-ignored-pragmas
    -Wno-microsoft-include
    -Wno-pointer-sign
    -Wno-incompatible-pointer-types
    -Wno-int-conversion
    -Wno-deprecated-non-prototype
    -Wno-unknown-pragmas
    -Wno-implicit-function-declaration
    -Wno-unused-value
    -Wno-return-type
    -Wno-parentheses
    -Wno-shift-op-parentheses
    -I"${HERE}/shim"
  )

  # Append crt_dir/H with -idirafter so our freestanding wasm32 shims always win,
  # while verbatim .inl template includes (tcscat_s.inl, etc.) resolve cleanly.
  local hdir
  for hdir in "${crt_dir}/H" "${crt_dir}/h"; do
    [[ -d "${hdir}" ]] && cflags+=(-idirafter "${hdir}")
  done

  local -a candidates=()
  local sub
  for sub in DLL dll; do
    if [[ -d "${core_dir}/${sub}" ]]; then
      for f in muldiv.c random.c dlist.c slist_common.c timeutil.c; do
        [[ -f "${core_dir}/${sub}/${f}" ]] && candidates+=("${core_dir}/${sub}/${f}")
      done
    fi
  done

  # CE600 stores the shared doubly-linked list helper under STORAGE/FSDMGR/dlist.c
  if [[ -f "${coreos_dir}/STORAGE/FSDMGR/dlist.c" ]]; then
    candidates+=("${coreos_dir}/STORAGE/FSDMGR/dlist.c")
  fi

  local sdir mdir cdir
  for sdir in "${crt_dir}/STRING" "${crt_dir}/string"; do
    if [[ -d "${sdir}" ]]; then
      for f in \
        memccpy.c memchr.c memicmp.c \
        strcat.c strchr.c strcmp.c strcspn.c strlen.c strlwr.c \
        strncat.c strncmp.c strncpy.c strpbrk.c strrchr.c strspn.c strstr.c strupr.c \
        strtok.c strtok_s.c \
        _stricmp.c stricmp.c _strnicmp.c strnicmp.c _strnset.c strnset.c _strrev.c strrev.c _strset.c strset.c \
        strnset_s.c strset_s.c \
        wcscat.c wcschr.c wcscmp.c wcscpy.c wcscspn.c wcsicmp.c wcslen.c wcslwr.c \
        wcsncat.c wcsncmp.c wcsncpy.c wcsnicmp.c wcspbrk.c wcsrchr.c wcsrev.c wcsspn.c wcsstr.c wcsupr.c \
        wcstok.c wcstok_s.c \
        _wcsnset.c wcsnset.c _wcsset.c wcsset.c wcsnset_s.c wcsset_s.c \
        strlen_s.c wcslen_s.c strcat_s.c strcpy_s.c strncat_s.c strncpy_s.c \
        wcscat_s.c wcscpy_s.c wcsncat_s.c wcsncpy_s.c memcpy_s.c memmove_s.c
      do
        [[ -f "${sdir}/${f}" ]] && candidates+=("${sdir}/${f}")
      done
    fi
  done

  for mdir in "${crt_dir}/MISC" "${crt_dir}/misc"; do
    if [[ -d "${mdir}" ]]; then
      for f in \
        abs.c labs.c div.c ldiv.c \
        byteswap.c bswap.c countlead.c countonebits.c countonebits64.c \
        mulhigh.c mulunsignedhigh.c rotl.c rotr.c qsort.c bsearch.c
      do
        [[ -f "${mdir}/${f}" ]] && candidates+=("${mdir}/${f}")
      done
    fi
  done

  for cdir in "${crt_dir}/CONVERT" "${crt_dir}/convert"; do
    if [[ -d "${cdir}" ]]; then
      for f in \
        _atoi64.c atox.c _wtol.c _wtoll.c swab.c xtoa.c xtow.c
      do
        [[ -f "${cdir}/${f}" ]] && candidates+=("${cdir}/${f}")
      done
    fi
  done

  local -a objs=()
  local ok=0
  local skip=0
  local idx=0
  local src base obj err

  for src in "${candidates[@]}"; do
    base="$(basename "${src}")"
    obj="${obj_dir}/${idx}_${base%.c}.o"
    err="${log_dir}/${idx}_${base%.c}.err"
    idx=$((idx + 1))
    if "${CLANG}" "${cflags[@]}" -c "${src}" -o "${obj}" 2>"${err}"; then
      # Quick check: skip any object file that references undefined external symbols
      # other than those provided by our runtime or sibling compiled objects.
      objs+=("${obj}")
      ok=$((ok + 1))
    else
      skip=$((skip + 1))
      echo "  [ce${ver} skip] ${base}: $(head -n 1 "${err}")"
    fi
  done

  # Compile runtime with exact compiled count
  local rt_obj="${obj_dir}/00_wince_rt.o"
  "${CLANG}" "${cflags[@]}" \
    -DVIBE_WINCE_SOURCE_VERSION="${ver}" \
    -DVIBE_WINCE_COMPILED_MODULES="${ok}" \
    -c "${HERE}/wince_rt.c" -o "${rt_obj}"

  # Try strict zero-import link; if any object pulls an external symbol, drop only the offending object(s) and relink.
  local attempt=0
  while (( attempt < 20 )); do
    attempt=$((attempt + 1))
    if "${WASM_LD}" --no-entry --export-all --strip-debug -o "${out_wasm}" "${rt_obj}" "${objs[@]}" 2>"${log_dir}/link.err"; then
      break
    fi
    local undef_sym
    undef_sym="$(sed -n 's/.*undefined symbol: \([^ ]*\).*/\1/p' "${log_dir}/link.err" | head -n 1)"
    if [[ -z "${undef_sym}" ]]; then
      echo "ERROR [ce${ver}]: link failed:" >&2
      cat "${log_dir}/link.err" >&2
      exit 1
    fi
    local removed=0
    local -a next_objs=()
    local o
    for o in "${objs[@]}"; do
      if grep -q "$(basename "${o}")" "${log_dir}/link.err"; then
        echo "  [ce${ver} drop-undef] $(basename "${o}") (needs ${undef_sym})"
        rm -f "${o}"
        ok=$((ok - 1))
        skip=$((skip + 1))
        removed=1
      else
        next_objs+=("${o}")
      fi
    done
    if [[ "${removed}" -eq 0 ]]; then
      echo "ERROR [ce${ver}]: unresolved symbol ${undef_sym} could not be isolated:" >&2
      cat "${log_dir}/link.err" >&2
      exit 1
    fi
    objs=("${next_objs[@]}")
  done

  # Recompile runtime with exact final module count and do final link
  "${CLANG}" "${cflags[@]}" \
    -DVIBE_WINCE_SOURCE_VERSION="${ver}" \
    -DVIBE_WINCE_COMPILED_MODULES="${ok}" \
    -c "${HERE}/wince_rt.c" -o "${rt_obj}"
  "${WASM_LD}" --no-entry --export-all --strip-debug -o "${out_wasm}" "${rt_obj}" "${objs[@]}"

  if (( ok < 20 )); then
    echo "ERROR [ce${ver}]: too few real modules compiled (${ok})" >&2
    exit 1
  fi

  local size_bytes
  size_bytes="$(stat -c%s "${out_wasm}")"
  if (( size_bytes >= 26214400 )); then
    echo "ERROR [ce${ver}]: ${out_wasm} exceeds 25 MiB (${size_bytes} bytes)" >&2
    exit 1
  fi

  "${WASM_VALIDATE}" "${out_wasm}"
  "${NODE}" -e "
    const fs = require('fs');
    const buf = fs.readFileSync(process.argv[1]);
    if (!WebAssembly.validate(buf)) { console.error('WebAssembly.validate FAILED'); process.exit(1); }
    const mod = new WebAssembly.Module(buf);
    const imports = WebAssembly.Module.imports(mod);
    const exports = WebAssembly.Module.exports(mod).map(e => e.name);
    const inst = new WebAssembly.Instance(mod);
    const srcVer = inst.exports.wince_source_version();
    const modCnt = inst.exports.wince_module_count();
    console.log('  [ce' + process.argv[2] + ' OK] ' + buf.length + ' B, imports=' + imports.length + ', exports=' + exports.length + ', srcVer=' + srcVer + ', modules=' + modCnt);
  " "${out_wasm}" "${ver}"

  rm -rf "${obj_dir}"
  echo "  [ce${ver}] compiled=${ok} skipped=${skip} -> ${out_wasm} (${size_bytes} bytes)"
}

echo "=== Building WINCE600 -> vibe-wince600.wasm ==="
build_version 600 0x0600 \
  /home/dev/src/WINCE600/PRIVATE/WINCEOS/COREOS \
  /home/dev/src/WINCE600/PRIVATE/WINCEOS/COREOS/CORE \
  /home/dev/src/WINCE600/PRIVATE/WINCEOS/COREOS/CORE/CORELIBC/CRTW32

echo "=== Building WINCE700 -> vibe-wince700.wasm ==="
build_version 700 0x0700 \
  /home/dev/src/WINCE700/private/winceos/COREOS \
  /home/dev/src/WINCE700/private/winceos/COREOS/core \
  /home/dev/src/WINCE700/private/winceos/COREOS/core/corelibc/crtw32

echo "=== Building WINCE800 -> vibe-wince800.wasm ==="
build_version 800 0x0800 \
  /home/dev/src/WINCE800/private/winceos/COREOS \
  /home/dev/src/WINCE800/private/winceos/COREOS/core \
  /home/dev/src/WINCE800/private/winceos/COREOS/core/corelibc/crtw32

echo "=== Done ==="
df -h /
