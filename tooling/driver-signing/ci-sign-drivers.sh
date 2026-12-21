#!/usr/bin/env bash
# Shared CI and local build + Authenticode signing script for vibeOS Windows guest drivers.
# Never prints private keys, PFX blobs, or passwords.
set +x
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
RUNBOOK="${SCRIPT_DIR}/SIGNING.md"

OUT_DIR="${OUT_DIR:-${REPO_ROOT}/dist/drivers}"
BUILD_DIR="${BUILD_DIR:-${TMPDIR:-/tmp}/vibeos-drv-build}"
DEFAULT_LOCAL_PFX="${HOME}/.config/vibeos/codesign.pfx"
DEFAULT_CER_PATH="${SCRIPT_DIR}/vibeos-codesign.cer"
HASH_ALG="${VIBEOS_CODE_SIGN_HASH:-sha1}"

while [[ $# -gt 0 ]]; do
    case "$1" in
        --out-dir)
            OUT_DIR="$2"
            shift 2
            ;;
        --build-dir)
            BUILD_DIR="$2"
            shift 2
            ;;
        --hash)
            HASH_ALG="$2"
            shift 2
            ;;
        -h|--help)
            cat <<'EOF'
Usage: ci-sign-drivers.sh [--out-dir DIR] [--build-dir DIR] [--hash sha1|sha256]

Signing material resolution order:
  1. CI secret mode:    VIBEOS_CODE_SIGN_PFX (base64 PKCS#12) + VIBEOS_CODE_SIGN_PASS
  2. Local PFX mode:    VIBEOS_CODE_SIGN_PFX_PATH (or ~/.config/vibeos/codesign.pfx) + VIBEOS_CODE_SIGN_PASS
  3. Local PEM mode:    VIBEOS_CODE_SIGN_KEY_PATH + VIBEOS_CODE_SIGN_CER_PATH

Expected public cert verification (optional pin, defaults to tooling/driver-signing/vibeos-codesign.cer if present):
  VIBEOS_CODE_SIGN_CER (base64 DER .cer) or VIBEOS_CODE_SIGN_CER_PATH (path to DER .cer)

See tooling/driver-signing/SIGNING.md for bootstrap instructions.
EOF
            exit 0
            ;;
        *)
            echo "ERROR: Unknown argument: $1" >&2
            exit 2
            ;;
    esac
