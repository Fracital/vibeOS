#!/usr/bin/env bash
# Link an actual upstream GTK3/GDK Broadway object to executable wasm32.
# This is a GObject smoke, not a GTK display or XFCE panel/session test.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
work="$root/../../.parity/xfce-gtk3-build"
gtk_build="$work/gtk-build"
merged="$work/merged-prefix/lib"
source_root="$demo/upstream/gtk3"
output="$work/gtk-adjustment"
for input in \
	"$demo/toolchains/emsdk/emsdk_env.sh" \
	"$gtk_build/gtk/libgtk-3.a" \
	"$gtk_build/gdk/libgdk-3.a" \
	"$merged/libcairo.a" \
	"$merged/libpangocairo-1.0.a" \
	"$merged/libatk-1.0.a" \
	"$merged/libepoxy.a" \
	"$work/pkgconfig-tools/gio-2.0.pc"; do
	if [[ ! -s "$input" ]]; then
		echo "Missing real GTK3 wasm32 build input: $input" >&2
		echo 'First run: bash wasm/xfce/build-gtk3-broadway.sh' >&2
		exit 1
	fi
done

source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
export PKG_CONFIG_PATH=''
export PKG_CONFIG_LIBDIR="$work/pkgconfig-tools:$merged/pkgconfig"

# The merged target directory must win before transitive dependencies
# so duplicate or non-threaded Cairo archives cannot be selected.
emcc "$root/gtk-adjustment-smoke.c" -o "$output.js" \
	-I"$gtk_build" -I"$gtk_build/gtk" -I"$gtk_build/gdk" \
	-I"$source_root" -I"$source_root/gtk" -I"$source_root/gdk" \
	-L"$merged" \
	$(pkg-config --cflags --static atk pangocairo cairo-gobject epoxy gdk-pixbuf-2.0 gio-unix-2.0) \
	-pthread -Wl,--start-group \
	"$gtk_build/gtk/libgtk-3.a" "$gtk_build/gdk/libgdk-3.a" \
	$(pkg-config --libs --static atk pangocairo cairo-gobject epoxy gdk-pixbuf-2.0 gio-unix-2.0) \
	-Wl,--end-group \
	-sERROR_ON_UNDEFINED_SYMBOLS=1 \
	-sPTHREAD_POOL_SIZE=4 -sSTACK_SIZE=1048576 -sASSERTIONS=2 \
	-sEMULATE_FUNCTION_POINTER_CASTS=1 --profiling-funcs \
	> "$work/gtk-adjustment-link.log" 2>&1 || {
		echo 'Failed to link native upstream GTK3 wasm32 smoke:' >&2
		grep -E 'error:|undefined symbol|duplicate symbol|disallowed' "$work/gtk-adjustment-link.log" | head -25 >&2 || true
		exit 1
	}

# Emscripten emits CommonJS while vibeOS is an ES-module package.
# Keep generated WASM basename unchanged and run its glue as .cjs.
mv "$output.js" "$output.cjs"
"${EMSDK_NODE:-node}" --version > "$work/gtk-adjustment-node-version.txt"
"${EMSDK_NODE:-node}" "$output.cjs" > "$work/gtk-adjustment-runtime.log" 2>&1 || {
	cat "$work/gtk-adjustment-runtime.log" >&2
	exit 1
}
grep -Eq '^PASS upstream GTK 3[.]24[.][0-9]+ Adjustment value=7[.]50 changes=1$' \
	"$work/gtk-adjustment-runtime.log"
cat "$work/gtk-adjustment-runtime.log"
echo 'PASS real upstream GTK3/GDK wasm32 library link and GObject signal runtime'
