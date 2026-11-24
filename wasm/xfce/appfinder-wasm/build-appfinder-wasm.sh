#!/usr/bin/env bash
# Build upstream xfce4-appfinder 4.21.1 (commit 1ce6be94) for wasm32 and
# stage a browser page that runs it LIVE in the split Broadway layout under
# the vibeOS process kernel: broadwayd and upstream broadway.js on the page,
# the D-Bus session bus and upstream xfconfd as page modules, and
# xfce4-appfinder plus every program it launches as processes, one Web
# Worker and one module instance each (wasm/xfce/session-wasm/www/
# proc-kernel.mjs).
#
# xfce4-appfinder needs no patch: its Meson build asks for GLib, GTK,
# libxfce4util, libxfce4ui, garcon and xfconf only, and its one X11 use
# (the desktop item editor's --xid) is already behind GDK_WINDOWING_X11.
# The browser module is Meson's own link of the program plus:
#  - the vibeOS process runtime (vibeos-proc.c) and GLib 2.86.0
#    gspawn-posix.c with the session port's pinned gspawn patch, so
#    xfce_spawn () starts a real process through the kernel;
#  - musl's passwd/group lookup (as in the session port), so GLib knows the
#    user;
#  - the vibeOS D-Bus transport (wasm:bus= addresses);
#  - dlopen (NULL)/dlsym () on the program itself (wasm/xfce/self-dlsym),
#    for GtkBuilder (the preferences dialog) and GModule.
# The GTK demo program of the Broadway port (wasm/xfce/broadway-wasm/
# gtk-broadway-demo.c) is linked the same way as the "gtk-client" process,
# the program the staged "GTK demo window" .desktop entry runs.
#
# These sources are compiled here from their read-only locations; no other
# build tree is modified.
#
# Runtime proof: node wasm/xfce/appfinder-wasm/smoke-appfinder.mjs
#
# Inputs (read only): .parity/xfce-gtk3-build (build-gtk3-broadway.sh),
# .parity/xfce-deps (build-xfce-deps.sh), .parity/broadway-wasm
# (broadway-wasm/build-broadway-wasm.sh), .parity/dbus-wasm
# (dbus-wasm/build-dbus-wasm.sh), the GLib build of xfce-demo
# (build/glib-wasm-devbox) for the gspawn compile command.
# Output: .parity/appfinder-wasm/www (entry index.html)
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
cross="$demo/tooling/emscripten.cross"
af_checkout="$demo/upstream/xfce4-appfinder"
af_url='https://gitlab.xfce.org/xfce/xfce4-appfinder.git'
af_tag='xfce4-appfinder-4.21.1'
af_commit='1ce6be94d8bc0abdd8fd565a55133a1be90496b8'
deps="$repo/.parity/xfce-deps"
prefix="$deps/prefix"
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
work="$repo/.parity/appfinder-wasm"
jobs=4
broadway_js_pin='736e9237b8f2a1b3cdc1d2b0d9ff11433f6d452a78ddd6e452acda17477f1064'
rawinflate_pin='eecc22badfd43885c141c4b906ef9cd60bfe56044ffd657e816f1e891fc1bc82'
gspawn_in_sha='f89484aaa09ac36378617f122f49a4f7fb541bfc0ab407f3b31eebc1a5bd10c4'
gspawn_out_sha='193fd81256daf93e44cd7e83b1d80bd79a67dc63632bfb727cedb30618e00958'
gspawn_patch="$session_src/patches/glib-2.86.0-gspawn-wasm.patch"
gspawn_patch_sha='3b9555b9e08baa3feb8d800b98bee1bf4853d8981e9b94bc0fc348e33aeeab18'
icon_sizes=(16x16 22x22 24x24 32x32 48x48)
# with VIBEOS_FILL_FRAME=1 (the page's ?fill=1) the main window of
# xfce4-appfinder fills the frame, undecorated and maximized
# (session-wasm/proc/vibeos-gtk-frame.c, which wraps GTK's init entry points)
frame_ldflags=(-Wl,--wrap=gtk_init,--wrap=gtk_init_check,--wrap=gtk_init_with_args)

fail() { echo "FAIL $*" >&2; exit 1; }

