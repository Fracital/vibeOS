#!/usr/bin/env bash
# Build upstream xfce4-panel (commit e801d6e2) for wasm32 and stage a browser
# page that runs it LIVE: broadwayd and upstream broadway.js on the page,
# xfce4-panel in its own Web Worker (-sPROXY_TO_PTHREAD, the Broadway CLIENT
# role in pipe mode), the D-Bus session bus and upstream xfconfd from
# wasm/xfce/dbus-wasm as separate modules, and a GTK demo client in a
# second worker for the tasklist.
#
# xfce4-panel is a process of the vibeOS process runtime
# (wasm/xfce/session-wasm/proc, docs/XFCE_SESSION_WASM.md): it links
# vibeos-proc.o and GLib's gspawn-posix.c with the wasm spawn patch ahead of
# libglib-2.0.a and -Wl,--wrap=exit, and the page starts it through
# ProcKernel.spawn () with a program table. What the panel launches
# (xfce_spawn () from the Applications Menu, the launcher, the action
# buttons) becomes a real worker process: a second xfce4-panel for
# "xfce4-panel --preferences", upstream xfce4-about (built here from the
# pinned libxfce4ui tarball) and xfce4-session-logout (from the session
# build). /usr/bin holds a descriptor for exactly these programs.
#
# The panel is built by its own Meson with one pinned patch
# (wasm/xfce/patches/xfce4-panel-e801d6e2-broadway.patch): a 'broadway'
# backend option next to x11 and wayland, and a 'static-plugins' option that
# links the 11 internal plugins into xfce4-panel through a registry of their
# module init functions (no dynamic loader on wasm32; see
# docs/XFCE_PANEL_WASM.md for why static linking and not Emscripten
# dynamic linking). Meson links xfce4-panel.js itself; the browser module
# is then relinked from Meson's own link command with the browser flags,
# the vibeOS D-Bus transport, dlopen (NULL)/dlsym () on the program itself
# (wasm/xfce/self-dlsym, for GtkBuilder's lazy type lookup) and the data
# package (fonts, garcon menu, .desktop files, Tango icons, GTK schemas).
#
# Runtime proof: node wasm/xfce/xfce-panel-wasm/smoke-xfce-panel.mjs
#
# Inputs: .parity/xfce-gtk3-build (build-gtk3-broadway.sh),
# .parity/xfce-deps (build-xfce-deps.sh), .parity/broadway-wasm
# (broadway-wasm/build-broadway-wasm.sh: the vibeos-broadway-wasm-client
# archive and broadwayd.wasm), .parity/dbus-wasm (dbus-wasm/build-dbus-wasm.sh),
# .parity/xfce-session-wasm (session-wasm/build-session-wasm.sh, stages 2
# and 4: the process runtime objects and xfce4-session-logout).
# Output: .parity/xfce-panel-wasm/www
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
cross="$demo/tooling/emscripten.cross"
panel_checkout="$demo/upstream/xfce4-panel"
panel_commit='e801d6e2c99fb599a882041fe1f10dc2a52097c8'
panel_patch="$repo/wasm/xfce/patches/xfce4-panel-e801d6e2-broadway.patch"
panel_patch_sha='7db01166bed871af29e35fdb439314021b013b2a6de206fc1cc891c3937eebe4'
# on top of it: plugins built outside the panel (Whisker Menu linked into
# xfce4-panel, external plugins in wrapper-2.0 with a Broadway plug)
plugins_patch="$repo/wasm/xfce/patches/xfce4-panel-e801d6e2-external-plugins.patch"
plugins_patch_sha='f7f5a26f121af313fe1dfeb57c1f0a01a522b30a0b80e8aea766750c144e271c'
# The optional panel plugins, release tarballs from archive.xfce.org.
# Neither is on the default panel; both are listed in Add New Items.
# Whisker Menu is GPL-2.0-or-later and is linked into xfce4-panel like the
# internal plugins. Docklike is GPL-3.0-or-later: xfce4-panel shares its
# module with xfce4-notifyd (GPL-2.0-only) in the session
# (build-vibeos-session-wasm.sh), so Docklike runs as an external plugin,
# linked into wrapper-2.0, a module of its own.
whisker_version='2.10.1'
whisker_url="https://archive.xfce.org/src/panel-plugins/xfce4-whiskermenu-plugin/2.10/xfce4-whiskermenu-plugin-$whisker_version.tar.xz"
whisker_sha='8b5a777a5d9df1f1c39b109ba8b2d045cb2cc02c41a9a297aa00dcb2a4520530'
docklike_version='0.5.1'
docklike_url="https://archive.xfce.org/src/panel-plugins/xfce4-docklike-plugin/0.5/xfce4-docklike-plugin-$docklike_version.tar.xz"
docklike_sha='9d7b355c2be37fb0a73b77b4ed75f092d23c012a67b102c9f847c55ddc3095df'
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
work="$repo/.parity/xfce-panel-wasm"
session_here="$repo/wasm/xfce/session-wasm"
session_out="$repo/.parity/xfce-session-wasm"
proc_obj="$session_out/obj"
# the process runtime, GLib's patched spawn, the uid/gid of every vibeOS
# process (vibeos-user.o) and musl's passwd lookup (see
# build-session-wasm.sh, stage 2), linked into every program of this page
proc_objects=("$proc_obj/vibeos-proc.o" "$proc_obj/gspawn-posix.o" "$proc_obj/vibeos-user.o")
for f in getpw_r getpw_a getpwent_a nscd_query getpwent getgr_a getgr_r getgrent getgrent_a; do
	proc_objects+=("$proc_obj/musl-passwd-$f.o")
done
# getpwuid (), getpwnam () and getpwent () are musl's renamed to __wrap_*
# (Emscripten's stubs for them are strong definitions)
passwd_ldflags=(-Wl,--wrap=getpwuid -Wl,--wrap=getpwnam -Wl,--wrap=getpwent)
# upstream libxfce4ui, the same release tarball and pin as build-xfce-deps.sh:
# xfce4-about is built from it (the deps build skips xfce4-about when the
# host has no msgfmt in PATH)
ui_tarball="$deps/sources/libxfce4ui-4.21.9.tar.xz"
ui_tarball_sha='d2072e0c3c27e39e1c38050c660f34806e34e8b1abba660684db586f8c4f7142'
jobs=4
broadway_js_pin='736e9237b8f2a1b3cdc1d2b0d9ff11433f6d452a78ddd6e452acda17477f1064'
rawinflate_pin='eecc22badfd43885c141c4b906ef9cd60bfe56044ffd657e816f1e891fc1bc82'
# Icon themes are data, copied from the Debian packages installed on the
# build host; the run prints the package version and index.theme SHA-256.
icon_sizes=(16x16 22x22 24x24 32x32)

fail() { echo "FAIL $*" >&2; exit 1; }

