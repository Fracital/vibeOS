#!/usr/bin/env bash
# Build upstream Mousepad 0.7.0 (commit e9b6bebf) for wasm32 and stage a
# browser page that runs it LIVE in the split Broadway layout: broadwayd and
# upstream broadway.js on the page, Mousepad in its own Web Worker
# (-sPROXY_TO_PTHREAD, the Broadway CLIENT role in pipe mode) and the D-Bus
# session bus from wasm/xfce/dbus-wasm as a separate module.
#
# Mousepad needs GtkSourceView 4, which needs libxml2. Both are built here
# from pinned release tarballs into .parity/mousepad-wasm/prefix. gspell is
# not built (it needs enchant and a dictionary backend), so the gspell
# plugin is off. Mousepad's preferences are GSettings (upstream removed its
# xfconf dependency in 0.5.5); this build uses upstream's
# -Dkeyfile-settings=true, GLib's keyfile GSettings backend, and the page
# keeps that keyfile in IndexedDB.
#
# GDK's Broadway keymap fix (modifier shortcuts and mnemonics) is part of
# the shared GTK build (patches/gtk-3.24.53-broadway-keymap-consumed-modifiers.patch,
# applied by build-gtk3-broadway.sh), so Mousepad links the stock archives.
#
# Like every vibeOS program, Mousepad links the session port's user objects:
# vibeos-user.o (uid and gid 1000, so no root warning) and musl's passwd
# and group lookup, which read the /etc/passwd and /etc/group of its file
# system (session-wasm/rootfs/etc).
#
# Mousepad loads its plugins with g_module_open (). On wasm32 there is no
# dynamic loader, so each plugin built here is compiled into the program
# with its entry points renamed and found through the linked-module table
# of mousepad-dlfcn.c (modeled on wasm/xfce/xfce-settings-wasm/gtk-module-dlfcn.c).
#
# Runtime proof: node wasm/xfce/mousepad-wasm/smoke-mousepad.mjs
#
# Inputs: .parity/xfce-gtk3-build (build-gtk3-broadway.sh), .parity/xfce-deps
# (build-xfce-deps.sh), .parity/broadway-wasm (broadway-wasm/build-broadway-wasm.sh),
# .parity/dbus-wasm (dbus-wasm/build-dbus-wasm.sh), .parity/xfce-session-wasm
# (libSM and libICE, named by libxfce4ui-2.pc, and the user objects of
# session-wasm/build-session-wasm.sh stage 2), the Mousepad checkout in
# xfce-demo/upstream/mousepad.
# Output: .parity/mousepad-wasm/www (entry: index.html)
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
cross="$demo/tooling/emscripten.cross"
mp_checkout="$demo/upstream/mousepad"
mp_url='https://gitlab.xfce.org/apps/mousepad.git'
# tag mousepad-0.7.0
mp_commit='e9b6bebf91bfcf20a5c3a4d23a476471c98ee456'
xml_url='https://download.gnome.org/sources/libxml2/2.13/libxml2-2.13.9.tar.xz'
xml_sha='a2c9ae7b770da34860050c309f903221c67830c86e4a7e760692b803df95143a'
gsv_url='https://download.gnome.org/sources/gtksourceview/4.8/gtksourceview-4.8.4.tar.xz'
gsv_sha='7ec9d18fb283d1f84a3a3eff3b7a72b09a10c9c006597b3fbabbb5958420a87d'
gsv_patch="$repo/wasm/xfce/patches/mousepad-gtksourceview-4.8.4-static.patch"
gsv_patch_sha='fa7109128d1d5858dc92b76cc8a2aa0c2018de626eee7dc7084acdb43c2c2f41'
mp_patch="$repo/wasm/xfce/patches/mousepad-e9b6bebf-quit-close-window-ref.patch"
mp_patch_sha='7b71be0421218a3b1aee4c9dec0aca5c2921db5bdff38270f63002a73970935b'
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
gtk_src="$demo/upstream/gtk3"
font_dir="${XFCE_BROADWAY_FONT_DIR:-/usr/share/fonts/truetype/dejavu}"
work="$repo/.parity/mousepad-wasm"
own_prefix="$work/prefix"
jobs=4
broadway_js_pin='736e9237b8f2a1b3cdc1d2b0d9ff11433f6d452a78ddd6e452acda17477f1064'
session_here="$repo/wasm/xfce/session-wasm"
session_obj="$repo/.parity/xfce-session-wasm/obj"
# the uid/gid of every vibeOS process and musl's passwd and group lookup
# (build-session-wasm.sh stage 2); getpwuid (), getpwnam () and getpwent ()
# are musl's renamed to __wrap_* (Emscripten's stubs are strong)
user_objs=("$session_obj/vibeos-user.o")
for f in getpw_r getpw_a getpwent_a nscd_query getpwent getgr_a getgr_r getgrent getgrent_a; do
	user_objs+=("$session_obj/musl-passwd-$f.o")
