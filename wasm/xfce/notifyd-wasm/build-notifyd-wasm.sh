#!/usr/bin/env bash
# Build upstream xfce4-notifyd 0.9.7 (commit 9031cd94) for wasm32 and stage
# a browser page that runs the notification daemon LIVE on the GTK Broadway
# display under the vibeOS process kernel (wasm/xfce/session-wasm/www/
# proc-kernel.mjs): broadwayd and upstream broadway.js on the page, the
# D-Bus session bus and upstream xfconfd as page modules, and
# xfce4-notifyd, xfce4-notifyd-config, libnotify's notify-send and a small
# GDBus watcher as processes, one Web Worker and one module instance each.
#
# Stage 1  sqlite 3.54.1 (the amalgamation of the pinned autoconf tarball,
#          compiled as a static library; xfce4-notifyd keeps its log in it)
#          and libnotify 0.8.9 (Meson, static; xfce4-notifyd-config's
#          preview and the notify-send client), into .parity/notifyd-wasm/
#          prefix.
# Stage 2  xfce4-notifyd with wasm/xfce/patches/xfce4-notifyd-9031cd94-
#          broadway.patch (Broadway backend, optional panel plugin, GtkPlug
#          only with X11), Meson -Dbroadway=enabled -Dx11=disabled
#          -Dwayland=disabled -Dsound=disabled -Dpanel-plugin=false.
# Stage 3  the process runtime (compiled here from the session port's
#          read-only sources), the browser relinks and the page.
#
# Runtime proof: node wasm/xfce/notifyd-wasm/smoke-notifyd.mjs
#
# Inputs (read only): .parity/xfce-gtk3-build, .parity/xfce-deps,
# .parity/broadway-wasm, .parity/dbus-wasm, xfce-demo's GLib build.
# Output: .parity/notifyd-wasm/www (entry index.html)
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
cross="$demo/tooling/emscripten.cross"
nd_checkout="$demo/upstream/xfce4-notifyd"
nd_url='https://gitlab.xfce.org/apps/xfce4-notifyd.git'
nd_tag='xfce4-notifyd-0.9.7'
nd_commit='9031cd94e173424841b31201d158a766c20059a8'
nd_patch="$repo/wasm/xfce/patches/xfce4-notifyd-9031cd94-broadway.patch"
nd_patch_sha='769c9cc7dba196f4341e046256c128bb9a175370e1cee3625031cead9cd8820c'
# sqlite.org publishes SHA3-256 (b6ced585...); the SHA-256 below is what
# the build trusts, taken from the file whose SHA3-256 matched
sqlite_url='https://www.sqlite.org/2026/sqlite-autoconf-3540100.tar.gz'
sqlite_sha='926ef8d3eab93fbf6e06011901273eec076b25594a4e1cdadd50c987f4f6d64e'
sqlite_sha3='b6ced585c750916b1052667239a12c25a7ff34e7f06e1e6e01ecb0427657d9c4'
# download.gnome.org publishes libnotify-0.8.9.sha256sum with this value
libnotify_url='https://download.gnome.org/sources/libnotify/0.8/libnotify-0.8.9.tar.xz'
libnotify_sha='c906bb084027ea512f94a60fbfc0cc8d4f17e4b4d525bed370d07a6d8714c923'
# libnotify's meson.build calls shared_library (); the patch makes it
# library (), so -Ddefault_library=static applies
libnotify_patch="$here/patches/libnotify-0.8.9-static-library.patch"
libnotify_patch_sha='674ef4f6a0644168a429c4bb3b9c453c673e2105e933f5f416a10a5589cc9166'
deps="$repo/.parity/xfce-deps"
gtk_stage="$deps/gtk-stage"
gtk3="$repo/.parity/xfce-gtk3-build"
merged="$gtk3/merged-prefix/lib"
tools_pc="$gtk3/pkgconfig-tools"
fc_prefix="$gtk3/fontconfig-chain/prefix"
broadway="$repo/.parity/broadway-wasm"
broadway_src="$repo/wasm/xfce/broadway-wasm"
dbus="$repo/.parity/dbus-wasm"
session_src="$repo/wasm/xfce/session-wasm"
gtk_src="$demo/upstream/gtk3"
glib_src="$demo/upstream/glib"
glib_build="$demo/build/glib-wasm-devbox"
font_dir="${XFCE_BROADWAY_FONT_DIR:-/usr/share/fonts/truetype/dejavu}"
work="$repo/.parity/notifyd-wasm"
prefix="$work/prefix"
jobs=4
broadway_js_pin='736e9237b8f2a1b3cdc1d2b0d9ff11433f6d452a78ddd6e452acda17477f1064'
rawinflate_pin='eecc22badfd43885c141c4b906ef9cd60bfe56044ffd657e816f1e891fc1bc82'
gspawn_in_sha='f89484aaa09ac36378617f122f49a4f7fb541bfc0ab407f3b31eebc1a5bd10c4'
gspawn_out_sha='193fd81256daf93e44cd7e83b1d80bd79a67dc63632bfb727cedb30618e00958'
gspawn_patch="$session_src/patches/glib-2.86.0-gspawn-wasm.patch"
gspawn_patch_sha='3b9555b9e08baa3feb8d800b98bee1bf4853d8981e9b94bc0fc348e33aeeab18'
icon_sizes=(16x16 22x22 24x24 32x32 48x48)

