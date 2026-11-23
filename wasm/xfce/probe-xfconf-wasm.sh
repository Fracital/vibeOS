#!/usr/bin/env bash
# Cross-compile real upstream xfconf, xfconfd and xfconf-query into wasm32.
# This intentionally uses a disposable /tmp prefix and does not fake D-Bus.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
work="${XFCE_XFCONF_WORK:-$(mktemp -d /tmp/xfce-xfconf-wasm-XXXXXXXX)}"
archive="$work/xfconf-4.21.2.tar.xz"
url="https://archive.xfce.org/src/xfce/xfconf/4.21/xfconf-4.21.2.tar.xz"
sha="99aa4366e909ba7b9f746aba48b610b9e9d2933aeb283c7fa5f37a7c3dc7a3a6"
mkdir -p "$work"
echo "Xfconf audit output: $work"

for required in "$demo/toolchains/emsdk/emsdk_env.sh" \
	"$demo/tooling/emscripten.cross" "$demo/build/prefix/lib/pkgconfig/gio-2.0.pc" \
	"$root/probe-libxfce4util.sh"; do
	if [[ ! -f "$required" ]]; then
		echo "Missing real wasm32 cross-build prerequisite: $required" >&2
		exit 1
	fi
done

# Build the actual upstream libxfce4util in a sibling isolated prefix.
# It is not safe to satisfy the Xfce library dependency with host packages.
XFCE_UTIL_WORK="$work/util" \
	bash "$root/probe-libxfce4util.sh" > "$work/xfceutil-build.log" 2>&1
test -s "$work/util/prefix/lib/libxfce4util.a"

if [[ -n "${XFCE_XFCONF_ARCHIVE:-}" ]]; then
	cp -- "$XFCE_XFCONF_ARCHIVE" "$archive"
else
	curl -fLsS --retry 2 "$url" -o "$archive"
fi
printf '%s  %s\n' "$sha" "$archive" | sha256sum --check
tar -xJf "$archive" -C "$work"

source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
export PATH="$work/xfconf-4.21.2:$PATH"
export PKG_CONFIG_PATH=''
export PKG_CONFIG_LIBDIR="$work/util/prefix/lib/pkgconfig:$demo/build/prefix/lib/pkgconfig"

meson setup "$work/build" "$work/xfconf-4.21.2" \
	--cross-file "$demo/tooling/emscripten.cross" --prefix="$work/prefix" \
	--wrap-mode=nofallback -Ddefault_library=static \
	-Dintrospection=false -Dvala=disabled -Dgtk-doc=false \
	-Dvisibility=false -Dtests=false -Dgsettings-backend=false \
	-Dc_args=-pthread '-Dc_link_args=-pthread -sEMULATE_FUNCTION_POINTER_CASTS=1' \
	> "$work/meson-setup.log" 2>&1
meson compile -C "$work/build" -j4 > "$work/meson-compile.log" 2>&1
meson install -C "$work/build" --no-rebuild > "$work/meson-install.log" 2>&1
test -s "$work/prefix/lib/libxfconf-0.a"
test -s "$work/build/xfconf-query/xfconf-query.wasm"
test -s "$work/build/xfconfd/xfconfd.wasm"

export PKG_CONFIG_LIBDIR="$work/prefix/lib/pkgconfig:$PKG_CONFIG_LIBDIR"
pkg-config --modversion libxfconf-0 | tee "$work/xfconf-version.txt"
"${EMSDK_NODE:-node}" "$work/build/xfconf-query/xfconf-query.js" \
	--version > "$work/query-version.log" 2>&1
grep -Fq 'xfconf-query 4.21.2' "$work/query-version.log"
"${EMSDK_NODE:-node}" "$work/build/xfconf-query/xfconf-query.js" \
	--help > "$work/query-help.log" 2>&1
grep -Fq -- '--channel' "$work/query-help.log"
grep -Fq -- '--property' "$work/query-help.log"
echo 'PASS upstream xfconf 4.21.2 wasm32 library and executable CLI help/version'

# The service binary is real Xfconf code, but Emscripten has no browser
# session D-Bus. Inspect the first startup failure, without claiming a
# working broker or letting a future healthy daemon hang the probe.
daemon_status=0
timeout 7 "${EMSDK_NODE:-node}" "$work/build/xfconfd/xfconfd.js" \
	> "$work/xfconfd-runtime.log" 2>&1 || daemon_status=$?
echo "xfconfd startup exit status: $daemon_status"
if [[ "$daemon_status" -ne 0 ]]; then
	grep -E 'Xfconfd failed to start|RuntimeError|Error:' \
		"$work/xfconfd-runtime.log" | head -4 || true
fi
echo 'UNVERIFIED functioning xfconfd D-Bus service and browser IPC bridge'
echo "Xfconf build and audit logs: $work"
