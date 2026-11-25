#!/usr/bin/env bash
# Build upstream Thunar 4.21.7 (commit c5787ce8) for wasm32 and stage a
# browser page that runs it LIVE in the split Broadway layout: broadwayd and
# upstream broadway.js on the page, Thunar in its own Web Worker
# (-sPROXY_TO_PTHREAD, the Broadway CLIENT role in pipe mode), the D-Bus
# session bus and upstream xfconfd from wasm/xfce/dbus-wasm as separate
# modules.
#
# Thunar 4.21.x needs no exo (it was dropped upstream; 4.21.7 asks for
# libxfce4ui >= 4.21.8, which the shared prefix has as 4.21.9) and has no
# windowing backend check: every X11 path is behind ENABLE_X11 and
# GDK_IS_X11_DISPLAY (), so it is configured with -Dx11=disabled. One source
# patch fixes a GLib-CRITICAL (patches/thunar-c5787ce8-fs-type-null.patch,
# see its header). Custom actions (thunar-uca) are part of Thunar itself since
# 4.21. The loadable thunarx plugins thunar-apr, thunar-sbr and
# thunar-wallpaper are compiled from Meson's own commands for their
# shared_module ()s minus -fPIC, with their three entry points renamed, and
# linked into the program; upstream thunarx loads them through its unchanged
# loader (thunarx-provider-factory.c scans /usr/lib/thunarx-3 for *.so and
# g_module_open ()s each), and thunarx-module-dlfcn.c answers dlopen () of
# the descriptor files there with the linked module (see that file).
#
# Runtime proof: node wasm/xfce/thunar-wasm/smoke-thunar.mjs
#
# Inputs (read only): .parity/xfce-gtk3-build (build-gtk3-broadway.sh),
# .parity/xfce-deps (build-xfce-deps.sh), .parity/broadway-wasm
# (broadway-wasm/build-broadway-wasm.sh), .parity/dbus-wasm
# (dbus-wasm/build-dbus-wasm.sh), the Thunar checkout in
# xfce-demo/upstream/thunar (cloned if missing).
# Output: .parity/thunar-wasm/www (entry: index.html)
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
cross="$demo/tooling/emscripten.cross"
thunar_checkout="$demo/upstream/thunar"
thunar_url='https://gitlab.xfce.org/xfce/thunar.git'
thunar_tag='thunar-4.21.7'
thunar_commit='c5787ce863e51cd9baa17c9c4978619c3a7d6e81'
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
work="$repo/.parity/thunar-wasm"
jobs=4
broadway_js_pin='736e9237b8f2a1b3cdc1d2b0d9ff11433f6d452a78ddd6e452acda17477f1064'
rawinflate_pin='eecc22badfd43885c141c4b906ef9cd60bfe56044ffd657e816f1e891fc1bc82'
# host xsltproc: Thunar's top-level meson.build looks it up with
# required: true (it formats the man page, which this build does not
# build). The build host has libxslt1.1 but not the tool, so the pinned
# Debian package is extracted under host-tools/, like xmllint in
# build-xfce-settings-wasm.sh.
xsltproc_deb='xsltproc_1.1.35-1.2+deb13u3_amd64.deb'
xsltproc_url="http://deb.debian.org/debian/pool/main/libx/libxslt/$xsltproc_deb"
xsltproc_sha='0853d3ae8cf51fbb9fddb9a885a6a2f5e9b37dd3bd5320344c14768e54a3c63a'
# thunarx plugins linked into the program: Meson shared_module target
# directory, module file name in /usr/lib/thunarx-3, C prefix of the
# renamed entry points
plugins=(
	'plugins/thunar-apr/thunar-apr.so.p:thunar-apr.so:thunar_apr'
	'plugins/thunar-sbr/thunar-sbr.so.p:thunar-sbr.so:thunar_sbr'
	'plugins/thunar-wallpaper/thunar-wallpaper-plugin.so.p:thunar-wallpaper-plugin.so:thunar_wallpaper'
)
icon_sizes=(16x16 22x22 24x24 32x32)
# GLib's generic signal marshaller calls handlers through libffi's
# ffi_call (); the shared libffi.a (wasm/xfce/build-libffi-wasm.sh, with
# patches/libffi-3.8.1-wasm-fpcast-emu.patch) speaks the thunk ABI of
# function pointer cast emulation, so Thunar links it as it is.
# Binaryen's max-func-params for --fpcast-emu, as in every XFCE link here
fpcast_params=24
# the uid/gid of every vibeOS process and musl's passwd and group lookup
# (session-wasm/build-session-wasm.sh stage 2): Thunar runs as the user of
# session-wasm/rootfs/etc/passwd, so it shows no root warning, and GLib
# answers g_get_user_name () and g_get_home_dir () from that entry
session_here="$repo/wasm/xfce/session-wasm"
session_obj="$repo/.parity/xfce-session-wasm/obj"
user_objs=("$session_obj/vibeos-user.o")
for f in getpw_r getpw_a getpwent_a nscd_query getpwent getgr_a getgr_r getgrent getgrent_a; do
	user_objs+=("$session_obj/musl-passwd-$f.o")
