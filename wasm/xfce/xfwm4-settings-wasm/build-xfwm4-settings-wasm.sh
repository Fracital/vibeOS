#!/usr/bin/env bash
# Build the xfwm4 4.20.0 settings dialogs for wasm32: xfwm4-settings
# (Window Manager: Style, Keyboard, Focus, Advanced), xfwm4-tweaks-settings
# (Window Manager Tweaks: Cycling, Focus, Accessibility, Workspaces,
# Placement, Compositor) and xfwm4-workspace-settings (Workspaces: General,
# Margins). They run as processes of the vibeOS session
# (wasm/xfce/vibeos-session-wasm, docs/XFWM4_SETTINGS.md), where the HTML
# window manager reads the xfwm4 channel they write.
#
# Upstream is the release tarball, pinned by SHA-256, with one pinned patch
# (wasm/xfce/patches/xfwm4-4.20.0-broadway.patch: X11-only calls behind
# GDK_WINDOWING_X11, the workspace count from xfconf where libwnck is
# X11-only). xfwm4 4.20.0 builds with autotools and its configure requires
# the window manager's X11 libraries, so wasm/xfce/xfwm4-settings-wasm/meson.build
# builds the three programs as settings-dialogs/Makefile.am defines them.
#
# The output is what build-vibeos-session-wasm.sh relinks (relink.py): the
# Meson build, one saved browser link per program (NAME-browser-link.sh,
# the format of build-xfce-settings-wasm.sh), the self dlsym table of each
# program and a root file system tree (rootfs/: the .desktop files, icons,
# the xfwm4 theme directories the Style tab lists and libxfce4ui's default
# keyboard shortcuts channel). With --link the saved links are also run, as
# a check that each program links on its own.
#
# Inputs (read only): .parity/xfce-gtk3-build (build-gtk3-broadway.sh),
# .parity/xfce-deps (build-xfce-deps.sh), .parity/broadway-wasm,
# .parity/dbus-wasm, .parity/xfce-session-wasm/obj (session-wasm stage 2)
# and .parity/xfce-settings-wasm (the GTK settings sync module objects of
# build-xfce-settings-wasm.sh).
# Output: .parity/xfwm4-settings-wasm
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
cross="$demo/tooling/emscripten.cross"
tarball_url='https://archive.xfce.org/src/xfce/xfwm4/4.20/xfwm4-4.20.0.tar.bz2'
tarball_sha='a58b63e49397aa0d8d1dcf0636be93c8bb5926779aef5165e0852890190dcf06'
patch_file="$repo/wasm/xfce/patches/xfwm4-4.20.0-broadway.patch"
patch_sha='12f6c6d0536f5c279d4dfe00051f74cf9f946f2f5e9b94ad9fd5b9cfc9aed3fb'
parity="$repo/.parity"
deps="$parity/xfce-deps"
prefix="$deps/prefix"
gtk3="$parity/xfce-gtk3-build"
merged="$gtk3/merged-prefix/lib"
broadway="$parity/broadway-wasm"
dbus="$parity/dbus-wasm"
settings="$parity/xfce-settings-wasm"
session_obj="$parity/xfce-session-wasm/obj"
session_src="$repo/wasm/xfce/session-wasm"
libxfce4ui_src="$deps/src/libxfce4ui-4.21.9"
work="$parity/xfwm4-settings-wasm"
jobs=4
link_programs=0
for arg in "$@"; do
	case "$arg" in
	--link) link_programs=1 ;;
	*)
		echo 'Usage: build-xfwm4-settings-wasm.sh [--link]' >&2
		exit 2
		;;
	esac
