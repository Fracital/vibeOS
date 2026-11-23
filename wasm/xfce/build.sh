#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
emsdk="${EMSDK:-/home/user/emsdk}"
if ! command -v emcc >/dev/null 2>&1; then
	if [[ ! -f "$emsdk/emsdk_env.sh" ]]; then
		echo "Emscripten unavailable: emcc not in PATH and $emsdk/emsdk_env.sh missing" >&2
		exit 1
	fi
	# shellcheck disable=SC1090
	source "$emsdk/emsdk_env.sh" >/dev/null
fi

emcc "$root/xfce-proof.c" -std=c11 -O2 \
	-sSTANDALONE_WASM=1 -Wl,--no-entry \
	-Wl,--export=xfce_panel_pack \
	-Wl,--export=xfce_session_transition \
	-Wl,--export=xfce_proof_api_version \
	-Wl,--export=malloc -Wl,--export=free \
	-o "$root/xfce-proof.wasm"

bytes="$(stat -c '%s' "$root/xfce-proof.wasm")"
if (( bytes >= 25 * 1024 * 1024 )); then
	echo "Generated wasm too large: $bytes bytes" >&2
	exit 1
fi
echo "Built $root/xfce-proof.wasm ($bytes bytes)"
node "$root/test.mjs"
