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
  local crt_dir="$4"
  shift 4
  local -a expected_rels=("$@")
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

  local -a objs=()
  local ok=0
  local idx=0
  local rel src base obj err

  # Fail-closed compilation: every expected module must exist and compile cleanly.
  for rel in "${expected_rels[@]}"; do
    src="${coreos_dir}/${rel}"
    if [[ ! -f "${src}" ]]; then
      echo "ERROR [ce${ver}]: missing expected source: ${src}" >&2
      exit 1
    fi
    base="$(basename "${src}")"
    obj="${obj_dir}/${idx}_${base%.c}.o"
    err="${log_dir}/${idx}_${base%.c}.err"
    idx=$((idx + 1))
    if ! "${CLANG}" "${cflags[@]}" -c "${src}" -o "${obj}" 2>"${err}"; then
      echo "ERROR [ce${ver}]: failed to compile ${rel}:" >&2
      cat "${err}" >&2
      exit 1
    fi
    objs+=("${obj}")
    ok=$((ok + 1))
  done

  local expected_count="${#expected_rels[@]}"
  if (( ok != expected_count )); then
    echo "ERROR [ce${ver}]: compiled ${ok} modules, expected ${expected_count}" >&2
    exit 1
  fi
  if (( ok < 20 )); then
    echo "ERROR [ce${ver}]: too few real modules compiled (${ok})" >&2
    exit 1
  fi

  # Compile runtime with exact expected module count and perform strict zero-import link.
  local rt_obj="${obj_dir}/00_wince_rt.o"
  "${CLANG}" "${cflags[@]}" \
    -DVIBE_WINCE_SOURCE_VERSION="${ver}" \
    -DVIBE_WINCE_COMPILED_MODULES="${ok}" \
    -c "${HERE}/wince_rt.c" -o "${rt_obj}"

  if ! "${WASM_LD}" --no-entry --export-all --strip-debug -o "${out_wasm}" "${rt_obj}" "${objs[@]}" 2>"${log_dir}/link.err"; then
    echo "ERROR [ce${ver}]: strict zero-import link failed:" >&2
    cat "${log_dir}/link.err" >&2
    exit 1
  fi

  local size_bytes
  size_bytes="$(stat -c%s "${out_wasm}")"
  if (( size_bytes >= 26214400 )); then
    echo "ERROR [ce${ver}]: ${out_wasm} exceeds 25 MiB (${size_bytes} bytes)" >&2
    exit 1
  fi

  "${WASM_VALIDATE}" "${out_wasm}"
  if grep -qa "signature_mismatch:" "${out_wasm}"; then
    echo "ERROR [ce${ver}]: ${out_wasm} contains wasm-ld signature_mismatch thunks:" >&2
    strings "${out_wasm}" | grep "signature_mismatch:" >&2 || true
    exit 1
  fi
  "${NODE}" -e "
    const fs = require('fs');
    const [wasmPath, verStr, expModStr] = process.argv.slice(1);
    const buf = fs.readFileSync(wasmPath);
    if (!WebAssembly.validate(buf)) { console.error('WebAssembly.validate FAILED'); process.exit(1); }
    const mod = new WebAssembly.Module(buf);
    const imports = WebAssembly.Module.imports(mod);
    if (imports.length !== 0) { console.error('Expected 0 imports, got ' + imports.length); process.exit(1); }
    const exports = WebAssembly.Module.exports(mod).map(e => e.name);
    const inst = new WebAssembly.Instance(mod);
    const srcVer = inst.exports.wince_source_version();
    const modCnt = inst.exports.wince_module_count();
    if (srcVer !== Number(verStr)) { console.error('Unexpected srcVer: ' + srcVer); process.exit(1); }
    if (modCnt !== Number(expModStr)) { console.error('Unexpected modCnt: ' + modCnt); process.exit(1); }
    console.log('  [ce' + verStr + ' OK] ' + buf.length + ' B, imports=' + imports.length + ', exports=' + exports.length + ', srcVer=' + srcVer + ', modules=' + modCnt);
  " "${out_wasm}" "${ver}" "${ok}"

  rm -rf "${obj_dir}"
  echo "  [ce${ver}] compiled=${ok}/${expected_count} skipped=0 -> ${out_wasm} (${size_bytes} bytes)"
}

