#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
SRC="$SCRIPT_DIR/vibe_electron_win32.c"
TEST_SRC="$SCRIPT_DIR/test-asar-parser.c"
ASAR_SAMPLE="${1:-$REPO_ROOT/public/electron-apps/antigravity/app.asar}"
OUT_DIR="${OUT_DIR:-$HOME/.cache/vibebox/electron-win32}"

mkdir -p "$OUT_DIR"

echo "[build-electron-win32] compiling and running native ASAR parser test..."
gcc -O2 -Wall -Wextra -Werror "$TEST_SRC" -o "$OUT_DIR/test-asar-parser"
"$OUT_DIR/test-asar-parser" "$ASAR_SAMPLE"

echo "[build-electron-win32] compiling i686 (Win32)..."
i686-w64-mingw32-gcc -O2 -Wall -Wextra -Werror -mwindows -s \
    -Wl,--disable-dynamicbase,--disable-nxcompat,--major-os-version,4,--minor-os-version,0,--major-subsystem-version,4,--minor-subsystem-version,0 \
    "$SRC" -o "$OUT_DIR/vibe_electron_win32_x86.exe" \
    -luser32 -lgdi32 -lkernel32
ls -lh "$OUT_DIR/vibe_electron_win32_x86.exe"

echo "[build-electron-win32] compiling x86_64 (Win64)..."
x86_64-w64-mingw32-gcc -O2 -Wall -Wextra -Werror -mwindows \
    "$SRC" -o "$OUT_DIR/vibe_electron_win32_x64.exe" \
    -luser32 -lgdi32 -lkernel32
ls -lh "$OUT_DIR/vibe_electron_win32_x64.exe"

echo "[build-electron-win32] done: $OUT_DIR"
