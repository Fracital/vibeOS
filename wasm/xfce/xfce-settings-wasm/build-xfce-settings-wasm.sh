#!/usr/bin/env bash
# Build upstream xfce4-settings 4.21.3 (commit aacc6077) for wasm32 and
# stage a browser page that runs the settings dialogs LIVE in the split
# Broadway layout: broadwayd and upstream broadway.js on the page, each
# settings program in its own Web Worker (-sPROXY_TO_PTHREAD, the Broadway
# CLIENT role in pipe mode), the D-Bus session bus and upstream xfconfd from
# wasm/xfce/dbus-wasm as separate modules.
#
# Upstream is configured by its own Meson with one pinned patch
# (wasm/xfce/patches/xfce4-settings-aacc6077-broadway.patch, Meson only): a
# 'broadway' backend option next to x11 and wayland and a
# 'keyboard-settings' option (xkbregistry is not available for wasm32).
# Ninja builds only the programs that need nothing but GLib, GTK, xfconf,
# garcon and libxfce4ui (see docs/XFCE_SETTINGS_WASM.md for the dialogs that
# are skipped and why). Each browser module is relinked from Meson's own
# link command with the browser flags, the vibeOS D-Bus transport,
# dlopen (NULL)/dlsym () on the program itself (wasm/xfce/self-dlsym, for
# GtkBuilder's lazy type lookup), the vibeOS process runtime of
# wasm/xfce/session-wasm (vibeos-proc.o and GLib's patched gspawn-posix.o
# ahead of libglib-2.0.a, -Wl,--wrap=exit, musl's passwd and group lookup)
# and one data package. Every program runs as a process of the session
# port's kernel (proc-kernel.mjs), so the settings manager starts the
# dialogs as new processes.
#
# Runtime proof: node wasm/xfce/xfce-settings-wasm/smoke-xfce-settings.mjs
#
# Inputs (read only): .parity/xfce-gtk3-build (build-gtk3-broadway.sh),
# .parity/xfce-deps (build-xfce-deps.sh), .parity/broadway-wasm
# (broadway-wasm/build-broadway-wasm.sh), .parity/dbus-wasm
# (dbus-wasm/build-dbus-wasm.sh), .parity/xfce-session-wasm/obj and
# wasm/xfce/session-wasm/www/proc-{kernel.mjs,worker.js}
# (session-wasm/build-session-wasm.sh --stage=2).
# Output: .parity/xfce-settings-wasm/www
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
cross="$demo/tooling/emscripten.cross"
settings_checkout="$demo/upstream/xfce4-settings"
settings_tag='xfce4-settings-4.21.3'
settings_commit='aacc6077e924fc0947b906b5a45e1d86526bb6a1'
settings_patch="$repo/wasm/xfce/patches/xfce4-settings-aacc6077-broadway.patch"
settings_patch_sha='e9fb73775478fd379f0ff528caef723e51f000acf734718d89df1a7dd2f4600d'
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
session_obj="$repo/.parity/xfce-session-wasm/obj"
session_src="$repo/wasm/xfce/session-wasm"
# the process runtime objects of the session port: vibeos-proc.o (inbox,
# spawn, wait4, kill, exit wrapper), GLib 2.86.0 gspawn-posix.o with
# session-wasm/patches/glib-2.86.0-gspawn-wasm.patch, vibeos-user.o (the
# uid/gid of every vibeOS process) and musl's passwd and group lookup. Not
# vibeos-proc-poll.o: a GTK program runs main () on a pthread and keeps
# libc's poll ().
proc_objs=(vibeos-proc.o gspawn-posix.o vibeos-user.o musl-passwd-getpw_r.o musl-passwd-getpw_a.o musl-passwd-getpwent_a.o
	musl-passwd-nscd_query.o musl-passwd-getpwent.o musl-passwd-getgr_a.o musl-passwd-getgr_r.o
	musl-passwd-getgrent.o musl-passwd-getgrent_a.o)