for input in "$cross" "$demo/toolchains/emsdk/emsdk_env.sh" \
	"$prefix/lib/pkgconfig/garcon-1.pc" "$prefix/lib/pkgconfig/libxfce4ui-2.pc" "$prefix/lib/pkgconfig/libxfconf-0.pc" \
	"$gtk_stage/lib/pkgconfig/gtk+-3.0.pc" "$merged/pkgconfig/glib-2.0.pc" \
	"$broadway/prefix/lib/pkgconfig/vibeos-broadway-wasm-client.pc" "$broadway/www/broadwayd.wasm" \
	"$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" \
	"$dbus/www/gdbus-wasm-bus.wasm" "$dbus/www/xfconfd.wasm" "$dbus/www/xfconf-query.wasm" \
	"$deps/host-tools/bin/msgfmt" "$deps/pkgconfig-tools/gdk-pixbuf-2.0.pc" \
	"$glib_build/compile_commands.json" "$session_src/proc/vibeos-proc.c" "$session_src/proc/vibeos-gtk-frame.c" "$session_src/www/proc-kernel.mjs" \
	"$session_src/www/proc-worker.js" "$session_src/rootfs/etc/passwd" "$broadway_src/gtk-broadway-demo.c" \
	"$fc_prefix/etc/fonts/fonts.conf" "$font_dir/DejaVuSans.ttf" "$font_dir/DejaVuSans-Bold.ttf" "$font_dir/DejaVuSansMono.ttf" \
	/usr/share/icons/Tango/index.theme /usr/share/icons/hicolor/index.theme; do
	[[ -s "$input" ]] || fail "missing input $input (run the builds named at the top of this script)"
done
[[ -d "$af_checkout/.git" ]] || git clone --quiet "$af_url" "$af_checkout"
git -C "$af_checkout" cat-file -e "$af_commit^{commit}" || fail "xfce4-appfinder commit $af_commit missing"
[[ "$(git -C "$af_checkout" rev-parse "$af_tag^{commit}" 2>/dev/null)" == "$af_commit" ]] || fail "tag $af_tag does not name $af_commit"
for pin in "$broadway_js_pin  $gtk_src/gdk/broadway/broadway.js" "$rawinflate_pin  $gtk_src/gdk/broadway/rawinflate.min.js" \
	"$gspawn_in_sha  $glib_src/glib/gspawn-posix.c" "$gspawn_patch_sha  $gspawn_patch"; do
	printf '%s\n' "$pin" | sha256sum --check --status || fail "pin mismatch: ${pin#*  }"
done
echo "PASS pinned inputs: xfce4-appfinder $af_commit ($af_tag), no patch; gspawn patch sha256=$gspawn_patch_sha"

mkdir -p "$work/logs" "$work/obj"
log="$work/logs"
obj="$work/obj"
EMSDK_QUIET=1 source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
export PKG_CONFIG_PATH=''
export PKG_CONFIG_SYSTEM_INCLUDE_PATH=''
export PKG_CONFIG_SYSTEM_LIBRARY_PATH=''
resource_tool="$(PKG_CONFIG_LIBDIR="$tools_pc:$merged/pkgconfig" pkg-config --variable=glib_compile_resources gio-2.0)"
export PATH="$deps/host-tools/bin:$deps/src/libxfce4util-4.21.0:$(dirname "$resource_tool"):$PATH"
export PKG_CONFIG_LIBDIR="$deps/pkgconfig-tools:$broadway/prefix/lib/pkgconfig:$prefix/lib/pkgconfig:$gtk_stage/lib/pkgconfig:$tools_pc:$merged/pkgconfig"
# xfce-revision.h comes from 'git rev-parse' (Meson vcs_tag); the export
# lives inside the vibeOS checkout, whose HEAD is not xfce4-appfinder's
export GIT_CEILING_DIRECTORIES="$work"
[[ "$(pkg-config --variable=role vibeos-broadway-wasm-client)" == client ]] || fail 'vibeos-broadway-wasm-client.pc has no client role'
broadway_libs="$(pkg-config --libs --maximum-traverse-depth=2 vibeos-broadway-wasm-client)"

# 1. export the pinned commit, configure and build with Meson
src="$work/src/xfce4-appfinder-${af_commit:0:8}"
rm -rf -- "$src" "$work/build"
mkdir -p "$src"
git -C "$af_checkout" archive "$af_commit" | tar -x -C "$src"
echo "PASS exported xfce4-appfinder ${af_commit:0:8}"
link_args="-pthread -sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@24 $broadway_libs"
meson setup "$work/build" "$src" \
	--cross-file "$cross" --prefix=/usr --sysconfdir=/etc --wrap-mode=nofallback \
	-Ddefault_library=static -Dprefer_static=true -Dc_args=-pthread "-Dc_link_args=$link_args" \
	> "$log/setup.log" 2>&1 || { tail -30 "$log/setup.log" >&2; fail 'xfce4-appfinder meson setup'; }
