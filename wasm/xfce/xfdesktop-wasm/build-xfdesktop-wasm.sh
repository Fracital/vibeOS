#!/usr/bin/env bash
# Build upstream xfdesktop 4.21.1 (commit 37729c47) for wasm32 and stage a
# browser page that runs it LIVE in the split Broadway layout: broadwayd and
# upstream broadway.js on the page, xfdesktop in its own Web Worker
# (-sPROXY_TO_PTHREAD, the Broadway CLIENT role in pipe mode), the D-Bus
# session bus and upstream xfconfd from wasm/xfce/dbus-wasm as separate
# modules.
#
# xfdesktop is a process of the vibeOS process runtime
# (wasm/xfce/session-wasm/proc, docs/XFCE_SESSION_WASM.md): it links
# vibeos-proc.o and GLib's gspawn-posix.c with the wasm spawn patch ahead of
# libglib-2.0.a, musl's passwd lookup, -Wl,--wrap=exit and the getpw*
# wraps, and the page starts it through ProcKernel.spawn () with a program
# table. What xfdesktop launches (xfce_spawn () from garcon's Applications
# menu) becomes another worker process: the GTK demo client, relinked here
# from the broadway-wasm demo object as a process of the same runtime. A
# name outside the table fails with ENOENT.
#
# xfdesktop is built by its own Meson with three pinned patches:
# wasm/xfce/patches/xfdesktop-37729c47-broadway.patch (a 'broadway'
# backend option, and Broadway branches where upstream knows only X11 and
# Wayland: desktop window placement, the icon view container) and
# xfdesktop-37729c47-desktop-folder-error.patch (upstream frees the
# "could not create the desktop folder" error before it emits it, so the
# dialog showed freed memory as its detail) and
# xfdesktop-37729c47-accel-map-save.patch (upstream saved accels.scm on every
# accel map change, about a thousand one-line writes at startup; it is now
# saved once per burst of changes, in one write) and
# xfdesktop-37729c47-settings-broadway-window.patch (xfdesktop-settings
# matched its own window only on X11 and Wayland and aborted on Broadway).
# It runs on
# libxfce4windowing's Broadway backend (monitors, workspaces, the window
# list). The file icon view reads the desktop directory through GIO on the
# module's own file system and needs libyaml (icon positions), which this
# script builds from a pinned tarball into .parity/xfdesktop-wasm/prefix.
#
# Runtime proof: node wasm/xfce/xfdesktop-wasm/smoke-xfdesktop.mjs
#
# Inputs: .parity/xfce-gtk3-build (build-gtk3-broadway.sh),
# .parity/xfce-deps (build-xfce-deps.sh, including the xfce4-session
# diagnostic that provides libxfce4session-client-1), .parity/broadway-wasm
# (broadway-wasm/build-broadway-wasm.sh), .parity/dbus-wasm
# (dbus-wasm/build-dbus-wasm.sh), .parity/xfce-session-wasm/obj and
# wasm/xfce/session-wasm/{www,rootfs} (session-wasm/build-session-wasm.sh,
# stage 2: the process runtime), the xfdesktop checkout in
# xfce-demo/upstream/xfdesktop.
# Output: .parity/xfdesktop-wasm/www (entry: index.html), and the saved
# links that build-vibeos-session-wasm.sh relinks: browser-link.sh
# (xfdesktop) and settings-browser-link.sh (xfdesktop-settings)
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
cross="$demo/tooling/emscripten.cross"
xfd_checkout="$demo/upstream/xfdesktop"
xfd_url='https://gitlab.xfce.org/xfce/xfdesktop.git'
# tag xfdesktop-4.21.1
xfd_commit='37729c473382ac6bd406b5e0742d7558060e7d43'
xfd_patch="$repo/wasm/xfce/patches/xfdesktop-37729c47-broadway.patch"
xfd_patch_sha='740dcbcc376c42336d439e24afd7fcb021586c8a61319c6701adfd430c084250'
xfd_error_patch="$repo/wasm/xfce/patches/xfdesktop-37729c47-desktop-folder-error.patch"
xfd_error_patch_sha='9d29f0127af92cc9ae3be9d80b609593cee543bb0d67aca7086ede3793f1fd54'
xfd_accel_patch="$repo/wasm/xfce/patches/xfdesktop-37729c47-accel-map-save.patch"
xfd_accel_patch_sha='7d9fd429e61a2686992955337aff55a5e357b6f6521ca4ebd3052dbe6cffe8d2'
xfd_window_patch="$repo/wasm/xfce/patches/xfdesktop-37729c47-settings-broadway-window.patch"
xfd_window_patch_sha='5f449eb038a394200b44b5b50341e92e771bfe3989f0eac5100ed86641ef6269'
# the last upstream raster backdrops: xfdesktop removed xfce-stripes.png and
# xfce-verticals.png in 79328611 ("SVG wallpapers with licenses"); this is
# its parent. The wasm gdk-pixbuf has the PNG and GIF loaders only (no SVG,
# no JPEG), so the SVG and JPEG backdrops of 4.21.1 cannot be decoded here.
backdrop_commit='8f5e2cb34f1258344cd3fe13d6b9301867a602d0'
backdrops=(
	'xfce-verticals.png:297ff1bc5ccc5fd028bdb5933e2e30e0250e606ba6e1ad66c6a62e00cfa1f4cd'
	'xfce-stripes.png:9bf1d883de95565749a9950737f4c7dd6356c6d7e9419748cc84b963e4c2018f'
)
yaml_url='https://pyyaml.org/download/libyaml/yaml-0.2.5.tar.gz'
yaml_sha='c642ae9b75fee120b2d96c712538bd2cf283228d2337df2cf2988e3c02678ef4'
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
work="$repo/.parity/xfdesktop-wasm"
session_here="$repo/wasm/xfce/session-wasm"
proc_obj="$repo/.parity/xfce-session-wasm/obj"
# the process runtime, GLib's patched spawn, the uid/gid of every vibeOS
# process (vibeos-user.o) and musl's passwd lookup (build-session-wasm.sh,
# stage 2), linked into every program of this page;
# vibeos-proc-poll.o (the worker poll for programs without GLib) stays out
proc_objects=("$proc_obj/vibeos-proc.o" "$proc_obj/gspawn-posix.o" "$proc_obj/vibeos-user.o")
for f in getpw_r getpw_a getpwent_a nscd_query getpwent getgr_a getgr_r getgrent getgrent_a; do
	proc_objects+=("$proc_obj/musl-passwd-$f.o")