CE600_MODULES=(
  CORE/DLL/muldiv.c
  CORE/DLL/random.c
  STORAGE/FSDMGR/dlist.c
  CORE/CORELIBC/CRTW32/STRING/memccpy.c
  CORE/CORELIBC/CRTW32/STRING/memicmp.c
  CORE/CORELIBC/CRTW32/STRING/strcat.c
  CORE/CORELIBC/CRTW32/STRING/strchr.c
  CORE/CORELIBC/CRTW32/STRING/strcmp.c
  CORE/CORELIBC/CRTW32/STRING/strcspn.c
  CORE/CORELIBC/CRTW32/STRING/strlwr.c
  CORE/CORELIBC/CRTW32/STRING/strncat.c
  CORE/CORELIBC/CRTW32/STRING/strncat_s.c
  CORE/CORELIBC/CRTW32/STRING/strncmp.c
  CORE/CORELIBC/CRTW32/STRING/strncpy.c
  CORE/CORELIBC/CRTW32/STRING/strncpy_s.c
  CORE/CORELIBC/CRTW32/STRING/strpbrk.c
  CORE/CORELIBC/CRTW32/STRING/strrchr.c
  CORE/CORELIBC/CRTW32/STRING/strspn.c
  CORE/CORELIBC/CRTW32/STRING/strstr.c
  CORE/CORELIBC/CRTW32/STRING/strupr.c
  CORE/CORELIBC/CRTW32/STRING/strtok.c
  CORE/CORELIBC/CRTW32/STRING/strtok_s.c
  CORE/CORELIBC/CRTW32/STRING/_stricmp.c
  CORE/CORELIBC/CRTW32/STRING/_strnicmp.c
  CORE/CORELIBC/CRTW32/STRING/_strnset.c
  CORE/CORELIBC/CRTW32/STRING/_strrev.c
  CORE/CORELIBC/CRTW32/STRING/_strset.c
  CORE/CORELIBC/CRTW32/STRING/strnset_s.c
  CORE/CORELIBC/CRTW32/STRING/strset_s.c
  CORE/CORELIBC/CRTW32/STRING/wcscat.c
  CORE/CORELIBC/CRTW32/STRING/wcschr.c
  CORE/CORELIBC/CRTW32/STRING/wcscmp.c
  CORE/CORELIBC/CRTW32/STRING/wcscpy.c
  CORE/CORELIBC/CRTW32/STRING/wcscspn.c
  CORE/CORELIBC/CRTW32/STRING/wcsicmp.c
  CORE/CORELIBC/CRTW32/STRING/wcslen.c
  CORE/CORELIBC/CRTW32/STRING/wcslwr.c
  CORE/CORELIBC/CRTW32/STRING/wcsncat.c
  CORE/CORELIBC/CRTW32/STRING/wcsncat_s.c
  CORE/CORELIBC/CRTW32/STRING/wcsncmp.c
  CORE/CORELIBC/CRTW32/STRING/wcsncpy.c
  CORE/CORELIBC/CRTW32/STRING/wcsncpy_s.c
  CORE/CORELIBC/CRTW32/STRING/wcsnicmp.c
  CORE/CORELIBC/CRTW32/STRING/wcspbrk.c
  CORE/CORELIBC/CRTW32/STRING/wcsrchr.c
  CORE/CORELIBC/CRTW32/STRING/wcsrev.c
  CORE/CORELIBC/CRTW32/STRING/wcsspn.c
  CORE/CORELIBC/CRTW32/STRING/wcsstr.c
  CORE/CORELIBC/CRTW32/STRING/wcsupr.c
  CORE/CORELIBC/CRTW32/STRING/wcstok.c
  CORE/CORELIBC/CRTW32/STRING/wcstok_s.c
  CORE/CORELIBC/CRTW32/STRING/_wcsnset.c
  CORE/CORELIBC/CRTW32/STRING/_wcsset.c
  CORE/CORELIBC/CRTW32/STRING/wcsnset_s.c
  CORE/CORELIBC/CRTW32/STRING/wcsset_s.c
  CORE/CORELIBC/CRTW32/STRING/strlen_s.c
  CORE/CORELIBC/CRTW32/STRING/wcslen_s.c
  CORE/CORELIBC/CRTW32/STRING/strcat_s.c
  CORE/CORELIBC/CRTW32/STRING/strcpy_s.c
  CORE/CORELIBC/CRTW32/STRING/wcscat_s.c
  CORE/CORELIBC/CRTW32/STRING/wcscpy_s.c
  CORE/CORELIBC/CRTW32/STRING/memcpy_s.c
  CORE/CORELIBC/CRTW32/STRING/memmove_s.c
  CORE/CORELIBC/CRTW32/MISC/labs.c
  CORE/CORELIBC/CRTW32/MISC/div.c
  CORE/CORELIBC/CRTW32/MISC/ldiv.c
  CORE/CORELIBC/CRTW32/MISC/byteswap.c
  CORE/CORELIBC/CRTW32/MISC/countlead.c
  CORE/CORELIBC/CRTW32/MISC/countonebits.c
  CORE/CORELIBC/CRTW32/MISC/countonebits64.c
  CORE/CORELIBC/CRTW32/MISC/mulhigh.c
  CORE/CORELIBC/CRTW32/MISC/mulunsignedhigh.c
  CORE/CORELIBC/CRTW32/MISC/encptr.c
  CORE/CORELIBC/CRTW32/MISC/purevirt.c
  CORE/CORELIBC/CRTW32/MISC/qsort.c
  CORE/CORELIBC/CRTW32/MISC/qsort_s.c
  CORE/CORELIBC/CRTW32/CONVERT/_atoi64.c
  CORE/CORELIBC/CRTW32/CONVERT/atox.c
  CORE/CORELIBC/CRTW32/CONVERT/_wtol.c
  CORE/CORELIBC/CRTW32/CONVERT/_wtoll.c
  CORE/CORELIBC/CRTW32/CONVERT/swab.c
)

