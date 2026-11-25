#!/usr/bin/env bash
# Rebuild ONLY the GTK client role from the immutable baseline sources.
# Read the installed GTK core archives and includes, write only to private output.
# Run via coordinator slot build after approval.
set -euo pipefail
checkout="$(realpath "$1")"
out="$(realpath -m "$2")"
baseline="${3:-d8f6bd5}"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
gtk_src="$demo/upstream/gtk3"
work="$checkout/.parity/xfce-gtk3-build"
gtk_build="$work/gtk-build"
merged="$work/merged-prefix/lib"
mkdir -p "$out/baseline" "$out/src" "$out/obj" "$out/lib"
git -C "$checkout" archive "$baseline" wasm/xfce/broadway-wasm wasm/xfce/xfw-broadway | tar -x -C "$out/baseline"
here="$out/baseline/wasm/xfce/broadway-wasm"
source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null 2>&1
export PKG_CONFIG_PATH=''
export PKG_CONFIG_LIBDIR="$work/pkgconfig-tools:$merged/pkgconfig"
python3 "$here/patch-broadway-wasm.py" "$gtk_src" "$out/src"
deps='atk pangocairo cairo-gobject epoxy gdk-pixbuf-2.0 gio-unix-2.0'
common=(
	-I"$here" -I"$gtk_build" -I"$gtk_build/gdk" -I"$gtk_build/gdk/broadway" -I"$gtk_build/gtk"
	-I"$gtk_src" -I"$gtk_src/gdk" -I"$gtk_src/gdk/broadway" -I"$gtk_src/gtk"
	$(pkg-config --cflags --static $deps)
	-D_FILE_OFFSET_BITS=64 -D_GNU_SOURCE -DPCRE2_STATIC -DG_LOG_USE_STRUCTURED=1
	-DGLIB_VERSION_MIN_REQUIRED=GLIB_VERSION_2_56 -DGLIB_VERSION_MAX_ALLOWED=GLIB_VERSION_2_58
	'-DGTK_VERSION="3.24.53"' -pthread -O2 -g
	"-ffile-prefix-map=$out/=" "-ffile-prefix-map=$checkout/="
)
gdk=(-DGDK_COMPILATION '-DG_LOG_DOMAIN="Gdk"')
compile() {
	local src="$1" obj="$2"
	shift 2
	emcc "${common[@]}" "$@" -c "$src" -o "$out/obj/$obj"
}
compile "$out/src/gdkbroadway-server.c" gdkbroadway-server.o "${gdk[@]}"
compile "$out/src/gdkwindow-broadway.c" gdkwindow-broadway.o "${gdk[@]}"
compile "$out/src/gdkeventsource.c" gdkeventsource.o "${gdk[@]}"
compile "$out/src/gdkdnd-broadway.c" gdkdnd-broadway.o "${gdk[@]}"
compile "$out/src/gtkdnd.c" gtkdnd.o -DGTK_COMPILATION '-DG_LOG_DOMAIN="Gtk"' -DG_ENABLE_DEBUG -I"$gtk_build/gtk/libgtk-3.a.p"
compile "$here/broadway-wasm-host.c" host-client.o -DBROADWAY_WASM_ROLE=1
emar crs "$out/lib/libvibeos-broadway-wasm-client.a" "$out/obj/"*.o
git -C "$checkout" rev-parse "$baseline" > "$out/baseline-commit.txt"
sha256sum "$out/lib/libvibeos-broadway-wasm-client.a"