done
# getpwuid (), getpwnam () and getpwent () are musl's renamed to __wrap_*
# (Emscripten's stubs for them are strong definitions)
passwd_ldflags=(-Wl,--wrap=getpwuid -Wl,--wrap=getpwnam -Wl,--wrap=getpwent)
own_prefix="$work/prefix"
jobs=4
broadway_js_pin='736e9237b8f2a1b3cdc1d2b0d9ff11433f6d452a78ddd6e452acda17477f1064'
rawinflate_pin='eecc22badfd43885c141c4b906ef9cd60bfe56044ffd657e816f1e891fc1bc82'
icon_sizes=(16x16 22x22 24x24 32x32)

fail() { echo "FAIL $*" >&2; exit 1; }

for input in "$cross" "$demo/toolchains/emsdk/emsdk_env.sh" "$xfd_patch" "$xfd_error_patch" "$xfd_accel_patch" "$xfd_window_patch" \
	"$prefix/lib/pkgconfig/libxfce4windowing-0.pc" "$prefix/lib/pkgconfig/garcon-gtk3-1.pc" \
	"$prefix/lib/pkgconfig/libxfce4ui-2.pc" "$prefix/lib/pkgconfig/libxfconf-0.pc" \
	"$gtk_stage/lib/pkgconfig/gtk+-3.0.pc" "$merged/pkgconfig/glib-2.0.pc" \
	"$broadway/prefix/lib/pkgconfig/vibeos-broadway-wasm-client.pc" \
	"$broadway/www/broadwayd.wasm" "$broadway/obj/gtk-broadway-demo.o" \
	"${proc_objects[@]}" "$session_here/www/proc-kernel.mjs" "$session_here/www/proc-worker.js" \
	"$session_here/www/kernel-tty.mjs" "$session_here/www/kernel-fs.mjs" \
	"$session_here/rootfs/etc/passwd" "$session_here/rootfs/etc/group" \
	"$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" \
	"$dbus/www/gdbus-wasm-bus.wasm" "$dbus/www/xfconfd.wasm" "$dbus/www/xfconf-query.wasm" \
	"$deps/host-tools/bin/msgfmt" "$deps/pkgconfig-tools/gdk-pixbuf-2.0.pc" \
	"$fc_prefix/etc/fonts/fonts.conf" "$font_dir/DejaVuSans.ttf" "$font_dir/DejaVuSans-Bold.ttf" \
	/usr/share/icons/Tango/index.theme /usr/share/icons/hicolor/index.theme /usr/share/mime/mime.cache; do
	[[ -s "$input" ]] || fail "missing input $input (run the builds named at the top of this script)"