done

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/vibeos-sign.XXXXXX")"
chmod 700 "${WORK_DIR}"
cleanup() {
    rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

KEY_PATH=""
CER_PATH=""
SOURCE_DESC=""

extract_pfx() {
    local pfx_file="$1"
    local out_key="${WORK_DIR}/signing.key"
    local out_pem="${WORK_DIR}/signing.pem"
    local out_cer="${WORK_DIR}/signing.cer"

    # Pass the password through env to avoid exposing it in process argv.
    export VIBEOS_CODE_SIGN_PASS="${VIBEOS_CODE_SIGN_PASS:-}"
    openssl pkcs12 -in "${pfx_file}" -nocerts -nodes \
        -passin env:VIBEOS_CODE_SIGN_PASS -out "${out_key}" 2>/dev/null
    openssl pkcs12 -in "${pfx_file}" -clcerts -nokeys \
        -passin env:VIBEOS_CODE_SIGN_PASS -out "${out_pem}" 2>/dev/null
    chmod 600 "${out_key}"
    openssl x509 -in "${out_pem}" -outform DER -out "${out_cer}"

    KEY_PATH="${out_key}"
    CER_PATH="${out_cer}"
}

if [[ -n "${VIBEOS_CODE_SIGN_PFX:-}" ]]; then
    SOURCE_DESC="env:VIBEOS_CODE_SIGN_PFX"
    PFX_FILE="${WORK_DIR}/codesign.pfx"
    printf '%s' "${VIBEOS_CODE_SIGN_PFX}" | tr -d '[:space:]' | base64 -d > "${PFX_FILE}"
    chmod 600 "${PFX_FILE}"
    if [[ ! -s "${PFX_FILE}" ]]; then
        echo "ERROR: VIBEOS_CODE_SIGN_PFX decoded to an empty file." >&2
        exit 1
    fi
    extract_pfx "${PFX_FILE}"
elif [[ -n "${VIBEOS_CODE_SIGN_PFX_PATH:-}" ]]; then
    if [[ ! -f "${VIBEOS_CODE_SIGN_PFX_PATH}" ]]; then
        echo "ERROR: VIBEOS_CODE_SIGN_PFX_PATH not found: ${VIBEOS_CODE_SIGN_PFX_PATH}" >&2
        echo "See ${RUNBOOK}" >&2
        exit 1
    fi
    SOURCE_DESC="file:${VIBEOS_CODE_SIGN_PFX_PATH}"
    extract_pfx "${VIBEOS_CODE_SIGN_PFX_PATH}"
elif [[ -f "${DEFAULT_LOCAL_PFX}" ]]; then
    SOURCE_DESC="file:${DEFAULT_LOCAL_PFX}"
    extract_pfx "${DEFAULT_LOCAL_PFX}"
elif [[ -n "${VIBEOS_CODE_SIGN_KEY_PATH:-}" && -n "${VIBEOS_CODE_SIGN_CER_PATH:-}" ]]; then
    if [[ ! -f "${VIBEOS_CODE_SIGN_KEY_PATH}" || ! -f "${VIBEOS_CODE_SIGN_CER_PATH}" ]]; then
        echo "ERROR: VIBEOS_CODE_SIGN_KEY_PATH or VIBEOS_CODE_SIGN_CER_PATH does not exist." >&2
        echo "See ${RUNBOOK}" >&2
        exit 1
    fi
    SOURCE_DESC="pem:${VIBEOS_CODE_SIGN_KEY_PATH}"
    KEY_PATH="${VIBEOS_CODE_SIGN_KEY_PATH}"
    CER_PATH="${VIBEOS_CODE_SIGN_CER_PATH}"
else
    cat >&2 <<EOF
ERROR: No code-signing certificate configured.
Provide one of:
  - VIBEOS_CODE_SIGN_PFX (base64 PKCS#12) and VIBEOS_CODE_SIGN_PASS (CI secrets)
  - VIBEOS_CODE_SIGN_PFX_PATH (or ${DEFAULT_LOCAL_PFX}) and VIBEOS_CODE_SIGN_PASS (local PFX)
  - VIBEOS_CODE_SIGN_KEY_PATH and VIBEOS_CODE_SIGN_CER_PATH (local PEM key + DER cert)

Bootstrap instructions: ${RUNBOOK}
EOF
    exit 1
fi

EXPECTED_CER=""
if [[ -n "${VIBEOS_CODE_SIGN_CER:-}" ]]; then
    EXPECTED_CER="${WORK_DIR}/expected.cer"
    printf '%s' "${VIBEOS_CODE_SIGN_CER}" | tr -d '[:space:]' | base64 -d > "${EXPECTED_CER}"
    if [[ ! -s "${EXPECTED_CER}" ]]; then
        echo "ERROR: VIBEOS_CODE_SIGN_CER decoded to an empty file." >&2
        exit 1
    fi
elif [[ -n "${VIBEOS_CODE_SIGN_CER_PATH:-}" && -f "${VIBEOS_CODE_SIGN_CER_PATH}" ]]; then
    EXPECTED_CER="${VIBEOS_CODE_SIGN_CER_PATH}"
elif [[ -f "${DEFAULT_CER_PATH}" ]]; then
    EXPECTED_CER="${DEFAULT_CER_PATH}"
fi

echo "=== Signing material source: ${SOURCE_DESC} ==="
echo "Signing cert metadata:"
openssl x509 -in "${CER_PATH}" -inform DER -noout -subject -dates -fingerprint -sha1
openssl x509 -in "${CER_PATH}" -inform DER -noout -fingerprint -sha256

mkdir -p "${BUILD_DIR}" "${OUT_DIR}"

CFLAGS=(
    -O2
    -fno-asynchronous-unwind-tables
    -Wall
    -Wextra
    -I/usr/i686-w64-mingw32/include/ddk
    -D_X86_
    -DWINVER=0x0501
    -D_WIN32_WINNT=0x0501
    -DNTDDI_VERSION=0x06000000
)

LDFLAGS=(
    -shared
    -nostdlib
    -nostartfiles
    -nodefaultlibs
    -Wl,--exclude-all-symbols
    -Wl,--subsystem,native
    -Wl,--entry,_DriverEntry@8
    -Wl,--image-base,0x10000
    -Wl,--file-alignment,0x200
    -Wl,--section-alignment,0x1000
    -Wl,--major-os-version,5
    -Wl,--minor-os-version,1
    -Wl,--major-subsystem-version,5
    -Wl,--minor-subsystem-version,1
)

echo "=== Building libportcls.a import stub ==="
i686-w64-mingw32-dlltool -k \
    -d "${REPO_ROOT}/windows-drivers/ac97/portcls.def" \
    -l "${BUILD_DIR}/libportcls.a"

echo "=== Building vibeac97.sys ==="
i686-w64-mingw32-gcc -c "${CFLAGS[@]}" \
    -I"${REPO_ROOT}/windows-drivers/ac97" \
    "${REPO_ROOT}/windows-drivers/ac97/vibeac97.c" \
    -o "${BUILD_DIR}/vibeac97.o"

i686-w64-mingw32-gcc -c "${CFLAGS[@]}" \
    -I"${REPO_ROOT}/windows-drivers/ac97" \
    "${REPO_ROOT}/windows-drivers/ac97/vibeac97_wave.c" \
    -o "${BUILD_DIR}/vibeac97_wave.o"

i686-w64-mingw32-gcc "${LDFLAGS[@]}" \
    "${BUILD_DIR}/vibeac97.o" \
    "${BUILD_DIR}/vibeac97_wave.o" \
    -L"${BUILD_DIR}" -lportcls \
    -L/usr/i686-w64-mingw32/lib -lntoskrnl -lhal \
    -o "${OUT_DIR}/vibeac97.sys"

echo "=== Building vibevbe.sys ==="
i686-w64-mingw32-gcc -c "${CFLAGS[@]}" \
    -I"${REPO_ROOT}/windows-drivers/bochs-vbe" \
    "${REPO_ROOT}/windows-drivers/bochs-vbe/vibevbe.c" \
    -o "${BUILD_DIR}/vibevbe.o"

i686-w64-mingw32-gcc "${LDFLAGS[@]}" \
    "${BUILD_DIR}/vibevbe.o" \
    -L/usr/i686-w64-mingw32/lib -lvideoprt -lntoskrnl -lhal \
    -o "${OUT_DIR}/vibevbe.sys"

echo "=== Signing drivers (Authenticode ${HASH_ALG^^}) ==="
python3 "${SCRIPT_DIR}/sign-pe.py" \
    "${OUT_DIR}/vibeac97.sys" \
    --key "${KEY_PATH}" --cert "${CER_PATH}" --hash "${HASH_ALG}" \
    --desc "vibeOS Intel ICH AC97 Audio Driver"

python3 "${SCRIPT_DIR}/sign-pe.py" \
    "${OUT_DIR}/vibevbe.sys" \
    --key "${KEY_PATH}" --cert "${CER_PATH}" --hash "${HASH_ALG}" \
    --desc "vibeOS Bochs/QEMU VBE Display Miniport"

echo "=== Verifying signatures ==="
VERIFY_ARGS=()
if [[ -n "${EXPECTED_CER}" ]]; then
    VERIFY_ARGS+=(--expected-cert "${EXPECTED_CER}")
    echo "Pinning verification against expected cert: ${EXPECTED_CER}"
fi

python3 "${SCRIPT_DIR}/sign-pe.py" --verify "${OUT_DIR}/vibeac97.sys" "${VERIFY_ARGS[@]}"
python3 "${SCRIPT_DIR}/sign-pe.py" --verify "${OUT_DIR}/vibevbe.sys" "${VERIFY_ARGS[@]}"

cp "${REPO_ROOT}/windows-drivers/ac97/vibeac97.inf" "${OUT_DIR}/vibeac97.inf"
cp "${REPO_ROOT}/windows-drivers/bochs-vbe/vibevbe.inf" "${OUT_DIR}/vibevbe.inf"
cp "${CER_PATH}" "${OUT_DIR}/vibeos-codesign.cer"

(
    cd "${OUT_DIR}"
    sha256sum vibeac97.sys vibevbe.sys vibeac97.inf vibevbe.inf vibeos-codesign.cer > SHA256SUMS
)

echo "=== Staged signed outputs in ${OUT_DIR} ==="
ls -la "${OUT_DIR}"
cat "${OUT_DIR}/SHA256SUMS"
