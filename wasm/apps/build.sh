#!/bin/sh
# Build the first-party WASM demo packages using the system Emscripten SDK.
# Source emsdk_env.sh before running if emcc is not already on PATH.
set -eu
ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)"
if ! command -v emcc >/dev/null 2>&1; then
	printf '%s\n' 'emcc was not found. Source /home/user/emsdk/emsdk_env.sh or install Emscripten.' >&2
	exit 1
fi
mkdir -p "$ROOT/public/wasm-apps/counter" "$ROOT/public/wasm-apps/hello"
emcc "$ROOT/wasm/apps/counter.c" -O2 \
	-sSTANDALONE_WASM=1 -Wl,--no-entry \
	-Wl,--export=vibeos_add -Wl,--export=vibeos_multiply \
	-o "$ROOT/public/wasm-apps/counter/counter.wasm"
emcc "$ROOT/wasm/apps/hello.c" -O2 \
	-sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=web \
	-sALLOW_MEMORY_GROWTH=1 -sEXIT_RUNTIME=0 \
	-o "$ROOT/public/wasm-apps/hello/hello.mjs"
if [ -f "$ROOT/wasm/xfce/xfce-proof.c" ]; then
	bash "$ROOT/wasm/xfce/build.sh"
	mkdir -p "$ROOT/public/wasm-apps/xfce-proof"
	cp "$ROOT/wasm/xfce/xfce-proof.wasm" "$ROOT/public/wasm-apps/xfce-proof/xfce-proof.wasm"
	cp "$ROOT/wasm/xfce/xfce-proof.c" "$ROOT/public/wasm-apps/xfce-proof/xfce-proof.c"
	cp "$ROOT/wasm/xfce/COPYING" "$ROOT/public/wasm-apps/xfce-proof/COPYING"
fi
printf '%s\n' 'Built counter/counter.wasm and hello/hello.mjs + hello/hello.wasm'