done
printf '%s  %s\n' "$xfd_patch_sha" "$xfd_patch" | sha256sum --check --status \
	|| fail "patch pin: $xfd_patch does not match $xfd_patch_sha"
printf '%s  %s\n' "$xfd_error_patch_sha" "$xfd_error_patch" | sha256sum --check --status \
	|| fail "patch pin: $xfd_error_patch does not match $xfd_error_patch_sha"
printf '%s  %s\n' "$xfd_accel_patch_sha" "$xfd_accel_patch" | sha256sum --check --status \
	|| fail "patch pin: $xfd_accel_patch does not match $xfd_accel_patch_sha"
printf '%s  %s\n' "$xfd_window_patch_sha" "$xfd_window_patch" | sha256sum --check --status \
	|| fail "patch pin: $xfd_window_patch does not match $xfd_window_patch_sha"
if [[ ! -d "$xfd_checkout/.git" ]]; then
	git clone --quiet "$xfd_url" "$xfd_checkout" || fail "git clone $xfd_url"
fi
git -C "$xfd_checkout" cat-file -e "$xfd_commit^{commit}" || fail "xfdesktop commit $xfd_commit missing in $xfd_checkout"
git -C "$xfd_checkout" cat-file -e "$backdrop_commit^{commit}" || fail "xfdesktop commit $backdrop_commit missing in $xfd_checkout"
for pin in "$broadway_js_pin  $gtk_src/gdk/broadway/broadway.js" "$rawinflate_pin  $gtk_src/gdk/broadway/rawinflate.min.js"; do
	printf '%s\n' "$pin" | sha256sum --check --status || fail "pin mismatch: ${pin#*  }"
done
echo "PASS pinned inputs: xfdesktop $xfd_commit (xfdesktop-4.21.1), patches sha256=$xfd_patch_sha $xfd_error_patch_sha $xfd_accel_patch_sha $xfd_window_patch_sha"

mkdir -p "$work/logs" "$work/sources" "$work/src"
log="$work/logs"
EMSDK_QUIET=1 source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
export PKG_CONFIG_PATH=''
export PKG_CONFIG_SYSTEM_INCLUDE_PATH=''
export PKG_CONFIG_SYSTEM_LIBRARY_PATH=''
resource_tool="$(PKG_CONFIG_LIBDIR="$tools_pc:$merged/pkgconfig" pkg-config --variable=glib_compile_resources gio-2.0)"
export PATH="$deps/host-tools/bin:$deps/src/libxfce4util-4.21.0:$(dirname "$resource_tool"):$PATH"
export PKG_CONFIG_LIBDIR="$own_prefix/lib/pkgconfig:$deps/pkgconfig-tools:$broadway/prefix/lib/pkgconfig:$prefix/lib/pkgconfig:$gtk_stage/lib/pkgconfig:$tools_pc:$merged/pkgconfig"

# 1. libyaml 0.2.5 (xfdesktop's icon position store), static, own prefix
tarball="$work/sources/yaml-0.2.5.tar.gz"
[[ -s "$tarball" ]] || curl -fsSL -o "$tarball" "$yaml_url" || fail "download $yaml_url"
printf '%s  %s\n' "$yaml_sha" "$tarball" | sha256sum --check --status || fail "libyaml tarball does not match $yaml_sha"
marker="$own_prefix/.stage-yaml-$yaml_sha"
if [[ ! -e "$marker" ]]; then
	rm -rf -- "$work/src/yaml-0.2.5" "$own_prefix"
	tar -xzf "$tarball" -C "$work/src"
	# its config.sub (2018) knows wasm32 but not the emscripten system name
	(cd "$work/src/yaml-0.2.5" && emconfigure ./configure --host=wasm32-unknown-none --prefix="$own_prefix" \
		--disable-shared --enable-static CFLAGS='-O2 -pthread') > "$log/yaml-configure.log" 2>&1 \
		|| { tail -20 "$log/yaml-configure.log" >&2; fail 'libyaml configure'; }
	(cd "$work/src/yaml-0.2.5" && emmake make -j"$jobs" -C src install && make -C include install && make install-pkgconfigDATA) \
		> "$log/yaml-build.log" 2>&1 || { tail -20 "$log/yaml-build.log" >&2; fail 'libyaml build'; }
	touch "$marker"