passwd_ldflags=(-Wl,--wrap=getpwuid -Wl,--wrap=getpwnam -Wl,--wrap=getpwent)
# with VIBEOS_FILL_FRAME=1 (the page's ?fill=1) the main window of the
# program the page starts fills the frame, undecorated and maximized
# (session-wasm/proc/vibeos-gtk-frame.c, which wraps GTK's init entry
# points); every program links it
frame_src="$session_src/proc/vibeos-gtk-frame.c"
frame_ldflags=(-Wl,--wrap=gtk_init,--wrap=gtk_init_check,--wrap=gtk_init_with_args)
gtk_src="$demo/upstream/gtk3"
font_dir="${XFCE_BROADWAY_FONT_DIR:-/usr/share/fonts/truetype/dejavu}"
work="$repo/.parity/xfce-settings-wasm"
jobs=4
broadway_js_pin='736e9237b8f2a1b3cdc1d2b0d9ff11433f6d452a78ddd6e452acda17477f1064'
rawinflate_pin='eecc22badfd43885c141c4b906ef9cd60bfe56044ffd657e816f1e891fc1bc82'
# host xmllint: upstream's xfsettingsd/meson.build runs it at configure time
# (required: true). The build host has libxml2 but not its tools, so the
# pinned Debian package is extracted under host-tools/, like msgfmt in
# build-xfce-deps.sh.
xmllint_deb='libxml2-utils_2.12.7+dfsg+really2.9.14-2.1+deb13u3_amd64.deb'
xmllint_url="http://deb.debian.org/debian/pool/main/libx/libxml2/$xmllint_deb"
xmllint_sha='cfa40541f9b314491c53b6c63e23ee1a2afa2ac309e6ca379c1081ef2b62e773'
# programs built and shipped as browser modules: Meson target, factory name
programs=(
	'dialogs/xfce4-appearance-settings:createXfceAppearanceSettings'
	'xfce4-settings-manager/xfce4-settings-manager:createXfceSettingsManager'
	'xfce4-settings-editor/xfce4-settings-editor:createXfceSettingsEditor'
	'dialogs/mime-settings/xfce4-mime-settings:createXfceMimeSettings'
	'dialogs/mime-settings/xfce4-mime-helper:createXfceMimeHelper'
)
# GTK themes and icon themes are data from the Debian packages installed on
# the build host; the run prints each package version and index.theme hash
gtk_themes=(Adwaita Adwaita-dark HighContrast)
icon_themes=(Tango HighContrast)
icon_sizes=(16x16 22x22 24x24 32x32)

fail() { echo "FAIL $*" >&2; exit 1; }

for input in "$cross" "$demo/toolchains/emsdk/emsdk_env.sh" "$settings_patch" \
	"$prefix/lib/pkgconfig/garcon-1.pc" "$prefix/lib/pkgconfig/libxfce4kbd-private-3.pc" \
	"$prefix/lib/pkgconfig/libxfce4ui-2.pc" "$prefix/lib/pkgconfig/libxfconf-0.pc" \
	"$gtk_stage/lib/pkgconfig/gtk+-3.0.pc" "$gtk_stage/lib/pkgconfig/gdk-broadway-3.0.pc" \
	"$merged/pkgconfig/glib-2.0.pc" \
	"$broadway/prefix/lib/pkgconfig/vibeos-broadway-wasm-client.pc" \
	"$broadway/www/broadwayd.wasm" \
	"$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" \
	"$dbus/www/gdbus-wasm-bus.wasm" "$dbus/www/xfconfd.wasm" "$dbus/www/xfconf-query.wasm" \
	"$session_src/www/proc-kernel.mjs" "$session_src/www/proc-worker.js" \
	"$session_src/rootfs/etc/passwd" "$session_src/rootfs/etc/group" "$frame_src" \
	"${proc_objs[@]/#/$session_obj/}" \
	"$deps/host-tools/bin/msgfmt" "$deps/pkgconfig-tools/gdk-pixbuf-2.0.pc" \
	"$fc_prefix/etc/fonts/fonts.conf" "$font_dir/DejaVuSans.ttf" "$font_dir/DejaVuSans-Bold.ttf" \
	"$font_dir/DejaVuSansMono.ttf" "$font_dir/DejaVuSerif.ttf" \
	/usr/share/icons/hicolor/index.theme; do
	[[ -s "$input" ]] || fail "missing input $input (run the builds named at the top of this script)"