done
passwd_ldflags=(-Wl,--wrap=getpwuid -Wl,--wrap=getpwnam -Wl,--wrap=getpwent)
# with VIBEOS_FILL_FRAME=1 (the page's ?fill=1) Thunar's main window fills
# the frame, undecorated and maximized (session-wasm/proc/vibeos-gtk-frame.c,
# which wraps GTK's init entry points)
frame_src="$session_here/proc/vibeos-gtk-frame.c"
frame_ldflags=(-Wl,--wrap=gtk_init,--wrap=gtk_init_check,--wrap=gtk_init_with_args)
# with VIBEOS_GTK_WM=1 (the page's ?wm=1) vibeOS is the window manager and
# vibeos-gtk-frame.c drops GTK's decorations instead (docs/GTK_WINDOW_MANAGER.md)
# the shared libffi.a this link expects (build-libffi-wasm.sh)
ffi_archive_sha='b3e206f7ba9e449938801ee2587d224d74af50244f5392db47e3b3c27560ff34'
# the one Thunar source patch: a NULL check before g_strstr_len () (see its header)
thunar_patch="$repo/wasm/xfce/patches/thunar-c5787ce8-fs-type-null.patch"
thunar_patch_sha='952c1de6e505058dd511bdd31b8eb60b905a75dfe4772c663acc89c742d79009'

fail() { echo "FAIL $*" >&2; exit 1; }

for input in "$cross" "$demo/toolchains/emsdk/emsdk_env.sh" \
	"$prefix/lib/pkgconfig/libxfce4ui-2.pc" "$prefix/lib/pkgconfig/libxfce4kbd-private-3.pc" \
	"$prefix/lib/pkgconfig/libxfconf-0.pc" "$prefix/lib/pkgconfig/libxfce4util-1.0.pc" \
	"$gtk_stage/lib/pkgconfig/gtk+-3.0.pc" "$merged/pkgconfig/glib-2.0.pc" "$merged/pkgconfig/gio-unix-2.0.pc" \
	"$broadway/prefix/lib/pkgconfig/vibeos-broadway-wasm-client.pc" \
	"$broadway/www/broadwayd.wasm" \
	"$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" \
	"$dbus/www/gdbus-wasm-bus.wasm" "$dbus/www/xfconfd.wasm" "$dbus/www/xfconf-query.wasm" \
	"$deps/host-tools/bin/msgfmt" "$deps/pkgconfig-tools/gdk-pixbuf-2.0.pc" \
	"$fc_prefix/etc/fonts/fonts.conf" "$font_dir/DejaVuSans.ttf" "$font_dir/DejaVuSans-Bold.ttf" \
	"$font_dir/DejaVuSansMono.ttf" \
	/usr/share/icons/Tango/index.theme /usr/share/icons/hicolor/index.theme /usr/share/mime/mime.cache \
	"${user_objs[@]}" "$session_here/rootfs/etc/passwd" "$session_here/rootfs/etc/group" "$frame_src"; do
	[[ -s "$input" ]] || fail "missing input $input (run the builds named at the top of this script)"