done
passwd_ldflags=(-Wl,--wrap=getpwuid -Wl,--wrap=getpwnam -Wl,--wrap=getpwent)
# with VIBEOS_FILL_FRAME=1 (the page's ?fill=1) Mousepad's main window fills
# the frame, undecorated and maximized (session-wasm/proc/vibeos-gtk-frame.c,
# which wraps GTK's init entry points)
frame_src="$session_here/proc/vibeos-gtk-frame.c"
frame_ldflags=(-Wl,--wrap=gtk_init,--wrap=gtk_init_check,--wrap=gtk_init_with_args)
# with VIBEOS_GTK_WM=1 (the page's ?wm=1) vibeOS is the window manager and
# vibeos-gtk-frame.c drops GTK's decorations instead (docs/GTK_WINDOW_MANAGER.md)
rawinflate_pin='eecc22badfd43885c141c4b906ef9cd60bfe56044ffd657e816f1e891fc1bc82'
icon_sizes=(16x16 22x22 24x24 32x32)

fail() { echo "FAIL $*" >&2; exit 1; }

avail_kb="$(df -Pk /home/dev | awk 'NR == 2 { print $4 }')"
(( avail_kb >= 8 * 1024 * 1024 )) || fail "less than 8 GB free on /home/dev ($((avail_kb / 1024)) MB)"

for input in "$cross" "$demo/toolchains/emsdk/emsdk_env.sh" \
	"$prefix/lib/pkgconfig/libxfce4ui-2.pc" "$prefix/lib/pkgconfig/libxfce4kbd-private-3.pc" \
	"$gtk_stage/lib/pkgconfig/gtk+-3.0.pc" "$merged/pkgconfig/glib-2.0.pc" "$merged/pkgconfig/fribidi.pc" \
	"$broadway/prefix/lib/pkgconfig/vibeos-broadway-wasm-client.pc" \
	"$broadway/www/broadwayd.wasm" "${user_objs[@]}" "$session_here/rootfs/etc/passwd" "$session_here/rootfs/etc/group" "$frame_src" \
	"$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" "$dbus/www/gdbus-wasm-bus.wasm" \
	"$deps/host-tools/bin/msgfmt" "$deps/pkgconfig-tools/gdk-pixbuf-2.0.pc" \
	"$fc_prefix/etc/fonts/fonts.conf" "$font_dir/DejaVuSans.ttf" "$font_dir/DejaVuSans-Bold.ttf" "$font_dir/DejaVuSansMono.ttf" \
	/usr/share/icons/Tango/index.theme /usr/share/icons/hicolor/index.theme /usr/share/mime/mime.cache; do
	[[ -s "$input" ]] || fail "missing input $input (run the builds named at the top of this script)"
done
if [[ ! -d "$mp_checkout/.git" ]]; then
	git clone --quiet "$mp_url" "$mp_checkout" || fail "git clone $mp_url"