fi
[[ "$(pkg-config --modversion yaml-0.1)" == 0.2.5 ]] || fail 'yaml-0.1.pc not found in the own prefix'
echo "PASS libyaml 0.2.5 (sha256 $yaml_sha) static in $own_prefix"

# libxfce4session-client-1 is built by upstream xfce4-session, ported
# separately: prefer an installed copy in the xfce-deps prefix, else the
# library from build-xfce-deps.sh's xfce4-session diagnostic build (the
# same source the live xfce4-panel links)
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

# 2. export the pinned commit and apply the patches
src="$work/src/xfdesktop-${xfd_commit:0:8}"
rm -rf -- "$src" "$work/build" "$work/destdir"
mkdir -p "$src"
git -C "$xfd_checkout" archive "$xfd_commit" | tar -x -C "$src"
(cd "$src" && patch -p1 --forward --quiet) < "$xfd_patch"
(cd "$src" && patch -p1 --forward --quiet) < "$xfd_error_patch" || fail "apply $xfd_error_patch"
(cd "$src" && patch -p1 --forward --quiet) < "$xfd_accel_patch" || fail "apply $xfd_accel_patch"
(cd "$src" && patch -p1 --forward --quiet) < "$xfd_window_patch" || fail "apply $xfd_window_patch"
echo "PASS exported xfdesktop ${xfd_commit:0:8} and applied $(basename "$xfd_patch"), $(basename "$xfd_error_patch"), $(basename "$xfd_accel_patch") and $(basename "$xfd_window_patch")"

# 3. configure and build with Meson. No X11 or Wayland (neither exists for
# this GTK), Broadway on; the desktop menu with garcon; desktop icons with
# file icons (GIO, libyaml); no thunarx, libnotify or GStreamer (not built
# for wasm32). The compiled-in default backdrop is a PNG this gdk-pixbuf
# can decode.
# --profiling-funcs keeps the function names that gen-self-symbols.py reads
# (xfdesktop's buildtype=debugoptimized links without -g)
link_args="-pthread -sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@24 --profiling-funcs $broadway_libs"
meson setup "$work/build" "$src" \
	--cross-file "$cross" --prefix=/usr --wrap-mode=nofallback \
	-Ddefault_library=static -Dprefer_static=true -Dc_args=-pthread "-Dc_link_args=$link_args" \
	-Dx11=disabled -Dwayland=disabled -Dbroadway=enabled \
	-Ddesktop-menu=enabled -Ddesktop-icons=true -Dfile-icons=true \
	-Dthunarx=disabled -Dnotifications=disabled -Dvideo-backdrop=false -Dtests=false \
	-Ddefault-backdrop-filename=backgrounds/xfce/xfce-verticals.png \
	> "$log/setup.log" 2>&1 || { tail -30 "$log/setup.log" >&2; fail 'xfdesktop meson setup'; }
grep -E 'Run-time dependency (gdk-broadway-3.0|libxfce4windowing-0|garcon-gtk3-1|libxfce4session-client-1|yaml-0.1)' "$log/setup.log" \
	| sed 's/^/  meson: /' || true
grep -q -- '-DENABLE_BROADWAY=1' "$work/build/build.ninja" || fail 'ENABLE_BROADWAY not defined'
if grep -q -- '-DENABLE_X11=1\|-DENABLE_WAYLAND=1' "$work/build/build.ninja"; then fail 'X11 or Wayland enabled'; fi
echo "PASS configured xfdesktop with -Dbroadway=enabled -Dx11=disabled -Dwayland=disabled, desktop menu and file icons on"
begin=$SECONDS
ninja -C "$work/build" -j"$jobs" -k 0 > "$log/compile.log" 2>&1 || {
	grep -E '^FAILED|error:|undefined symbol|duplicate symbol' "$log/compile.log" | head -40 >&2
	fail 'xfdesktop build'
}
meson install -C "$work/build" --destdir "$work/destdir" --no-rebuild > "$log/install.log" 2>&1 || fail 'meson install (destdir)'
echo "PASS built xfdesktop and xfdesktop-settings with Meson in $((SECONDS - begin)) s ($(grep -c 'warning:' "$log/compile.log" || true) compiler warnings)"

