#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="$SCRIPT_DIR/vibe_seamless_wm.c"
OUT_DIR="${OUT_DIR:-$HOME/.cache/vibebox/seamless-wm}"

mkdir -p "$OUT_DIR"

built=0

if command -v i686-w64-mingw32-gcc >/dev/null 2>&1; then
    echo "[build-seamless-wm] compiling i686 (Win32)..."
    i686-w64-mingw32-gcc -O2 -Wall -Wextra -Werror -mwindows \
        "$SRC" -o "$OUT_DIR/vibe_seamless_wm_x86.exe" \
        -luser32 -lgdi32 -lshell32 -lkernel32
    ls -lh "$OUT_DIR/vibe_seamless_wm_x86.exe"
    built=1
fi

if command -v x86_64-w64-mingw32-gcc >/dev/null 2>&1; then
    echo "[build-seamless-wm] compiling x86_64 (Win64)..."
    x86_64-w64-mingw32-gcc -O2 -Wall -Wextra -Werror -mwindows \
        "$SRC" -o "$OUT_DIR/vibe_seamless_wm_x64.exe" \
        -luser32 -lgdi32 -lshell32 -lkernel32
    ls -lh "$OUT_DIR/vibe_seamless_wm_x64.exe"
    built=1
fi

if [[ "$built" -eq 0 ]]; then
    echo "[build-seamless-wm] mingw not found; running gcc -fsyntax-only..."
    gcc -fsyntax-only -Wall -Wextra "$SRC"
    echo "[build-seamless-wm] syntax check passed."
fi