done
for t in "${gtk_themes[@]}"; do
	[[ -s "/usr/share/themes/$t/gtk-3.0/gtk.css" ]] || fail "missing GTK theme /usr/share/themes/$t (Debian gnome-themes-extra-data)"
done
for t in "${icon_themes[@]}"; do
	[[ -s "/usr/share/icons/$t/index.theme" ]] || fail "missing icon theme /usr/share/icons/$t"
done
printf '%s  %s\n' "$settings_patch_sha" "$settings_patch" | sha256sum --check --status \
	|| fail "patch pin: $settings_patch does not match $settings_patch_sha"
[[ -d "$settings_checkout/.git" ]] \
	|| fail "no xfce4-settings checkout at $settings_checkout (git clone https://gitlab.xfce.org/xfce/xfce4-settings.git)"
git -C "$settings_checkout" cat-file -e "$settings_commit^{commit}" || fail "xfce4-settings commit $settings_commit missing"
[[ "$(git -C "$settings_checkout" rev-parse "$settings_tag^{commit}" 2>/dev/null)" == "$settings_commit" ]] \
	|| fail "tag $settings_tag does not name $settings_commit"
for pin in "$broadway_js_pin  $gtk_src/gdk/broadway/broadway.js" "$rawinflate_pin  $gtk_src/gdk/broadway/rawinflate.min.js"; do
	printf '%s\n' "$pin" | sha256sum --check --status || fail "pin mismatch: ${pin#*  }"
done
echo "PASS pinned inputs: xfce4-settings $settings_commit ($settings_tag), patch sha256=$settings_patch_sha"

mkdir -p "$work/logs" "$work/host-tools/bin"
log="$work/logs"
# a snapshot of the session port's runtime objects (that build may run
# again meanwhile); proc-objects.txt records what was linked
rm -rf -- "$work/proc-obj"
mkdir -p "$work/proc-obj"
cp "${proc_objs[@]/#/$session_obj/}" "$work/proc-obj/"
(cd "$work/proc-obj" && sha256sum "${proc_objs[@]}") > "$work/proc-objects.txt"
passwd_objs=("${proc_objs[@]:3}")
passwd_objs=("${passwd_objs[@]/#/$work/proc-obj/}")
sha256sum "$session_src"/www/proc-kernel.mjs "$session_src"/www/proc-worker.js >> "$work/proc-objects.txt"
echo "INFO process runtime from $session_obj: $(cut -c1-16 "$work/proc-objects.txt" | head -2 | paste -sd' ') (vibeos-proc.o, gspawn-posix.o; all in proc-objects.txt)"
tools="$work/host-tools"
if ! printf '%s  %s\n' "$xmllint_sha" "$tools/$xmllint_deb" | sha256sum --check --status 2>/dev/null; then
	curl -fLsS --retry 2 --max-time 120 "$xmllint_url" -o "$tools/$xmllint_deb"
fi
printf '%s  %s\n' "$xmllint_sha" "$tools/$xmllint_deb" | sha256sum --check --status || fail "pin mismatch: $xmllint_deb"
[[ -x "$tools/xml/usr/bin/xmllint" ]] || dpkg-deb --extract "$tools/$xmllint_deb" "$tools/xml"
ln -sf "$tools/xml/usr/bin/xmllint" "$tools/bin/xmllint"
"$tools/bin/xmllint" --version > /dev/null 2>&1 || fail 'host xmllint does not run'