done
if [[ ! -d "$thunar_checkout/.git" ]]; then
	git clone --quiet "$thunar_url" "$thunar_checkout" || fail "git clone $thunar_url"
fi
git -C "$thunar_checkout" cat-file -e "$thunar_commit^{commit}" || fail "Thunar commit $thunar_commit missing in $thunar_checkout"
[[ "$(git -C "$thunar_checkout" rev-parse "$thunar_tag^{commit}" 2>/dev/null)" == "$thunar_commit" ]] \
	|| fail "tag $thunar_tag does not name $thunar_commit"
for pin in "$broadway_js_pin  $gtk_src/gdk/broadway/broadway.js" "$rawinflate_pin  $gtk_src/gdk/broadway/rawinflate.min.js"; do
	printf '%s\n' "$pin" | sha256sum --check --status || fail "pin mismatch: ${pin#*  }"
done
printf '%s  %s\n' "$ffi_archive_sha" "$merged/libffi.a" | sha256sum --check --status \
	|| fail "$merged/libffi.a is not the fpcast-emu libffi $ffi_archive_sha (run wasm/xfce/build-libffi-wasm.sh)"
printf '%s  %s\n' "$thunar_patch_sha" "$thunar_patch" | sha256sum --check --status || fail "pin mismatch: $thunar_patch"
echo "PASS pinned inputs: Thunar $thunar_commit ($thunar_tag), patch $(basename "$thunar_patch") $thunar_patch_sha; shared libffi.a $ffi_archive_sha (build-libffi-wasm.sh)"

mkdir -p "$work/logs" "$work/host-tools/bin" "$work/src"
log="$work/logs"
tools="$work/host-tools"
if ! printf '%s  %s\n' "$xsltproc_sha" "$tools/$xsltproc_deb" | sha256sum --check --status 2>/dev/null; then
	curl -fLsS --retry 2 --max-time 120 "$xsltproc_url" -o "$tools/$xsltproc_deb"
fi
printf '%s  %s\n' "$xsltproc_sha" "$tools/$xsltproc_deb" | sha256sum --check --status || fail "pin mismatch: $xsltproc_deb"
[[ -x "$tools/xslt/usr/bin/xsltproc" ]] || dpkg-deb --extract "$tools/$xsltproc_deb" "$tools/xslt"
ln -sf "$tools/xslt/usr/bin/xsltproc" "$tools/bin/xsltproc"
"$tools/bin/xsltproc" --version > /dev/null 2>&1 || fail 'host xsltproc does not run'

EMSDK_QUIET=1 source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
export PKG_CONFIG_PATH=''
export PKG_CONFIG_SYSTEM_INCLUDE_PATH=''
export PKG_CONFIG_SYSTEM_LIBRARY_PATH=''
resource_tool="$(PKG_CONFIG_LIBDIR="$tools_pc:$merged/pkgconfig" pkg-config --variable=glib_compile_resources gio-2.0)"
export PATH="$tools/bin:$deps/host-tools/bin:$(dirname "$resource_tool"):$PATH"
export PKG_CONFIG_LIBDIR="$deps/pkgconfig-tools:$broadway/prefix/lib/pkgconfig:$prefix/lib/pkgconfig:$gtk_stage/lib/pkgconfig:$tools_pc:$merged/pkgconfig"
# xfce-revision.h comes from 'git rev-parse' (Meson vcs_tag); the export
# lives inside the vibeOS checkout, whose HEAD is not Thunar's
export GIT_CEILING_DIRECTORIES="$work"
[[ "$(pkg-config --variable=role vibeos-broadway-wasm-client)" == client ]] || fail 'vibeos-broadway-wasm-client.pc has no client role'
broadway_libs="$(pkg-config --libs --maximum-traverse-depth=2 vibeos-broadway-wasm-client)"

