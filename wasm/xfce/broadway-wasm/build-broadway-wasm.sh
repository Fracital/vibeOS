#!/usr/bin/env bash
# Link upstream GTK 3.24.53 (Broadway GDK client) and upstream broadwayd for
# the browser with the vibeOS transport (broadway-wasm-host.c), in three
# modules: gtk-broadway.wasm (client and daemon in one module, index.html),
# gtk-client.wasm (a GTK application for a worker) and broadwayd.wasm (the
# daemon alone, split.html), then stage pages that run upstream broadway.js
# against them. The patched GDK objects and the host are also installed as
# static archives with pkg-config files, one per role, so that other
# programs (xfce4-panel) link them like any library:
#   vibeos-broadway-wasm-client  GDK client in a Web Worker (CLIENT role)
#   vibeos-broadway-wasm-all     GDK client and broadwayd in one module (ALL)
#   vibeos-broadway-wasm-daemon  broadwayd alone, no GTK (DAEMON)
# The two GTK modules below link the client and all archives through those
# files. Requires the core archives from wasm/xfce/build-gtk3-broadway.sh.
# Output: .parity/broadway-wasm/www and .parity/broadway-wasm/prefix
set -euo pipefail
daemon_only=0
if [[ "${1:-}" == --daemon-only && "$#" == 1 ]]; then
	daemon_only=1
elif [[ "$#" != 0 ]]; then
	echo 'Usage: build-broadway-wasm.sh [--daemon-only]' >&2
	exit 2
fi

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
repo_real="$(cd "$repo" && pwd -P)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
gtk_src="$demo/upstream/gtk3"
work="$repo/.parity/xfce-gtk3-build"
gtk_build="$work/gtk-build"
merged="$work/merged-prefix/lib"
fc_prefix="$work/fontconfig-chain/prefix"
# resolved, because the .pc files below record prefix=$out/prefix: run from a
# worktree whose .parity/broadway-wasm is a symlink to the main checkout's,
# the unresolved path put the worktree into the shared .pc, and every session
# that linked through it used that worktree (2026-11-25)
out="$(realpath -m -- "$repo/.parity/broadway-wasm")"
www="$out/www"
font_dir="${XFCE_BROADWAY_FONT_DIR:-/usr/share/fonts/truetype/dejavu}"
broadway_js_pin='736e9237b8f2a1b3cdc1d2b0d9ff11433f6d452a78ddd6e452acda17477f1064'
rawinflate_pin='eecc22badfd43885c141c4b906ef9cd60bfe56044ffd657e816f1e891fc1bc82'

for input in \
	"$demo/toolchains/emsdk/emsdk_env.sh" \
	"$gtk_build/gtk/libgtk-3.a" \
	"$gtk_build/gdk/libgdk-3.a" \
	"$gtk_build/gdk/broadway/broadwayjs.h" \
	"$merged/libcairo.a" \
	"$fc_prefix/etc/fonts/fonts.conf" \
	"$font_dir/DejaVuSans.ttf" \
	"$font_dir/DejaVuSans-Bold.ttf"; do
	if [[ ! -s "$input" ]]; then
		echo "Missing input: $input" >&2
		echo 'First run: bash wasm/xfce/build-gtk3-broadway.sh' >&2
		exit 1
	fi
done

if [[ "$(sha256sum "$gtk_src/gdk/broadway/broadway.js" | cut -d' ' -f1)" != "$broadway_js_pin" ]]; then
	echo 'upstream broadway.js does not match its pin' >&2
	exit 1
fi
# broadwayd serves broadway.js and rawinflate.min.js together (meson broadwayjs.h)
if [[ "$(sha256sum "$gtk_src/gdk/broadway/rawinflate.min.js" | cut -d' ' -f1)" != "$rawinflate_pin" ]]; then
	echo 'upstream rawinflate.min.js does not match its pin' >&2
	exit 1
fi

source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null 2>&1
export PKG_CONFIG_PATH=''
export PKG_CONFIG_LIBDIR="$work/pkgconfig-tools:$merged/pkgconfig"

mkdir -p "$out/obj" "$www"
python3 "$here/patch-broadway-wasm.py" "$gtk_src" "$out/src"