grep -E 'Run-time dependency (gtk\+-3.0|libxfce4ui-2|libxfconf-0|garcon-1|libxfce4util-1.0)' "$log/setup.log" | sed 's/^/  meson: /' || true
echo 'PASS configured xfce4-appfinder (no backend options upstream: GTK only)'
begin=$SECONDS
ninja -C "$work/build" -j"$jobs" -d keeprsp src/xfce4-appfinder.js data/xfce4-appfinder.desktop data/xfce4-run.desktop \
	> "$log/compile.log" 2>&1 || {
	grep -E '^FAILED|error:|undefined symbol|duplicate symbol' "$log/compile.log" | head -40 >&2
	fail 'xfce4-appfinder build'
}
if grep -q 'function signature mismatch' "$log/compile.log"; then
	grep -A2 'function signature mismatch' "$log/compile.log" >&2
	fail 'wasm-ld reported a function signature mismatch (such a call links as a trap)'
fi
echo "PASS built src/xfce4-appfinder.js with Meson in $((SECONDS - begin)) s ($(grep -c 'warning:' "$log/compile.log" || true) compiler warnings)"

# 2. the process runtime, compiled here from the session port's sources:
# vibeos-proc.c, GLib's gspawn-posix.c with the pinned patch (the exact
# command of the GLib build, on the patched copy) and musl's passwd lookup
emcc -O2 -g -pthread -I"$session_src/proc" -c "$session_src/proc/vibeos-proc.c" -o "$obj/vibeos-proc.o" \
	2> "$log/proc-compile.log" || fail "vibeos-proc.c (see $log/proc-compile.log)"
# the uid/gid of every vibeOS process (session-wasm/proc/vibeos-user.c)
emcc -O2 -g -pthread -c "$session_src/proc/vibeos-user.c" -o "$obj/vibeos-user.o" \
	2>> "$log/proc-compile.log" || fail "vibeos-user.c (see $log/proc-compile.log)"
mkdir -p "$work/glib-patched/glib"
cp "$glib_src/glib/gspawn-posix.c" "$work/glib-patched/glib/gspawn-posix.c"
(cd "$work/glib-patched" && patch -p1 --quiet) < "$gspawn_patch" || fail 'apply the gspawn patch'
printf '%s  %s\n' "$gspawn_out_sha" "$work/glib-patched/glib/gspawn-posix.c" | sha256sum --check --status || fail 'patched gspawn-posix.c pin'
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
# shellcheck disable=SC2046
emcc -O2 -g -pthread $(pkg-config --cflags gtk+-3.0) -c "$session_src/proc/vibeos-gtk-frame.c" -o "$obj/vibeos-gtk-frame.o" \
	2>> "$log/proc-compile.log" || fail "vibeos-gtk-frame.c (see $log/proc-compile.log)"
echo "PASS process runtime: vibeos-proc.c, vibeos-user.c, GLib 2.86.0 gspawn-posix.c with $(basename "$gspawn_patch") (result $gspawn_out_sha), musl passwd/group lookup, vibeos-gtk-frame.c"

# 3. the virtual file system of every process on this page
www="$work/www"
root="$work/rootfs"
rm -rf -- "$www" "$root"
mkdir -p "$www" "$root/etc/fonts" "$root/usr/share/fonts/truetype/dejavu" "$root/etc/xdg/menus" "$root/etc/xdg/gtk-3.0" \
	"$root/usr/share/desktop-directories" "$root/usr/share/applications" "$root/usr/share/icons/Tango" \
	"$root/usr/share/icons/hicolor" "$root/usr/bin" "$root/tmp" "$root/home/xfce"
cp -rL "$fc_prefix/etc/fonts/." "$root/etc/fonts/"
cp "$font_dir"/DejaVuSans.ttf "$font_dir"/DejaVuSans-Bold.ttf "$font_dir"/DejaVuSansMono.ttf "$root/usr/share/fonts/truetype/dejavu/"
cp /usr/share/icons/Tango/index.theme "$root/usr/share/icons/Tango/"
for size in "${icon_sizes[@]}"; do
	[[ -d "/usr/share/icons/Tango/$size" ]] && cp -rL "/usr/share/icons/Tango/$size" "$root/usr/share/icons/Tango/"
