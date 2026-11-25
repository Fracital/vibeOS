#!/usr/bin/env bash
# Link the libxfce4windowing Broadway tasklist demo (xfw-broadway-demo.c)
# with upstream GTK 3.24.53, the patched GDK Broadway client and broadwayd
# (wasm/xfce/broadway-wasm/patch-broadway-wasm.py, including its vibeOS
# toplevel registry section) and libxfce4windowing 4.20.7 with its Broadway
# backend (wasm/xfce/build-xfce-deps.sh), into one wasm32 module, and stage
# a browser page with upstream broadway.js. Output: .parity/xfw-broadway/www
#
# Inputs: .parity/xfce-gtk3-build (bash wasm/xfce/build-gtk3-broadway.sh)
# and .parity/xfce-deps/prefix (bash wasm/xfce/build-xfce-deps.sh).
# XFW_PREFIX overrides the libxfce4windowing install prefix.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
broadway="$repo/wasm/xfce/broadway-wasm"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
gtk_src="$demo/upstream/gtk3"
work="$repo/.parity/xfce-gtk3-build"
gtk_build="$work/gtk-build"
merged="$work/merged-prefix/lib"
fc_prefix="$work/fontconfig-chain/prefix"
xfw_prefix="${XFW_PREFIX:-$repo/.parity/xfce-deps/prefix}"
out="$repo/.parity/xfw-broadway"
www="$out/www"
font_dir="${XFCE_BROADWAY_FONT_DIR:-/usr/share/fonts/truetype/dejavu}"
broadway_js_pin='736e9237b8f2a1b3cdc1d2b0d9ff11433f6d452a78ddd6e452acda17477f1064'
rawinflate_pin='eecc22badfd43885c141c4b906ef9cd60bfe56044ffd657e816f1e891fc1bc82'

for input in \
	"$demo/toolchains/emsdk/emsdk_env.sh" \
	"$gtk_build/gtk/libgtk-3.a" \
	"$gtk_build/gdk/libgdk-3.a" \
	"$merged/libcairo.a" \
	"$fc_prefix/etc/fonts/fonts.conf" \
	"$font_dir/DejaVuSans.ttf" \
	"$font_dir/DejaVuSans-Bold.ttf" \
	"$xfw_prefix/lib/libxfce4windowing-0.a" \
	"$xfw_prefix/lib/pkgconfig/libxfce4windowing-0.pc"; do
	if [[ ! -s "$input" ]]; then
		echo "Missing input: $input" >&2
		echo 'First run: bash wasm/xfce/build-gtk3-broadway.sh, then bash wasm/xfce/build-xfce-deps.sh' >&2
		exit 1
	fi
done
if ! grep -q '^broadway_transport=vibeos-broadway-wasm-host' "$xfw_prefix/lib/pkgconfig/libxfce4windowing-0.pc"; then
	echo "$xfw_prefix/lib/pkgconfig/libxfce4windowing-0.pc was not built with the Broadway backend" >&2
	exit 1
fi
for pin in "$broadway_js_pin  $gtk_src/gdk/broadway/broadway.js" "$rawinflate_pin  $gtk_src/gdk/broadway/rawinflate.min.js"; do
	printf '%s\n' "$pin" | sha256sum --check --status || {
		echo "pin mismatch: ${pin#*  }" >&2
		exit 1
	}
done

source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null 2>&1
export PKG_CONFIG_PATH=''
export PKG_CONFIG_LIBDIR="$work/pkgconfig-tools:$merged/pkgconfig"

rm -rf "$out/obj" "$out/src"
mkdir -p "$out/obj" "$www"
python3 "$broadway/patch-broadway-wasm.py" "$gtk_src" "$out/src"

deps='atk pangocairo cairo-gobject epoxy gdk-pixbuf-2.0 gio-unix-2.0'
# shellcheck disable=SC2086
common=(
	-I"$out/src" -I"$broadway" -I"$gtk_build" -I"$gtk_build/gdk" -I"$gtk_build/gdk/broadway" -I"$gtk_build/gtk"
	-I"$gtk_src" -I"$gtk_src/gdk" -I"$gtk_src/gdk/broadway" -I"$gtk_src/gtk"
	$(pkg-config --cflags --static $deps)
	-D_FILE_OFFSET_BITS=64 -D_GNU_SOURCE -DPCRE2_STATIC -DG_LOG_USE_STRUCTURED=1
	-DGLIB_VERSION_MIN_REQUIRED=GLIB_VERSION_2_56 -DGLIB_VERSION_MAX_ALLOWED=GLIB_VERSION_2_58
	'-DGTK_VERSION="3.24.53"' -pthread -O2 -g
)
gdk=(-DGDK_COMPILATION '-DG_LOG_DOMAIN="Gdk"')

compile() {
	local src="$1" obj="$2"
	shift 2
	emcc "${common[@]}" "$@" -c "$src" -o "$out/obj/$obj" >> "$out/compile.log" 2>&1 || {
		echo "Failed to compile $src" >&2
		grep -E 'error' "$out/compile.log" | tail -20 >&2
		exit 1
	}
}