for input in "$cross" "$demo/toolchains/emsdk/emsdk_env.sh" "$panel_patch" "$plugins_patch" \
	"$prefix/lib/pkgconfig/libxfce4windowing-0.pc" "$prefix/lib/pkgconfig/garcon-gtk3-1.pc" \
	"$prefix/lib/pkgconfig/libxfce4ui-2.pc" "$prefix/lib/pkgconfig/libxfconf-0.pc" \
	"$gtk_stage/lib/pkgconfig/gtk+-3.0.pc" "$merged/pkgconfig/glib-2.0.pc" \
	"$broadway/prefix/lib/pkgconfig/vibeos-broadway-wasm-client.pc" \
	"$broadway/www/broadwayd.wasm" "$broadway/www/gtk-client.wasm" \
	"$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" \
	"$dbus/www/gdbus-wasm-bus.wasm" "$dbus/www/xfconfd.wasm" "$dbus/www/xfconf-query.wasm" \
	"${proc_objects[@]}" "$session_here/www/proc-kernel.mjs" "$session_here/www/proc-worker.js" \
	"$session_here/www/kernel-tty.mjs" "$session_here/www/kernel-fs.mjs" "$session_here/www/kernel-proc.mjs" \
	"$session_here/rootfs/etc/passwd" "$session_out/www/xfce4-session-logout.wasm" "$ui_tarball" \
	"$deps/host-tools/bin/msgfmt" "$deps/pkgconfig-tools/gdk-pixbuf-2.0.pc" \
	"$fc_prefix/etc/fonts/fonts.conf" "$font_dir/DejaVuSans.ttf" "$font_dir/DejaVuSans-Bold.ttf" \
	/usr/share/icons/Tango/index.theme /usr/share/icons/hicolor/index.theme; do
	[[ -s "$input" ]] || fail "missing input $input (run the builds named at the top of this script)"
done
printf '%s  %s\n' "$panel_patch_sha" "$panel_patch" | sha256sum --check --status \
	|| fail "patch pin: $panel_patch does not match $panel_patch_sha"
printf '%s  %s\n' "$plugins_patch_sha" "$plugins_patch" | sha256sum --check --status \
	|| fail "patch pin: $plugins_patch does not match $plugins_patch_sha"
printf '%s  %s\n' "$ui_tarball_sha" "$ui_tarball" | sha256sum --check --status \
	|| fail "pin: $ui_tarball does not match $ui_tarball_sha"
git -C "$panel_checkout" cat-file -e "$panel_commit^{commit}" || fail "xfce4-panel commit $panel_commit missing"
for pin in "$broadway_js_pin  $gtk_src/gdk/broadway/broadway.js" "$rawinflate_pin  $gtk_src/gdk/broadway/rawinflate.min.js"; do
	printf '%s\n' "$pin" | sha256sum --check --status || fail "pin mismatch: ${pin#*  }"
done
tango_index_sha="$(sha256sum /usr/share/icons/Tango/index.theme | cut -d' ' -f1)"
echo "PASS pinned inputs: xfce4-panel $panel_commit, patch sha256=$panel_patch_sha"

mkdir -p "$work/logs"
log="$work/logs"
EMSDK_QUIET=1 source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
export PKG_CONFIG_PATH=''
export PKG_CONFIG_SYSTEM_INCLUDE_PATH=''
export PKG_CONFIG_SYSTEM_LIBRARY_PATH=''
resource_tool="$(PKG_CONFIG_LIBDIR="$tools_pc:$merged/pkgconfig" pkg-config --variable=glib_compile_resources gio-2.0)"
export PATH="$deps/host-tools/bin:$deps/src/libxfce4util-4.21.0:$(dirname "$resource_tool"):$PATH"
# the X.Org prefix of the session build last: libxfce4ui's .pc requires sm
# and ice (its XfceSMClient), which only that build provides
target_pc="$deps/pkgconfig-tools:$broadway/prefix/lib/pkgconfig:$prefix/lib/pkgconfig:$gtk_stage/lib/pkgconfig:$tools_pc:$merged/pkgconfig:$session_out/prefix/lib/pkgconfig:$session_out/prefix/share/pkgconfig"
export PKG_CONFIG_LIBDIR="$target_pc"

# libxfce4session-client-1 is built by upstream xfce4-session, which is
# ported separately: prefer an installed copy in the xfce-deps prefix, else
# the library from build-xfce-deps.sh's xfce4-session diagnostic build
# (upstream code, compiled with only the backend check turned off; used
# through Meson's uninstalled .pc, never installed).
session_note='installed'
if ! pkg-config --exists libxfce4session-client-1; then
	session_pc="$deps/diagnostic/xfce4-session/build/meson-uninstalled"
	[[ -s "$session_pc/libxfce4session-client-1-uninstalled.pc" ]] \
		|| fail 'libxfce4session-client-1 not installed and no xfce4-session diagnostic build (run build-xfce-deps.sh)'
	export PKG_CONFIG_LIBDIR="$session_pc:$PKG_CONFIG_LIBDIR"
	session_note="diagnostic build $session_pc"
fi
echo "INFO libxfce4session-client-1 $(pkg-config --modversion libxfce4session-client-1) ($session_note)"
[[ "$(pkg-config --variable=role vibeos-broadway-wasm-client)" == client ]] || fail 'vibeos-broadway-wasm-client.pc has no client role'
broadway_libs="$(pkg-config --libs --maximum-traverse-depth=2 vibeos-broadway-wasm-client)"

# 1. export the pinned commit and apply the patch
src="$work/src/xfce4-panel-${panel_commit:0:8}"
rm -rf -- "$src" "$work/build"
mkdir -p "$src"
git -C "$panel_checkout" archive "$panel_commit" | tar -x -C "$src"
(cd "$src" && patch -p1 --forward --quiet) < "$panel_patch"
(cd "$src" && patch -p1 --forward --quiet) < "$plugins_patch"
echo "PASS exported xfce4-panel ${panel_commit:0:8} and applied $(basename "$panel_patch") and $(basename "$plugins_patch")"

# 2. configure and build with Meson. Every program links the static
# archives and GTK (fpcast emulation, wider limit) and the vibeOS Broadway
# host in its CLIENT role, which libxfce4windowing's Broadway backend and
# the patched GDK objects need.
link_args="-pthread -sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@24 $broadway_libs"
meson setup "$work/build" "$src" \
	--cross-file "$cross" --prefix=/usr --wrap-mode=nofallback \
	-Ddefault_library=static -Dprefer_static=true -Dc_args=-pthread "-Dc_link_args=$link_args" \
	-Dx11=disabled -Dwayland=disabled -Dbroadway=enabled -Dstatic-plugins=true \
	-Ddbusmenu=disabled -Dgtk-layer-shell=disabled \
	-Dintrospection=false -Dvala=disabled -Dgtk-doc=false -Dvisibility=false \
	> "$log/setup.log" 2>&1 || { tail -30 "$log/setup.log" >&2; fail 'xfce4-panel meson setup'; }
grep -E 'Run-time dependency (gdk-broadway-3.0|libxfce4windowing-0|garcon-gtk3-1|libxfce4session-client-1|vibeos)' "$log/setup.log" \
	| sed 's/^/  meson: /' || true
echo "PASS configured xfce4-panel with -Dbroadway=enabled -Dstatic-plugins=true"
begin=$SECONDS
ninja -C "$work/build" -j"$jobs" -k 0 -d keeprsp > "$log/compile.log" 2>&1 || {
	grep -E '^FAILED|error:|undefined symbol|duplicate symbol' "$log/compile.log" | head -40 >&2
	fail 'xfce4-panel build'
}
plugins="$(find "$work/build/plugins" -name '*.a' | wc -l)"
[[ "$plugins" == 11 ]] || fail "expected 11 static plugin archives, found $plugins"
echo "PASS built xfce4-panel, migrate and wrapper-2.0 with Meson in $((SECONDS - begin)) s: 11 static plugin archives linked whole into panel/xfce4-panel.js"