done
cp /usr/share/icons/hicolor/index.theme "$root/usr/share/icons/hicolor/"
# xfce4-appfinder's own icon, PNG sizes only (the wasm gdk-pixbuf has no
# SVG loader), where data/icons/meson.build installs it
for size in 16 24 32 48 128; do
	mkdir -p "$root/usr/share/icons/hicolor/${size}x${size}/apps"
	cp "$src/data/icons/${size}x${size}/org.xfce.appfinder.png" "$root/usr/share/icons/hicolor/${size}x${size}/apps/"
done
# the icon of libxfce4ui's xfce4-about, whose .desktop file is staged below
# (Icon=org.xfce.about), in the PNG sizes libxfce4ui ships, where its
# icons/meson.build installs them (as build-xfce-panel-wasm.sh does). Without
# it the session's Settings Manager shows About Xfce with GTK's missing-image
# icon and logs "Could not load a pixbuf from icon theme"
# (docs/NATIVE_INTEGRATION.md, "Warnings")
for size in 16 48 128; do
	tar -xOf "$deps/sources/libxfce4ui-4.21.9.tar.xz" "libxfce4ui-4.21.9/icons/${size}x${size}/org.xfce.about.png" \
		> "$root/usr/share/icons/hicolor/${size}x${size}/apps/org.xfce.about.png"
done
for t in Tango hicolor; do
	gtk-update-icon-cache --force --quiet "$root/usr/share/icons/$t" || fail "gtk-update-icon-cache $t"
done
# GTK reads settings.ini from each XDG_CONFIG_DIRS entry (its compiled-in
# sysconfdir is a build host path), see docs/XFDESKTOP_WASM.md
cat > "$root/etc/xdg/gtk-3.0/settings.ini" <<'INI'
[Settings]
gtk-icon-theme-name=Tango
gtk-font-name=DejaVu Sans 9
INI
mkdir -p "$root/usr/share/glib-2.0/schemas"
cp "$gtk_src"/gtk/org.gtk.Settings.*.gschema.xml "$root/usr/share/glib-2.0/schemas/"
glib-compile-schemas --strict "$root/usr/share/glib-2.0/schemas"
# the user database read by musl's getpwuid_r ()
cp "$session_src/rootfs/etc/passwd" "$session_src/rootfs/etc/group" "$root/etc/"
# garcon's applications menu and category .directory files (upstream data)
garcon_src="$deps/src/garcon-4.21.0"
cp "$garcon_src/data/xfce/xfce-applications.menu" "$root/etc/xdg/menus/"
for f in "$garcon_src"/data/xfce/*.desktop.in; do
	b="${f##*/}"
	cp "$f" "$root/usr/share/desktop-directories/${b%.desktop.in}.directory"
done
# .desktop entries: xfce4-appfinder's own two (built by Meson above), the
# GTK demo program, and libxfce4ui's xfce4-about, whose program this page
# does not ship as a module (the failure case below)
cp "$work/build/data/xfce4-appfinder.desktop" "$work/build/data/xfce4-run.desktop" "$root/usr/share/applications/"
tar -xOf "$deps/sources/libxfce4ui-4.21.9.tar.xz" libxfce4ui-4.21.9/xfce4-about/xfce4-about.desktop.in \
	> "$root/usr/share/applications/xfce4-about.desktop"
cat > "$root/usr/share/applications/vibeos-gtk-client.desktop" <<'DESKTOP'
[Desktop Entry]
Version=1.0
Type=Application
Name=GTK demo window
Comment=Upstream GTK 3 client in its own worker (vibeOS)
Exec=gtk-client --title "GTK demo window"
Icon=applications-development
Terminal=false
Categories=Development;GTK;
DESKTOP
# /usr/bin: one descriptor per installed program. garcon hides an entry
# whose program is not on PATH, so every listed entry has one. The page's
# process table (www/appfinder-page.mjs) has a module for xfce4-appfinder,
# xfrun4 (upstream installs it as a symlink to xfce4-appfinder) and
# gtk-client, and none for xfce4-about: libxfce4ui's about dialog is
# installed here (its .desktop file and descriptor) but its module is not
# built for this page, so starting it fails in the kernel with ENOENT, the
# way exec () fails for a missing binary.
for prog in xfce4-appfinder:xfce4-appfinder.js gtk-client:gtk-client.js xfce4-about:xfce4-about.js; do
	cat > "$root/usr/bin/${prog%%:*}" <<DESC