EMSDK_QUIET=1 source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
export PKG_CONFIG_PATH=''
export PKG_CONFIG_SYSTEM_INCLUDE_PATH=''
export PKG_CONFIG_SYSTEM_LIBRARY_PATH=''
resource_tool="$(PKG_CONFIG_LIBDIR="$tools_pc:$merged/pkgconfig" pkg-config --variable=glib_compile_resources gio-2.0)"
export PATH="$tools/bin:$deps/host-tools/bin:$deps/src/libxfce4util-4.21.0:$(dirname "$resource_tool"):$PATH"
export PKG_CONFIG_LIBDIR="$deps/pkgconfig-tools:$broadway/prefix/lib/pkgconfig:$prefix/lib/pkgconfig:$gtk_stage/lib/pkgconfig:$tools_pc:$merged/pkgconfig"
# xfce-revision.h comes from 'git rev-parse' (Meson vcs_tag); the export
# lives inside the vibeOS checkout, whose HEAD is not xfce4-settings'
export GIT_CEILING_DIRECTORIES="$work"
[[ "$(pkg-config --variable=role vibeos-broadway-wasm-client)" == client ]] || fail 'vibeos-broadway-wasm-client.pc has no client role'
broadway_libs="$(pkg-config --libs --maximum-traverse-depth=2 vibeos-broadway-wasm-client)"

# 1. export the pinned commit and apply the patch
src="$work/src/xfce4-settings-${settings_commit:0:8}"
rm -rf -- "$src" "$work/build"
mkdir -p "$src"
git -C "$settings_checkout" archive "$settings_commit" | tar -x -C "$src"
(cd "$src" && patch -p1 --forward --quiet) < "$settings_patch"
echo "PASS exported xfce4-settings ${settings_commit:0:8} and applied $(basename "$settings_patch")"

# 2. configure and build the chosen programs with Meson. Every program links
# the static archives and GTK (fpcast emulation, wider limit) and the vibeOS
# Broadway host in its CLIENT role (the patched GDK objects).
link_args="-pthread -sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@24 $broadway_libs"
meson setup "$work/build" "$src" \
	--cross-file "$cross" --prefix=/usr --wrap-mode=nofallback \
	-Ddefault_library=static -Dprefer_static=true -Dc_args=-pthread "-Dc_link_args=$link_args" \
	-Dx11=disabled -Dwayland=disabled -Dbroadway=enabled -Dkeyboard-settings=false \
	-Dcolord=disabled -Dupower=disabled -Dsound-settings=false \
	> "$log/setup.log" 2>&1 || { tail -30 "$log/setup.log" >&2; fail 'xfce4-settings meson setup'; }
grep -E 'Run-time dependency (gdk-broadway-3.0|libxfce4ui-2|libxfconf-0|garcon-1|xkbregistry|colord)' "$log/setup.log" \
	| sed 's/^/  meson: /' || true
echo "PASS configured xfce4-settings with -Dbroadway=enabled -Dx11=disabled -Dwayland=disabled -Dkeyboard-settings=false"
targets=()
for p in "${programs[@]}"; do
	targets+=("${p%%:*}.js")
done
begin=$SECONDS
ninja -C "$work/build" -j"$jobs" -d keeprsp "${targets[@]}" > "$log/compile.log" 2>&1 || {
	grep -E '^FAILED|error:|undefined symbol|duplicate symbol' "$log/compile.log" | head -40 >&2
	fail 'xfce4-settings build'
}
echo "PASS built ${#targets[@]} programs with Meson in $((SECONDS - begin)) s: ${targets[*]}"
# the upstream helper .desktop files of Default Applications (their
# X-XFCE-Binaries decide which helpers count as installed)
helper_targets=()
for f in "$src"/dialogs/mime-settings/helpers/*.desktop.in.in; do
	b="${f##*/}"
	helper_targets+=("dialogs/mime-settings/${b%.in.in}")
done
ninja -C "$work/build" -j"$jobs" "${helper_targets[@]}" \
	dialogs/xfce4-appearance-settings.desktop dialogs/mime-settings/xfce4-mime-settings.desktop \
	xfce4-settings-manager/xfce4-settings-manager.desktop xfce4-settings-editor/xfce4-settings-editor.desktop \
	xfsettingsd/libxfsettingsd-gtk-settings-sync.so.p/gtk-settings-module.c.o common/libsettings-common.a \
	>> "$log/compile.log" 2>&1 || fail 'xfce4-settings .desktop files and the GTK settings module object'