CE700_MODULES=(
  core/dll/muldiv.c
  core/dll/random.c
  core/dll/dlist.c
  core/corelibc/crtw32/string/memccpy.c
  core/corelibc/crtw32/string/memicmp.c
  core/corelibc/crtw32/string/strcat.c
  core/corelibc/crtw32/string/strchr.c
  core/corelibc/crtw32/string/strcmp.c
  core/corelibc/crtw32/string/strcspn.c
  core/corelibc/crtw32/string/strlwr.c
  core/corelibc/crtw32/string/strncat.c
  core/corelibc/crtw32/string/strncat_s.c
  core/corelibc/crtw32/string/strncmp.c
  core/corelibc/crtw32/string/strncpy.c
  core/corelibc/crtw32/string/strncpy_s.c
  core/corelibc/crtw32/string/strpbrk.c
  core/corelibc/crtw32/string/strrchr.c
  core/corelibc/crtw32/string/strspn.c
  core/corelibc/crtw32/string/strstr.c
  core/corelibc/crtw32/string/strupr.c
  core/corelibc/crtw32/string/strtok.c
  core/corelibc/crtw32/string/strtok_s.c
  core/corelibc/crtw32/string/_stricmp.c
  core/corelibc/crtw32/string/_strnicmp.c
  core/corelibc/crtw32/string/_strnset.c
  core/corelibc/crtw32/string/_strrev.c
  core/corelibc/crtw32/string/_strset.c
  core/corelibc/crtw32/string/strnset_s.c
  core/corelibc/crtw32/string/strset_s.c
  core/corelibc/crtw32/string/wcscat.c
  core/corelibc/crtw32/string/wcschr.c
  core/corelibc/crtw32/string/wcscmp.c
  core/corelibc/crtw32/string/wcscpy.c
  core/corelibc/crtw32/string/wcscspn.c
  core/corelibc/crtw32/string/wcsicmp.c
  core/corelibc/crtw32/string/wcslen.c
  core/corelibc/crtw32/string/wcslwr.c
  core/corelibc/crtw32/string/wcsncat.c
  core/corelibc/crtw32/string/wcsncat_s.c
  core/corelibc/crtw32/string/wcsncmp.c
  core/corelibc/crtw32/string/wcsncpy.c
  core/corelibc/crtw32/string/wcsncpy_s.c
  core/corelibc/crtw32/string/wcsnicmp.c
  core/corelibc/crtw32/string/wcspbrk.c
  core/corelibc/crtw32/string/wcsrchr.c
  core/corelibc/crtw32/string/wcsrev.c
  core/corelibc/crtw32/string/wcsspn.c
  core/corelibc/crtw32/string/wcsstr.c
  core/corelibc/crtw32/string/wcsupr.c
  core/corelibc/crtw32/string/wcstok.c
  core/corelibc/crtw32/string/wcstok_s.c
  core/corelibc/crtw32/string/_wcsnset.c
  core/corelibc/crtw32/string/_wcsset.c
  core/corelibc/crtw32/string/wcsnset_s.c
  core/corelibc/crtw32/string/wcsset_s.c
  core/corelibc/crtw32/string/strlen_s.c
  core/corelibc/crtw32/string/wcslen_s.c
  core/corelibc/crtw32/string/strcat_s.c
  core/corelibc/crtw32/string/strcpy_s.c
  core/corelibc/crtw32/string/wcscat_s.c
  core/corelibc/crtw32/string/wcscpy_s.c
  core/corelibc/crtw32/string/memcpy_s.c
  core/corelibc/crtw32/string/memmove_s.c
  core/corelibc/crtw32/misc/labs.c
  core/corelibc/crtw32/misc/div.c
  core/corelibc/crtw32/misc/ldiv.c
  core/corelibc/crtw32/misc/byteswap.c
  core/corelibc/crtw32/misc/countlead.c
  core/corelibc/crtw32/misc/countonebits.c
  core/corelibc/crtw32/misc/countonebits64.c
  core/corelibc/crtw32/misc/mulhigh.c
  core/corelibc/crtw32/misc/mulunsignedhigh.c
  core/corelibc/crtw32/misc/encptr.c
  core/corelibc/crtw32/misc/purevirt.c
  core/corelibc/crtw32/misc/qsort.c
  core/corelibc/crtw32/misc/qsort_s.c
  core/corelibc/crtw32/misc/bsearch.c
  core/corelibc/crtw32/misc/bsearch_s.c
  core/corelibc/crtw32/convert/_wchartodigit.c
  core/corelibc/crtw32/convert/strtol.c
  core/corelibc/crtw32/convert/strtoq.c
  core/corelibc/crtw32/convert/atox.c
  core/corelibc/crtw32/convert/atoi64.c
  core/corelibc/crtw32/convert/wcstol.c
  core/corelibc/crtw32/convert/wcstoq.c
  core/corelibc/crtw32/convert/wtoi64.c
  core/corelibc/crtw32/convert/wtox.c
  core/corelibc/crtw32/convert/swab.c
)