fail() { echo "FAIL $*" >&2; exit 1; }
check_sha() { printf '%s  %s\n' "$2" "$1" | sha256sum --check --status || fail "SHA-256 mismatch for $1 (expected $2)"; }

for input in "$cross" "$demo/toolchains/emsdk/emsdk_env.sh" "$nd_patch" \
	"$deps/prefix/lib/pkgconfig/libxfce4ui-2.pc" "$deps/prefix/lib/pkgconfig/libxfconf-0.pc" \
	"$gtk_stage/lib/pkgconfig/gtk+-3.0.pc" "$gtk_stage/lib/pkgconfig/gdk-broadway-3.0.pc" "$merged/pkgconfig/glib-2.0.pc" \
	"$broadway/prefix/lib/pkgconfig/vibeos-broadway-wasm-client.pc" "$broadway/www/broadwayd.wasm" \
	"$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" \
	"$dbus/www/gdbus-wasm-bus.wasm" "$dbus/www/xfconfd.wasm" "$dbus/www/xfconf-query.wasm" \
	"$deps/host-tools/bin/msgfmt" "$deps/pkgconfig-tools/gdk-pixbuf-2.0.pc" \
	"$glib_build/compile_commands.json" "$session_src/proc/vibeos-proc.c" \
	"$session_src/www/proc-kernel.mjs" "$session_src/www/proc-worker.js" "$session_src/rootfs/etc/passwd" \
	"$fc_prefix/etc/fonts/fonts.conf" "$font_dir/DejaVuSans.ttf" "$font_dir/DejaVuSans-Bold.ttf" \
	/usr/share/icons/Tango/index.theme /usr/share/icons/hicolor/index.theme; do
	[[ -s "$input" ]] || fail "missing input $input (run the builds named at the top of this script)"
done
check_sha "$nd_patch" "$nd_patch_sha"
check_sha "$libnotify_patch" "$libnotify_patch_sha"
[[ -d "$nd_checkout/.git" ]] || git clone --quiet "$nd_url" "$nd_checkout"
git -C "$nd_checkout" cat-file -e "$nd_commit^{commit}" || fail "xfce4-notifyd commit $nd_commit missing"
[[ "$(git -C "$nd_checkout" rev-parse "$nd_tag^{commit}" 2>/dev/null)" == "$nd_commit" ]] || fail "tag $nd_tag does not name $nd_commit"
check_sha "$gtk_src/gdk/broadway/broadway.js" "$broadway_js_pin"
check_sha "$gtk_src/gdk/broadway/rawinflate.min.js" "$rawinflate_pin"
check_sha "$glib_src/glib/gspawn-posix.c" "$gspawn_in_sha"
check_sha "$gspawn_patch" "$gspawn_patch_sha"
mkdir -p "$work/sources" "$work/logs" "$work/obj"
log="$work/logs"
obj="$work/obj"
for e in "$sqlite_url $sqlite_sha" "$libnotify_url $libnotify_sha"; do
	url="${e% *}"
	file="$work/sources/${url##*/}"
	[[ -s "$file" ]] || curl -fsSL --retry 2 --max-time 300 "$url" -o "$file"
	check_sha "$file" "${e#* }"
