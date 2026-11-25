#!/usr/bin/env bash
# npm run build:kernel: builds the C kernel's filesystem module
# (wasm/vibeos-kernel/build/vibeos-kfs.mjs and .wasm), which the full site
# build bundles for ?kernel=c. build/ is gitignored, so a fresh checkout has
# no module until this runs, and tooling/check-build.mjs fails the full build
# without it. Run it before npm run build (wasm/vibeos-kernel/BUILD.txt).
set -euo pipefail
cd "$(dirname "$0")/../.."
if ! command -v emcc >/dev/null 2>&1; then
	env_sh="${EMSDK:-$HOME/emsdk}/emsdk_env.sh"
	if [ ! -f "$env_sh" ]; then
		echo "build:kernel: emcc is not on PATH and $env_sh does not exist; install the Emscripten SDK there or set EMSDK to its directory" >&2
		exit 1
	fi
	# emsdk_env.sh prints its setup to stderr; only failures matter here
	source "$env_sh" >/dev/null 2>&1
	if ! command -v emcc >/dev/null 2>&1; then
		echo "build:kernel: $env_sh did not put emcc on PATH" >&2
		exit 1
	fi
fi
mkdir -p wasm/vibeos-kernel/build
# the same command as BUILD.txt's "The filesystem, for a worker"
emcc -std=c11 -Wall -Wextra -Werror -I wasm/vibeos-kernel/include \
  wasm/vibeos-kernel/src/kernel.c wasm/vibeos-kernel/src/util.c \
  wasm/vibeos-kernel/src/json.c wasm/vibeos-kernel/src/driver_web.c \
  wasm/vibeos-kernel/src/gfs.c wasm/vibeos-kernel/src/mem.c \
  wasm/vibeos-kernel/src/vfs.c wasm/vibeos-kernel/src/kfs.c \
  wasm/vibeos-kernel/src/path.c \
  -O2 -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=worker \
  -sALLOW_MEMORY_GROWTH=1 -sEXIT_RUNTIME=0 \
  -sEXPORTED_FUNCTIONS=_malloc,_free \
  -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAP32,HEAPU32,HEAPF64,UTF8ToString,stringToUTF8 \
  -o wasm/vibeos-kernel/build/vibeos-kfs.mjs
echo "build:kernel: wasm/vibeos-kernel/build/vibeos-kfs.mjs and vibeos-kfs.wasm ($(stat -c %s wasm/vibeos-kernel/build/vibeos-kfs.wasm) bytes)"