# 1. export the pinned commit
src="$work/src/thunar-${thunar_commit:0:8}"
rm -rf -- "$src" "$work/build" "$work/destdir"
mkdir -p "$src"
git -C "$thunar_checkout" archive "$thunar_commit" | tar -x -C "$src"
(cd "$src" && patch -p1 --forward --quiet) < "$thunar_patch" || fail "apply $thunar_patch"
echo "PASS exported Thunar ${thunar_commit:0:8} and applied $(basename "$thunar_patch")"

# 2. configure and build with Meson. No X11 (this GTK has only Broadway);
# every optional service that needs a system daemon or a library that is
# not built for wasm32 is off: session management (Thunar's code uses it
# only for XSMP restart hints), gudev (volumes), libcanberra, libnotify,
# polkit, VTE, gexiv2, pcre2, thunar-tpa (a panel plugin), introspection.
link_args="-pthread -sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@$fpcast_params $broadway_libs"
meson setup "$work/build" "$src" \
	--cross-file "$cross" --prefix=/usr --wrap-mode=nofallback \
	-Ddefault_library=static -Dprefer_static=true -Dc_args=-pthread "-Dc_link_args=$link_args" \
	-Dx11=disabled -Dsession-management=disabled -Dgio-unix=enabled \
	-Dgudev=disabled -Dlibcanberra=disabled -Dlibnotify=disabled -Dpolkit=disabled \
	-Dterminal=disabled -Dgexiv2=disabled -Dpcre2=disabled -Dintrospection=false -Dgtk-doc=false \
	-Dthunar-apr=enabled -Dthunar-sbr=enabled -Dthunar-wallpaper=enabled -Dthunar-tpa=disabled \
	-Dtests=false \
	> "$log/setup.log" 2>&1 || { tail -30 "$log/setup.log" >&2; fail 'Thunar meson setup'; }
grep -E 'Run-time dependency (gtk\+-3.0|libxfce4ui-2|libxfconf-0|gio-unix-2.0|libxfce4util-1.0)|Program (xsltproc|xdt-gen-visibility)' "$log/setup.log" \
	| sed 's/^/  meson: /' || true
if grep -q -- '-DENABLE_X11=1' "$work/build/build.ninja"; then fail 'X11 enabled'; fi
echo "PASS configured Thunar with -Dx11=disabled -Dgio-unix=enabled, thunar-apr, thunar-sbr and thunar-wallpaper on"

plugin_objs=()
for p in "${plugins[@]}"; do
	dir="${p%%:*}"
	while read -r obj; do
		plugin_objs+=("$obj")
	done < <(ninja -C "$work/build" -t targets all | sed -n "s|^\($dir/[^:]*\.c\.o\): .*|\1|p")