done
python3 -I -c 'import hashlib, sys; sys.exit(hashlib.sha3_256(open(sys.argv[1], "rb").read()).hexdigest() != sys.argv[2])' \
	"$work/sources/sqlite-autoconf-3540100.tar.gz" "$sqlite_sha3" || fail 'sqlite SHA3-256 does not match sqlite.org'
echo "PASS pinned inputs: xfce4-notifyd $nd_commit ($nd_tag), patch sha256=$nd_patch_sha; sqlite-autoconf-3540100 sha256=$sqlite_sha (SHA3-256 as published); libnotify-0.8.9 sha256=$libnotify_sha with $(basename "$libnotify_patch") sha256=$libnotify_patch_sha"

EMSDK_QUIET=1 source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
export PKG_CONFIG_PATH=''
export PKG_CONFIG_SYSTEM_INCLUDE_PATH=''
export PKG_CONFIG_SYSTEM_LIBRARY_PATH=''
resource_tool="$(PKG_CONFIG_LIBDIR="$tools_pc:$merged/pkgconfig" pkg-config --variable=glib_compile_resources gio-2.0)"
export PATH="$deps/host-tools/bin:$deps/src/libxfce4util-4.21.0:$(dirname "$resource_tool"):$PATH"
export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig:$deps/pkgconfig-tools:$broadway/prefix/lib/pkgconfig:$deps/prefix/lib/pkgconfig:$gtk_stage/lib/pkgconfig:$tools_pc:$merged/pkgconfig"
export GIT_CEILING_DIRECTORIES="$work"
[[ "$(pkg-config --variable=role vibeos-broadway-wasm-client)" == client ]] || fail 'vibeos-broadway-wasm-client.pc has no client role'
broadway_libs="$(pkg-config --libs --maximum-traverse-depth=2 vibeos-broadway-wasm-client)"
src_root="$work/src"
mkdir -p "$src_root"

# 1a. sqlite: the amalgamation, as sqlite.org documents for any build
# system; threads on (notifyd's log is used from its D-Bus handlers), no
# extension loading (no dlopen () in a static wasm program)
marker="$prefix/.sqlite-$sqlite_sha"
if [[ ! -f "$marker" ]]; then
	rm -rf -- "$src_root/sqlite-autoconf-3540100"
	tar -xzf "$work/sources/sqlite-autoconf-3540100.tar.gz" -C "$src_root"
	mkdir -p "$prefix/lib/pkgconfig" "$prefix/include"
	emcc -O2 -pthread -DSQLITE_THREADSAFE=1 -DSQLITE_OMIT_LOAD_EXTENSION=1 -DSQLITE_DQS=0 \
		-c "$src_root/sqlite-autoconf-3540100/sqlite3.c" -o "$obj/sqlite3.o" 2> "$log/sqlite.log" || fail "sqlite3.c (see $log/sqlite.log)"
	rm -f "$prefix/lib/libsqlite3.a"
	emar rcs "$prefix/lib/libsqlite3.a" "$obj/sqlite3.o"
	cp "$src_root/sqlite-autoconf-3540100/sqlite3.h" "$src_root/sqlite-autoconf-3540100/sqlite3ext.h" "$prefix/include/"
	version="$(sed -n 's/^#define SQLITE_VERSION *"\(.*\)"/\1/p' "$prefix/include/sqlite3.h")"
	cat > "$prefix/lib/pkgconfig/sqlite3.pc" <<PC
prefix=$prefix
libdir=\${prefix}/lib
includedir=\${prefix}/include

Name: SQLite
Description: SQL database engine (amalgamation of sqlite-autoconf-3540100, built by build-notifyd-wasm.sh)
Version: $version
Libs: -L\${libdir} -lsqlite3
Libs.private: -pthread
Cflags: -I\${includedir}
PC
	touch "$marker"
fi
echo "PASS sqlite $(pkg-config --modversion sqlite3) static in $prefix (amalgamation, SQLITE_THREADSAFE=1, no extension loading)"