# 3. the virtual file system shared by every settings module
www="$work/www"
root="$work/rootfs"
rm -rf -- "$www" "$root"
mkdir -p "$www" "$root"
mkdir -p "$root/etc/fonts" "$root/usr/share/fonts/truetype/dejavu" "$root/etc/xdg/menus" \
	"$root/usr/share/desktop-directories" "$root/usr/share/applications" \
	"$root/usr/share/icons/hicolor" "$root/usr/share/themes" "$root/etc/gtk-3.0" \
	"$root/usr/lib/gtk-3.0/modules" "$root/usr/bin" "$root/tmp" "$root/home/xfce/.config"
cp -rL "$fc_prefix/etc/fonts/." "$root/etc/fonts/"
cp "$font_dir"/DejaVuSans.ttf "$font_dir"/DejaVuSans-Bold.ttf "$font_dir"/DejaVuSansMono.ttf "$font_dir"/DejaVuSerif.ttf \
	"$root/usr/share/fonts/truetype/dejavu/"
# the settings manager's own garcon menu (MENUFILE) and the category
# .directory files it names, from garcon's upstream data
cp "$src/xfce4-settings-manager/xfce-settings-manager.menu" "$root/etc/xdg/menus/"
garcon_src="$deps/src/garcon-4.21.0"
for f in "$garcon_src"/data/xfce/*.desktop.in; do
	b="${f##*/}"
	cp "$f" "$root/usr/share/desktop-directories/${b%.desktop.in}.directory"
done
desktop_files=()
for p in "${programs[@]}"; do
	target="${p%%:*}"
	if [[ -s "$work/build/$target.desktop" ]]; then
		cp "$work/build/$target.desktop" "$root/usr/share/applications/"
		desktop_files+=("${target##*/}.desktop")
	fi
	# /usr/bin holds one descriptor per program of the page's process
	# table (www/xfce-settings-page.js), so g_find_program_in_path ()
	# (garcon hides an entry whose program is missing, Default
	# Applications a helper whose binary is missing) sees exactly the
	# programs a spawn can start
	cat > "$root/usr/bin/${target##*/}" <<DESC
#!/usr/lib/vibeos/wasm-program
# vibeOS program descriptor (build-xfce-settings-wasm.sh): this program is
# the WebAssembly module below, one module instance per process, started
# by proc-kernel.mjs.
module=${target##*/}.js
DESC
	chmod 755 "$root/usr/bin/${target##*/}"
done
[[ "${#desktop_files[@]}" == 4 ]] || fail "expected 4 settings .desktop files, got ${desktop_files[*]}"
# Default Applications: upstream's helper files and helpers.rc, installed
# where upstream installs them (datadir/xfce4/helpers, sysconfdir/xdg/xfce4)
mkdir -p "$root/usr/share/xfce4/helpers" "$root/etc/xdg/xfce4"
for t in "${helper_targets[@]}"; do
	cp "$work/build/$t" "$root/usr/share/xfce4/helpers/"
done
cp "$src/dialogs/mime-settings/helpers/helpers.rc" "$root/etc/xdg/xfce4/helpers.rc"
usable=()
for f in "$root"/usr/share/xfce4/helpers/*.desktop; do
	bins="$(sed -n 's/^X-XFCE-Binaries=//p' "$f")"
	IFS=';' read -ra list <<< "$bins"
	for b in "${list[@]}"; do
		if [[ -n "$b" && -e "$root/usr/bin/$b" ]]; then
			usable+=("${f##*/}")
			break
		fi
	done
done
echo "INFO Default Applications: ${#helper_targets[@]} upstream helper files, ${#usable[@]} with a binary in /usr/bin${usable[*]:+: ${usable[*]}}"
# the user database of the session port (getpwuid () reads it)
cp "$session_src/rootfs/etc/passwd" "$session_src/rootfs/etc/group" "$root/etc/"
# GTK themes (gnome-themes-extra-data: Adwaita and HighContrast import GTK's
# own built-in CSS, Adwaita-dark its dark variant) and icon themes (Tango;
# HighContrast from gnome-accessibility-themes), PNG sizes only: the wasm
# gdk-pixbuf has no SVG loader
for t in "${gtk_themes[@]}"; do
	mkdir -p "$root/usr/share/themes/$t"
	cp -rL "/usr/share/themes/$t/gtk-3.0" "$root/usr/share/themes/$t/"
	[[ -s "/usr/share/themes/$t/index.theme" ]] && cp "/usr/share/themes/$t/index.theme" "$root/usr/share/themes/$t/"