done
# Meson target: browser factory name
programs=(
	'xfwm4-settings:createXfwm4Settings'
	'xfwm4-tweaks-settings:createXfwm4TweaksSettings'
	'xfwm4-workspace-settings:createXfwm4WorkspaceSettings'
)
desktop_files=(xfce-wm-settings xfce-wmtweaks-settings xfce-workspaces-settings)
# the process runtime of the session port, as build-xfce-settings-wasm.sh
# links it (relink.py swaps these for the session's own by name)
proc_objs=(vibeos-proc.o gspawn-posix.o vibeos-user.o musl-passwd-getpw_r.o musl-passwd-getpw_a.o musl-passwd-getpwent_a.o
	musl-passwd-nscd_query.o musl-passwd-getpwent.o musl-passwd-getgr_a.o musl-passwd-getgr_r.o
	musl-passwd-getgrent.o musl-passwd-getgrent_a.o)
passwd_ldflags=(-Wl,--wrap=getpwuid -Wl,--wrap=getpwnam -Wl,--wrap=getpwent)
frame_ldflags=(-Wl,--wrap=gtk_init,--wrap=gtk_init_check,--wrap=gtk_init_with_args)
# the xfwm4 themes the Style tab lists: the HTML window manager's themes
# (src/dom/xfwmTheme.ts). The Arc themes are the vendored themes/arc/xfwm4
# directories; Default, Dark and Light are vibeOS CSS themes, whose themerc
# sets no button layout or title alignment of its own.
arc_themes=('Arc:light' 'Arc-Dark:dark' 'Arc-Darker:dark' 'Arc-Lighter:light')
css_themes=(Default Dark Light)

fail() { echo "FAIL $*" >&2; exit 1; }

for input in "$cross" "$demo/toolchains/emsdk/emsdk_env.sh" "$patch_file" "$here/meson.build" \
	"$prefix/lib/pkgconfig/libxfce4kbd-private-3.pc" "$prefix/lib/pkgconfig/libxfce4ui-2.pc" \
	"$prefix/lib/pkgconfig/libxfconf-0.pc" "$deps/gtk-stage/lib/pkgconfig/gtk+-3.0.pc" \
	"$merged/pkgconfig/glib-2.0.pc" "$broadway/prefix/lib/pkgconfig/vibeos-broadway-wasm-client.pc" \
	"$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" \
	"$settings/gtk-module-dlfcn.o" "$settings/gtk-settings-module.o" "$settings/build/common/libsettings-common.a" \
	"$settings/vibeos-gtk-frame.o" "${proc_objs[@]/#/$session_obj/}" \
	"$deps/host-tools/bin/msgfmt" "$libxfce4ui_src/libxfce4kbd-private/xfce4-keyboard-shortcuts.xml" \
	"$repo/themes/arc/xfwm4/light/themerc" "$repo/themes/arc/xfwm4/dark/themerc"; do
	[[ -s "$input" ]] || fail "missing input $input (run the builds named at the top of this script)"
done
printf '%s  %s\n' "$patch_sha" "$patch_file" | sha256sum --check --status ||
	fail "patch pin: $patch_file does not match $patch_sha"

mkdir -p "$work/dl" "$work/logs"
log="$work/logs"
tarball="$work/dl/xfwm4-4.20.0.tar.bz2"
if ! printf '%s  %s\n' "$tarball_sha" "$tarball" | sha256sum --check --status 2>/dev/null; then
	curl -fLsS --retry 2 --max-time 300 "$tarball_url" -o "$tarball"
fi
printf '%s  %s\n' "$tarball_sha" "$tarball" | sha256sum --check --status || fail "pin mismatch: $tarball"
echo "PASS pinned inputs: xfwm4-4.20.0.tar.bz2 sha256=$tarball_sha, patch sha256=$patch_sha"

EMSDK_QUIET=1 source "$demo/toolchains/emsdk/emsdk_env.sh" > /dev/null
export BINARYEN_CORES="${BINARYEN_CORES:-4}"
export PKG_CONFIG_PATH='' PKG_CONFIG_SYSTEM_INCLUDE_PATH='' PKG_CONFIG_SYSTEM_LIBRARY_PATH=''
export PKG_CONFIG_LIBDIR="$deps/pkgconfig-tools:$broadway/prefix/lib/pkgconfig:$prefix/lib/pkgconfig:$deps/gtk-stage/lib/pkgconfig:$gtk3/pkgconfig-tools:$merged/pkgconfig"
export PATH="$deps/host-tools/bin:$PATH"
broadway_libs="$(pkg-config --libs --maximum-traverse-depth=2 vibeos-broadway-wasm-client)"