# 1b. libnotify with its own Meson: the library and notify-send
marker="$prefix/.libnotify-$libnotify_sha-$libnotify_patch_sha"
if [[ ! -f "$marker" ]]; then
	rm -rf -- "$src_root/libnotify-0.8.9" "$work/libnotify-build"
	tar -xJf "$work/sources/libnotify-0.8.9.tar.xz" -C "$src_root"
	(cd "$src_root/libnotify-0.8.9" && patch -p1 --forward --quiet) < "$libnotify_patch" || fail 'apply the libnotify patch'
	meson setup "$work/libnotify-build" "$src_root/libnotify-0.8.9" --cross-file "$cross" --prefix="$prefix" \
		--libdir=lib --wrap-mode=nofallback -Ddefault_library=static -Dprefer_static=true -Dc_args=-pthread -Dc_link_args=-pthread \
		-Dtests=false -Dintrospection=disabled -Dman=false -Dgtk_doc=false -Ddocbook_docs=disabled \
		> "$log/libnotify-setup.log" 2>&1 || { tail -30 "$log/libnotify-setup.log" >&2; fail 'libnotify meson setup'; }
	ninja -C "$work/libnotify-build" -j"$jobs" -d keeprsp > "$log/libnotify-build.log" 2>&1 || { tail -30 "$log/libnotify-build.log" >&2; fail 'libnotify build'; }
	meson install -C "$work/libnotify-build" --no-rebuild > "$log/libnotify-install.log" 2>&1 || fail 'libnotify install'
	touch "$marker"
fi
[[ -s "$prefix/lib/pkgconfig/libnotify.pc" ]] || fail 'libnotify.pc missing'
echo "PASS libnotify $(pkg-config --modversion libnotify) static in $prefix (and tools/notify-send)"

# 2. xfce4-notifyd: export, patch, configure, build
src="$src_root/xfce4-notifyd-${nd_commit:0:8}"
rm -rf -- "$src" "$work/build"
mkdir -p "$src"
git -C "$nd_checkout" archive "$nd_commit" | tar -x -C "$src"
(cd "$src" && patch -p1 --forward --quiet) < "$nd_patch" || fail 'apply the xfce4-notifyd patch'
echo "PASS exported xfce4-notifyd ${nd_commit:0:8} and applied $(basename "$nd_patch")"
link_args="-pthread -sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@24 $broadway_libs"
meson setup "$work/build" "$src" --cross-file "$cross" --prefix=/usr --sysconfdir=/etc --libdir=lib --wrap-mode=nofallback \
	-Ddefault_library=static -Dprefer_static=true -Dc_args=-pthread "-Dc_link_args=$link_args" \
	-Dbroadway=enabled -Dx11=disabled -Dwayland=disabled -Dsound=disabled -Dsystemd=disabled -Dpanel-plugin=false -Dtests=false \
	> "$log/setup.log" 2>&1 || { tail -30 "$log/setup.log" >&2; fail 'xfce4-notifyd meson setup'; }
grep -E 'Run-time dependency (gdk-broadway-3.0|libxfce4ui-2|libxfconf-0|libnotify|sqlite3|gtk-layer-shell-0|gdk-x11-3.0|libxfce4panel-2.0)' "$log/setup.log" | sed 's/^/  meson: /' || true
grep -q -- '-DENABLE_BROADWAY=1' "$work/build/build.ninja" || fail 'ENABLE_BROADWAY not defined'
echo 'PASS configured xfce4-notifyd with -Dbroadway=enabled -Dx11=disabled -Dwayland=disabled -Dsound=disabled -Dpanel-plugin=false'
targets=(xfce4-notifyd/xfce4-notifyd.js xfce4-notifyd-config/xfce4-notifyd-config.js)
begin=$SECONDS
ninja -C "$work/build" -j"$jobs" -d keeprsp "${targets[@]}" xfce4-notifyd-config/xfce4-notifyd-config.desktop \
	> "$log/compile.log" 2>&1 || {
	grep -E '^FAILED|error:|undefined symbol|duplicate symbol' "$log/compile.log" | head -40 >&2
	fail 'xfce4-notifyd build'
}
if grep -q 'function signature mismatch' "$log/compile.log"; then
	grep -A2 'function signature mismatch' "$log/compile.log" >&2
	fail 'wasm-ld reported a function signature mismatch (such a call links as a trap)'
fi
echo "PASS built ${targets[*]} with Meson in $((SECONDS - begin)) s ($(grep -c 'warning:' "$log/compile.log" || true) compiler warnings)"

