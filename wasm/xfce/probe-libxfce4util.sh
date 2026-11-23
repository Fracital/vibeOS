#!/usr/bin/env bash
# Source-pinned Emscripten port probe for an actual upstream XFCE dependency.
# All build and install outputs stay inside the disposable audit directory.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
work="${XFCE_UTIL_WORK:-$(mktemp -d /tmp/xfce-util-wasm-XXXXXXXX)}"
archive="$work/libxfce4util-4.21.0.tar.xz"
sha="205677cb96b778e5079eeac80f3a636d2a909b08fcf2aa05bfe4513c69c27f29"
url="https://archive.xfce.org/src/xfce/libxfce4util/4.21/libxfce4util-4.21.0.tar.xz"
mkdir -p "$work"
echo "XFCE utility audit output: $work"

for path in "$demo/toolchains/emsdk/emsdk_env.sh" \
	"$demo/tooling/emscripten.cross" \
	"$demo/build/prefix/lib/pkgconfig/glib-2.0.pc" \
	"$demo/build/prefix/lib/pkgconfig/gio-2.0.pc"; do
	if [[ ! -f "$path" ]]; then
		echo "Missing target-only dependency or cross-toolchain: $path" >&2
		exit 1
	fi
done

if [[ -n "${XFCE_UTIL_ARCHIVE:-}" ]]; then
	cp -- "$XFCE_UTIL_ARCHIVE" "$archive"
else
	curl -fLsS --retry 2 "$url" -o "$archive"
fi
printf '%s  %s\n' "$sha" "$archive" | sha256sum --check
tar -xJf "$archive" -C "$work"

source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
export PATH="$work/libxfce4util-4.21.0:$PATH"
export PKG_CONFIG_PATH=''
export PKG_CONFIG_LIBDIR="$demo/build/prefix/lib/pkgconfig"
meson setup "$work/build" "$work/libxfce4util-4.21.0" \
	--cross-file "$demo/tooling/emscripten.cross" \
	--prefix="$work/prefix" --wrap-mode=nofallback \
	-Ddefault_library=static -Dintrospection=false -Dvala=disabled \
	-Dgtk-doc=false -Dvisibility=false \
	-Dc_args=-pthread -Dc_link_args=-pthread \
	> "$work/meson-setup.log" 2>&1
meson compile -C "$work/build" -j4 > "$work/meson-compile.log" 2>&1
meson install -C "$work/build" --no-rebuild > "$work/meson-install.log" 2>&1
test -s "$work/prefix/lib/libxfce4util.a"

export PKG_CONFIG_LIBDIR="$work/prefix/lib/pkgconfig:$PKG_CONFIG_LIBDIR"
pkg-config --modversion libxfce4util-1.0 | tee "$work/version.txt"
emcc "$root/xfce-util-smoke.c" -o "$work/xfce-util-smoke.js" \
	$(pkg-config --cflags --libs --static libxfce4util-1.0) \
	-pthread -sPTHREAD_POOL_SIZE=4 -sSTACK_SIZE=1048576 -sASSERTIONS=2 \
	> "$work/smoke-link.log" 2>&1
"${EMSDK_NODE:-node}" "$work/xfce-util-smoke.js" | tee "$work/smoke-runtime.log"
grep -Fq 'PASS xfceutil=4.21 replace=vibeOS-desktop' "$work/smoke-runtime.log"
echo 'PASS actual upstream libxfce4util 4.21.0 compiled and executed as wasm32'