done
icon_note=()
for t in "${icon_themes[@]}"; do
	mkdir -p "$root/usr/share/icons/$t"
	cp "/usr/share/icons/$t/index.theme" "$root/usr/share/icons/$t/"
	for size in "${icon_sizes[@]}"; do
		[[ -d "/usr/share/icons/$t/$size" ]] && cp -rL "/usr/share/icons/$t/$size" "$root/usr/share/icons/$t/"
	done
	pkg="$(dpkg-query -S "/usr/share/icons/$t/index.theme" 2>/dev/null | cut -d: -f1)"
	icon_note+=("$t ($pkg $(dpkg-query -W -f='${Version}' "$pkg" 2>/dev/null), index.theme sha256=$(sha256sum "/usr/share/icons/$t/index.theme" | cut -c1-16)...)")
done
cp /usr/share/icons/hicolor/index.theme "$root/usr/share/icons/hicolor/"
# xfce4-settings' own application icons (the manager and dialog icons)
for size in 16 24 32 48; do
	mkdir -p "$root/usr/share/icons/hicolor/${size}x${size}/apps"
	cp "$src/icons/${size}x${size}"/org.xfce.settings.*.png "$root/usr/share/icons/hicolor/${size}x${size}/apps/"
done
# the GTK settings sync module (upstream xfsettingsd/gtk-settings-module.c)
# is linked into every module below; this descriptor is what GTK's module
# loader finds in GTK_PATH (see gtk-module-dlfcn.c)
# icon caches for exactly the staged files (the host packages' caches name
# sizes and SVGs that are not staged), written by the host
# gtk-update-icon-cache like the GSettings schemas below; without one the
# Icons tab marks the theme as uncached
for t in Tango HighContrast hicolor; do
	gtk-update-icon-cache --force --quiet "$root/usr/share/icons/$t" || fail "gtk-update-icon-cache $t"
done
cat > "$root/usr/lib/gtk-3.0/modules/libxfsettingsd-gtk-settings-sync.so" <<'DESC'
#!vibeos-linked-gtk-module
# vibeOS (build-xfce-settings-wasm.sh): upstream xfce4-settings
# xfsettingsd/gtk-settings-module.c is linked into this program; dlopen () of
# this file returns it (wasm/xfce/xfce-settings-wasm/gtk-module-dlfcn.c).
DESC
cat > "$root/etc/gtk-3.0/settings.ini" <<'INI'
[Settings]
gtk-icon-theme-name=Tango
gtk-font-name=DejaVu Sans 9
INI
mkdir -p "$root/usr/share/glib-2.0/schemas"
cp "$gtk_src"/gtk/org.gtk.Settings.*.gschema.xml "$root/usr/share/glib-2.0/schemas/"
glib-compile-schemas --strict "$root/usr/share/glib-2.0/schemas"
theme_pkg="$(dpkg-query -W -f='${Package} ${Version}' gnome-themes-extra-data 2>/dev/null)"
echo "INFO icon caches for Tango, HighContrast and hicolor written by the host gtk-update-icon-cache ($(dpkg-query -W -f='${Package} ${Version}' gtk-update-icon-cache 2>/dev/null))"
echo "INFO data: ${#desktop_files[@]} settings .desktop files (${desktop_files[*]}), GTK themes ${gtk_themes[*]} ($theme_pkg), icon themes ${icon_note[*]}, $(find "$root/usr/share/icons" -name '*.png' | wc -l) PNG icons"

# the system xsettings channel: upstream xfsettingsd/xsettings.xml, which
# distributions install as /etc/xdg/xfce4/xfconf/xfce-perchannel-xml, with
# one distribution choice: the Adwaita icon theme is SVG and the wasm
# gdk-pixbuf has no SVG loader, so the default icon theme is Tango
sed 's|<property name="IconThemeName" type="string" value="Adwaita"/>|<property name="IconThemeName" type="string" value="Tango"/>|' \
	"$src/xfsettingsd/xsettings.xml" > "$work/xsettings.xml"