# 3a. the process runtime, compiled here from the session port's sources
emcc -O2 -g -pthread -I"$session_src/proc" -c "$session_src/proc/vibeos-proc.c" -o "$obj/vibeos-proc.o" \
	2> "$log/proc-compile.log" || fail "vibeos-proc.c (see $log/proc-compile.log)"
# the uid/gid of every vibeOS process (session-wasm/proc/vibeos-user.c)
emcc -O2 -g -pthread -c "$session_src/proc/vibeos-user.c" -o "$obj/vibeos-user.o" \
	2>> "$log/proc-compile.log" || fail "vibeos-user.c (see $log/proc-compile.log)"
mkdir -p "$work/glib-patched/glib"
cp "$glib_src/glib/gspawn-posix.c" "$work/glib-patched/glib/gspawn-posix.c"
(cd "$work/glib-patched" && patch -p1 --quiet) < "$gspawn_patch" || fail 'apply the gspawn patch'
check_sha "$work/glib-patched/glib/gspawn-posix.c" "$gspawn_out_sha"
gspawn_cmd="$(python3 -I -c '
import json, sys
for e in json.load(open(sys.argv[1] + "/compile_commands.json")):
    if e["file"].endswith("glib/gspawn-posix.c"):
        print(e["command"])
        break
' "$glib_build")"
[[ -n "$gspawn_cmd" ]] || fail "no compile command for gspawn-posix.c in $glib_build"
gspawn_cmd="${gspawn_cmd/-MD -MQ glib\/libglib-2.0.a.p\/gspawn-posix.c.o -MF glib\/libglib-2.0.a.p\/gspawn-posix.c.o.d/}"
gspawn_cmd="${gspawn_cmd/-o glib\/libglib-2.0.a.p\/gspawn-posix.c.o/-o $obj/gspawn-posix.o}"
gspawn_cmd="${gspawn_cmd/..\/..\/upstream\/glib\/glib\/gspawn-posix.c/$work/glib-patched/glib/gspawn-posix.c}"
(cd "$glib_build" && eval "$gspawn_cmd") > "$log/gspawn-compile.log" 2>&1 || fail "patched gspawn-posix.c (see $log/gspawn-compile.log)"
passwd_sources=(getpw_r.c getpw_a.c getpwent_a.c nscd_query.c getpwent.c getgr_a.c getgr_r.c getgrent.c getgrent_a.c)
passwd_objs=()
musl="$demo/toolchains/emsdk/upstream/emscripten/system/lib/libc/musl"
musl_cflags=(-O2 -g -pthread -std=c99 -D_XOPEN_SOURCE=700 -Wno-unused-result
	-I"$musl/arch/emscripten" -I"$musl/arch/generic" -I"$musl/src/internal" -I"$musl/src/include"
	-I"$musl/include" -I"$musl/../.." -I"$musl/../../../pthread")
for f in "${passwd_sources[@]}"; do
	rename=()
	[[ "$f" == getpwent.c ]] && rename=(-Dgetpwuid=__wrap_getpwuid -Dgetpwnam=__wrap_getpwnam -Dgetpwent=__wrap_getpwent)
	emcc "${musl_cflags[@]}" "${rename[@]}" -c "$musl/src/passwd/$f" -o "$obj/musl-passwd-${f%.c}.o" 2>> "$log/proc-compile.log" \
		|| fail "musl $f (see $log/proc-compile.log)"
	passwd_objs+=("$obj/musl-passwd-${f%.c}.o")
done
passwd_ldflags=(-Wl,--wrap=getpwuid -Wl,--wrap=getpwnam -Wl,--wrap=getpwent)
self_dlsym="$here/../self-dlsym"
emcc -pthread -O2 -c "$self_dlsym/self-dlfcn.c" -o "$obj/self-dlfcn.o"
echo "PASS process runtime: vibeos-proc.c, vibeos-user.c, GLib 2.86.0 gspawn-posix.c with $(basename "$gspawn_patch"), musl passwd/group lookup, self-dlfcn.c"

# 3b. the file system of every process on this page
www="$work/www"
root="$work/rootfs"
rm -rf -- "$www" "$root"
mkdir -p "$www" "$root/etc/fonts" "$root/usr/share/fonts/truetype/dejavu" "$root/etc/xdg/gtk-3.0" \
	"$root/usr/share/applications" "$root/usr/share/icons/Tango" "$root/usr/share/icons/hicolor" \
	"$root/usr/share/themes" "$root/usr/bin" "$root/tmp" "$root/home/xfce"