fi
git -C "$mp_checkout" cat-file -e "$mp_commit^{commit}" || fail "mousepad commit $mp_commit missing in $mp_checkout"
for pin in "$broadway_js_pin  $gtk_src/gdk/broadway/broadway.js" "$rawinflate_pin  $gtk_src/gdk/broadway/rawinflate.min.js"; do
	printf '%s\n' "$pin" | sha256sum --check --status || fail "pin mismatch: ${pin#*  }"
done
printf '%s  %s\n' "$mp_patch_sha" "$mp_patch" | sha256sum --check --status || fail "pin mismatch: $mp_patch"
echo "PASS pinned inputs: mousepad $mp_commit (mousepad-0.7.0), patch $(basename "$mp_patch") $mp_patch_sha"

mkdir -p "$work/logs" "$work/sources" "$work/src"
log="$work/logs"
EMSDK_QUIET=1 source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
export PKG_CONFIG_PATH=''
export PKG_CONFIG_SYSTEM_INCLUDE_PATH=''
export PKG_CONFIG_SYSTEM_LIBRARY_PATH=''
resource_tool="$(PKG_CONFIG_LIBDIR="$tools_pc:$merged/pkgconfig" pkg-config --variable=glib_compile_resources gio-2.0)"
export PATH="$deps/host-tools/bin:$(dirname "$resource_tool"):$PATH"
export PKG_CONFIG_LIBDIR="$own_prefix/lib/pkgconfig:$deps/pkgconfig-tools:$broadway/prefix/lib/pkgconfig:$prefix/lib/pkgconfig:$gtk_stage/lib/pkgconfig:$tools_pc:$merged/pkgconfig"

fetch() { # url sha file
	[[ -s "$3" ]] || curl -fsSL -o "$3" "$1" || fail "download $1"
	printf '%s  %s\n' "$2" "$3" | sha256sum --check --status || fail "$3 does not match $2"
}

# 1. libxml2 2.13.9 (GtkSourceView's language and style scheme parser),
# static, own prefix. No network, compression, Python or ICU: GtkSourceView
# reads local UTF-8 files through xmlTextReader.
fetch "$xml_url" "$xml_sha" "$work/sources/libxml2-2.13.9.tar.xz"
marker="$own_prefix/.stage-libxml2-$xml_sha"
if [[ ! -e "$marker" ]]; then
	rm -rf -- "$work/src/libxml2-2.13.9" "$work/build-libxml2"
	tar -xJf "$work/sources/libxml2-2.13.9.tar.xz" -C "$work/src"
	meson setup "$work/build-libxml2" "$work/src/libxml2-2.13.9" \
		--cross-file "$cross" --prefix="$own_prefix" --libdir=lib --wrap-mode=nofallback --buildtype=release \
		-Ddefault_library=static -Dprefer_static=true -Dc_args=-pthread -Dc_link_args=-pthread \
		-Dthreads=enabled -Dmodules=disabled -Dhttp=false -Dftp=false -Dpython=false \
		-Dzlib=disabled -Dlzma=disabled -Dicu=disabled -Dreadline=false -Dhistory=false -Diconv=enabled \
		> "$log/libxml2-setup.log" 2>&1 || { tail -30 "$log/libxml2-setup.log" >&2; fail 'libxml2 meson setup'; }
	ninja -C "$work/build-libxml2" -j"$jobs" install > "$log/libxml2-build.log" 2>&1 \
		|| { grep -E 'error|FAILED' "$log/libxml2-build.log" | head -30 >&2; fail 'libxml2 build'; }
	# installed; the marker keeps it, so the build tree can go
	rm -rf -- "$work/build-libxml2"
	touch "$marker"
fi
[[ "$(pkg-config --modversion libxml-2.0)" == 2.13.9 ]] || fail 'libxml-2.0.pc not found in the own prefix'
echo "PASS libxml2 2.13.9 (sha256 $xml_sha) static in $own_prefix"