# 1. the release tarball, the patch and the Meson file
src="$work/src/xfwm4-4.20.0"
rm -rf -- "$work/src" "$work/build"
mkdir -p "$work/src"
tar -xjf "$tarball" -C "$work/src"
(cd "$src" && patch -p1 --forward --quiet) < "$patch_file"
cp "$here/meson.build" "$src/meson.build"
for f in xfwm4-dialog_ui.h xfwm4-tweaks-dialog_ui.h xfwm4-workspace-dialog_ui.h workspace-resource.c workspace-resource.h; do
	[[ -s "$src/settings-dialogs/$f" ]] || fail "the release tarball has no settings-dialogs/$f"
done
echo "PASS extracted xfwm4-4.20.0 and applied $(basename "$patch_file")"

# 2. configure and build with Meson. Every program links the static
# archives and GTK (fpcast emulation, wider limit) and the vibeOS Broadway
# host in its CLIENT role, as build-xfce-settings-wasm.sh does.
link_args="-pthread -sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@24 $broadway_libs"
meson setup "$work/build" "$src" \
	--cross-file "$cross" --prefix=/usr --wrap-mode=nofallback \
	-Ddefault_library=static -Dprefer_static=true -Dc_args=-pthread "-Dc_link_args=$link_args" \
	> "$log/setup.log" 2>&1 || { tail -30 "$log/setup.log" >&2; fail 'xfwm4 meson setup'; }
targets=()
for p in "${programs[@]}"; do targets+=("${p%%:*}.js"); done
begin=$SECONDS
ninja -C "$work/build" -j"$jobs" -d keeprsp "${targets[@]}" > "$log/compile.log" 2>&1 || {
	grep -E '^FAILED|error:|undefined symbol|duplicate symbol' "$log/compile.log" | head -40 >&2
	fail 'xfwm4 settings build'
}
warnings="$(grep -c 'warning:' "$log/compile.log" || true)"
echo "PASS built ${targets[*]} with Meson in $((SECONDS - begin)) s ($warnings compiler warnings, $log/compile.log)"

# 3. the root file system tree the session merges (rootfs.py union)
root="$work/rootfs"
rm -rf -- "$root"
mkdir -p "$root/usr/share/applications" "$root/etc/xdg/xfce4/xfconf/xfce-perchannel-xml"
for d in "${desktop_files[@]}"; do
	msgfmt --desktop --template "$src/settings-dialogs/$d.desktop.in" -d "$src/po" -o "$root/usr/share/applications/$d.desktop" ||
		fail "msgfmt $d.desktop"
	grep -q '^Categories=.*X-XFCE-SettingsDialog;' "$root/usr/share/applications/$d.desktop" ||
		fail "$d.desktop is not an X-XFCE-SettingsDialog"
done
# icons/*/Makefile.am: the application icons in hicolor apps (16, 48 and
# 128 px; 48 px also xfwm4-default.png) and the window button icons of the
# Style tab in hicolor/22x22/actions. The scalable SVGs are not staged: the
# wasm gdk-pixbuf has no SVG loader.
for size in 16x16 48x48 128x128; do
	mkdir -p "$root/usr/share/icons/hicolor/$size/apps"
	sed -n 's/^[[:space:]]*\([A-Za-z0-9._-]*[.]png\).*/\1/p' "$src/icons/$size/Makefile.am" | while read -r f; do
		cp "$src/icons/$size/$f" "$root/usr/share/icons/hicolor/$size/apps/"
	done
done
mkdir -p "$root/usr/share/icons/hicolor/22x22/actions"
sed -n 's/^[[:space:]]*\([A-Za-z0-9._-]*[.]png\).*/\1/p' "$src/icons/22x22/Makefile.am" | while read -r f; do
	cp "$src/icons/22x22/$f" "$root/usr/share/icons/hicolor/22x22/actions/"