: > "$out/compile.log"
compile "$out/src/gdkbroadway-server.c" gdkbroadway-server.o "${gdk[@]}"
compile "$out/src/gdkwindow-broadway.c" gdkwindow-broadway.o "${gdk[@]}"
compile "$out/src/gdkcursor-broadway.c" gdkcursor-broadway.o "${gdk[@]}"
compile "$out/src/gdkeventsource.c" gdkeventsource.o "${gdk[@]}"
compile "$out/src/broadway-server.c" broadway-server.o "${gdk[@]}"
compile "$out/src/broadwayd.c" broadwayd.o "${gdk[@]}"
compile "$out/src/broadway-output.c" broadway-output.o "${gdk[@]}"
compile "$gtk_src/gdk/broadway/broadway-buffer.c" broadway-buffer.o "${gdk[@]}"
compile "$broadway/broadway-wasm-host.c" host-all.o -DBROADWAY_WASM_ROLE=0
compile "$here/xfw-broadway-demo.c" xfw-broadway-demo.o -I"$xfw_prefix/include/xfce4/libxfce4windowing-0"
# the uid/gid of every vibeOS process (session-wasm/proc/vibeos-user.c) and
# musl's passwd and group lookup as the Broadway port compiles them
# (broadway-wasm/build-broadway-wasm.sh), with the user database it reads
compile "$repo/wasm/xfce/session-wasm/proc/vibeos-user.c" vibeos-user.o
passwd_objs=()
for f in getpw_r getpw_a getpwent_a nscd_query getpwent getgr_a getgr_r getgrent getgrent_a; do
	passwd_objs+=("$repo/.parity/broadway-wasm/obj/musl-passwd-$f.o")
	[[ -s "${passwd_objs[-1]}" ]] || { echo "Missing ${passwd_objs[-1]} (run broadway-wasm/build-broadway-wasm.sh)" >&2; exit 1; }
done

obj="$out/obj"
# patched GDK objects precede libgdk-3.a, so the archive's unpatched members
# are never extracted (a duplicate would fail the link)
asyncify_only='main,__original_main,__main_argc_argv,gtk_main,g_main_loop_run,g_main_context_iteration'
asyncify_only+=',g_main_context_iterate_unlocked,g_main_context_poll_unlocked'
asyncify_only+=',broadway_wasm_poll,byn$fpcast-emu$broadway_wasm_poll'
browser_exports=''
for name in browser_connect browser_send browser_recv browser_close; do
	browser_exports+=",_broadway_wasm_$name"
done
begin=$SECONDS
# shellcheck disable=SC2086
emcc "$obj/gdkbroadway-server.o" "$obj/gdkwindow-broadway.o" "$obj/gdkcursor-broadway.o" "$obj/gdkeventsource.o" \
	"$obj/broadway-server.o" "$obj/broadwayd.o" "$obj/broadway-output.o" "$obj/broadway-buffer.o" \
	"$obj/host-all.o" "$obj/xfw-broadway-demo.o" "$obj/vibeos-user.o" "${passwd_objs[@]}" \
	-Wl,--wrap=getpwuid -Wl,--wrap=getpwnam -Wl,--wrap=getpwent \
	-o "$www/gtk-broadway.js" -Wl,--start-group \
	"$xfw_prefix/lib/libxfce4windowing-0.a" \
	"$gtk_build/gtk/libgtk-3.a" "$gtk_build/gdk/libgdk-3.a" \
	$(pkg-config --libs --static $deps) \
	-Wl,--end-group -L"$merged" -pthread -O0 --profiling-funcs \
	-sERROR_ON_UNDEFINED_SYMBOLS=1 -sASSERTIONS=1 \
	-sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@20 \
	-sMODULARIZE=1 -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=4194304 \
	-sEXPORTED_RUNTIME_METHODS=UTF8ToString,HEAPU8,ENV,wasmMemory \
	-sEXPORT_NAME=createGtkBroadway -sENVIRONMENT=web,worker \
	-sINITIAL_MEMORY=268435456 -sPTHREAD_POOL_SIZE=4 \
	-sASYNCIFY=1 "-sASYNCIFY_ONLY=[$asyncify_only]" -sASYNCIFY_STACK_SIZE=65536 \
	-sEXPORTED_FUNCTIONS="_main,_malloc,_free,_broadway_wasm_pump_daemon,_broadway_wasm_poll_calls,_broadway_wasm_poll_sleeps,_vibeos_xfw_snapshot$browser_exports" \
	--preload-file "$repo/wasm/xfce/session-wasm/rootfs/etc/passwd@/etc/passwd" \
	--preload-file "$repo/wasm/xfce/session-wasm/rootfs/etc/group@/etc/group" \
	--preload-file "$fc_prefix/etc/fonts@/etc/fonts" \
	--preload-file "$font_dir/DejaVuSans.ttf@/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf" \
	--preload-file "$font_dir/DejaVuSans-Bold.ttf@/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf" \
	> "$out/link.log" 2>&1 || {
	echo 'Failed to link xfw-broadway-demo:' >&2
	grep -E 'error|undefined symbol|duplicate symbol' "$out/link.log" | head -30 >&2
	exit 1
}
echo "PASS linked xfw-broadway-demo (libxfce4windowing Broadway backend + GTK + broadwayd) in $((SECONDS - begin)) s"

# the page and host scripts of the Broadway browser host, unchanged
cp "$out/src/broadway.js" "$gtk_src/gdk/broadway/rawinflate.min.js" "$www/"
cp "$gtk_src/COPYING" "$www/COPYING.gtk"
cp "$broadway/www/index.html" "$broadway/www/broadway-socket.js" "$broadway/www/broadway-host.js" "$www/"
ls -l "$www" > "$out/www-files.txt"
echo "PASS staged $www"