grep -q 'unused variable .toplevel.' "$log/compile.log" && echo "INFO the one compiler warning is upstream's own: xfdesktop-background-settings.c:1637 'toplevel' is used only in its ENABLE_X11 block"
# 4. the virtual file system, then relink xfdesktop for the browser
www="$work/www"
root="$work/rootfs"
rm -rf -- "$www" "$root"
mkdir -p "$www" "$root"
inst="$work/destdir/usr/share"
mkdir -p "$root/etc/fonts" "$root/usr/share/fonts/truetype/dejavu" "$root/etc/xdg/menus" \
	"$root/usr/share/desktop-directories" "$root/usr/share/applications" "$root/usr/share/xfce4/applications" \
	"$root/usr/share/icons/Tango" "$root/usr/share/icons/hicolor" "$root/usr/share/pixmaps" "$root/etc/xdg/gtk-3.0" \
	"$root/usr/share/backgrounds/xfce" "$root/usr/share/mime" "$root/tmp" "$root/home/xfce/.config" "$root/home/xfce/Desktop"
cp -rL "$fc_prefix/etc/fonts/." "$root/etc/fonts/"
cp "$font_dir/DejaVuSans.ttf" "$font_dir/DejaVuSans-Bold.ttf" "$root/usr/share/fonts/truetype/dejavu/"
# xfdesktop's own installed data: its session .desktop file, pixmaps and
# hicolor PNG icons
cp "$inst/xfce4/applications/xfdesktop.desktop" "$root/usr/share/xfce4/applications/"
cp "$inst/applications/xfdesktop-settings.desktop" "$root/usr/share/applications/"
cp -r "$inst/pixmaps/." "$root/usr/share/pixmaps/"
(cd "$inst/icons/hicolor" && find . -name '*.png' -exec cp --parents {} "$root/usr/share/icons/hicolor/" \;)
# backdrops: the pinned upstream PNGs, read from git, checked by SHA-256
for e in "${backdrops[@]}"; do
	f="${e%%:*}"
	git -C "$xfd_checkout" show "$backdrop_commit:backgrounds/$f" > "$root/usr/share/backgrounds/xfce/$f"
	printf '%s  %s\n' "${e#*:}" "$root/usr/share/backgrounds/xfce/$f" | sha256sum --check --status || fail "backdrop pin: $f"
done
# the garcon applications menu and .desktop files (as in the panel page)
garcon_src="$deps/src/garcon-4.21.0"
cp "$garcon_src/data/xfce/xfce-applications.menu" "$root/etc/xdg/menus/"
for f in "$garcon_src"/data/xfce/*.desktop.in; do
	b="${f##*/}"
	cp "$f" "$root/usr/share/desktop-directories/${b%.desktop.in}.directory"
done
cp "$demo/upstream/xfce4-session/settings/xfce4-session-settings.desktop.in" "$root/usr/share/applications/xfce4-session-settings.desktop"
cp "$demo/upstream/xfce4-session/xfce4-session-logout/xfce4-session-logout.desktop.in" "$root/usr/share/applications/xfce4-session-logout.desktop"
tar -xOf "$deps/sources/libxfce4ui-4.21.9.tar.xz" libxfce4ui-4.21.9/xfce4-about/xfce4-about.desktop.in \
	> "$root/usr/share/applications/xfce4-about.desktop"
cp "$gtk_src/demos/gtk-demo/gtk3-demo.desktop" "$gtk_src/demos/widget-factory/gtk3-widget-factory.desktop" \
	"$gtk_src/demos/icon-browser/gtk3-icon-browser.desktop" "$root/usr/share/applications/"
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
# /usr/bin: one descriptor per program of the process kernel's table
# (www/xfdesktop-page.js), so that PATH lookups (garcon shows a menu item
# only when its Exec program is found, g_find_program_in_path ()) see the
# programs that exist here and no others. GLib's patched spawn hands the
# program name to ProcKernel.spawn (), which starts that module in a new
# worker, or answers ENOENT for a name it has no module for.
mkdir -p "$root/usr/bin"
for prog in xfdesktop:xfdesktop.js gtk-client:gtk-client.js; do
	cat > "$root/usr/bin/${prog%%:*}" <<DESC