deps='atk pangocairo cairo-gobject epoxy gdk-pixbuf-2.0 gio-unix-2.0'
# shellcheck disable=SC2086
common=(
	-I"$here" -I"$gtk_build" -I"$gtk_build/gdk" -I"$gtk_build/gdk/broadway" -I"$gtk_build/gtk"
	-I"$gtk_src" -I"$gtk_src/gdk" -I"$gtk_src/gdk/broadway" -I"$gtk_src/gtk"
	$(pkg-config --cflags --static $deps)
	-D_FILE_OFFSET_BITS=64 -D_GNU_SOURCE -DPCRE2_STATIC -DG_LOG_USE_STRUCTURED=1
	-DGLIB_VERSION_MIN_REQUIRED=GLIB_VERSION_2_56 -DGLIB_VERSION_MAX_ALLOWED=GLIB_VERSION_2_58
	'-DGTK_VERSION="3.24.53"' -pthread -O2 -g
	# __FILE__ (GLib's g_assert and g_return_if_fail messages) without the
	# checkout path: src/ is under .parity (clang tries the longer prefix first).
	# The sources are passed by their resolved path, which differs from $repo
	# when the checkout is reached through a symlink (/home/dev/src/vibeOS).
	"-ffile-prefix-map=$repo/.parity/=" "-ffile-prefix-map=$repo/="
	"-ffile-prefix-map=$repo_real/.parity/=" "-ffile-prefix-map=$repo_real/="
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
rm -f "$out"/obj/*.o
compile "$out/src/gdkbroadway-server.c" gdkbroadway-server.o "${gdk[@]}"
compile "$out/src/gdkwindow-broadway.c" gdkwindow-broadway.o "${gdk[@]}"
compile "$out/src/gdkcursor-broadway.c" gdkcursor-broadway.o "${gdk[@]}"
compile "$out/src/gdkeventsource.c" gdkeventsource.o "${gdk[@]}"
compile "$out/src/gdkdnd-broadway.c" gdkdnd-broadway.o "${gdk[@]}"
compile "$out/src/gdkselection-broadway.c" gdkselection-broadway.o "${gdk[@]}"
compile "$out/src/gdkproperty-broadway.c" gdkproperty-broadway.o "${gdk[@]}"
compile "$out/src/gtkselection.c" gtkselection.o -DGTK_COMPILATION '-DG_LOG_DOMAIN="Gtk"' \
	-DG_ENABLE_DEBUG -I"$gtk_build/gtk/libgtk-3.a.p"
compile "$out/src/gtkdnd.c" gtkdnd.o -DGTK_COMPILATION '-DG_LOG_DOMAIN="Gtk"' \
	-DG_ENABLE_DEBUG -I"$gtk_build/gtk/libgtk-3.a.p"
compile "$out/src/broadway-server.c" broadway-server.o "${gdk[@]}"
compile "$out/src/broadwayd.c" broadwayd.o "${gdk[@]}"
compile "$out/src/broadway-output.c" broadway-output.o "${gdk[@]}"
compile "$gtk_src/gdk/broadway/broadway-buffer.c" broadway-buffer.o "${gdk[@]}"
compile "$here/broadway-wasm-host.c" host-all.o -DBROADWAY_WASM_ROLE=0
compile "$here/broadway-wasm-host.c" host-client.o -DBROADWAY_WASM_ROLE=1
compile "$here/broadway-wasm-host.c" host-daemon.o -DBROADWAY_WASM_ROLE=2 "${gdk[@]}"
compile "$here/gtk-broadway-demo.c" gtk-broadway-demo.o

# the user every vibeOS process runs as (session-wasm/proc/vibeos-user.c:
# uid and gid 1000) and musl's passwd and group lookup from Emscripten's own
# musl tree, compiled as build-session-wasm.sh passwd_objects compiles them,
# so the GTK modules answer getpwuid () from the /etc/passwd they preload
session_here="$repo/wasm/xfce/session-wasm"
emcc -O2 -g -pthread -c "$session_here/proc/vibeos-user.c" -o "$out/obj/vibeos-user.o" >> "$out/compile.log" 2>&1 \
	|| { echo 'Failed to compile vibeos-user.c' >&2; exit 1; }
musl="$demo/toolchains/emsdk/upstream/emscripten/system/lib/libc/musl"
musl_cflags=(-O2 -g -pthread -std=c99 -D_XOPEN_SOURCE=700 -Wno-unused-result
	-I"$musl/arch/emscripten" -I"$musl/arch/generic" -I"$musl/src/internal" -I"$musl/src/include"
	-I"$musl/include" -I"$musl/../.." -I"$musl/../../../pthread")
passwd_objs=()
for f in getpw_r getpw_a getpwent_a nscd_query getpwent getgr_a getgr_r getgrent getgrent_a; do
	rename=()
	[[ "$f" == getpwent ]] && rename=(-Dgetpwuid=__wrap_getpwuid -Dgetpwnam=__wrap_getpwnam -Dgetpwent=__wrap_getpwent)
	emcc "${musl_cflags[@]}" "${rename[@]}" -c "$musl/src/passwd/$f.c" -o "$out/obj/musl-passwd-$f.o" >> "$out/compile.log" 2>&1 \
		|| { echo "Failed to compile musl $f.c" >&2; exit 1; }
	passwd_objs+=("$out/obj/musl-passwd-$f.o")
done
passwd_ldflags=(-Wl,--wrap=getpwuid -Wl,--wrap=getpwnam -Wl,--wrap=getpwent)

obj="$out/obj"
daemon_objs=("$obj/broadway-server.o" "$obj/broadwayd.o" "$obj/broadway-output.o" "$obj/broadway-buffer.o")
gdk_objs=("$obj/gdkbroadway-server.o" "$obj/gdkwindow-broadway.o" "$obj/gdkcursor-broadway.o" "$obj/gdkeventsource.o" "$obj/gdkdnd-broadway.o" "$obj/gtkdnd.o" "$obj/gdkselection-broadway.o" "$obj/gdkproperty-broadway.o" "$obj/gtkselection.o")

# Installable archives. The GDK members are full patched copies of upstream
# gdkbroadway-server.c, gdkwindow-broadway.c, gdkeventsource.c and
# gdkdnd-broadway.c, plus gtkdnd.c from libgtk-3.a. Each defines every
# symbol of the member it replaces, and the .pc
# files link them with --whole-archive, so the unpatched members are never
# extracted (if they were, the link fails with duplicate symbols instead of
# silently using the socket transport).
prefix="$out/prefix"
rm -rf "$prefix"
mkdir -p "$prefix/lib/pkgconfig" "$prefix/include/vibeos-broadway-wasm"
cp "$here/broadway-wasm-host.h" "$prefix/include/vibeos-broadway-wasm/"
make_role() {
	local role="$1" description="$2" requires="$3"
	shift 3
	emar crs "$prefix/lib/libvibeos-broadway-wasm-$role.a" "$@"
	cat > "$prefix/lib/pkgconfig/vibeos-broadway-wasm-$role.pc" <<PC
prefix=$prefix
libdir=\${prefix}/lib
includedir=\${prefix}/include
role=$role
gtk_version=3.24.53

Name: vibeos-broadway-wasm-$role
Description: $description
Version: 1.0
Requires: $requires
Libs: -L\${libdir} -Wl,--whole-archive -lvibeos-broadway-wasm-$role -Wl,--no-whole-archive
Cflags: -I\${includedir}/vibeos-broadway-wasm -DBROADWAY_WASM_ROLE=$role_number
PC
}
role_number=1
make_role client 'vibeOS Broadway host, CLIENT role (a GTK program in its own Web Worker; broadwayd runs on the page), with the patched GTK 3.24.53 GDK Broadway client' \
	'gdk-3.0 >= 3.24.53, gio-unix-2.0' "${gdk_objs[@]}" "$obj/host-client.o"
role_number=0
make_role all 'vibeOS Broadway host, ALL role (GDK client and upstream broadwayd in one module on the browser main thread), with the patched GTK 3.24.53 GDK Broadway client' \
	'gdk-3.0 >= 3.24.53, gio-unix-2.0, cairo' "${gdk_objs[@]}" "${daemon_objs[@]}" "$obj/host-all.o"
role_number=2
make_role daemon 'vibeOS Broadway host, DAEMON role (upstream broadwayd alone, on the page next to broadway.js)' \
	'gio-unix-2.0, cairo' "${daemon_objs[@]}" "$obj/host-daemon.o"
echo "PASS installed libvibeos-broadway-wasm-{client,all,daemon}.a and their .pc files into $prefix"
# the link flags of one role, from its .pc only: its Requires are linked
# explicitly below (gdk-3.0.pc is GTK's own, from gtk-build, whose prefix
# is never installed). pkgconf 1.8 counts the named package as level 2.
role_libs() {
	local libs
	libs="$(PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig:$gtk_build:$PKG_CONFIG_LIBDIR" \
		pkg-config --libs --maximum-traverse-depth=2 "vibeos-broadway-wasm-$1")"
	[[ "$libs" == *"-lvibeos-broadway-wasm-$1 "* ]] || { echo "bad flags for vibeos-broadway-wasm-$1: $libs" >&2; exit 1; }
	printf '%s\n' "$libs"
}
demo_exports=''
for name in clicks key_presses configures width height focus_ins destroyed ticks entry_text; do
	demo_exports+=",_vibeos_gtk_$name"
done
browser_exports=''
for name in browser_connect browser_send browser_recv browser_close; do
	browser_exports+=",_broadway_wasm_$name"
done

# flags every module shares. emcc links at -O0, so its binaryen run is only
# --fpcast-emu (plus Asyncify for the single module); the optimizer then
# runs as a separate wasm-opt step. emcc's own -O2 link fails: its
# --post-emscripten pass turns invoke_* calls (JS setjmp/longjmp, as in
# libpng and cairo) back into direct calls of table entries that
# --fpcast-emu has already replaced by 20 parameter thunks, which the
# validator rejects ("call* param number must match"). Reduced test case and
# measurements: docs/XFCE_BROADWAY_BROWSER.md. BROADWAY_POST_OPT='' skips it.
link_opt=(${BROADWAY_LINK_OPT:--O0})
post_opt=(${BROADWAY_POST_OPT--O2})
export BINARYEN_CORES="${BINARYEN_CORES:-4}"
link_common=(
	-L"$merged" -pthread
	"${link_opt[@]}" --profiling-funcs
	-sERROR_ON_UNDEFINED_SYMBOLS=1 -sASSERTIONS=1
	-sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@20
	-sMODULARIZE=1 -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=4194304
	-sEXPORTED_RUNTIME_METHODS=UTF8ToString,HEAPU8,ENV,wasmMemory
)
fonts=(
	--preload-file "$session_here/rootfs/etc/passwd@/etc/passwd"
	--preload-file "$session_here/rootfs/etc/group@/etc/group"
	--preload-file "$fc_prefix/etc/fonts@/etc/fonts"
	--preload-file "$font_dir/DejaVuSans.ttf@/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
	--preload-file "$font_dir/DejaVuSans-Bold.ttf@/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
)

link() {
	local label="$1" log="$2" wasm="$3"
	shift 3
	local begin=$SECONDS
	# shellcheck disable=SC2086
	emcc "$@" > "$out/$log" 2>&1 || {
		echo "Failed to link $label:" >&2
		grep -E 'error|undefined symbol|duplicate symbol' "$out/$log" | head -30 >&2
		exit 1
	}
	local linked
	linked=$(stat -c %s "$wasm")
	if [[ ${#post_opt[@]} -gt 0 ]]; then
		# -g keeps the function names --profiling-funcs put in the name section
		"$demo/toolchains/emsdk/upstream/bin/wasm-opt" "$wasm" "${post_opt[@]}" -g -o "$wasm" >> "$out/$log" 2>&1 || {
			echo "Failed to optimize $label:" >&2
			tail -20 "$out/$log" >&2
			exit 1
		}
	fi
	echo "PASS linked $label in $((SECONDS - begin)) s, $linked bytes, ${post_opt[*]:-unoptimized} $(stat -c %s "$wasm") bytes"
}

if [[ "$daemon_only" == 0 ]]; then
# 1. single module: GDK client, broadwayd and the demo, on the browser main
# thread. gtk_main () sleeps through Asyncify, instrumenting only the call
# chain from main () down to the GLib poll function (JSPI is not usable:
# emscripten rejects -sJSPI with pthreads plus function pointer cast
# emulation, "DYNCALLS cannot be used with JSPI").
asyncify_only='main,__original_main,__main_argc_argv,gtk_main,g_main_loop_run,g_main_context_iteration'
asyncify_only+=',g_main_context_iterate_unlocked,g_main_context_poll_unlocked'
asyncify_only+=',broadway_wasm_poll,byn$fpcast-emu$broadway_wasm_poll'
# patched gdkbroadway-server.o precedes libgdk-3.a, so the archive's
# unpatched member is never extracted (a duplicate would fail the link)
# shellcheck disable=SC2086
link 'single module gtk-broadway.wasm (client + broadwayd)' link.log "$www/gtk-broadway.wasm" \
	"$obj/gtk-broadway-demo.o" "$obj/vibeos-user.o" "${passwd_objs[@]}" "${passwd_ldflags[@]}" $(role_libs all) \
	-o "$www/gtk-broadway.js" -Wl,--start-group \
	"$gtk_build/gtk/libgtk-3.a" "$gtk_build/gdk/libgdk-3.a" \
	$(pkg-config --libs --static $deps) \
	-Wl,--end-group "${link_common[@]}" \
	-sEXPORT_NAME=createGtkBroadway -sENVIRONMENT=web,worker \
	-sINITIAL_MEMORY=268435456 -sPTHREAD_POOL_SIZE=4 \
	-sASYNCIFY=1 "-sASYNCIFY_ONLY=[$asyncify_only]" -sASYNCIFY_STACK_SIZE=65536 \
	-sEXPORTED_FUNCTIONS="_main,_malloc,_free,_broadway_wasm_pump_daemon,_broadway_wasm_poll_calls,_broadway_wasm_poll_sleeps$browser_exports$demo_exports" \
	"${fonts[@]}"

# 2. a GTK client module for a Web Worker: GDK client and the demo, no
# daemon. Its stream goes to the page; it blocks in emscripten_futex_wait.
# shellcheck disable=SC2086
link 'client module gtk-client.wasm (GDK client, one per worker)' link-client.log "$www/gtk-client.wasm" \
	"$obj/gtk-broadway-demo.o" "$obj/vibeos-user.o" "${passwd_objs[@]}" "${passwd_ldflags[@]}" $(role_libs client) \
	-o "$www/gtk-client.js" -Wl,--start-group \
	"$gtk_build/gtk/libgtk-3.a" "$gtk_build/gdk/libgdk-3.a" \
	$(pkg-config --libs --static $deps) \
	-Wl,--end-group "${link_common[@]}" \
	-sEXPORT_NAME=createGtkClient -sENVIRONMENT=web,worker \
	-sINITIAL_MEMORY=134217728 -sPTHREAD_POOL_SIZE=4 \
	"-sINCOMING_MODULE_JS_API=[arguments,locateFile,mainScriptUrlOrBlob,print,printErr,preRun,onAbort]" \
	-sEXPORTED_FUNCTIONS="_main,_broadway_wasm_poll_calls,_broadway_wasm_poll_sleeps,_broadway_wasm_client_deliver" \
	"${fonts[@]}"

fi

# 3. broadwayd alone, on the page next to broadway.js
# shellcheck disable=SC2086
link 'daemon module broadwayd.wasm (upstream broadwayd, no GTK)' link-daemon.log "$www/broadwayd.wasm" \
	"$obj/vibeos-user.o" $(role_libs daemon) \
	-o "$www/broadwayd.js" --no-entry -Wl,--start-group \
	$(pkg-config --libs --static cairo gio-unix-2.0) \
	-Wl,--end-group "${link_common[@]}" \
	-sEXPORT_NAME=createBroadwayDaemon -sENVIRONMENT=web,worker \
	-sINITIAL_MEMORY=67108864 -sPTHREAD_POOL_SIZE=2 \
	-sEXPORTED_FUNCTIONS="_malloc,_free,_broadway_wasm_init,_broadway_wasm_pump_daemon$browser_exports,_broadway_wasm_daemon_client_open,_broadway_wasm_daemon_client_write,_broadway_wasm_daemon_client_read,_broadway_wasm_daemon_client_close,_broadway_wasm_toplevels_json,_broadway_wasm_toplevels_take_activation"

cp "$out/src/broadway.js" "$www/broadway.js"
patch --batch --forward "$www/broadway.js" "$here/../patches/gtk-3.24.53-broadway-damage.patch"
cp "$gtk_src/gdk/broadway/rawinflate.min.js" "$www/rawinflate.min.js"
cp "$gtk_src/COPYING" "$www/COPYING.gtk"
cp "$here"/www/*.html "$here"/www/*.js "$www/"
ls -l "$www" > "$out/www-files.txt"
if [[ "$daemon_only" == 1 ]]; then
	echo "PASS linked upstream GTK 3.24.53 broadwayd into $www (daemon only)"
else
	echo "PASS linked upstream GTK 3.24.53 client and broadwayd into $www (single, client and daemon modules)"
fi