done
# the themes the Style tab lists: a theme is a directory of the themes path
# with xfwm4/themerc (xfwm_settings_load_themes ())
for entry in "${arc_themes[@]}"; do
	mkdir -p "$root/usr/share/themes/${entry%%:*}/xfwm4"
	cp "$repo/themes/arc/xfwm4/${entry#*:}/themerc" "$root/usr/share/themes/${entry%%:*}/xfwm4/themerc"
done
for t in "${css_themes[@]}"; do
	mkdir -p "$root/usr/share/themes/$t/xfwm4"
	cat > "$root/usr/share/themes/$t/xfwm4/themerc" <<RC
# vibeOS: $t is a CSS theme of the HTML window manager (src/dom/desktop.css,
# src/dom/xfceLayout.css), drawn without pixmaps. It sets no button_layout
# or title_alignment, so both stay the user's choice in xfwm4-settings.
RC
done
# the default keyboard shortcuts channel, which libxfce4ui installs
# (libxfce4kbd-private/meson.build) and whose /xfwm4/default tree the
# Keyboard tab resets to
cp "$libxfce4ui_src/libxfce4kbd-private/xfce4-keyboard-shortcuts.xml" "$root/etc/xdg/xfce4/xfconf/xfce-perchannel-xml/"
# A second default cycle chord for hosts which reserve Alt+Tab. Keep it
# in xfconfd as well as xfwmShortcuts.ts so Keyboard settings can edit it.
sed -i '/value="cycle_reverse_windows_key"\/>/a\      <property name="\&lt;Primary\&gt;\&lt;Alt\&gt;grave" type="string" value="cycle_windows_key"/>\n      <property name="\&lt;Primary\&gt;\&lt;Alt\&gt;\&lt;Shift\&gt;grave" type="string" value="cycle_reverse_windows_key"/>' "$root/etc/xdg/xfce4/xfconf/xfce-perchannel-xml/xfce4-keyboard-shortcuts.xml"
# The system xfwm4 channel. On X11 xfwm4 writes every default of its
# defaults file into the channel at its start (loadXfconfData ()); no xfwm4
# runs here, so without this file the dialogs would show their GtkBuilder
# values. vibeOS keeps its own title bar and one workspace: these overrides
# are the defaults of src/dom/xfconf.ts, which xfwmBridge.ts compares with
# this channel at each session start.
python3 -I - "$src/defaults/defaults" "$root/etc/xdg/xfce4/xfconf/xfce-perchannel-xml/xfwm4.xml" <<'PY' ||
import sys
from xml.sax.saxutils import quoteattr
overrides = {'button_layout': 'O|HMC', 'snap_width': '12', 'title_alignment': 'left',
	'title_font': 'Open Sans 10', 'workspace_count': '1'}
# the integer and string options of xfwm4's settings.c loadSettings (); the
# others are booleans
ints = set('''button_offset button_spacing cycle_tabwin_mode double_click_distance double_click_time
	focus_delay frame_border_top frame_opacity inactive_opacity maximized_offset move_opacity placement_ratio
	popup_opacity raise_delay resize_opacity shadow_delta_height shadow_delta_width shadow_delta_x
	shadow_delta_y shadow_opacity snap_width title_horizontal_offset title_vertical_offset_active
	title_vertical_offset_inactive workspace_count wrap_resistance'''.split())
strings = set('''activate_action button_layout double_click_action easy_click placement_mode theme
	title_alignment title_font title_shadow_active title_shadow_inactive vblank_mode'''.split())
values = {}
for line in open(sys.argv[1], encoding='utf-8'):
	line = line.strip()
	if line and not line.startswith('#'):
		key, _, value = line.partition('=')
		values[key] = value
missing = set(overrides) - set(values)
if missing or len(values) != 81:
	sys.exit(f'defaults: {len(values)} options, overrides without a default: {sorted(missing)}')
values.update(overrides)
out = ['<?xml version="1.0" encoding="UTF-8"?>', '', '<channel name="xfwm4" version="1.0">',
	'  <property name="general" type="empty">']