#!/usr/lib/vibeos/wasm-program
# vibeOS program descriptor (build-appfinder-wasm.sh): this program is the
# WebAssembly module below, one module instance per process.
module=${prog#*:}
DESC
done
ln -s xfce4-appfinder "$root/usr/bin/xfrun4"
echo "INFO data: Tango $(dpkg-query -W -f='${Version}' tango-icon-theme 2>/dev/null) index.theme sha256=$(sha256sum /usr/share/icons/Tango/index.theme | cut -c1-16)..., $(find "$root/usr/share/icons" -name '*.png' | wc -l) PNG icons; .desktop entries: $(ls "$root/usr/share/applications" | tr '\n' ' ')"

# 4. browser modules: Meson's own link command plus the runtime, the D-Bus
# transport, self dlsym and the data package; PROXY_TO_PTHREAD keeps the
# worker's thread free for the Broadway, D-Bus and kernel messages
self_dlsym="$here/../self-dlsym"
emcc -pthread -O2 -c "$self_dlsym/self-dlfcn.c" -o "$obj/self-dlfcn.o"
browser_flags() {
	local factory="$1"
	local flags=(
		-sPROXY_TO_PTHREAD=1 -sEXIT_RUNTIME=1 -sPTHREAD_POOL_SIZE=8 -Wl,--wrap=exit "${passwd_ldflags[@]}"
		-sSTACK_SIZE=4194304 -sDEFAULT_PTHREAD_STACK_SIZE=1048576
		-sINITIAL_MEMORY=134217728 -sALLOW_MEMORY_GROWTH=1
		-sMODULARIZE=1 "-sEXPORT_NAME=$factory" -sENVIRONMENT=web,worker
		-sERROR_ON_UNDEFINED_SYMBOLS=1 -sASSERTIONS=0 -O0 --profiling-funcs
		-sEXPORTED_FUNCTIONS=_main,_malloc,_free,_broadway_wasm_client_deliver
		-sEXPORTED_RUNTIME_METHODS=UTF8ToString,HEAPU8,ENV,FS,wasmMemory
		"-sINCOMING_MODULE_JS_API=[arguments,thisProgram,locateFile,mainScriptUrlOrBlob,print,printErr,preRun,onExit,onAbort]"
		--preload-file "$root@/"
	)
	printf ' %q' "${flags[@]}"
}
optimize() {
	# emcc's own -O2 runs --post-emscripten after --fpcast-emu, which breaks
	# validation (docs/XFCE_BROADWAY_BROWSER.md, "Optimized link")
	BINARYEN_CORES=4 "$demo/toolchains/emsdk/upstream/bin/wasm-opt" "$1" -O2 -g -o "$1" || fail "wasm-opt of $1"
}

target=src/xfce4-appfinder
link_cmd="$(ninja -C "$work/build" -t commands "$target.js" | tail -n 1)"
# GtkBuilder finds the type of a <object class="..."> it has not seen yet
# by looking up <type>_get_type in the program (dlsym on dlopen (NULL)).
# With libxfce4ui as a shared library that finds the library's export; in
# this static link the linker drops every function the program does not
# call, and appfinder-preferences.glade's XfceTitledDialog is referenced
# only by a debug assertion. So the link keeps the *_get_type function of
# every non-GTK class the program's UI files name (GTK's own are linked
# through GTK), exactly what the shared library would export.
keep_types=()
kept_names=()
while read -r cls; do
	fn="$(python3 -I -c 'import re, sys; print(re.sub(r"(?<=[a-z0-9])([A-Z])", r"_\1", sys.argv[1]).lower() + "_get_type")' "$cls")"
	keep_types+=("-Wl,--undefined=$fn" "-Wl,--export=$fn")
	kept_names+=("$fn")
done < <(grep -ho 'class="[A-Za-z]*"' "$src"/src/*.glade | sed 's/class="\(.*\)"/\1/' | grep -v '^Gtk' | sort -u)
echo "INFO GtkBuilder classes outside GTK in the UI files, kept (linked and exported, as libxfce4ui.so exports them) for the self dlsym table: ${kept_names[*]}"
link_cmd="$link_cmd ${keep_types[*]}"
# the self dlsym table needs function names: Meson's own link again with a
# name section
mkdir -p "$work/names"
names_cmd="${link_cmd/ -o $target.js / -o $work/names/xfce4-appfinder.js --profiling-funcs }"
[[ "$names_cmd" != "$link_cmd" ]] || fail "unexpected link command for $target.js"
(cd "$work/build" && eval "$names_cmd") > "$log/names-link.log" 2>&1 || { tail -20 "$log/names-link.log" >&2; fail 'names link'; }
python3 -I "$self_dlsym/gen-self-symbols.py" "$work/names/xfce4-appfinder.wasm" '[a-z0-9_]+_get_type' \
	"$work/self-symbols.c" > "$log/self-symbols.log" || fail 'gen-self-symbols.py'
rm -f -- "$work/names/xfce4-appfinder.js" "$work/names/xfce4-appfinder.wasm"
emcc -pthread -O2 -c "$work/self-symbols.c" -o "$obj/self-symbols.o"
python3 -I - "$work/build" "$link_cmd" "$www/xfce4-appfinder.js" \
	"$obj/vibeos-proc.o" "$obj/gspawn-posix.o" "$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" \
	"$obj/self-dlfcn.o" "$obj/self-symbols.o" "$obj/vibeos-user.o" "${passwd_objs[@]}" "$obj/vibeos-gtk-frame.o" > "$work/browser-link.sh" <<'PY'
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
browser_flags createXfceAppfinder >> "$work/browser-link.sh"
printf ' %q' "${frame_ldflags[@]}" >> "$work/browser-link.sh"
echo >> "$work/browser-link.sh"
begin=$SECONDS
(cd "$work/build" && bash "$work/browser-link.sh") > "$log/browser-link.log" 2>&1 || {
	grep -E 'error|undefined symbol|duplicate symbol' "$log/browser-link.log" | head -30 >&2
	fail 'browser link of xfce4-appfinder'
}
linked=$(stat -c %s "$www/xfce4-appfinder.wasm")
optimize "$www/xfce4-appfinder.wasm"
echo "PASS linked xfce4-appfinder.wasm for a Web Worker in $((SECONDS - begin)) s: $linked bytes, -O2 $(stat -c %s "$www/xfce4-appfinder.wasm") bytes, data package $(stat -c %s "$www/xfce4-appfinder.data") bytes; self dlsym table: $(cat "$log/self-symbols.log")"

# the GTK demo program as a process (gtk-client): the Broadway port's demo
# source, GTK and the Broadway CLIENT role from pkg-config, the runtime
gtk_cflags="$(pkg-config --cflags gtk+-3.0)"
gtk_libs="$(pkg-config --libs --static gtk+-3.0)"
# shellcheck disable=SC2086
emcc -O2 -g -pthread $gtk_cflags -c "$broadway_src/gtk-broadway-demo.c" -o "$obj/gtk-broadway-demo.o" \
	> "$log/gtk-client.log" 2>&1 || fail "compile gtk-broadway-demo.c (see $log/gtk-client.log)"
{
	printf '%q ' emcc "$obj/gtk-broadway-demo.o" "$obj/vibeos-proc.o" "$obj/gspawn-posix.o" "$obj/vibeos-user.o" "${passwd_objs[@]}" -o "$www/gtk-client.js"
	# shellcheck disable=SC2086
	printf '%s ' -pthread -sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@24 \
		$broadway_libs -Wl,--start-group $gtk_libs -Wl,--end-group
	browser_flags createGtkClientProcess
	echo
} > "$work/gtk-client-link.sh"
begin=$SECONDS
bash "$work/gtk-client-link.sh" >> "$log/gtk-client.log" 2>&1 || {
	grep -E 'error|undefined symbol|duplicate symbol' "$log/gtk-client.log" | head -30 >&2
	fail 'link gtk-client'
}
linked=$(stat -c %s "$www/gtk-client.wasm")
optimize "$www/gtk-client.wasm"
echo "PASS linked gtk-client.wasm (wasm/xfce/broadway-wasm/gtk-broadway-demo.c as a process) in $((SECONDS - begin)) s: $linked bytes, -O2 $(stat -c %s "$www/gtk-client.wasm") bytes"

# 5. stage the page
cp "$gtk_src/gdk/broadway/broadway.js" "$gtk_src/gdk/broadway/rawinflate.min.js" "$www/"
cp "$gtk_src/COPYING" "$www/COPYING.gtk"
cp "$src/COPYING" "$www/COPYING.xfce4-appfinder"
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