[[ "$(diff "$src/xfsettingsd/xsettings.xml" "$work/xsettings.xml" | grep -c '^[<>]')" == 2 ]] || fail 'xsettings.xml: expected exactly one changed line'
xmllint --noout "$work/xsettings.xml"

# 4. the GTK settings sync module and dlopen ()/dlsym (): upstream's module
# source compiled with Meson's own command for its shared_module, minus
# -fPIC, with its two entry points renamed for gtk-module-dlfcn.c
module_obj="xfsettingsd/libxfsettingsd-gtk-settings-sync.so.p/gtk-settings-module.c.o"
module_cmd="$(ninja -C "$work/build" -t commands "$module_obj" | tail -n 1)"
python3 -I - "$module_cmd" "$work/gtk-settings-module.o" > "$work/module-compile.sh" <<'PY'
import shlex, sys
cmd, out = sys.argv[1:]
args = [a for a in shlex.split(cmd) if a != '-fPIC']
i = args.index('-o')
args[i + 1] = out
for drop in ('-MD',):
	if drop in args:
		args.remove(drop)
for opt in ('-MQ', '-MF'):
	if opt in args:
		j = args.index(opt)
		del args[j:j + 2]
args[1:1] = ['-Dgtk_module_init=xfsettingsd_gtk_settings_sync_gtk_module_init',
	'-Dg_module_check_init=xfsettingsd_gtk_settings_sync_g_module_check_init']
print(shlex.join(args))
PY
(cd "$work/build" && bash "$work/module-compile.sh") > "$log/module.log" 2>&1 || { cat "$log/module.log" >&2; fail 'compile gtk-settings-module.c'; }
emcc -pthread -O2 -c "$here/gtk-module-dlfcn.c" -o "$work/gtk-module-dlfcn.o"
# shellcheck disable=SC2046
emcc -pthread -O2 $(pkg-config --cflags gtk+-3.0) -c "$frame_src" -o "$work/vibeos-gtk-frame.o"
echo "PASS compiled upstream xfsettingsd/gtk-settings-module.c (GTK module xfsettingsd-gtk-settings-sync) for static linking, gtk-module-dlfcn.c and vibeos-gtk-frame.c"