# 2. GtkSourceView 4.8.4, static, own prefix. No introspection, Vala,
# gtk-doc or Glade catalog (host-side tooling only).
fetch "$gsv_url" "$gsv_sha" "$work/sources/gtksourceview-4.8.4.tar.xz"
printf '%s  %s\n' "$gsv_patch_sha" "$gsv_patch" | sha256sum --check --status \
	|| fail "patch pin: $gsv_patch does not match $gsv_patch_sha"
marker="$own_prefix/.stage-gtksourceview-$gsv_sha-$gsv_patch_sha"
if [[ ! -e "$marker" ]]; then
	rm -rf -- "$work/src/gtksourceview-4.8.4" "$work/build-gtksourceview"
	tar -xJf "$work/sources/gtksourceview-4.8.4.tar.xz" -C "$work/src"
	(cd "$work/src/gtksourceview-4.8.4" && patch -p1 --forward --quiet) < "$gsv_patch"
	meson setup "$work/build-gtksourceview" "$work/src/gtksourceview-4.8.4" \
		--cross-file "$cross" --prefix="$own_prefix" --libdir=lib --wrap-mode=nofallback \
		-Ddefault_library=static -Dprefer_static=true -Dc_args=-pthread -Dc_link_args=-pthread \
		-Dgir=false -Dvapi=false -Dgtk_doc=false -Dglade_catalog=false -Dinstall_tests=false \
		> "$log/gtksourceview-setup.log" 2>&1 || { tail -30 "$log/gtksourceview-setup.log" >&2; fail 'gtksourceview meson setup'; }
	ninja -C "$work/build-gtksourceview" -j"$jobs" install > "$log/gtksourceview-build.log" 2>&1 \
		|| { grep -E 'error|FAILED' "$log/gtksourceview-build.log" | head -30 >&2; fail 'gtksourceview build'; }
	# installed; the build tree (about 450 MB, mostly its statically linked
	# test programs) can go
	rm -rf -- "$work/build-gtksourceview"
	touch "$marker"
fi
[[ "$(pkg-config --modversion gtksourceview-4)" == 4.8.4 ]] || fail 'gtksourceview-4.pc not found in the own prefix'
echo "PASS GtkSourceView 4.8.4 (sha256 $gsv_sha, $(basename "$gsv_patch") sha256 $gsv_patch_sha) static in $own_prefix"
[[ "${1:-}" == --deps-only ]] && exit 0
[[ "$(pkg-config --variable=role vibeos-broadway-wasm-client)" == client ]] || fail 'vibeos-broadway-wasm-client.pc has no client role'
broadway_libs="$(pkg-config --libs --maximum-traverse-depth=2 vibeos-broadway-wasm-client)"

# 3. export the pinned commit, configure and build with Meson. Mousepad has
# no X11 or Wayland specific code apart from one GDK_WINDOWING_X11 block in
# the preferences dialog, so no port patch is needed; the one source patch
# fixes a use after free on SIGTERM (see its header). The plugins are
# Meson shared_module ()s, which wasm-ld cannot link: only their objects
# are built here (step 5 links them into the program).
src="$work/src/mousepad-${mp_commit:0:8}"
rm -rf -- "$src" "$work/build"
mkdir -p "$src"
git -C "$mp_checkout" archive "$mp_commit" | tar -x -C "$src"
(cd "$src" && patch -p1 --forward --quiet) < "$mp_patch" || fail "apply $mp_patch"
echo "PASS exported mousepad ${mp_commit:0:8} and applied $(basename "$mp_patch")"
# --profiling-funcs keeps the function names that gen-self-symbols.py reads
link_args="-pthread -sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@24 --profiling-funcs $broadway_libs"
meson setup "$work/build" "$src" \
	--cross-file "$cross" --prefix=/usr --wrap-mode=nofallback \
	-Ddefault_library=static -Dprefer_static=true -Dc_args=-pthread "-Dc_link_args=$link_args" \
	-Dgtksourceview4=enabled -Dpolkit=disabled -Dkeyfile-settings=true \
	-Dgspell-plugin=disabled -Dshortcuts-plugin=enabled -Dtest-plugin=disabled \
	> "$log/setup.log" 2>&1 || { tail -30 "$log/setup.log" >&2; fail 'mousepad meson setup'; }