CE800_MODULES=(
  core/dll/muldiv.c
  core/dll/random.c
  core/dll/dlist.c
  core/dll/slist_common.c
  core/dll/timeutil.c
  core/corelibc/crtw32/string/memccpy.c
  core/corelibc/crtw32/string/memchr.c
  core/corelibc/crtw32/string/strcat.c
  core/corelibc/crtw32/string/strchr.c
  core/corelibc/crtw32/string/strcmp.c
  core/corelibc/crtw32/string/strcspn.c
  core/corelibc/crtw32/string/strlen.c
  core/corelibc/crtw32/string/strncat.c
  core/corelibc/crtw32/string/strncat_s.c
  core/corelibc/crtw32/string/strncmp.c
  core/corelibc/crtw32/string/strncpy.c
  core/corelibc/crtw32/string/strncpy_s.c
  core/corelibc/crtw32/string/strpbrk.c
  core/corelibc/crtw32/string/strrchr.c
  core/corelibc/crtw32/string/strspn.c
  core/corelibc/crtw32/string/strstr.c
  core/corelibc/crtw32/string/strtok_s.c
  core/corelibc/crtw32/string/strnset.c
  core/corelibc/crtw32/string/strncnt.c
  core/corelibc/crtw32/string/strrev.c
  core/corelibc/crtw32/string/strset.c
  core/corelibc/crtw32/string/strnset_s.c
  core/corelibc/crtw32/string/strset_s.c
  core/corelibc/crtw32/string/wcscat.c
  core/corelibc/crtw32/string/wcschr.c
  core/corelibc/crtw32/string/wcscmp.c
  core/corelibc/crtw32/string/wcscspn.c
  core/corelibc/crtw32/string/wcslen.c
  core/corelibc/crtw32/string/wcsncat.c
  core/corelibc/crtw32/string/wcsncat_s.c
  core/corelibc/crtw32/string/wcsncmp.c
  core/corelibc/crtw32/string/wcsncpy.c
  core/corelibc/crtw32/string/wcsncpy_s.c
  core/corelibc/crtw32/string/wcspbrk.c
  core/corelibc/crtw32/string/wcsrchr.c
  core/corelibc/crtw32/string/wcsrev.c
  core/corelibc/crtw32/string/wcsspn.c
  core/corelibc/crtw32/string/wcsstr.c
  core/corelibc/crtw32/string/wcstok_s.c
  core/corelibc/crtw32/string/wcsnset.c
  core/corelibc/crtw32/string/wcsncnt.c
  core/corelibc/crtw32/string/wcsset.c
  core/corelibc/crtw32/string/wcsnset_s.c
  core/corelibc/crtw32/string/wcsset_s.c
  core/corelibc/crtw32/string/strlen_s.c
  core/corelibc/crtw32/string/wcslen_s.c
  core/corelibc/crtw32/string/strcat_s.c
  core/corelibc/crtw32/string/strcpy_s.c
  core/corelibc/crtw32/string/wcscat_s.c
  core/corelibc/crtw32/string/wcscpy_s.c
  core/corelibc/crtw32/string/memcpy_s.c
  core/corelibc/crtw32/string/memmove_s.c
  core/corelibc/crtw32/misc/labs.c
  core/corelibc/crtw32/misc/div.c
  core/corelibc/crtw32/misc/ldiv.c
  core/corelibc/crtw32/misc/bswap.c
  core/corelibc/crtw32/misc/lfind.c
  core/corelibc/crtw32/misc/lfind_s.c
  core/corelibc/crtw32/misc/llabs.c
  core/corelibc/crtw32/misc/qsort.c
  core/corelibc/crtw32/misc/qsort_s.c
  core/corelibc/crtw32/misc/stdlldiv.c
  core/corelibc/crtw32/misc/bsearch.c
  core/corelibc/crtw32/misc/bsearch_s.c
  core/corelibc/crtw32/convert/wchtodig.c
  core/corelibc/crtw32/convert/swab.c
)

echo "=== Building WINCE600 -> vibe-wince600.wasm ==="
build_version 600 0x0600 \
  /home/dev/src/WINCE600/PRIVATE/WINCEOS/COREOS \
  /home/dev/src/WINCE600/PRIVATE/WINCEOS/COREOS/CORE/CORELIBC/CRTW32 \
  "${CE600_MODULES[@]}"

echo "=== Building WINCE700 -> vibe-wince700.wasm ==="
build_version 700 0x0700 \
  /home/dev/src/WINCE700/private/winceos/COREOS \
  /home/dev/src/WINCE700/private/winceos/COREOS/core/corelibc/crtw32 \
  "${CE700_MODULES[@]}"

echo "=== Building WINCE800 -> vibe-wince800.wasm ==="
build_version 800 0x0800 \
  /home/dev/src/WINCE800/private/winceos/COREOS \
  /home/dev/src/WINCE800/private/winceos/COREOS/core/corelibc/crtw32 \
  "${CE800_MODULES[@]}"

echo "=== Done ==="
df -h /
