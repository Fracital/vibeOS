#!/usr/bin/env bash
# Probe GTK's REAL upstream Broadway daemon as Emscripten WebAssembly.
# The daemon's browser-serving transport is not supplied by this script.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
work="$root/../../.parity/xfce-gtk3-build"
build="$work/gtk-build"
prefix="$work/merged-prefix/lib/pkgconfig"
output="$work/broadwayd-compat"
for required in "$build/build.ninja" "$build/gdk/libgdk-3.a" \
	"$work/package.json" "$prefix/cairo.pc" "$prefix/gio-2.0.pc"; do
	[[ -s "$required" ]] || {
		echo "Missing actual upstream target input: $required" >&2
		exit 1
	}
done

source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
export PKG_CONFIG_PATH=''
export PKG_CONFIG_LIBDIR="$work/pkgconfig-tools:$prefix"
meson compile -C "$build" -j4 broadwayd > "$work/broadwayd-build.log" 2>&1 || {
	grep -E 'FAILED:|undefined symbol|error:' "$work/broadwayd-build.log" | head -20 >&2 || true
	exit 1
}
test -s "$build/gdk/broadway/broadwayd.wasm"
echo 'PASS genuine upstream Broadway daemon C sources linked to wasm32'

# Re-link from Meson's actual generated command with the ABI cast mode
# required by upstream GObject. Neither GTK nor the dependency archives are
# modified, and no host implementation library is inserted.
python3 - "$build" "$output" "$work/broadwayd-compat-link.log" <<'PY'
import shlex
import subprocess
import sys
from pathlib import Path

build, output, logfile = map(Path, sys.argv[1:])
result = subprocess.check_output(
    ['ninja', '-C', str(build), '-t', 'commands', 'gdk/broadway/broadwayd.js'],
    text=True,
)
cmd = shlex.split(result.strip().splitlines()[-1])
assert cmd[0] == 'emcc', 'Unexpected cross-linker'
index = cmd.index('-o') + 1
assert cmd[index] == 'gdk/broadway/broadwayd.js', 'Unexpected Broadway output'
cmd[index] = str(output) + '.js'
cmd.extend(['-sEMULATE_FUNCTION_POINTER_CASTS=1', '--profiling-funcs'])
with logfile.open('w') as log:
    subprocess.run(cmd, cwd=build, stdout=log, stderr=subprocess.STDOUT, check=True)
PY
test -s "$output.wasm"
test -s "$output.js"
echo 'PASS source-linked real Broadway daemon wasm32 with GObject ABI compatibility'

node_binary="${EMSDK_NODE:-node}"
"$node_binary" "$output.js" --help > "$work/broadwayd-help.log" 2>&1
grep -Fq 'broadway display daemon' "$work/broadwayd-help.log"
grep -Fq -- '--port=PORT' "$work/broadwayd-help.log"
echo 'PASS upstream Broadway daemon actual WebAssembly CLI'

# This must never claim a working network server just because its help
# command works. Detect the current missing socket host integration using
# a bounded local-only test. The chosen reserved test port is not published.
port="${XFCE_BROADWAY_TEST_PORT:-60433}"
case "$port" in
	''|*[!0-9]*) echo 'Invalid test port' >&2; exit 2 ;;
esac
if (( port < 1025 || port > 65535 )); then
	echo 'Test port must be in the 1025..65535 range' >&2
	exit 2
fi
# Refuse a busy port so another local HTTP service cannot produce a
# misleading "Broadway is listening" result.
if ss -Hln --tcp "( sport = :$port )" | grep -q .; then
	echo "Refusing occupied local Broadway test port $port" >&2
	exit 2
fi
runtime="$work/broadwayd-server-runtime.log"
response="$work/broadwayd-server-response.html"
rm -f "$response"
timeout 7 "$node_binary" "$output.js" \
	--address=127.0.0.1 --port="$port" :tcp5 > "$runtime" 2>&1 &
server_pid=$!
cleanup() {
	kill "$server_pid" 2>/dev/null || true
	wait "$server_pid" 2>/dev/null || true
}
trap cleanup EXIT
connected=0
for attempt in 1 2 3 4 5 6; do
	sleep 0.25
	if curl -fsS --max-time 1 "http://127.0.0.1:$port/" -o "$response" 2>/dev/null; then
		if grep -Fq '<title>broadway 2.0</title>' "$response"; then
			connected=1
			break
		fi
		echo 'Warning: local HTTP response did not match upstream GTK Broadway HTML' >&2
		break
	fi
	kill -0 "$server_pid" 2>/dev/null || break
done
cleanup
trap - EXIT
if (( connected == 1 )); then
	echo "PASS real Broadway HTTP response on local port $port"
else
	echo 'BLOCKED native Broadway HTTP listening, no browser socket integration'
	grep -E 'Listening on|Can.t listen|not supported|RuntimeError|Error:' "$runtime" | head -8 || true
fi
echo "Runtime evidence and wasm binaries: $work"