grep -E 'Run-time dependency (gtksourceview-4|gtk\+-3.0|libxfce4ui-2|libxfce4kbd-private-3|gspell-1)' "$log/setup.log" \
	| sed 's/^/  meson: /' || true
grep -q -- '-DMOUSEPAD_SETTINGS_KEYFILE_BACKEND=1' "$work/build/build.ninja" || fail 'keyfile settings backend not enabled'
echo "PASS configured mousepad with GtkSourceView 4, -Dkeyfile-settings=true, the shortcuts plugin, no gspell, no polkit"
plugin_objs=(
	plugins/libmousepad-plugin-shortcuts.so.p/shortcuts-plugin_shortcuts-plugin.c.o
	plugins/libmousepad-plugin-shortcuts.so.p/shortcuts-plugin_mousepad-plugin-shortcuts.c.o
)
begin=$SECONDS
ninja -C "$work/build" -j"$jobs" mousepad/mousepad.js "${plugin_objs[@]}" > "$log/compile.log" 2>&1 || {
	grep -E '^FAILED|error:|undefined symbol|duplicate symbol' "$log/compile.log" | head -40 >&2
	fail 'mousepad build'
}
echo "PASS built mousepad with Meson in $((SECONDS - begin)) s ($(grep -c 'warning:' "$log/compile.log" || true) compiler warnings)"

# 4. the virtual file system
www="$work/www"
root="$work/rootfs"
rm -rf -- "$www" "$root"
mkdir -p "$www" "$root"
mkdir -p "$root/etc/fonts" "$root/usr/share/fonts/truetype/dejavu" "$root/etc/xdg/gtk-3.0" \
	"$root/usr/share/icons/Tango" "$root/usr/share/icons/hicolor" "$root/usr/share/mime" \
	"$root/usr/share/glib-2.0/schemas" "$root/usr/lib/mousepad/plugins" \
	"$root/etc/skel/Documents" "$root/tmp" "$root/home/xfce"