for key in sorted(values):
	value = values[key]
	if key in ints:
		kind = 'int'
		int(value)
	elif key in strings:
		kind = 'string'
	else:
		kind = 'bool'
		if value not in ('true', 'false'):
			sys.exit(f'{key}={value} is not a boolean')
	out.append(f'    <property name="{key}" type="{kind}" value={quoteattr(value)}/>')
out += ['  </property>', '</channel>', '']
open(sys.argv[2], 'w', encoding='utf-8').write('\n'.join(out))
PY
	fail 'system xfwm4 channel'
cp "$src/COPYING" "$work/COPYING.xfwm4"
echo "PASS root file system tree: $(find "$root" -type f | wc -l) files, $(find "$root/usr/share/icons" -name '*.png' | wc -l) PNG icons"

# 4. the saved browser link of each program, and its self dlsym table
self_dlsym="$repo/wasm/xfce/self-dlsym"
mkdir -p "$work/proc-obj" "$work/names" "$work/www"
cp "${proc_objs[@]/#/$session_obj/}" "$work/proc-obj/"
passwd_objs=("${proc_objs[@]:3}")
passwd_objs=("${passwd_objs[@]/#/$work/proc-obj/}")
for p in "${programs[@]}"; do
	name="${p%%:*}"
	factory="${p#*:}"
	link_cmd="$(ninja -C "$work/build" -t commands "$name.js" | tail -n 1)"
	names_cmd="${link_cmd/ -o $name.js / -o $work/names/$name.js --profiling-funcs }"
	[[ "$names_cmd" != "$link_cmd" ]] || fail "unexpected link command for $name.js"
	(cd "$work/build" && eval "$names_cmd") > "$log/$name-names-link.log" 2>&1 ||
		{ tail -20 "$log/$name-names-link.log" >&2; fail "names link of $name"; }
	python3 -I "$self_dlsym/gen-self-symbols.py" "$work/names/$name.wasm" '[a-z0-9_]+_get_type' \
		"$work/$name-self-symbols.c" > "$log/$name-self-symbols.log" || fail "gen-self-symbols.py $name"
	rm -f -- "$work/names/$name.js" "$work/names/$name.wasm"
	emcc -pthread -O2 -c "$work/$name-self-symbols.c" -o "$work/$name-self-symbols.o"
	# the GTK settings sync module of xfce4-settings (GTK_MODULES of the
	# session's settings programs) is linked in, as in every settings program
	python3 -I - "$work/build" "$link_cmd" "$work/www/$name.js" \
		"$work/proc-obj/vibeos-proc.o" "$work/proc-obj/gspawn-posix.o" "$work/proc-obj/vibeos-user.o" \
		"$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" "${passwd_objs[@]}" \
		"$settings/gtk-module-dlfcn.o" "$work/$name-self-symbols.o" "$settings/gtk-settings-module.o" \
		"$settings/build/common/libsettings-common.a" "$settings/vibeos-gtk-frame.o" \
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
	)
	printf ' %q' "${browser_flags[@]}" >> "$work/$name-browser-link.sh"
	echo >> "$work/$name-browser-link.sh"
	if ((link_programs)); then
		begin=$SECONDS
		(cd "$work/build" && bash "$work/$name-browser-link.sh") > "$log/$name-browser-link.log" 2>&1 || {
			grep -E 'error|undefined symbol|duplicate symbol' "$log/$name-browser-link.log" | head -30 >&2
			fail "browser link of $name"
		}
		echo "PASS linked $name.wasm on its own in $((SECONDS - begin)) s: $(stat -c %s "$work/www/$name.wasm") bytes"
		rm -f -- "$work/www/$name.js" "$work/www/$name.wasm" "$work/www/"*.worker.js
	fi
	echo "PASS saved link $work/$name-browser-link.sh ($factory); self dlsym table: $(cat "$log/$name-self-symbols.log")"
done
echo 'PASS build-xfwm4-settings-wasm.sh finished'