# 5. relink each program for a Web Worker from Meson's own link command
self_dlsym="$here/../self-dlsym"
cp "$gtk_src/gdk/broadway/broadway.js" "$gtk_src/gdk/broadway/rawinflate.min.js" "$www/"
for p in "${programs[@]}"; do
	target="${p%%:*}"
	factory="${p#*:}"
	name="${target##*/}"
	link_cmd="$(ninja -C "$work/build" -t commands "$target.js" | tail -n 1)"
	# the self dlsym table needs function names: Meson's own link again,
	# with a name section (these programs export no symbols, unlike
	# xfce4-panel, which links gmodule-export-2.0)
	mkdir -p "$work/names"
	names_cmd="${link_cmd/ -o $target.js / -o $work/names/$name.js --profiling-funcs }"
	[[ "$names_cmd" != "$link_cmd" ]] || fail "unexpected link command for $target.js"
	(cd "$work/build" && eval "$names_cmd") > "$log/$name-names-link.log" 2>&1 \
		|| { tail -20 "$log/$name-names-link.log" >&2; fail "names link of $name"; }
	python3 -I "$self_dlsym/gen-self-symbols.py" "$work/names/$name.wasm" '[a-z0-9_]+_get_type' \
		"$work/$name-self-symbols.c" > "$log/$name-self-symbols.log" || fail "gen-self-symbols.py $name"
	rm -f -- "$work/names/$name.js" "$work/names/$name.wasm"
	emcc -pthread -O2 -c "$work/$name-self-symbols.c" -o "$work/$name-self-symbols.o"
	python3 -I - "$work/build" "$link_cmd" "$www/$name.js" \
		"$work/proc-obj/vibeos-proc.o" "$work/proc-obj/gspawn-posix.o" "$work/proc-obj/vibeos-user.o" \
		"$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" \
		"${passwd_objs[@]}" \
		"$work/gtk-module-dlfcn.o" "$work/$name-self-symbols.o" "$work/gtk-settings-module.o" "common/libsettings-common.a" \
		"$work/vibeos-gtk-frame.o" \
		> "$work/$name-browser-link.sh" <<'PY'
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
		-sPROXY_TO_PTHREAD=1 -sEXIT_RUNTIME=1 -sPTHREAD_POOL_SIZE=8 -Wl,--wrap=exit "${passwd_ldflags[@]}" "${frame_ldflags[@]}"
		-sSTACK_SIZE=4194304 -sDEFAULT_PTHREAD_STACK_SIZE=1048576
		-sINITIAL_MEMORY=268435456 -sALLOW_MEMORY_GROWTH=1
		-sMODULARIZE=1 "-sEXPORT_NAME=$factory" -sENVIRONMENT=web,worker
		-sERROR_ON_UNDEFINED_SYMBOLS=1 -sASSERTIONS=0 -O0 --profiling-funcs
		-sEXPORTED_FUNCTIONS=_main,_malloc,_free,_broadway_wasm_client_deliver
		-sEXPORTED_RUNTIME_METHODS=UTF8ToString,HEAPU8,ENV,FS,wasmMemory
		"-sINCOMING_MODULE_JS_API=[arguments,thisProgram,locateFile,mainScriptUrlOrBlob,print,printErr,preRun,onExit,onAbort]"
		--preload-file "$root@/"
	)
	printf ' %q' "${browser_flags[@]}" >> "$work/$name-browser-link.sh"
	echo >> "$work/$name-browser-link.sh"
	begin=$SECONDS
	(cd "$work/build" && bash "$work/$name-browser-link.sh") > "$log/$name-browser-link.log" 2>&1 || {
		grep -E 'error|undefined symbol|duplicate symbol' "$log/$name-browser-link.log" | head -30 >&2
		fail "browser link of $name"
	}
	linked=$(stat -c %s "$www/$name.wasm")
	# emcc's own -O2 would run --post-emscripten after --fpcast-emu, which
	# breaks validation (docs/XFCE_BROADWAY_BROWSER.md, "Optimized link")
	export BINARYEN_CORES="${BINARYEN_CORES:-4}"
	"$demo/toolchains/emsdk/upstream/bin/wasm-opt" "$www/$name.wasm" -O2 -g -o "$www/$name.wasm" \
		>> "$log/$name-browser-link.log" 2>&1 || fail "wasm-opt of $name.wasm"
	echo "PASS linked $name.wasm for a Web Worker in $((SECONDS - begin)) s: $linked bytes, -O2 $(stat -c %s "$www/$name.wasm") bytes, data package $(stat -c %s "$www/$name.data") bytes; self dlsym table: $(cat "$log/$name-self-symbols.log")"
done

# 6. stage the page: broadwayd and broadway.js, the process kernel and its
# worker, the D-Bus bus, xfconfd and xfconf-query modules, the system
# xsettings channel
cp "$gtk_src/COPYING" "$www/COPYING.gtk"
cp "$src/COPYING" "$www/COPYING.xfce4-settings"
cp "$broadway"/www/broadwayd.{js,wasm} "$www/"
cp "$broadway_src"/www/broadway-socket.js "$broadway_src"/www/broadway-split.js "$www/"
cp "$session_src"/www/proc-kernel.mjs "$session_src"/www/proc-worker.js "$www/"
for m in gdbus-wasm-bus xfconfd xfconf-query; do
	cp "$dbus/www/$m.mjs" "$dbus/www/$m.wasm" "$www/"
done
cp "$dbus/www/dbus-wasm-host.mjs" "$www/"
cp "$work/xsettings.xml" "$www/xsettings-default.xml"
cp "$here"/www/* "$www/"
ls -l "$www" > "$work/www-files.txt"
echo "PASS staged $www ($(du -sh "$www" | cut -f1))"