cp -rL "$fc_prefix/etc/fonts/." "$root/etc/fonts/"
cp "$font_dir/DejaVuSans.ttf" "$font_dir/DejaVuSans-Bold.ttf" "$font_dir/DejaVuSansMono.ttf" "$root/usr/share/fonts/truetype/dejavu/"
# GtkSourceView's language definitions and style schemes, as installed
cp -r "$own_prefix/share/gtksourceview-4" "$root/usr/share/"
# Mousepad's own data: GSettings schemas (the program's, any plugin's, GTK's), hicolor icons
cp "$src/mousepad/org.xfce.mousepad.gschema.xml" "$root/usr/share/glib-2.0/schemas/"
for f in "$src"/plugins/shortcuts-plugin/*.gschema.xml; do
	[[ -e "$f" ]] && cp "$f" "$root/usr/share/glib-2.0/schemas/"
done
cp "$gtk_src"/gtk/org.gtk.Settings.*.gschema.xml "$root/usr/share/glib-2.0/schemas/"
# one distribution default, through GLib's standard vendor override file:
# Mousepad ignores the file monitor's report of its own save for
# monitor-disabling-timer ms (default 500, upstream's description says to
# raise it when own saves show as external changes). wasm32 GLib has no
# inotify, so g_file_monitor_file () falls back to GPollFileMonitor, which
# looks every 5 s (gpollfilemonitor.c POLL_TIME_SECS); 7000 ms covers one
# poll, so a save no longer raises "Externally Modified"
cat > "$root/usr/share/glib-2.0/schemas/50_vibeos-mousepad.gschema.override" <<'OVERRIDE'
[org.xfce.mousepad.preferences.file]
monitor-disabling-timer=7000
OVERRIDE
glib-compile-schemas --strict "$root/usr/share/glib-2.0/schemas"
for size in 16x16 24x24 32x32 48x48; do
	mkdir -p "$root/usr/share/icons/hicolor/$size/apps"
	cp "$src/icons/$size/org.xfce.mousepad.png" "$root/usr/share/icons/hicolor/$size/apps/"
done
# the desktop entry, as thunar.desktop in build-thunar-wasm.sh: without it
# GIO knows no application for text/plain, so Thunar's Open does nothing
# for a text file and Open With does not list Mousepad. The .in file is
# already valid English (meson's i18n.merge_file only adds translations)
mkdir -p "$root/usr/share/applications"
cp "$src/org.xfce.mousepad.desktop.in" "$root/usr/share/applications/org.xfce.mousepad.desktop"
cp /usr/share/icons/hicolor/index.theme "$root/usr/share/icons/hicolor/"
cp /usr/share/icons/Tango/index.theme "$root/usr/share/icons/Tango/"
for size in "${icon_sizes[@]}"; do
	cp -rL "/usr/share/icons/Tango/$size" "$root/usr/share/icons/Tango/"
done
for t in Tango hicolor; do
	gtk-update-icon-cache --force --quiet "$root/usr/share/icons/$t" || fail "gtk-update-icon-cache $t"
done
# the shared-mime-info database: GIO's content types for the files Mousepad
# opens, which GtkSourceView's language manager uses with the file name
for f in mime.cache globs globs2 magic aliases subclasses generic-icons icons types treemagic XMLnamespaces version; do
	[[ -e "/usr/share/mime/$f" ]] && cp "/usr/share/mime/$f" "$root/usr/share/mime/"
done
# GTK reads settings.ini from each $XDG_CONFIG_DIRS entry (docs/XFDESKTOP_WASM.md)
cat > "$root/etc/xdg/gtk-3.0/settings.ini" <<'INI'
[Settings]
gtk-icon-theme-name=Tango
gtk-font-name=DejaVu Sans 9
INI
# the shortcuts plugin is linked into the program; this descriptor is what
# Mousepad's plugin loader finds (mousepad-dlfcn.c)
cat > "$root/usr/lib/mousepad/plugins/libmousepad-plugin-shortcuts.so" <<'DESC'
#!vibeos-linked-module
# vibeOS (build-mousepad-wasm.sh): upstream Mousepad
# plugins/shortcuts-plugin is linked into this program; dlopen () of this
# file returns it (wasm/xfce/mousepad-wasm/mousepad-dlfcn.c).
DESC
# the user database: musl's getpwuid_r () reads it (user_objs)
cp "$session_here/rootfs/etc/passwd" "$session_here/rootfs/etc/group" "$root/etc/"
# the home directory skeleton: the page copies /etc/skel into the
# IndexedDB-backed /home/xfce when that store is empty, as useradd does
cp "$here/samples/"* "$root/etc/skel/Documents/"
mkdir -p "$root/etc/skel/.config"
echo "INFO data: GtkSourceView $(ls "$root/usr/share/gtksourceview-4/language-specs" | wc -l) language files and $(ls "$root/usr/share/gtksourceview-4/styles" | grep -c '\.xml$') style schemes; $(find "$root/usr/share/icons" -name '*.png' | wc -l) PNG icons ($(dpkg-query -W -f='${Package} ${Version}' tango-icon-theme 2>/dev/null)); shared-mime-info $(dpkg-query -W -f='${Version}' shared-mime-info 2>/dev/null); skeleton Documents: $(ls "$root/etc/skel/Documents" | tr '\n' ' ')"

# 5. the shortcuts plugin and dlopen ()/dlsym (): upstream's plugin sources
# compiled with Meson's own commands for its shared_module, minus -fPIC,
# with the two entry points renamed for mousepad-dlfcn.c
mkdir -p "$work/obj"
extra_objs=()
for obj in "${plugin_objs[@]}"; do
	cmd="$(ninja -C "$work/build" -t commands "$obj" | tail -n 1)"
	out="$work/obj/$(basename "$obj")"
	python3 -I - "$cmd" "$out" > "$work/obj/compile.sh" <<'PY'
import shlex, sys
cmd, out = sys.argv[1:]
args = [a for a in shlex.split(cmd) if a != '-fPIC']
i = args.index('-o')
args[i + 1] = out
if '-MD' in args:
	args.remove('-MD')
for opt in ('-MQ', '-MF'):
	if opt in args:
		j = args.index(opt)
		del args[j:j + 2]
args[1:1] = ['-Dmousepad_plugin_initialize=mousepad_plugin_shortcuts_initialize',
	'-Dmousepad_plugin_get_data=mousepad_plugin_shortcuts_get_data']
print(shlex.join(args))
PY
	(cd "$work/build" && bash "$work/obj/compile.sh") > "$log/plugin-compile.log" 2>&1 \
		|| { cat "$log/plugin-compile.log" >&2; fail "compile $obj"; }
	extra_objs+=("$out")
done
plugin_libs="$(pkg-config --static --libs libxfce4kbd-private-3 libxfce4ui-2)"
emcc -pthread -O2 -c "$here/mousepad-dlfcn.c" -o "$work/obj/mousepad-dlfcn.o"
echo "PASS compiled upstream plugins/shortcuts-plugin for static linking and mousepad-dlfcn.c"

# the user objects, linked into the program like the plugin objects, and
# the frame fill
extra_objs+=("${user_objs[@]}")
# shellcheck disable=SC2046
emcc -pthread -O2 $(pkg-config --cflags gtk+-3.0) -c "$frame_src" -o "$work/obj/vibeos-gtk-frame.o"
extra_objs+=("$work/obj/vibeos-gtk-frame.o")

# 6. relink mousepad for a Web Worker from Meson's own link command, twice:
# first with an empty *_get_type table to read the function names, then
# with the table (GtkBuilder's lazy type lookup through dlsym ())
self_dlsym="$here/../self-dlsym"
link_cmd="$(ninja -C "$work/build" -t commands mousepad/mousepad.js | tail -n 1)"
browser_flags=(
	-sPROXY_TO_PTHREAD=1 -sEXIT_RUNTIME=1 -sPTHREAD_POOL_SIZE=8 "${passwd_ldflags[@]}" "${frame_ldflags[@]}"
	-sSTACK_SIZE=4194304 -sDEFAULT_PTHREAD_STACK_SIZE=1048576
	-sINITIAL_MEMORY=268435456 -sALLOW_MEMORY_GROWTH=1
	-sMODULARIZE=1 -sEXPORT_NAME=createMousepad -sENVIRONMENT=web,worker
	-sERROR_ON_UNDEFINED_SYMBOLS=1 -sASSERTIONS=0 -O0 --profiling-funcs
	-sEXPORTED_FUNCTIONS=_main,_malloc,_free,_broadway_wasm_client_deliver,_gdbus_wasm_fd_write,_gdbus_wasm_fd_close,_gdbus_wasm_raise
	-sEXPORTED_RUNTIME_METHODS=UTF8ToString,HEAPU8,ENV,FS,IDBFS,wasmMemory,addRunDependency,removeRunDependency
	-lidbfs.js
	--preload-file "$root@/"
)
relink() { # symbols.o output.js
	python3 -I - "$work/build" "$link_cmd" "$2" "$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" \
		"$work/obj/mousepad-dlfcn.o" "$1" "${extra_objs[@]}" > "$work/browser-link.sh" <<'PY'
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
# libmousepad.a whole: its GResource (mousepad-resources.c, the menus and
# the preferences dialog) registers itself from a constructor and has no
# symbol the program references, so a plain archive link drops it (upstream
# builds libmousepad as a shared library, which keeps it)
j = args.index('mousepad/libmousepad.a')
args[j:j + 1] = ['-Wl,--whole-archive', 'mousepad/libmousepad.a', '-Wl,--no-whole-archive']
print(shlex.join(args), end='')
PY
	printf ' %s' "$plugin_libs" >> "$work/browser-link.sh"
	printf ' %q' "${browser_flags[@]}" >> "$work/browser-link.sh"
	echo >> "$work/browser-link.sh"
	(cd "$work/build" && bash "$work/browser-link.sh") > "$log/browser-link.log" 2>&1 || {
		grep -E 'error|undefined symbol|duplicate symbol' "$log/browser-link.log" | head -30 >&2
		fail "browser link of mousepad ($2)"
	}
}
mkdir -p "$work/names"
printf '%s\n' '#include <stddef.h>' 'struct vibeos_self_symbol { const char *name; void *address; };' \
	'const struct vibeos_self_symbol vibeos_self_symbols[1] = { { NULL, NULL } };' \
	'const size_t vibeos_self_symbols_count = 0;' > "$work/obj/empty-symbols.c"
emcc -pthread -O2 -c "$work/obj/empty-symbols.c" -o "$work/obj/empty-symbols.o"
begin=$SECONDS
relink "$work/obj/empty-symbols.o" "$work/names/mousepad.js"
python3 -I "$self_dlsym/gen-self-symbols.py" "$work/names/mousepad.wasm" '[a-z0-9_]+_get_type' \
	"$work/self-symbols.c" > "$log/self-symbols.log" || fail 'gen-self-symbols.py'
rm -rf -- "$work/names"
emcc -pthread -O2 -c "$work/self-symbols.c" -o "$work/obj/self-symbols.o"
relink "$work/obj/self-symbols.o" "$www/mousepad.js"
linked=$(stat -c %s "$www/mousepad.wasm")
# emcc's own -O2 would run --post-emscripten after --fpcast-emu, which
# breaks validation (docs/XFCE_BROADWAY_BROWSER.md, "Optimized link")
export BINARYEN_CORES="${BINARYEN_CORES:-4}"
"$demo/toolchains/emsdk/upstream/bin/wasm-opt" "$www/mousepad.wasm" -O2 -g -o "$www/mousepad.wasm" \
	>> "$log/browser-link.log" 2>&1 || fail 'wasm-opt of mousepad.wasm'
echo "INFO self dlsym table: $(cat "$log/self-symbols.log")"
echo "PASS linked mousepad.wasm for a Web Worker in $((SECONDS - begin)) s: $linked bytes, -O2 $(stat -c %s "$www/mousepad.wasm") bytes, data package $(stat -c %s "$www/mousepad.data") bytes"

# 7. stage the page: broadwayd and broadway.js, the D-Bus session bus
cp "$gtk_src/gdk/broadway/broadway.js" "$gtk_src/gdk/broadway/rawinflate.min.js" "$www/"
cp "$gtk_src/COPYING" "$www/COPYING.gtk"
cp "$src/COPYING" "$www/COPYING.mousepad"
cp "$work/src/gtksourceview-4.8.4/COPYING" "$www/COPYING.gtksourceview"
cp "$work/src/libxml2-2.13.9/Copyright" "$www/COPYING.libxml2"
cp "$broadway"/www/broadwayd.{js,wasm} "$www/"
cp "$broadway_src"/www/broadway-socket.js "$broadway_src"/www/broadway-split.js "$www/"
cp "$dbus/www/gdbus-wasm-bus.mjs" "$dbus/www/gdbus-wasm-bus.wasm" "$dbus/www/dbus-wasm-host.mjs" "$www/"
cp "$here"/www/* "$www/"
ls -l "$www" > "$work/www-files.txt"
echo "PASS staged $www ($(du -sh "$www" | cut -f1), entry index.html)"
