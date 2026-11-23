#!/usr/bin/env bash
# Cross-compile actual upstream libepoxy to wasm32, without X11/GLX/EGL.
# All writes stay under an isolated temporary build directory.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
work="${XFCE_EPOXY_WORK:-$(mktemp -d /tmp/xfce-epoxy-wasm-XXXXXXXX)}"
archive="$work/libepoxy-1.5.10.tar.xz"
source_url="https://download.gnome.org/sources/libepoxy/1.5/libepoxy-1.5.10.tar.xz"
source_sha256="072cda4b59dd098bba8c2363a6247299db1fa89411dc221c8b81b8ee8192e623"
mkdir -p "$work"
echo "Epoxy audit output: $work"

for path in "$demo/toolchains/emsdk/emsdk_env.sh" "$demo/tooling/emscripten.cross"; do
	if [[ ! -f "$path" ]]; then
		echo "Missing Emscripten cross-toolchain file: $path" >&2
		exit 1
	fi
done

if [[ -n "${XFCE_EPOXY_ARCHIVE:-}" ]]; then
	cp -- "$XFCE_EPOXY_ARCHIVE" "$archive"
else
	curl -fLsS --retry 2 "$source_url" -o "$archive"
fi
printf '%s  %s\n' "$source_sha256" "$archive" | sha256sum --check
tar -xJf "$archive" -C "$work"
source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
export PKG_CONFIG_PATH=''
export PKG_CONFIG_LIBDIR="$demo/build/prefix/lib/pkgconfig"

meson setup "$work/build" "$work/libepoxy-1.5.10" \
	--wrap-mode=nofallback --cross-file "$demo/tooling/emscripten.cross" \
	--prefix="$work/prefix" -Ddefault_library=static \
	-Dglx=no -Degl=no -Dx11=false -Dtests=false -Ddocs=false \
	-Dc_args=-pthread -Dc_link_args=-pthread \
	> "$work/meson-setup.log" 2>&1
meson compile -C "$work/build" -j4 > "$work/meson-compile.log" 2>&1
meson install -C "$work/build" --no-rebuild > "$work/meson-install.log" 2>&1
test -s "$work/prefix/lib/libepoxy.a"

export PKG_CONFIG_LIBDIR="$work/prefix/lib/pkgconfig:$PKG_CONFIG_LIBDIR"
pkg-config --modversion epoxy | tee "$work/version.txt"
emcc "$root/epoxy-string-smoke.c" -o "$work/epoxy-string-smoke.js" \
	$(pkg-config --cflags --libs --static epoxy) \
	-sASSERTIONS=2 > "$work/smoke-link.log" 2>&1
"${EMSDK_NODE:-node}" "$work/epoxy-string-smoke.js" | tee "$work/smoke-runtime.log"
grep -Fq 'PASS epoxy wasm32 extension token matching' "$work/smoke-runtime.log"
echo 'PASS upstream libepoxy 1.5.10 compiled and executed for wasm32'
echo "GTK probe PKG_CONFIG_LIBDIR=$work/prefix/lib/pkgconfig:$demo/build/prefix/lib/pkgconfig"