cp -rL "$fc_prefix/etc/fonts/." "$root/etc/fonts/"
cp "$font_dir"/DejaVuSans.ttf "$font_dir"/DejaVuSans-Bold.ttf "$root/usr/share/fonts/truetype/dejavu/"
cp /usr/share/icons/Tango/index.theme "$root/usr/share/icons/Tango/"
for size in "${icon_sizes[@]}"; do
	[[ -d "/usr/share/icons/Tango/$size" ]] && cp -rL "/usr/share/icons/Tango/$size" "$root/usr/share/icons/Tango/"
done
cp /usr/share/icons/hicolor/index.theme "$root/usr/share/icons/hicolor/"
# xfce4-notifyd's own icon, PNG sizes only (no SVG loader in this gdk-pixbuf)
for size in 16 48 128; do
	mkdir -p "$root/usr/share/icons/hicolor/${size}x${size}/apps"
	cp "$src/icons/${size}x${size}/org.xfce.notification.png" "$root/usr/share/icons/hicolor/${size}x${size}/apps/"
done
for t in Tango hicolor; do
	gtk-update-icon-cache --force --quiet "$root/usr/share/icons/$t" || fail "gtk-update-icon-cache $t"
done
# the notification themes, where themes/meson.build installs them
themes=()
for d in "$src"/themes/gtk-3.20/*/; do
	t="$(basename "$d")"
	mkdir -p "$root/usr/share/themes/$t/xfce-notify-4.0"
	cp "$d"* "$root/usr/share/themes/$t/xfce-notify-4.0/"
	themes+=("$t")
done
cat > "$root/etc/xdg/gtk-3.0/settings.ini" <<'INI'
[Settings]
gtk-icon-theme-name=Tango
gtk-font-name=DejaVu Sans 9
INI
mkdir -p "$root/usr/share/glib-2.0/schemas"
cp "$gtk_src"/gtk/org.gtk.Settings.*.gschema.xml "$root/usr/share/glib-2.0/schemas/"
glib-compile-schemas --strict "$root/usr/share/glib-2.0/schemas"
cp "$session_src/rootfs/etc/passwd" "$session_src/rootfs/etc/group" "$root/etc/"
cp "$work/build/xfce4-notifyd-config/xfce4-notifyd-config.desktop" "$root/usr/share/applications/"
for prog in xfce4-notifyd xfce4-notifyd-config notify-send notify-watch; do
	cat > "$root/usr/bin/$prog" <<DESC
#!/usr/lib/vibeos/wasm-program
# vibeOS program descriptor (build-notifyd-wasm.sh): this program is the
# WebAssembly module below, one module instance per process.
module=$prog.js
DESC
done
echo "INFO data: notification themes ${themes[*]}; Tango $(dpkg-query -W -f='${Version}' tango-icon-theme 2>/dev/null), $(find "$root/usr/share/icons" -name '*.png' | wc -l) PNG icons"

# 3c. browser modules
proc_flags() {
	local factory="$1" display="$2"
	# every process runs main () on a pthread: GDBus connects through the
	# worker's own event loop (the D-Bus transport of the dbus-wasm port,
	# whose xfconfd and xfconf-query link the same way), which a blocking
	# main () on the worker would never return to
	local flags=(
		-sPROXY_TO_PTHREAD=1 -sEXIT_RUNTIME=1 -Wl,--wrap=exit "${passwd_ldflags[@]}"
		# GLib and GTK signal handlers are called through casts (libnotify's
		# own Meson link has no such flags; notifyd's has them already)
		-sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@24
		-sSTACK_SIZE=4194304 -sDEFAULT_PTHREAD_STACK_SIZE=1048576
		-sALLOW_MEMORY_GROWTH=1
		-sMODULARIZE=1 "-sEXPORT_NAME=$factory" -sENVIRONMENT=web,worker
		-sERROR_ON_UNDEFINED_SYMBOLS=1 -sASSERTIONS=0 -O0 --profiling-funcs
		-sEXPORTED_RUNTIME_METHODS=UTF8ToString,HEAPU8,ENV,FS,wasmMemory
		"-sINCOMING_MODULE_JS_API=[arguments,thisProgram,locateFile,mainScriptUrlOrBlob,print,printErr,preRun,onExit,onAbort]"
	)
	if [[ "$display" == 1 ]]; then
		flags+=(-sPTHREAD_POOL_SIZE=8 -sINITIAL_MEMORY=134217728
			-sEXPORTED_FUNCTIONS=_main,_malloc,_free,_broadway_wasm_client_deliver --preload-file "$root@/")
	else
		flags+=(-sPTHREAD_POOL_SIZE=4 -sINITIAL_MEMORY=33554432 -sEXPORTED_FUNCTIONS=_main,_malloc,_free
			--preload-file "$root/etc/passwd@/etc/passwd" --preload-file "$root/etc/group@/etc/group")
	fi
	printf ' %q' "${flags[@]}"
}
optimize() {
	# emcc's own -O2 runs --post-emscripten after --fpcast-emu, which breaks
	# validation (docs/XFCE_BROADWAY_BROWSER.md, "Optimized link")
	BINARYEN_CORES=4 "$demo/toolchains/emsdk/upstream/bin/wasm-opt" "$1" -O2 -g -o "$1" || fail "wasm-opt of $1"
}
# relinks Meson target BUILD/TARGET.js as the process NAME
meson_relink() {
	local build="$1" target="$2" name="$3" factory="$4" display="$5"
	shift 5
	local link_cmd extra=("$@")
	link_cmd="$(ninja -C "$build" -t commands "$target.js" | tail -n 1)"
	if [[ "$display" == 1 ]]; then
		# GtkBuilder finds an unseen class's type through dlsym () on the
		# program; keep and export the *_get_type of every non-GTK class in
		# the target's UI files, as the shared library would export it, and
		# give self-dlfcn.c a table of the program's *_get_type functions
		local keep=() kept=() cls fn
		while read -r cls; do
			fn="$(python3 -I -c 'import re, sys; print(re.sub(r"(?<=[a-z0-9])([A-Z])", r"_\1", sys.argv[1]).lower() + "_get_type")' "$cls")"
			keep+=("-Wl,--undefined=$fn" "-Wl,--export=$fn")
			kept+=("$fn")
		done < <(cat "$src"/"$(dirname "$target")"/*.glade 2>/dev/null | grep -o 'class="[A-Za-z]*"' | sed 's/class="\(.*\)"/\1/' | grep -v '^Gtk' | sort -u)
		link_cmd="$link_cmd ${keep[*]}"
		[[ ${#kept[@]} -gt 0 ]] && echo "INFO $name: GtkBuilder classes outside GTK kept and exported for the self dlsym table: ${kept[*]}"
		mkdir -p "$work/names"
		local names_cmd="${link_cmd/ -o $target.js / -o $work/names/$name.js --profiling-funcs }"
		[[ "$names_cmd" != "$link_cmd" ]] || fail "unexpected link command for $target.js"
		(cd "$build" && eval "$names_cmd") > "$log/$name-names-link.log" 2>&1 || { tail -20 "$log/$name-names-link.log" >&2; fail "names link of $name"; }
		python3 -I "$self_dlsym/gen-self-symbols.py" "$work/names/$name.wasm" '[a-z0-9_]+_get_type' \
			"$work/$name-self-symbols.c" > "$log/$name-self-symbols.log" || fail "gen-self-symbols.py $name"
		rm -f -- "$work/names/$name.js" "$work/names/$name.wasm"
		emcc -pthread -O2 -c "$work/$name-self-symbols.c" -o "$obj/$name-self-symbols.o"
		extra+=("$obj/self-dlfcn.o" "$obj/$name-self-symbols.o")
	fi
	python3 -I - "$build" "$link_cmd" "$www/$name.js" "${extra[@]}" > "$work/$name-browser-link.sh" <<'PY'
import os, shlex, sys
build, cmd, out, *objects = sys.argv[1:]
args = []
for a in shlex.split(cmd):
	# Ninja passes long link lines through a response file
	if a.startswith('@'):
		args += shlex.split(open(os.path.join(build, a[1:])).read())
	else:
		args.append(a)
i = args.index('-o')
args[i + 1] = out
args[i + 2:i + 2] = objects
print(shlex.join(args), end='')
PY
	proc_flags "$factory" "$display" >> "$work/$name-browser-link.sh"
	echo >> "$work/$name-browser-link.sh"
	local begin=$SECONDS
	(cd "$build" && bash "$work/$name-browser-link.sh") > "$log/$name-browser-link.log" 2>&1 || {
		grep -E 'error|undefined symbol|duplicate symbol' "$log/$name-browser-link.log" | head -30 >&2
		fail "browser link of $name"
	}
	local linked
	linked=$(stat -c %s "$www/$name.wasm")
	optimize "$www/$name.wasm"
	echo "PASS linked $name.wasm as a $([[ "$display" == 1 ]] && echo 'GTK process (Broadway client, main () on a pthread)' || echo 'process') in $((SECONDS - begin)) s: $linked bytes, -O2 $(stat -c %s "$www/$name.wasm") bytes$([[ "$display" == 1 ]] && echo "; self dlsym table: $(cat "$log/$name-self-symbols.log")")"
}
runtime_gtk=("$obj/vibeos-proc.o" "$obj/gspawn-posix.o" "$obj/vibeos-user.o" "$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" "${passwd_objs[@]}")
runtime_plain=("$obj/vibeos-proc.o" "$obj/gspawn-posix.o" "$obj/vibeos-user.o" "$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" "${passwd_objs[@]}")
meson_relink "$work/build" xfce4-notifyd/xfce4-notifyd xfce4-notifyd createXfce4Notifyd 1 "${runtime_gtk[@]}"
meson_relink "$work/build" xfce4-notifyd-config/xfce4-notifyd-config xfce4-notifyd-config createXfce4NotifydConfig 1 "${runtime_gtk[@]}"
meson_relink "$work/libnotify-build" tools/notify-send notify-send createNotifySend 0 "${runtime_plain[@]}"

# notify-watch: the vibeOS GDBus watcher (notify-watch.c), GIO only
gio_cflags="$(pkg-config --cflags gio-2.0)"
gio_libs="$(pkg-config --libs --static gio-2.0)"
# shellcheck disable=SC2086
emcc -O2 -g -pthread $gio_cflags -c "$here/notify-watch.c" -o "$obj/notify-watch.o" > "$log/notify-watch.log" 2>&1 \
	|| fail "compile notify-watch.c (see $log/notify-watch.log)"
{
	printf '%q ' emcc "$obj/notify-watch.o" "${runtime_plain[@]}" -o "$www/notify-watch.js" -pthread \
		-sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@24
	printf '%s ' $gio_libs
	proc_flags createNotifyWatch 0
	echo
} > "$work/notify-watch-link.sh"
bash "$work/notify-watch-link.sh" >> "$log/notify-watch.log" 2>&1 || { grep -E 'error|undefined' "$log/notify-watch.log" | head -20 >&2; fail 'link notify-watch'; }
optimize "$www/notify-watch.wasm"
echo "PASS linked notify-watch.wasm (vibeOS GDBus watcher, notify-watch.c) as a process: $(stat -c %s "$www/notify-watch.wasm") bytes"

# 4. stage the page
cp "$gtk_src/gdk/broadway/broadway.js" "$gtk_src/gdk/broadway/rawinflate.min.js" "$www/"
cp "$gtk_src/COPYING" "$www/COPYING.gtk"
cp "$src/COPYING" "$www/COPYING.xfce4-notifyd"
cp "$src_root/libnotify-0.8.9/COPYING" "$www/COPYING.libnotify"
cp "$broadway"/www/broadwayd.{js,wasm} "$www/"
cp "$broadway_src"/www/broadway-socket.js "$broadway_src"/www/broadway-split.js "$www/"
for m in gdbus-wasm-bus xfconfd xfconf-query; do
	cp "$dbus/www/$m.mjs" "$dbus/www/$m.wasm" "$www/"
done
cp "$dbus/www/dbus-wasm-host.mjs" "$www/"
cp "$session_src/www/proc-kernel.mjs" "$session_src/www/proc-worker.js" "$www/"
cp "$here"/www/* "$www/"
ls -l "$www" > "$work/www-files.txt"
echo "PASS staged $www ($(du -sh "$www" | cut -f1), entry index.html)"