# 2b. the optional plugins (whisker_url and docklike_url above), compiled
# with the project and target arguments of their own meson.build files
# (buildtype debugoptimized, hidden visibility) against this build's
# libxfce4panel. Not with their Meson: both build a shared_module (), which
# wasm32 has no loader for, and Docklike's refuses to configure without X11
# or Wayland. Each plugin's sources are the plugin_sources list of its
# meson.build, without the X11-only files (Docklike's Hotkeys.cpp).
plugins="$work/plugins"
rm -rf -- "$plugins"
mkdir -p "$work/sources" "$plugins"
fetch_plugin() {
	local name="$1" url="$2" sha="$3" archive="$work/sources/${2##*/}"
	if ! printf '%s  %s\n' "$sha" "$archive" | sha256sum --check --status 2>/dev/null; then
		curl -fLsS --retry 2 --max-time 300 "$url" -o "$archive.part" || fail "download $url"
		mv -- "$archive.part" "$archive"
	fi
	printf '%s  %s\n' "$sha" "$archive" | sha256sum --check --status || fail "pin: $archive does not match $sha"
	tar -xf "$archive" -C "$plugins"
	[[ -d "$plugins/$name" ]] || fail "$archive has no $name/"
	echo "PIN $name sha256=$sha OK"
}
fetch_plugin "xfce4-whiskermenu-plugin-$whisker_version" "$whisker_url" "$whisker_sha"
fetch_plugin "xfce4-docklike-plugin-$docklike_version" "$docklike_url" "$docklike_sha"
# the sources of the plugin_sources list in DIR/meson.build
plugin_sources() {
	awk '/^plugin_sources = \[/{f=1;next} f&&/^\]/{exit} f' "$1/meson.build" | grep -o "'[A-Za-z_.-]*\.\(cpp\|c\)'" | tr -d "'"
}
# the arguments both meson.build files add for every target: their
# dependency_versions glib minimum, the directory and package macros, and
# HAVE_XFCE_REVISION_H (vcs_tag () falls back to UNKNOWN outside git)
plugin_flags() {
	local name="$1" version="$2" glib="$3"
	printf '%s\n' -pthread -O2 -g -fvisibility=hidden -Wno-unused-parameter -Wno-missing-field-initializers \
		"-DGLIB_VERSION_MIN_REQUIRED=GLIB_VERSION_$glib" "-DGLIB_VERSION_MAX_ALLOWED=GLIB_VERSION_$glib" \
		"-DG_LOG_DOMAIN=\"$name\"" -DG_LOG_USE_STRUCTURED=1 \
		"-DPACKAGE=\"$name\"" "-DPACKAGE_NAME=\"$name\"" "-DPACKAGE_VERSION=\"$version\"" "-DVERSION=\"$version\"" \
		"-DVERSION_SHORT=\"${version%.*}\"" "-DPACKAGE_STRING=\"$name $version\"" "-DPACKAGE_DATADIR=\"/usr/share/$name\"" \
		'-DCOPYRIGHT_YEAR="2026"' '-DPACKAGE_LOCALE_DIR="/usr/share/locale"' \
		"-DPACKAGE_BUGREPORT=\"https://gitlab.xfce.org/panel-plugins/$name/-/issues\"" "-DGETTEXT_PACKAGE=\"$name\"" \
		'-DPREFIX="/usr"' '-DBINDIR="/usr/bin"' '-DDATADIR="/usr/share"' '-DINCLUDEDIR="/usr/include"' '-DLIBDIR="/usr/lib"' \
		'-DLIBEXECDIR="/usr/libexec"' '-DLOCALEDIR="/usr/share/locale"' '-DLOCALSTATEDIR="/var"' '-DSBINDIR="/usr/sbin"' \
		'-DSYSCONFDIR="/etc"' -DHAVE_XFCE_REVISION_H=1 \
		"-ffile-prefix-map=$repo/.parity/=" "-ffile-prefix-map=$repo/="
	# the plugin trees are under .parity and compiled by absolute path, so
	# __FILE__ (g_return_if_fail, g_assert) needs the maps above; clang
	# tries the longer prefix first
}
# compile_plugin OUT TREE C_FLAGS_FILE CXX_FLAGS_FILE SOURCE...
compile_plugin() {
	local out="$1" tree="$2" cflags="$3" cxxflags="$4" f
	shift 4
	mkdir -p "$out"
	sed 's/@REVISION@/UNKNOWN/' "$tree/xfce-revision.h.in" > "$tree/xfce-revision.h"
	for f in "$@"; do
		case "$f" in
		*.cpp) xargs -a "$cxxflags" -d '\n' em++ -std=gnu++11 -c "$f" -o "$out/$(basename "$f").o" ;;
		*.c) xargs -a "$cflags" -d '\n' emcc -std=gnu11 -c "$f" -o "$out/$(basename "$f").o" ;;
		esac >> "$log/plugins.log" 2>&1 || fail "compile $f (see $log/plugins.log)"
	done
}
: > "$log/plugins.log"
uninstalled_pc="$work/build/meson-uninstalled:$PKG_CONFIG_LIBDIR"
begin=$SECONDS
# Whisker Menu: its register-plugin.c exports the construct function under
# the name panel/panel-module-static.c looks up (xfce4-panel-e801d6e2-external-plugins.patch)
wm="$plugins/xfce4-whiskermenu-plugin-$whisker_version"
{
	plugin_flags xfce4-whiskermenu-plugin "$whisker_version" 2_50
	# shellcheck disable=SC2046
	printf '%s\n' "-I$wm" $(PKG_CONFIG_LIBDIR="$uninstalled_pc" pkg-config --cflags gio-2.0 glib-2.0 gtk+-3.0 garcon-1 libxfce4panel-2.0 libxfce4ui-2 libxfce4util-1.0 libxfconf-0)
	printf '%s\n' -Dxfce_panel_module_construct=whiskermenu_xfce_panel_module_construct
} > "$plugins/whiskermenu.cflags"
{
	cat "$plugins/whiskermenu.cflags"
	printf '%s\n' -fvisibility-inlines-hidden '-DSETTINGS_MENUFILE="/etc/xdg/menus/xfce-settings-manager.menu"'
} > "$plugins/whiskermenu.cxxflags"
mapfile -t wm_sources < <(plugin_sources "$wm/panel-plugin" | sed "s|^|$wm/panel-plugin/|")
compile_plugin "$plugins/whiskermenu" "$wm" "$plugins/whiskermenu.cflags" "$plugins/whiskermenu.cxxflags" "${wm_sources[@]}"
whisker_objects=("$plugins"/whiskermenu/*.o)
msgfmt --desktop --template="$wm/panel-plugin/whiskermenu.desktop.in" -d "$wm/po" -o "$plugins/whiskermenu.desktop" \
	|| fail 'msgfmt whiskermenu.desktop'
# Docklike: its dialog (_dialogs.ui) as a GResource, as gnome.compile_resources ()
dl="$plugins/xfce4-docklike-plugin-$docklike_version"
{
	plugin_flags xfce4-docklike-plugin "$docklike_version" 2_58
	# shellcheck disable=SC2046
	printf '%s\n' "-I$dl" "-I$dl/src" $(PKG_CONFIG_LIBDIR="$uninstalled_pc" pkg-config --cflags gio-unix-2.0 glib-2.0 gtk+-3.0 cairo libxfce4panel-2.0 libxfce4ui-2 libxfce4util-1.0 libxfce4windowing-0 libxfce4windowingui-0)
	printf '%s\n' -Dxfce_panel_module_construct=docklike_xfce_panel_module_construct
} > "$plugins/docklike.cflags"
{
	cat "$plugins/docklike.cflags"
	printf '%s\n' -fvisibility-inlines-hidden
} > "$plugins/docklike.cxxflags"
glib-compile-resources --sourcedir="$dl/src" --generate-source \
	--target="$plugins/docklike-plugin-resources.c" "$dl/src/_gresources.xml" || fail 'glib-compile-resources _gresources.xml'
mapfile -t dl_sources < <(plugin_sources "$dl/src" | sed "s|^|$dl/src/|")
compile_plugin "$plugins/docklike" "$dl" "$plugins/docklike.cflags" "$plugins/docklike.cxxflags" "${dl_sources[@]}" "$plugins/docklike-plugin-resources.c"
# ftw (), which Emscripten's libc lacks (ftw.c)
emcc -pthread -O2 -g -c "$here/ftw.c" -o "$plugins/docklike/vibeos-ftw.o" >> "$log/plugins.log" 2>&1 || fail 'compile ftw.c'
docklike_objects=("$plugins"/docklike/*.o)
msgfmt --desktop --template="$dl/src/docklike.desktop.in" -d "$dl/po" -o "$plugins/docklike.desktop" \
	|| fail 'msgfmt docklike.desktop'
echo "PASS compiled Whisker Menu $whisker_version (${#whisker_objects[@]} objects) and Docklike $docklike_version (${#docklike_objects[@]} objects) in $((SECONDS - begin)) s"

# 3. relink xfce4-panel for the browser from Meson's own link command: the
# vibeOS D-Bus transport (wasm: bus addresses, with the patched GLib
# gdbusaddress.c ahead of libgio-2.0.a), PROXY_TO_PTHREAD so the worker's
# thread stays free for the Broadway and D-Bus bridges, and the data package.
www="$work/www"
root="$work/rootfs"
rm -rf -- "$www" "$root"
mkdir -p "$www" "$root"

# the virtual file system: fonts, panel plugin .desktop files, the garcon
# menu with real .desktop files, Tango and hicolor icon themes, GTK settings
mkdir -p "$root/etc/fonts" "$root/usr/share/fonts/truetype/dejavu" \
	"$root/usr/share/xfce4/panel/plugins" "$root/etc/xdg/menus" \
	"$root/usr/share/desktop-directories" "$root/usr/share/applications" \
	"$root/usr/share/icons/Tango" "$root/usr/share/icons/hicolor" "$root/etc/xdg/gtk-3.0" \
	"$root/tmp" "$root/home/xfce/.config"
cp -rL "$fc_prefix/etc/fonts/." "$root/etc/fonts/"
cp "$font_dir/DejaVuSans.ttf" "$font_dir/DejaVuSans-Bold.ttf" "$root/usr/share/fonts/truetype/dejavu/"
cp "$work"/build/plugins/*/*.desktop "$root/usr/share/xfce4/panel/plugins/"
# the optional plugins: their .desktop files, Whisker Menu's icons (its
# icons/meson.build) and Docklike's library file, which the panel finds and
# runs in wrapper-2.0 (xfce4-panel-e801d6e2-external-plugins.patch); its
# code is linked into wrapper-2.0
cp "$plugins/whiskermenu.desktop" "$plugins/docklike.desktop" "$root/usr/share/xfce4/panel/plugins/"
for size in 16 22 24 32 48 64 128 256; do
	mkdir -p "$root/usr/share/icons/hicolor/${size}x${size}/apps"
	cp "$wm/icons/hi$size-app-whiskermenu.png" "$root/usr/share/icons/hicolor/${size}x${size}/apps/org.xfce.panel.whiskermenu.png"
done
mkdir -p "$root/usr/lib/xfce4/panel/plugins"
cat > "$root/usr/lib/xfce4/panel/plugins/libdocklike.so" <<DESC
xfce4-docklike-plugin $docklike_version (build-xfce-panel-wasm.sh): the plugin is
linked into the program wrapper-2.0, which the panel starts for it; this file
says that the plugin is installed.
DESC
garcon_src="$deps/src/garcon-4.21.0"
cp "$garcon_src/data/xfce/xfce-applications.menu" "$root/etc/xdg/menus/"
for f in "$garcon_src"/data/xfce/*.desktop.in; do
	b="${f##*/}"
	cp "$f" "$root/usr/share/desktop-directories/${b%.desktop.in}.directory"
