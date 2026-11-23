#!/usr/bin/env bash
# Compile the actual ATK 2.38.0 sources to wasm32 and execute a GObject smoke.
# Only a temporary build directory is touched. No host libraries may be linked.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
work="${XFCE_ATK_WORK:-$(mktemp -d /tmp/xfce-atk-wasm-XXXXXXXX)}"
source_url="https://download.gnome.org/sources/atk/2.38/atk-2.38.0.tar.xz"
source_sha256="ac4de2a4ef4bd5665052952fe169657e65e895c5057dffb3c2a810f6191a0c36"
archive="$work/atk-2.38.0.tar.xz"
prefix="$demo/build/prefix"
mkdir -p "$work"
echo "ATK audit output: $work"

for required in "$demo/toolchains/emsdk/emsdk_env.sh" "$demo/tooling/emscripten.cross" \
    "$prefix/lib/pkgconfig/glib-2.0.pc" "$prefix/lib/pkgconfig/gobject-2.0.pc"; do
	if [[ ! -f "$required" ]]; then
		echo "Missing real wasm32 dependency or toolchain: $required" >&2
		exit 1
	fi
done

if [[ -n "${XFCE_ATK_ARCHIVE:-}" ]]; then
	cp -- "$XFCE_ATK_ARCHIVE" "$archive"
else
	curl -fLsS --retry 2 "$source_url" -o "$archive"
fi
printf '%s  %s\n' "$source_sha256" "$archive" | sha256sum --check
tar -xJf "$archive" -C "$work"
source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig"
export PKG_CONFIG_PATH=''
printf 'emcc: %s\n' "$(emcc --version | head -1)" | tee "$work/toolchain.txt"
pkg-config --modversion glib-2.0 gobject-2.0 | tee "$work/dependencies.txt"

meson setup "$work/build" "$work/atk-2.38.0" \
	--wrap-mode=nofallback \
	--cross-file "$demo/tooling/emscripten.cross" --prefix="$work/prefix" \
	-Ddefault_library=static -Dintrospection=false -Ddocs=false \
	-Dc_args=-pthread -Dc_link_args=-pthread \
	> "$work/meson-setup.log" 2>&1
meson compile -C "$work/build" -j4 > "$work/meson-compile.log" 2>&1
meson install -C "$work/build" --no-rebuild > "$work/meson-install.log" 2>&1
test -s "$work/prefix/lib/libatk-1.0.a"
export PKG_CONFIG_LIBDIR="$work/prefix/lib/pkgconfig:$prefix/lib/pkgconfig"
pkg-config --modversion atk | tee "$work/atk-version.txt"

emcc "$root/atk-gobject-smoke.c" -o "$work/atk-gobject-smoke.js" \
	$(pkg-config --cflags --libs --static atk) \
	-pthread -sPTHREAD_POOL_SIZE=4 -sSTACK_SIZE=1048576 -sASSERTIONS=2 \
	-sEMULATE_FUNCTION_POINTER_CASTS=1 \
	> "$work/smoke-link.log" 2>&1
"${EMSDK_NODE:-node}" "$work/atk-gobject-smoke.js" \
	| tee "$work/smoke-runtime.log"
grep -Fq 'PASS atk=AtkObject role=' "$work/smoke-runtime.log"
echo 'PASS real ATK 2.38.0 archive built and linked to executable wasm32 GObject runtime'
echo "Use PKG_CONFIG_LIBDIR=$work/prefix/lib/pkgconfig:$prefix/lib/pkgconfig to probe GTK3."