#!/usr/lib/vibeos/wasm-program
# vibeOS program descriptor (build-xfdesktop-wasm.sh): this program is the
# WebAssembly module below, one module instance per process.
module=${prog#*:}
DESC
done
# the user database for musl's getpwuid_r () (build-session-wasm.sh):
# g_get_user_name () and g_get_real_name () name the user xfce
cp "$session_here/rootfs/etc/passwd" "$session_here/rootfs/etc/group" "$root/etc/"
# the desktop directory the file icon view shows: real files only
cp "$src/README.md" "$root/home/xfce/Desktop/README.md"
cp "$src/COPYING" "$root/home/xfce/Desktop/COPYING"
mkdir -p "$root/home/xfce/Desktop/Wallpapers"
cp "$root"/usr/share/backgrounds/xfce/*.png "$root/home/xfce/Desktop/Wallpapers/"
cp "$root/usr/share/applications/xfce4-about.desktop" "$root/home/xfce/Desktop/"
# icon themes (data from the build host's Debian packages)
cp /usr/share/icons/Tango/index.theme "$root/usr/share/icons/Tango/"
for size in "${icon_sizes[@]}"; do
	cp -rL "/usr/share/icons/Tango/$size" "$root/usr/share/icons/Tango/"
done
cp /usr/share/icons/hicolor/index.theme "$root/usr/share/icons/hicolor/"
# the shared-mime-info database (GIO's xdgmime reads it for content types
# and generic icons of the file icons); the per-type XML is not needed
for f in mime.cache globs globs2 magic aliases subclasses generic-icons icons types treemagic XMLnamespaces version; do
	[[ -e "/usr/share/mime/$f" ]] && cp "/usr/share/mime/$f" "$root/usr/share/mime/"
done
# GTK reads settings.ini from its compiled-in sysconfdir (a build host path
# that is not in this file system) and from each $XDG_CONFIG_DIRS entry:
# /etc/xdg/gtk-3.0/settings.ini selects the Tango icon theme
cat > "$root/etc/xdg/gtk-3.0/settings.ini" <<'INI'
[Settings]
gtk-icon-theme-name=Tango
gtk-font-name=DejaVu Sans 9
INI
mkdir -p "$root/usr/share/glib-2.0/schemas"
cp "$gtk_src"/gtk/org.gtk.Settings.*.gschema.xml "$root/usr/share/glib-2.0/schemas/"
glib-compile-schemas --strict "$root/usr/share/glib-2.0/schemas"
icons="$(find "$root/usr/share/icons/Tango" -name '*.png' | wc -l)"
echo "INFO data: backdrops ${backdrops[*]%%:*} from xfdesktop $backdrop_commit; $(ls "$root/usr/share/applications" | wc -l) application .desktop files; $icons Tango PNG icons ($(dpkg-query -W -f='${Package} ${Version}' tango-icon-theme 2>/dev/null)); shared-mime-info $(dpkg-query -W -f='${Version}' shared-mime-info 2>/dev/null); Desktop: $(ls "$root/home/xfce/Desktop" | tr '\n' ' '); /usr/bin: $(ls "$root/usr/bin" | tr '\n' ' '); /etc/passwd: $(cut -d: -f1,3,6 "$root/etc/passwd" | paste -sd " ")"

# dlopen (NULL)/dlsym () on the program itself (wasm/xfce/self-dlsym), for
# GtkBuilder's lazy type lookup in the dialogs
self_dlsym="$here/../self-dlsym"
python3 -I "$self_dlsym/gen-self-symbols.py" "$work/build/src/xfdesktop.wasm" '[a-z0-9_]+_get_type' \
	"$work/self-symbols.c" > "$log/self-symbols.log" || fail 'gen-self-symbols.py'
emcc -pthread -O2 -c "$work/self-symbols.c" -o "$work/self-symbols.o"
emcc -pthread -O2 -c "$self_dlsym/self-dlfcn.c" -o "$work/self-dlfcn.o"
echo "INFO self dlsym table: $(cat "$log/self-symbols.log")"

link_cmd="$(ninja -C "$work/build" -t commands src/xfdesktop.js | tail -n 1)"
python3 -I - "$work/build" "$link_cmd" "$www/xfdesktop.js" "$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" \
	"$work/self-dlfcn.o" "$work/self-symbols.o" "${proc_objects[@]}" \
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
	-sPROXY_TO_PTHREAD=1 -sEXIT_RUNTIME=1 -sPTHREAD_POOL_SIZE=8 -Wl,--wrap=exit "${passwd_ldflags[@]}"
	-sSTACK_SIZE=4194304 -sDEFAULT_PTHREAD_STACK_SIZE=1048576
	-sINITIAL_MEMORY=268435456 -sALLOW_MEMORY_GROWTH=1
	-sMODULARIZE=1 -sEXPORT_NAME=createXfdesktop -sENVIRONMENT=web,worker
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
	fail 'browser link of xfdesktop'
}
linked=$(stat -c %s "$www/xfdesktop.wasm")
# emcc's own -O2 would run --post-emscripten after --fpcast-emu, which
# breaks validation (docs/XFCE_BROADWAY_BROWSER.md, "Optimized link")
export BINARYEN_CORES="${BINARYEN_CORES:-4}"
"$demo/toolchains/emsdk/upstream/bin/wasm-opt" "$www/xfdesktop.wasm" -O2 -g -o "$www/xfdesktop.wasm" \
	>> "$log/browser-link.log" 2>&1 || fail 'wasm-opt of xfdesktop.wasm'
echo "PASS linked xfdesktop.wasm for a Web Worker in $((SECONDS - begin)) s: $linked bytes, -O2 $(stat -c %s "$www/xfdesktop.wasm") bytes, data package $(stat -c %s "$www/xfdesktop.data") bytes"

# 4a. xfdesktop-settings (Desktop: Background, Menus, Icons), built by the
# same Meson run, as a program of the vibeOS session: its saved browser
# link, which build-vibeos-session-wasm.sh relinks (relink.py), and its self
# dlsym table (the GtkBuilder types of its dialog). The session links it
# with its own root file system, so this link has no data package.
python3 -I "$self_dlsym/gen-self-symbols.py" "$work/build/settings/xfdesktop-settings.wasm" '[a-z0-9_]+_get_type' \
	"$work/settings-self-symbols.c" > "$log/settings-self-symbols.log" || fail 'gen-self-symbols.py xfdesktop-settings'
emcc -pthread -O2 -c "$work/settings-self-symbols.c" -o "$work/settings-self-symbols.o"
link_cmd="$(ninja -C "$work/build" -t commands settings/xfdesktop-settings.js | tail -n 1)"
python3 -I - "$work/build" "$link_cmd" "$www/xfdesktop-settings.js" "$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" \
	"$work/self-dlfcn.o" "$work/settings-self-symbols.o" "${proc_objects[@]}" \
	> "$work/settings-browser-link.sh" <<'PY'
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
# xfdesktop's browser flags without the data package (the last two)
settings_flags=("${browser_flags[@]:0:${#browser_flags[@]}-2}")
settings_flags=("${settings_flags[@]/#-sEXPORT_NAME=createXfdesktop/-sEXPORT_NAME=createXfdesktopSettings}")
[[ " ${settings_flags[*]} " == *' -sEXPORT_NAME=createXfdesktopSettings '* && " ${settings_flags[*]} " != *' --preload-file '* ]] ||
	fail 'xfdesktop-settings link flags'
printf ' %q' "${settings_flags[@]}" >> "$work/settings-browser-link.sh"
echo >> "$work/settings-browser-link.sh"
sed -i -E 's|/xfce-deps/diagnostic-runs/[^/ ]+/|/xfce-deps/diagnostic/|g' "$work/settings-browser-link.sh"
echo "PASS saved link $work/settings-browser-link.sh (createXfdesktopSettings); self dlsym table: $(cat "$log/settings-self-symbols.log")"

# 4b. the GTK demo client as a process of this page: the broadway-wasm
# demo program (gtk-broadway-demo.o, the object behind its gtk-client.wasm:
# a GtkWindow with an entry, a button and labels; main () ends in
# gtk_main () and returns when the window is destroyed) relinked with the
# process runtime and -sPROXY_TO_PTHREAD, so it runs the Broadway CLIENT
# role in pipe mode like xfdesktop, gets its pid, argv and environment from
# the kernel and reports its exit. Its file system: fonts, the user
# database and GTK's settings.ini.
client_root="$work/gtk-client-rootfs"
rm -rf -- "$client_root"
mkdir -p "$client_root/etc/fonts" "$client_root/usr/share/fonts/truetype/dejavu" "$client_root/etc/xdg/gtk-3.0" \
	"$client_root/tmp" "$client_root/home/xfce"
cp -rL "$fc_prefix/etc/fonts/." "$client_root/etc/fonts/"
cp "$font_dir/DejaVuSans.ttf" "$font_dir/DejaVuSans-Bold.ttf" "$client_root/usr/share/fonts/truetype/dejavu/"
cp "$session_here/rootfs/etc/passwd" "$session_here/rootfs/etc/group" "$client_root/etc/"
cp "$root/etc/xdg/gtk-3.0/settings.ini" "$client_root/etc/xdg/gtk-3.0/"
client_flags=(
	-pthread -sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@24
	-sPROXY_TO_PTHREAD=1 -sEXIT_RUNTIME=1 -sPTHREAD_POOL_SIZE=4 -Wl,--wrap=exit "${passwd_ldflags[@]}"
	-sSTACK_SIZE=4194304 -sDEFAULT_PTHREAD_STACK_SIZE=1048576
	-sINITIAL_MEMORY=134217728 -sALLOW_MEMORY_GROWTH=1
	-sMODULARIZE=1 -sEXPORT_NAME=createGtkClient -sENVIRONMENT=web,worker
	-sERROR_ON_UNDEFINED_SYMBOLS=1 -sASSERTIONS=0 -O0 --profiling-funcs
	-sEXPORTED_FUNCTIONS=_main,_malloc,_free,_broadway_wasm_client_deliver
	-sEXPORTED_RUNTIME_METHODS=UTF8ToString,HEAPU8,ENV,FS,wasmMemory
	"-sINCOMING_MODULE_JS_API=[arguments,thisProgram,locateFile,mainScriptUrlOrBlob,print,printErr,preRun,onExit,onAbort]"
	--preload-file "$client_root@/"
)
begin=$SECONDS
# shellcheck disable=SC2046,SC2086
emcc "$broadway/obj/gtk-broadway-demo.o" "${proc_objects[@]}" $broadway_libs \
	-Wl,--start-group $(pkg-config --libs --static gtk+-3.0) -Wl,--end-group \
	"${client_flags[@]}" -o "$www/gtk-client.js" > "$log/link-gtk-client.log" 2>&1 || {
	grep -E 'error|undefined symbol|duplicate symbol' "$log/link-gtk-client.log" | head -30 >&2
	fail 'link of the gtk-client process'
}
linked=$(stat -c %s "$www/gtk-client.wasm")
"$demo/toolchains/emsdk/upstream/bin/wasm-opt" "$www/gtk-client.wasm" -O2 -g -o "$www/gtk-client.wasm" \
	>> "$log/link-gtk-client.log" 2>&1 || fail 'wasm-opt of gtk-client.wasm'
echo "PASS linked gtk-client.wasm (broadway-wasm gtk-broadway-demo.o sha256=$(sha256sum "$broadway/obj/gtk-broadway-demo.o" | cut -d' ' -f1)) as a process in $((SECONDS - begin)) s: $linked bytes, -O2 $(stat -c %s "$www/gtk-client.wasm") bytes"

# 5. stage the page: broadwayd and broadway.js, the process kernel and its
# worker script (copied unchanged from session-wasm), the D-Bus bus, xfconfd
# and xfconf-query modules, the xfce4-desktop system channel
cp "$gtk_src/gdk/broadway/broadway.js" "$gtk_src/gdk/broadway/rawinflate.min.js" "$www/"
cp "$gtk_src/COPYING" "$www/COPYING.gtk"
cp "$src/COPYING" "$www/COPYING.xfdesktop"
cp "$broadway"/www/broadwayd.{js,wasm} "$www/"
cp "$broadway_src"/www/broadway-socket.js "$broadway_src"/www/broadway-split.js "$www/"
# proc-kernel.mjs imports kernel-tty.mjs and kernel-fs.mjs; without them the
# page module does not load and no process starts
cp "$session_here/www/proc-kernel.mjs" "$session_here/www/kernel-tty.mjs" "$session_here/www/kernel-fs.mjs" \
	"$session_here/www/proc-worker.js" "$www/"
for m in gdbus-wasm-bus xfconfd xfconf-query; do
	cp "$dbus/www/$m.mjs" "$dbus/www/$m.wasm" "$www/"
done
cp "$dbus/www/dbus-wasm-host.mjs" "$www/"
cp "$here"/www/* "$www/"
ls -l "$www" > "$work/www-files.txt"
echo "PASS staged $www (entry index.html)"