done
cp "$work/build/panel-preferences.desktop" "$root/usr/share/applications/"
cp "$demo/upstream/xfce4-session/settings/xfce4-session-settings.desktop.in" "$root/usr/share/applications/xfce4-session-settings.desktop"
cp "$demo/upstream/xfce4-session/xfce4-session-logout/xfce4-session-logout.desktop.in" "$root/usr/share/applications/xfce4-session-logout.desktop"
tar -xOf "$deps/sources/libxfce4ui-4.21.9.tar.xz" libxfce4ui-4.21.9/xfce4-about/xfce4-about.desktop.in \
	> "$root/usr/share/applications/xfce4-about.desktop"
cp "$gtk_src/demos/gtk-demo/gtk3-demo.desktop" "$gtk_src/demos/widget-factory/gtk3-widget-factory.desktop" \
	"$gtk_src/demos/icon-browser/gtk3-icon-browser.desktop" "$root/usr/share/applications/"
# /usr/bin holds one descriptor per program of the process kernel's table
# (www/xfce-panel-page.js and the desktop page), so that PATH lookups
# (garcon shows a menu item only when its Exec program is found,
# g_find_program_in_path ()) see the programs that exist here and no
# others. Emscripten gives every preloaded file mode 0555. GLib's patched
# spawn hands the program name to ProcKernel.spawn (), which starts that
# module in a new worker, or answers ENOENT for a name it has no module for.
mkdir -p "$root/usr/bin"
for prog in xfce4-panel:xfce4-panel.js xfce4-about:xfce4-about.js xfce4-session-logout:xfce4-session-logout.js; do
	cat > "$root/usr/bin/${prog%%:*}" <<DESC
