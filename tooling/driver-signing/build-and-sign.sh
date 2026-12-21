#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
BUILD_DIR="/home/dev/.cache/vibeos-drv-build"
KEY_PATH="${SCRIPT_DIR}/keys/vibeos-codesign.key"
CER_PATH="${SCRIPT_DIR}/vibeos-codesign.cer"

mkdir -p "${BUILD_DIR}"

"${SCRIPT_DIR}/gen-cert.sh"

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
    -o "${REPO_ROOT}/windows-drivers/ac97/vibeac97.sys"

echo "=== Building vibevbe.sys ==="
i686-w64-mingw32-gcc -c "${CFLAGS[@]}" \
    -I"${REPO_ROOT}/windows-drivers/bochs-vbe" \
    "${REPO_ROOT}/windows-drivers/bochs-vbe/vibevbe.c" \
    -o "${BUILD_DIR}/vibevbe.o"

i686-w64-mingw32-gcc "${LDFLAGS[@]}" \
    "${BUILD_DIR}/vibevbe.o" \
    -L/usr/i686-w64-mingw32/lib -lvideoprt -lntoskrnl -lhal \
    -o "${REPO_ROOT}/windows-drivers/bochs-vbe/vibevbe.sys"

echo "=== Signing drivers (Authenticode SHA-1 for Windows XP SP3) ==="
python3 "${SCRIPT_DIR}/sign-pe.py" \
    "${REPO_ROOT}/windows-drivers/ac97/vibeac97.sys" \
    --key "${KEY_PATH}" --cert "${CER_PATH}" --hash sha1 \
    --desc "vibeOS Intel ICH AC97 Audio Driver"

python3 "${SCRIPT_DIR}/sign-pe.py" \
    "${REPO_ROOT}/windows-drivers/bochs-vbe/vibevbe.sys" \
    --key "${KEY_PATH}" --cert "${CER_PATH}" --hash sha1 \
    --desc "vibeOS Bochs/QEMU VBE Display Miniport"

echo "=== Verifying signatures ==="
python3 "${SCRIPT_DIR}/sign-pe.py" --verify "${REPO_ROOT}/windows-drivers/ac97/vibeac97.sys"
python3 "${SCRIPT_DIR}/sign-pe.py" --verify "${REPO_ROOT}/windows-drivers/bochs-vbe/vibevbe.sys"

echo "=== Staging install kit ==="
cp "${CER_PATH}" "${REPO_ROOT}/windows-drivers/ac97/vibeos-codesign.cer"
cp "${CER_PATH}" "${REPO_ROOT}/windows-drivers/bochs-vbe/vibeos-codesign.cer"

echo "Done."