done
[[ ${#plugin_objs[@]} -gt 0 ]] || fail 'no thunarx plugin objects in build.ninja'
begin=$SECONDS
ninja -C "$work/build" -j"$jobs" -d keeprsp thunar/thunar.js thunar/thunar-settings.desktop "${plugin_objs[@]}" \
	> "$log/compile.log" 2>&1 || {
	grep -E '^FAILED|error:|undefined symbol|duplicate symbol' "$log/compile.log" | head -40 >&2
	fail 'Thunar build'
}
echo "PASS built thunar/thunar.js and ${#plugin_objs[@]} plugin objects with Meson in $((SECONDS - begin)) s ($(grep -c 'warning:' "$log/compile.log" || true) compiler warnings)"

# 3. the thunarx plugins: each object again with Meson's own command minus
# -fPIC, the three entry points renamed to <prefix>_thunar_extension_*
mkdir -p "$work/plugins"
plugin_link=()
for p in "${plugins[@]}"; do
	dir="${p%%:*}"
	rest="${p#*:}"
	cprefix="${rest#*:}"
	for obj in "${plugin_objs[@]}"; do
		[[ "$obj" == "$dir/"* ]] || continue
		out="$work/plugins/$cprefix-$(basename "$obj")"
		cmd="$(ninja -C "$work/build" -t commands "$obj" | tail -n 1)"
		python3 -I - "$cmd" "$out" "$cprefix" > "$work/plugins/compile.sh" <<'PY'
import shlex, sys
cmd, out, prefix = sys.argv[1:]
args = [a for a in shlex.split(cmd) if a not in ('-fPIC', '-MD')]
for opt in ('-MQ', '-MF'):
	if opt in args:
		j = args.index(opt)
		del args[j:j + 2]
i = args.index('-o')
args[i + 1] = out
args[1:1] = ['-D%s=%s_%s' % (n, prefix, n) for n in
	('thunar_extension_initialize', 'thunar_extension_shutdown', 'thunar_extension_list_types')]
print(shlex.join(args))
PY
		(cd "$work/build" && bash "$work/plugins/compile.sh") >> "$log/plugins.log" 2>&1 \
			|| { tail -20 "$log/plugins.log" >&2; fail "compile $obj"; }
		plugin_link+=("$out")
	done
done
emcc -pthread -O2 -c "$here/thunarx-module-dlfcn.c" -o "$work/thunarx-module-dlfcn.o"
# shellcheck disable=SC2046
emcc -pthread -O2 $(pkg-config --cflags gtk+-3.0) -c "$frame_src" -o "$work/vibeos-gtk-frame.o"
echo "PASS compiled ${#plugin_link[@]} thunarx plugin objects (thunar-apr, thunar-sbr, thunar-wallpaper) for static linking, thunarx-module-dlfcn.c and vibeos-gtk-frame.c"

meson install -C "$work/build" --destdir "$work/destdir" --no-rebuild --skip-subprojects \
	--tags runtime,i18n > "$log/install.log" 2>&1 || true

# 4. the virtual file system of the Thunar module
www="$work/www"
root="$work/rootfs"
rm -rf -- "$www" "$root"
mkdir -p "$www" "$root"
mkdir -p "$root/etc/fonts" "$root/usr/share/fonts/truetype/dejavu" "$root/usr/share/applications" \
	"$root/usr/share/icons/Tango" "$root/usr/share/icons/hicolor" "$root/etc/xdg/gtk-3.0" "$root/etc/xdg/Thunar" \
	"$root/usr/share/mime" "$root/usr/lib/thunarx-3" "$root/usr/bin" "$root/tmp" "$root/home/xfce/.config"
cp -rL "$fc_prefix/etc/fonts/." "$root/etc/fonts/"
cp "$font_dir/DejaVuSans.ttf" "$font_dir/DejaVuSans-Bold.ttf" "$font_dir/DejaVuSansMono.ttf" "$root/usr/share/fonts/truetype/dejavu/"
# Thunar's own data: the .desktop files, its custom actions defaults
# (uca.xml, read by the built-in thunar-uca) and its hicolor PNG icons
cp "$work/build/thunar/thunar-settings.desktop" "$root/usr/share/applications/" 2>/dev/null || true
for f in thunar.desktop.in thunar-bulk-rename.desktop.in; do
	[[ -e "$src/$f" ]] && cp "$src/$f" "$root/usr/share/applications/${f%.in}"
done
[[ -e "$src/thunar-uca/uca.xml.in" ]] && cp "$src/thunar-uca/uca.xml.in" "$root/etc/xdg/Thunar/uca.xml"
# the system default of Thunar's xfconf channel, where distributions put
# one: no thumbnails (Thunar's own preference, Preferences > Display >
# Show thumbnails: Never). Thumbnails come from a tumbler service
# (org.freedesktop.thumbnails.Thumbnailer1) on the session bus, which this
# platform does not have; with the default "Local files only" every folder
# Thunar opens asks for it again and logs "Thumbnailer Proxy Failed" and
# "Failed to retrieve supported types" (docs/NATIVE_INTEGRATION.md,
# "Warnings"). xfconfd reads it from XDG_CONFIG_DIRS (the session's
# xfconfd shares this root file system; a user's own setting wins).
mkdir -p "$root/etc/xdg/xfce4/xfconf/xfce-perchannel-xml"
cat > "$root/etc/xdg/xfce4/xfconf/xfce-perchannel-xml/thunar.xml" <<'XML'
<?xml version="1.0" encoding="UTF-8"?>

<channel name="thunar" version="1.0">
  <property name="misc-thumbnail-mode" type="string" value="THUNAR_THUMBNAIL_MODE_NEVER"/>
</channel>
XML
# where icons/meson.build installs them: org.xfce.thunar in NxN/apps, the
# stock folder icons in NxN/stock/navigation (GTK only searches the
# directories index.theme lists, so hicolor/NxN/NAME.png is never found)
for f in "$src"/icons/*x*/*.png; do
	size="$(basename "$(dirname "$f")")"
	case "$(basename "$f")" in
	stock_*) context=stock/navigation ;;
	*) context=apps ;;
	esac
	mkdir -p "$root/usr/share/icons/hicolor/$size/$context"
	cp "$f" "$root/usr/share/icons/hicolor/$size/$context/"
done
# the thunarx plugin descriptors (thunarx-module-dlfcn.c)
for p in "${plugins[@]}"; do
	rest="${p#*:}"
	cat > "$root/usr/lib/thunarx-3/${rest%%:*}" <<'DESC'
#!vibeos-linked-thunarx-module
# vibeOS (build-thunar-wasm.sh): this upstream thunarx plugin is linked into
# the Thunar program; dlopen () of this file returns it
# (wasm/xfce/thunar-wasm/thunarx-module-dlfcn.c).
DESC
done
for prog in thunar:thunar.js xfconf-query:xfconf-query.mjs; do
	cat > "$root/usr/bin/${prog%%:*}" <<DESC
#!/usr/lib/vibeos/wasm-program
# vibeOS program descriptor (build-thunar-wasm.sh): this program is the
# WebAssembly module below, one module instance per process.
module=${prog#*:}
DESC
done
# the user database: musl's getpwuid_r () reads it (user_objs)
cp "$session_here/rootfs/etc/passwd" "$session_here/rootfs/etc/group" "$root/etc/"
# the home directory Thunar opens: XDG user directories and real files only
home="$root/home/xfce"
mkdir -p "$home/Desktop" "$home/Documents" "$home/Downloads" "$home/Music" "$home/Pictures" "$home/Templates" "$home/Videos"
cp "$src/README.md" "$home/README.md"
cp "$src/COPYING" "$home/Documents/COPYING"
cp "$src/NEWS" "$home/Documents/NEWS"
cp "$src/AUTHORS" "$home/Documents/AUTHORS"
cp /usr/share/icons/Tango/32x32/places/user-home.png "$home/Pictures/user-home.png"
cp /usr/share/icons/Tango/32x32/apps/system-file-manager.png "$home/Pictures/system-file-manager.png"
cat > "$home/.config/user-dirs.dirs" <<'DIRS'
XDG_DESKTOP_DIR="$HOME/Desktop"
XDG_DOCUMENTS_DIR="$HOME/Documents"
XDG_DOWNLOAD_DIR="$HOME/Downloads"
XDG_MUSIC_DIR="$HOME/Music"
XDG_PICTURES_DIR="$HOME/Pictures"
XDG_TEMPLATES_DIR="$HOME/Templates"
XDG_VIDEOS_DIR="$HOME/Videos"
XDG_PUBLICSHARE_DIR="$HOME"
DIRS
# icon themes (data from the build host's Debian packages), PNG sizes only:
# the wasm gdk-pixbuf has no SVG loader
cp /usr/share/icons/Tango/index.theme "$root/usr/share/icons/Tango/"
for size in "${icon_sizes[@]}"; do
	cp -rL "/usr/share/icons/Tango/$size" "$root/usr/share/icons/Tango/"
done
cp /usr/share/icons/hicolor/index.theme "$root/usr/share/icons/hicolor/"
for t in Tango hicolor; do
	gtk-update-icon-cache --force --quiet "$root/usr/share/icons/$t" || fail "gtk-update-icon-cache $t"
done
# the shared-mime-info database (content types and generic icons) and its
# per-type XML files, from which GIO's xdgmime reads the descriptions Thunar
# shows ("Folder", "Markdown document")
for f in mime.cache globs globs2 magic aliases subclasses generic-icons icons types treemagic XMLnamespaces version; do
	[[ -e "/usr/share/mime/$f" ]] && cp "/usr/share/mime/$f" "$root/usr/share/mime/"
done
for d in /usr/share/mime/*/; do
	d="${d%/}"
	[[ "${d##*/}" == packages ]] && continue
	cp -r "$d" "$root/usr/share/mime/"
done
cat > "$root/etc/xdg/gtk-3.0/settings.ini" <<'INI'
[Settings]
gtk-icon-theme-name=Tango
gtk-font-name=DejaVu Sans 9
INI
mkdir -p "$root/usr/share/glib-2.0/schemas"
cp "$gtk_src"/gtk/org.gtk.Settings.*.gschema.xml "$root/usr/share/glib-2.0/schemas/"
glib-compile-schemas --strict "$root/usr/share/glib-2.0/schemas"
echo "INFO data: $(find "$root/usr/share/icons/Tango" -name '*.png' | wc -l) Tango PNG icons ($(dpkg-query -W -f='${Package} ${Version}' tango-icon-theme 2>/dev/null)); shared-mime-info $(dpkg-query -W -f='${Version}' shared-mime-info 2>/dev/null); home: $(cd "$home" && find . -mindepth 1 -not -path './.config*' | sort | tr '\n' ' ')"

# 5. relink Thunar for a Web Worker from Meson's own link command
self_dlsym="$here/../self-dlsym"
link_cmd="$(ninja -C "$work/build" -t commands thunar/thunar.js | tail -n 1)"
mkdir -p "$work/names"
names_cmd="${link_cmd/ -o thunar\/thunar.js / -o $work/names/thunar.js --profiling-funcs }"
[[ "$names_cmd" != "$link_cmd" ]] || fail 'unexpected link command for thunar/thunar.js'
(cd "$work/build" && eval "$names_cmd") > "$log/names-link.log" 2>&1 \
	|| { tail -20 "$log/names-link.log" >&2; fail 'names link of thunar'; }
python3 -I "$self_dlsym/gen-self-symbols.py" "$work/names/thunar.wasm" '[a-z0-9_]+_get_type' \
	"$work/self-symbols.c" > "$log/self-symbols.log" || fail 'gen-self-symbols.py'
rm -rf -- "$work/names"
emcc -pthread -O2 -c "$work/self-symbols.c" -o "$work/self-symbols.o"
python3 -I - "$work/build" "$link_cmd" "$www/thunar.js" "$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" \
	"${user_objs[@]}" "$work/thunarx-module-dlfcn.o" "$work/vibeos-gtk-frame.o" "$work/self-symbols.o" "${plugin_link[@]}" \
	> "$work/browser-link.sh" <<'PY'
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
browser_flags=(
	-sPROXY_TO_PTHREAD=1 -sEXIT_RUNTIME=1 -sPTHREAD_POOL_SIZE=12 "${passwd_ldflags[@]}" "${frame_ldflags[@]}"
	-sSTACK_SIZE=4194304 -sDEFAULT_PTHREAD_STACK_SIZE=1048576
	-sINITIAL_MEMORY=268435456 -sALLOW_MEMORY_GROWTH=1
	-sMODULARIZE=1 -sEXPORT_NAME=createThunar -sENVIRONMENT=web,worker
	-sERROR_ON_UNDEFINED_SYMBOLS=1 -sASSERTIONS=0 -O0 --profiling-funcs
	-sEXPORTED_FUNCTIONS=_main,_malloc,_free,_broadway_wasm_client_deliver,_gdbus_wasm_fd_write,_gdbus_wasm_fd_close,_gdbus_wasm_raise
	-sEXPORTED_RUNTIME_METHODS=UTF8ToString,HEAPU8,ENV,FS,wasmMemory
	--preload-file "$root@/"
)
printf ' %q' "${browser_flags[@]}" >> "$work/browser-link.sh"
echo >> "$work/browser-link.sh"
begin=$SECONDS
(cd "$work/build" && bash "$work/browser-link.sh") > "$log/browser-link.log" 2>&1 || {
	grep -E 'error|undefined symbol|duplicate symbol' "$log/browser-link.log" | head -30 >&2
	fail 'browser link of thunar'
}
linked=$(stat -c %s "$www/thunar.wasm")
grep -q 'fpcast_params && func.length === fpcast_params' "$www/thunar.js" || fail 'thunar.js does not contain the patched ffi_call_js ()'
# emcc's own -O2 would run --post-emscripten after --fpcast-emu, which
# breaks validation (docs/XFCE_BROADWAY_BROWSER.md, "Optimized link")
export BINARYEN_CORES="${BINARYEN_CORES:-4}"
"$demo/toolchains/emsdk/upstream/bin/wasm-opt" "$www/thunar.wasm" -O2 -g -o "$www/thunar.wasm" \
	>> "$log/browser-link.log" 2>&1 || fail 'wasm-opt of thunar.wasm'
echo "PASS linked thunar.wasm for a Web Worker in $((SECONDS - begin)) s: $linked bytes, -O2 $(stat -c %s "$www/thunar.wasm") bytes, data package $(stat -c %s "$www/thunar.data") bytes; self dlsym table: $(cat "$log/self-symbols.log")"

# 6. stage the page: broadwayd and broadway.js, the D-Bus bus, xfconfd and
# xfconf-query modules
cp "$gtk_src/gdk/broadway/broadway.js" "$gtk_src/gdk/broadway/rawinflate.min.js" "$www/"
cp "$gtk_src/COPYING" "$www/COPYING.gtk"
cp "$src/COPYING" "$www/COPYING.thunar"
# libthunarx and the thunarx plugins are LGPL; libffi (linked by every
# GLib program) is MIT
cp "$src/COPYING.LIB" "$www/COPYING.LIB.thunarx"
git -C "$demo/upstream/libffi" show de7afe7aa9e8ab7ac36429428a7222caae1e7988:LICENSE > "$www/LICENSE.libffi"
cp "$broadway"/www/broadwayd.{js,wasm} "$www/"
cp "$broadway_src"/www/broadway-socket.js "$broadway_src"/www/broadway-split.js "$www/"
for m in gdbus-wasm-bus xfconfd xfconf-query; do
	cp "$dbus/www/$m.mjs" "$dbus/www/$m.wasm" "$www/"
done
cp "$dbus/www/dbus-wasm-host.mjs" "$www/"
cp "$here"/www/* "$www/"
ls -l "$www" > "$work/www-files.txt"
echo "PASS staged $www ($(du -sh "$www" | cut -f1), entry index.html)"