#!/usr/lib/vibeos/wasm-program
# vibeOS program descriptor (build-xfce-panel-wasm.sh): this program is the
# WebAssembly module below, one module instance per process.
module=${prog#*:}
DESC
done
# the panel's session client reads its own .desktop file from here
# (main.c: xfce_session_client_set_desktop_file (DATADIR
# "/xfce4/applications/" PACKAGE ".desktop")), where Meson installs it
mkdir -p "$root/usr/share/xfce4/applications"
cp "$work/build/xfce4-panel.desktop" "$root/usr/share/xfce4/applications/"
# the user database for musl's getpwuid_r () (build-session-wasm.sh)
cp "$session_here/rootfs/etc/passwd" "$session_here/rootfs/etc/group" "$root/etc/"
cp /usr/share/icons/Tango/index.theme "$root/usr/share/icons/Tango/"
for size in "${icon_sizes[@]}"; do
	cp -rL "/usr/share/icons/Tango/$size" "$root/usr/share/icons/Tango/"
done
cp /usr/share/icons/hicolor/index.theme "$root/usr/share/icons/hicolor/"
# hicolor icons the upstream builds install (their icons/meson.build), as
# PNG: the wasm gdk-pixbuf has no SVG loader. xfce4-panel's own and its
# plugins' icons, libxfce4ui's About Xfce icons, and xfce4-session's
# actions (the action buttons plugin asks for xfsm-* first)
for size in 16 24 32 48 64 96 128; do
	mkdir -p "$root/usr/share/icons/hicolor/${size}x${size}/apps"
	cp "$src/icons/${size}x${size}"/org.xfce.panel*.png "$root/usr/share/icons/hicolor/${size}x${size}/apps/"
done
for size in 16 48 128; do
	for name in org.xfce.about xfce4-logo; do
		tar -xOf "$ui_tarball" "libxfce4ui-4.21.9/icons/${size}x${size}/$name.png" \
			> "$root/usr/share/icons/hicolor/${size}x${size}/apps/$name.png"
	done
done
session_icons="$session_out/rootfs/usr/share/icons/hicolor"
for size in 24 48 96; do
	mkdir -p "$root/usr/share/icons/hicolor/${size}x${size}/actions"
	cp "$session_icons/${size}x${size}/actions"/xfsm-*.png "$root/usr/share/icons/hicolor/${size}x${size}/actions/"
done
# GTK reads settings.ini from its built-in sysconfdir, which in this
# build is a build-host path (GTK_SYSCONFDIR in the GTK build's config.h),
# and from every XDG_CONFIG_DIRS entry (gtksettings.c), so it goes to
# /etc/xdg/gtk-3.0, where the pages' XDG_CONFIG_DIRS finds it
cat > "$root/etc/xdg/gtk-3.0/settings.ini" <<'INI'
[Settings]
gtk-icon-theme-name=Tango
gtk-font-name=DejaVu Sans 9
INI
# GTK's own GSettings schemas (GtkFileChooser, the colour and emoji
# choosers): GLib aborts with "No GSettings schemas are installed" when a
# widget asks for one, for example when Panel Preferences closes. Compiled
# with the host glib-compile-schemas (the gvdb format is the same on wasm32,
# little endian); settings live in GLib's memory backend.
mkdir -p "$root/usr/share/glib-2.0/schemas"
cp "$gtk_src"/gtk/org.gtk.Settings.*.gschema.xml "$root/usr/share/glib-2.0/schemas/"
glib-compile-schemas --strict "$root/usr/share/glib-2.0/schemas"
echo "INFO GSettings: $(ls "$root/usr/share/glib-2.0/schemas" | grep -c 'gschema.xml$') GTK schemas compiled by $(glib-compile-schemas --version 2>/dev/null | sed 's/^/glib-compile-schemas /')"
icons="$(find "$root/usr/share/icons/Tango" -name '*.png' | wc -l)"
apps="$(ls "$root/usr/share/applications" | wc -l)"
echo "INFO data: $(ls "$root/usr/share/xfce4/panel/plugins" | wc -l) plugin .desktop files, $apps application .desktop files, $(find "$root/usr/share/icons/hicolor" -name '*.png' | wc -l) hicolor PNG icons (xfce4-panel, libxfce4ui, xfce4-session), /usr/bin: $(ls "$root/usr/bin" | tr '\n' ' ')/etc/passwd: $(cut -d: -f1,3,6 "$root/etc/passwd" | paste -sd " "), $icons Tango PNG icons (${icon_sizes[*]}; Tango index.theme sha256=$tango_index_sha, $(dpkg-query -W -f='${Package} ${Version}' tango-icon-theme 2>/dev/null))"

# dlopen (NULL)/dlsym () on the program itself (wasm/xfce/self-dlsym):
# GtkBuilder finds classes that are not registered yet (XfceTitledDialog,
# XfceItemListView, GtkColorButton, ... in the plugin and preferences
# dialogs) by calling <type>_get_type () through GModule. The table lists
# the () -> i32 *_get_type functions of Meson's own link of this program.
self_dlsym="$here/../self-dlsym"
python3 -I "$self_dlsym/gen-self-symbols.py" "$work/build/panel/xfce4-panel.wasm" '[a-z0-9_]+_get_type' \
	"$work/self-symbols.c" > "$log/self-symbols.log" || fail 'gen-self-symbols.py'
emcc -pthread -O2 -c "$work/self-symbols.c" -o "$work/self-symbols.o"
emcc -pthread -O2 -c "$self_dlsym/self-dlfcn.c" -o "$work/self-dlfcn.o"
echo "INFO self dlsym table: $(cat "$log/self-symbols.log")"

# saved_link TARGET OUT OBJECT...: Meson's link command of TARGET with the
# output OUT and the objects added after it. A link with C++ objects (the
# optional plugins) runs em++, which links libc++ as the plugins' own
# shared_module () links would
saved_link() {
	local target="$1"
	shift
	python3 -I - "$work/build" "$(ninja -C "$work/build" -t commands "$target" | tail -n 1)" "$@" <<'PY'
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
if any(o.endswith('.cpp.o') for o in objects):
	args[0] = 'em++'
print(shlex.join(args), end='')
PY
}
saved_link panel/xfce4-panel.js "$www/xfce4-panel.js" "$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" \
	"$work/self-dlfcn.o" "$work/self-symbols.o" "${proc_objects[@]}" "${whisker_objects[@]}" > "$work/browser-link.sh"
browser_flags=(
	-sPROXY_TO_PTHREAD=1 -sEXIT_RUNTIME=1 -sPTHREAD_POOL_SIZE=8 -Wl,--wrap=exit "${passwd_ldflags[@]}"
	-sSTACK_SIZE=4194304 -sDEFAULT_PTHREAD_STACK_SIZE=1048576
	-sINITIAL_MEMORY=268435456 -sALLOW_MEMORY_GROWTH=1
	-sMODULARIZE=1 -sEXPORT_NAME=createXfcePanel -sENVIRONMENT=web,worker
	-sERROR_ON_UNDEFINED_SYMBOLS=1 -sASSERTIONS=0 -O0 --profiling-funcs
	-sEXPORTED_FUNCTIONS=_main,_malloc,_free,_broadway_wasm_client_deliver,_gdbus_wasm_fd_write,_gdbus_wasm_fd_close,_gdbus_wasm_raise
	-sEXPORTED_RUNTIME_METHODS=UTF8ToString,HEAPU8,ENV,FS,wasmMemory
	# proc-worker.js starts the pthread workers from the module script
	# (mainScriptUrlOrBlob), which Emscripten reads only when it is listed
	"-sINCOMING_MODULE_JS_API=[arguments,thisProgram,locateFile,mainScriptUrlOrBlob,print,printErr,preRun,onExit,onAbort]"
	--preload-file "$root@/"
)
printf ' %q' "${browser_flags[@]}" >> "$work/browser-link.sh"
echo >> "$work/browser-link.sh"
# meson resolves the uninstalled libxfce4session-client-1.pc to the
# diagnostic run directory, and build-xfce-deps.sh deletes that directory
# two runs later. build-vibeos-session-wasm.sh replays this script
# (relink.py), so it names the diagnostic symlink, which follows the
# published run.
sed -i -E 's|/xfce-deps/diagnostic-runs/[^/ ]+/|/xfce-deps/diagnostic/|g' "$work/browser-link.sh"
begin=$SECONDS
(cd "$work/build" && bash "$work/browser-link.sh") > "$log/browser-link.log" 2>&1 || {
	grep -E 'error|undefined symbol|duplicate symbol' "$log/browser-link.log" | head -30 >&2
	fail 'browser link of xfce4-panel'
}
linked=$(stat -c %s "$www/xfce4-panel.wasm")
# emcc's own -O2 would run --post-emscripten after --fpcast-emu, which
# breaks validation (docs/XFCE_BROADWAY_BROWSER.md, "Optimized link")
export BINARYEN_CORES="${BINARYEN_CORES:-4}"
"$demo/toolchains/emsdk/upstream/bin/wasm-opt" "$www/xfce4-panel.wasm" -O2 -g -o "$www/xfce4-panel.wasm" \
	>> "$log/browser-link.log" 2>&1 || fail 'wasm-opt of xfce4-panel.wasm'
echo "PASS linked xfce4-panel.wasm for a Web Worker in $((SECONDS - begin)) s: $linked bytes, -O2 $(stat -c %s "$www/xfce4-panel.wasm") bytes, data package $(stat -c %s "$www/xfce4-panel.data") bytes"

# 3b. wrapper-2.0, the program the panel starts for an external plugin, with
# Docklike linked in (xfce4-panel-e801d6e2-external-plugins.patch: its
# wrapper-module.c table). Linked like xfce4-about below: a first link
# without section garbage collection for the self-dlsym table (Docklike's
# _dialogs.ui names GTK classes GtkBuilder looks up by *_get_type ()), then
# the browser link, whose script the session build relinks
# (build-vibeos-session-wasm.sh, program wrapper-2.0).
# Docklike's window action menus come from libxfce4windowingui, which
# Meson's wrapper link (libxfce4windowing only) does not have.
# The Broadway screen of the libxfce4windowing archive in the deps build may
# predate wrapper-2.0 in its list of programs that subscribe to the page's
# window list (native_shell_start), and Docklike then sees no HTML window.
# The wrapper therefore links this checkout's xfw-screen-broadway.c, compiled
# with the deps build's own command; the archive's member is then never
# pulled in. gtk-shell keeps the archive, which it shares with xfdesktop.
xfw_build="$deps/build-libxfce4windowing-4.20.7"
xfw_screen_obj="$work/xfw-screen-broadway-wrapper.o"
python3 -I - "$xfw_build/compile_commands.json" "$repo/wasm/xfce/xfw-broadway/libxfce4windowing/xfw-screen-broadway.c" \
	"$xfw_screen_obj" > "$work/xfw-screen-compile.sh" <<'PY' || fail 'no compile command for xfw-screen-broadway.c in the deps build'
import json, shlex, sys
entries, source, out = sys.argv[1:]
for entry in json.load(open(entries)):
	if entry['file'].endswith('/xfw-screen-broadway.c'):
		args = shlex.split(entry['command'])
		keep, skip = [], 0
		for arg in args:
			if skip:
				skip -= 1
			elif arg in ('-MQ', '-MF', '-o', '-c'):
				skip = 1
			elif arg != '-MD':
				keep.append(arg)
		print('cd ' + shlex.quote(entry['directory']) + ' && ' + shlex.join(keep + ['-o', out, '-c', source]))
		break
else:
	sys.exit(1)
PY
bash "$work/xfw-screen-compile.sh" > "$log/xfw-screen-wrapper.log" 2>&1 || fail "compile of xfw-screen-broadway.c for wrapper-2.0 (see $log/xfw-screen-wrapper.log)"
wrapper_objects=("$xfw_screen_obj" "$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" "${proc_objects[@]}"
	"${docklike_objects[@]}" "$prefix/lib/libxfce4windowingui-0.a")
begin=$SECONDS
saved_link wrapper/wrapper-2.0.js "$work/wrapper-first.js" "${wrapper_objects[@]}" > "$work/wrapper-first-link.sh"
printf ' %q' -Wl,--no-gc-sections -Wl,--wrap=exit "${passwd_ldflags[@]}" -O0 --profiling-funcs >> "$work/wrapper-first-link.sh"
echo >> "$work/wrapper-first-link.sh"
(cd "$work/build" && bash "$work/wrapper-first-link.sh") > "$log/wrapper-link.log" 2>&1 || {
	grep -E 'error|undefined symbol|duplicate symbol' "$log/wrapper-link.log" | head -30 >&2
	fail "first link of wrapper-2.0 (see $log/wrapper-link.log)"
}
python3 -I "$self_dlsym/gen-self-symbols.py" "$work/wrapper-first.wasm" '[a-z0-9_]+_get_type' "$work/wrapper-self-symbols.c" \
	> "$log/wrapper-self-symbols.log" || fail 'gen-self-symbols.py for wrapper-2.0'
emcc -pthread -O2 -c "$work/wrapper-self-symbols.c" -o "$work/wrapper-self-symbols.o"
rm -f -- "$work"/wrapper-first.{js,wasm}
saved_link wrapper/wrapper-2.0.js "$www/wrapper-2.0.js" "$work/self-dlfcn.o" "$work/wrapper-self-symbols.o" "${wrapper_objects[@]}" \
	> "$work/wrapper-browser-link.sh"
wrapper_flags=("${browser_flags[@]}")
wrapper_flags=("${wrapper_flags[@]/-sEXPORT_NAME=createXfcePanel/-sEXPORT_NAME=createXfcePanelWrapper}")
wrapper_flags=("${wrapper_flags[@]/-sINITIAL_MEMORY=268435456/-sINITIAL_MEMORY=134217728}")
printf ' %q' "${wrapper_flags[@]}" >> "$work/wrapper-browser-link.sh"
echo >> "$work/wrapper-browser-link.sh"
(cd "$work/build" && bash "$work/wrapper-browser-link.sh") >> "$log/wrapper-link.log" 2>&1 || {
	grep -E 'error|undefined symbol|duplicate symbol' "$log/wrapper-link.log" | head -30 >&2
	fail "browser link of wrapper-2.0 (see $log/wrapper-link.log)"
}
if grep -q 'function signature mismatch' "$log/wrapper-link.log"; then
	grep -A2 'function signature mismatch' "$log/wrapper-link.log" >&2
	fail 'wasm-ld reported a function signature mismatch in wrapper-2.0'
fi
linked=$(stat -c %s "$www/wrapper-2.0.wasm")
"$demo/toolchains/emsdk/upstream/bin/wasm-opt" "$www/wrapper-2.0.wasm" -O2 -g -o "$www/wrapper-2.0.wasm" \
	>> "$log/wrapper-link.log" 2>&1 || fail 'wasm-opt of wrapper-2.0.wasm'
echo "PASS linked wrapper-2.0 with Docklike $docklike_version for a Web Worker in $((SECONDS - begin)) s: $linked bytes, -O2 $(stat -c %s "$www/wrapper-2.0.wasm") bytes; self dlsym table: $(cat "$log/wrapper-self-symbols.log")"

# 3c. xfce4-popup-whiskermenu, the command a keyboard shortcut runs to open
# Whisker Menu (the popup_whiskermenu executable of Whisker's
# panel-plugin/meson.build: gio, glib and xfconf, no GTK). It reads the
# panel's plugin ids from xfconf and calls PluginEvent on org.xfce.Panel.
# Its browser link is the saved script the session build relinks
# (build-vibeos-session-wasm.sh, program xfce4-popup-whiskermenu)
popup="$plugins/popup-whiskermenu"
mkdir -p "$popup"
{
	plugin_flags xfce4-whiskermenu-plugin "$whisker_version" 2_50
	# shellcheck disable=SC2046
	printf '%s\n' "-I$wm" $(pkg-config --cflags gio-2.0 glib-2.0 libxfconf-0) -fvisibility-inlines-hidden
} > "$popup/cxxflags"
xargs -a "$popup/cxxflags" -d '\n' em++ -std=gnu++11 -c "$wm/panel-plugin/xfce4-popup-whiskermenu.cpp" \
	-o "$popup/xfce4-popup-whiskermenu.cpp.o" >> "$log/plugins.log" 2>&1 || fail "compile xfce4-popup-whiskermenu.cpp (see $log/plugins.log)"
# the link flags of both popup programs
popup_flags=(-pthread -sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@24
	-sPROXY_TO_PTHREAD=1 -sEXIT_RUNTIME=1 -sPTHREAD_POOL_SIZE=4 -Wl,--wrap=exit "${passwd_ldflags[@]}"
	-sSTACK_SIZE=4194304 -sDEFAULT_PTHREAD_STACK_SIZE=1048576
	-sINITIAL_MEMORY=33554432 -sALLOW_MEMORY_GROWTH=1
	-sMODULARIZE=1 -sEXPORT_NAME=createXfcePopupWhiskermenu -sENVIRONMENT=web,worker
	-sERROR_ON_UNDEFINED_SYMBOLS=1 -sASSERTIONS=0 -O0 --profiling-funcs
	-sEXPORTED_FUNCTIONS=_main,_malloc,_free
	-sEXPORTED_RUNTIME_METHODS=UTF8ToString,HEAPU8,ENV,FS,wasmMemory
	"-sINCOMING_MODULE_JS_API=[arguments,thisProgram,locateFile,mainScriptUrlOrBlob,print,printErr,preRun,onExit,onAbort]")
# shellcheck disable=SC2046
popup_link=(em++ -o "$www/xfce4-popup-whiskermenu.js" "$popup/xfce4-popup-whiskermenu.cpp.o" "${proc_objects[@]}"
	"$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o"
	$(pkg-config --libs --static libxfconf-0 gio-2.0 glib-2.0)
	"${popup_flags[@]}")
printf '%q ' "${popup_link[@]}" > "$work/popup-whiskermenu-browser-link.sh"
echo >> "$work/popup-whiskermenu-browser-link.sh"
begin=$SECONDS
(cd "$work/build" && bash "$work/popup-whiskermenu-browser-link.sh") > "$log/popup-whiskermenu-link.log" 2>&1 || {
	grep -E 'error|undefined symbol|duplicate symbol' "$log/popup-whiskermenu-link.log" | head -30 >&2
	fail "browser link of xfce4-popup-whiskermenu (see $log/popup-whiskermenu-link.log)"
}
if grep -q 'function signature mismatch' "$log/popup-whiskermenu-link.log"; then
	grep -A2 'function signature mismatch' "$log/popup-whiskermenu-link.log" >&2
	fail 'wasm-ld reported a function signature mismatch in xfce4-popup-whiskermenu'
fi
echo "PASS linked xfce4-popup-whiskermenu (Whisker Menu $whisker_version) for a Web Worker in $((SECONDS - begin)) s: $(stat -c %s "$www/xfce4-popup-whiskermenu.wasm") bytes"

# 3d. xfce4-popup-applicationsmenu, which upstream installs as a /bin/sh
# script (plugins/applicationsmenu/xfce4-popup-applicationsmenu.sh) that
# runs "xfce4-panel --plugin-event=applicationsmenu:popup:bool:...". A
# session process cannot run a script, so the script is a program here
# (xfce4-popup-applicationsmenu.c) that sends the event with the panel's own
# D-Bus client, panel/panel-dbus-client.c and its generated proxy, compiled
# with Meson's own commands for them. Linked like xfce4-popup-whiskermenu
popup_am="$work/popup-applicationsmenu"
rm -rf -- "$popup_am"
mkdir -p "$popup_am"
python3 -I - "$work/build/compile_commands.json" "$popup_am" > "$popup_am/compile.sh" <<'PY' || fail 'no Meson compile command for panel-dbus-client.c or panel-gdbus-exported-service.c'
import json, os, shlex, sys
entries, out = sys.argv[1:]
wanted = {'/panel/panel-dbus-client.c', '/panel/panel-gdbus-exported-service.c'}
found = set()
for entry in json.load(open(entries)):
	path = entry['file']
	# the generated proxy is listed relative to the build directory
	match = next((w for w in wanted if ('/' + path).endswith(w)), None)
	if match is None or match in found:
		continue
	found.add(match)
	keep, skip = [], 0
	for arg in shlex.split(entry['command']):
		if skip:
			skip -= 1
		elif arg in ('-MQ', '-MF', '-o', '-c'):
			skip = 1
		elif arg != '-MD':
			keep.append(arg)
	obj = os.path.join(out, os.path.basename(path)[:-2] + '.o')
	print('cd ' + shlex.quote(entry['directory']) + ' && ' + shlex.join(keep + ['-o', obj, '-c', path]))
sys.exit(0 if found == wanted else 1)
PY
bash "$popup_am/compile.sh" >> "$log/popup-applicationsmenu.log" 2>&1 || fail "compile of the panel's D-Bus client (see $log/popup-applicationsmenu.log)"
# shellcheck disable=SC2046
emcc -pthread -O2 -g -Wall -I"$src" -I"$work/build" $(pkg-config --cflags gio-2.0 glib-2.0) \
	-c "$here/xfce4-popup-applicationsmenu.c" -o "$popup_am/xfce4-popup-applicationsmenu.o" \
	>> "$log/popup-applicationsmenu.log" 2>&1 || fail "compile xfce4-popup-applicationsmenu.c (see $log/popup-applicationsmenu.log)"
# shellcheck disable=SC2046
popup_am_link=(emcc -o "$www/xfce4-popup-applicationsmenu.js" "$popup_am/xfce4-popup-applicationsmenu.o"
	"$popup_am/panel-dbus-client.o" "$popup_am/panel-gdbus-exported-service.o" "${proc_objects[@]}"
	"$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o"
	$(pkg-config --libs --static libxfce4util-1.0 gio-2.0 glib-2.0)
	"${popup_flags[@]}")
popup_am_link=("${popup_am_link[@]/-sEXPORT_NAME=createXfcePopupWhiskermenu/-sEXPORT_NAME=createXfcePopupApplicationsmenu}")
printf '%q ' "${popup_am_link[@]}" > "$work/popup-applicationsmenu-browser-link.sh"
echo >> "$work/popup-applicationsmenu-browser-link.sh"
begin=$SECONDS
(cd "$work/build" && bash "$work/popup-applicationsmenu-browser-link.sh") >> "$log/popup-applicationsmenu.log" 2>&1 || {
	grep -E 'error|undefined symbol|duplicate symbol' "$log/popup-applicationsmenu.log" | head -30 >&2
	fail "browser link of xfce4-popup-applicationsmenu (see $log/popup-applicationsmenu.log)"
}
if grep -q 'function signature mismatch' "$log/popup-applicationsmenu.log"; then
	grep -A2 'function signature mismatch' "$log/popup-applicationsmenu.log" >&2
	fail 'wasm-ld reported a function signature mismatch in xfce4-popup-applicationsmenu'
fi
echo "PASS linked xfce4-popup-applicationsmenu (xfce4-panel ${panel_commit:0:8}) for a Web Worker in $((SECONDS - begin)) s: $(stat -c %s "$www/xfce4-popup-applicationsmenu.wasm") bytes"

# 4. upstream xfce4-about (libxfce4ui 4.21.9, the "About Xfce" menu item),
# compiled as its xfce4-about/meson.build does, without libgtop (the deps
# build has -Dlibgtop=disabled, so no system information tab), against the
# installed libxfce4ui, and linked as a process of this page like the panel
about="$work/xfce4-about"
rm -rf -- "$about"
mkdir -p "$about/src"
tar -xf "$ui_tarball" -C "$about/src" libxfce4ui-4.21.9/xfce4-about
about_src="$about/src/libxfce4ui-4.21.9"
: > "$log/xfce4-about.log"
# shellcheck disable=SC2046
about_cflags=($(pkg-config --cflags libxfce4ui-2 libxfce4util-1.0 gtk+-3.0) -pthread -O2 -g
	-DHAVE_STDLIB_H=1 '-DPACKAGE="libxfce4ui"' '-DGETTEXT_PACKAGE="libxfce4ui"' '-DVERSION_FULL="4.21.9"' '-DCOPYRIGHT_YEAR="2026"' '-DPACKAGE_LOCALE_DIR="/usr/share/locale"'
	'-DPACKAGE_BUGREPORT="https://gitlab.xfce.org/xfce/libxfce4ui/-/issues"' '-DG_LOG_DOMAIN="xfce4-about"'
	-DGLIB_VERSION_MIN_REQUIRED=GLIB_VERSION_2_72 -DGLIB_VERSION_MAX_ALLOWED=GLIB_VERSION_2_72)
emcc "${about_cflags[@]}" -c "$about_src/xfce4-about/main.c" -o "$about/main.o" >> "$log/xfce4-about.log" 2>&1 \
	|| fail "compile xfce4-about/main.c (see $log/xfce4-about.log)"
# libxfce4ui links whole, as the shared library upstream installs would be
# present whole: GtkBuilder looks up XfceTitledDialog, which main.c never
# names, by its *_get_type () (self-dlsym), so it must be in the program.
# The archive's compiled resources (libxfce4ui-resources.c, the dialog's
# xfce4-about-dialog.glade) come with it; upstream's meson.build compiles
# that file into xfce4-about a second time only because it links the
# shared library, which keeps its copy internal
# shellcheck disable=SC2046
about_libs=($broadway_libs -L"$prefix/lib" -Wl,--whole-archive -lxfce4ui-2 -Wl,--no-whole-archive
	$(pkg-config --libs --static libxfce4ui-2 libxfce4util-1.0 gtk+-3.0)
	-pthread -sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@24
	-sERROR_ON_UNDEFINED_SYMBOLS=1)
about_objects=("$about/main.o" "${proc_objects[@]}"
	"$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o")
begin=$SECONDS
# first link: the program as it is, for its *_get_type table (self-dlsym:
# GtkBuilder resolves XfceTitledDialog, GtkNotebook, ... lazily). Without
# section garbage collection, so the table names every type function of
# the linked objects, as g_module_open (NULL) on a program with libxfce4ui
# as a shared library would see all of its exports; the weak references in
# the table then keep those functions in the second link
emcc "${about_objects[@]}" "${about_libs[@]}" -Wl,--no-gc-sections -Wl,--wrap=exit "${passwd_ldflags[@]}" -O0 --profiling-funcs -o "$about/first.js" >> "$log/xfce4-about.log" 2>&1 \
	|| fail "first link of xfce4-about (see $log/xfce4-about.log)"
python3 -I "$self_dlsym/gen-self-symbols.py" "$about/first.wasm" '[a-z0-9_]+_get_type' "$about/self-symbols.c" \
	> "$about/self-symbols.log" || fail 'gen-self-symbols.py for xfce4-about'
emcc -pthread -O2 -c "$about/self-symbols.c" -o "$about/self-symbols.o"
about_flags=(
	-sPROXY_TO_PTHREAD=1 -sEXIT_RUNTIME=1 -sPTHREAD_POOL_SIZE=8 -Wl,--wrap=exit "${passwd_ldflags[@]}"
	-sSTACK_SIZE=4194304 -sDEFAULT_PTHREAD_STACK_SIZE=1048576
	-sINITIAL_MEMORY=134217728 -sALLOW_MEMORY_GROWTH=1
	-sMODULARIZE=1 -sEXPORT_NAME=createXfce4About -sENVIRONMENT=web,worker
	-sASSERTIONS=0 -O0 --profiling-funcs
	-sEXPORTED_FUNCTIONS=_main,_malloc,_free,_broadway_wasm_client_deliver
	-sEXPORTED_RUNTIME_METHODS=UTF8ToString,HEAPU8,ENV,FS,wasmMemory
	# proc-worker.js starts the pthread workers from the module script
	# (mainScriptUrlOrBlob), which Emscripten reads only when it is listed
	"-sINCOMING_MODULE_JS_API=[arguments,thisProgram,locateFile,mainScriptUrlOrBlob,print,printErr,preRun,onExit,onAbort]"
	--preload-file "$root@/"
)
emcc "${about_objects[@]}" "$work/self-dlfcn.o" "$about/self-symbols.o" "${about_libs[@]}" "${about_flags[@]}" \
	-o "$www/xfce4-about.js" >> "$log/xfce4-about.log" 2>&1 || fail "browser link of xfce4-about (see $log/xfce4-about.log)"
if grep -q 'function signature mismatch' "$log/xfce4-about.log"; then
	grep -A2 'function signature mismatch' "$log/xfce4-about.log" >&2
	fail 'wasm-ld reported a function signature mismatch in xfce4-about'
fi
linked=$(stat -c %s "$www/xfce4-about.wasm")
"$demo/toolchains/emsdk/upstream/bin/wasm-opt" "$www/xfce4-about.wasm" -O2 -g -o "$www/xfce4-about.wasm" \
	>> "$log/xfce4-about.log" 2>&1 || fail 'wasm-opt of xfce4-about.wasm'
echo "PASS linked upstream xfce4-about (libxfce4ui 4.21.9, tarball sha256=$ui_tarball_sha) for a Web Worker in $((SECONDS - begin)) s: $linked bytes, -O2 $(stat -c %s "$www/xfce4-about.wasm") bytes; self dlsym table: $(cat "$about/self-symbols.log")"

# 5. stage the page: broadwayd and broadway.js, the D-Bus bus and xfconfd
# modules, the panel's system xfconf defaults (its own migrate/default.xml,
# which upstream's migrate helper would import), a GTK demo client
cp "$gtk_src/gdk/broadway/broadway.js" "$gtk_src/gdk/broadway/rawinflate.min.js" "$www/"
cp "$gtk_src/COPYING" "$www/COPYING.gtk"
cp "$broadway"/www/broadwayd.{js,wasm} "$broadway"/www/gtk-client.{js,wasm,data} "$www/"
cp "$broadway_src"/www/broadway-socket.js "$broadway_src"/www/broadway-split.js \
	"$broadway_src"/www/gtk-client-worker.js "$www/"
for m in gdbus-wasm-bus xfconfd xfconf-query; do
	cp "$dbus/www/$m.mjs" "$dbus/www/$m.wasm" "$www/"
done
cp "$dbus/www/dbus-wasm-host.mjs" "$www/"
# the process kernel and its worker, and xfce4-session-logout (the "Log Out"
# menu item; without a session manager on the bus it reports that itself)
# proc-kernel.mjs imports kernel-tty.mjs, kernel-fs.mjs and kernel-proc.mjs;
# without them the page module does not load and no process starts
cp "$session_here/www/proc-kernel.mjs" "$session_here/www/kernel-tty.mjs" "$session_here/www/kernel-fs.mjs" \
	"$session_here/www/kernel-proc.mjs" "$session_here/www/proc-worker.js" "$www/"
cp "$session_out"/www/xfce4-session-logout.{js,wasm,data} "$www/"
cp "$work/build/migrate/default.xml" "$www/xfce4-panel-default.xml"
cp "$here"/www/* "$www/"
ls -l "$www" > "$work/www-files.txt"
echo "PASS staged $www"
