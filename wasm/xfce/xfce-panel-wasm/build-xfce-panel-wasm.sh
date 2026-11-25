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

for input in "$cross" "$demo/toolchains/emsdk/emsdk_env.sh" "$panel_patch" \
	"$prefix/lib/pkgconfig/libxfce4windowing-0.pc" "$prefix/lib/pkgconfig/garcon-gtk3-1.pc" \
	"$prefix/lib/pkgconfig/libxfce4ui-2.pc" "$prefix/lib/pkgconfig/libxfconf-0.pc" \
	"$gtk_stage/lib/pkgconfig/gtk+-3.0.pc" "$merged/pkgconfig/glib-2.0.pc" \
	"$broadway/prefix/lib/pkgconfig/vibeos-broadway-wasm-client.pc" \
	"$broadway/www/broadwayd.wasm" "$broadway/www/gtk-client.wasm" \
	"$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" \
	"$dbus/www/gdbus-wasm-bus.wasm" "$dbus/www/xfconfd.wasm" "$dbus/www/xfconf-query.wasm" \
	"${proc_objects[@]}" "$session_here/www/proc-kernel.mjs" "$session_here/www/proc-worker.js" \
	"$session_here/www/kernel-tty.mjs" "$session_here/www/kernel-fs.mjs" \
	"$session_here/rootfs/etc/passwd" "$session_out/www/xfce4-session-logout.wasm" "$ui_tarball" \
	"$deps/host-tools/bin/msgfmt" "$deps/pkgconfig-tools/gdk-pixbuf-2.0.pc" \
	"$fc_prefix/etc/fonts/fonts.conf" "$font_dir/DejaVuSans.ttf" "$font_dir/DejaVuSans-Bold.ttf" \
	/usr/share/icons/Tango/index.theme /usr/share/icons/hicolor/index.theme; do
	[[ -s "$input" ]] || fail "missing input $input (run the builds named at the top of this script)"
done
printf '%s  %s\n' "$panel_patch_sha" "$panel_patch" | sha256sum --check --status \
	|| fail "patch pin: $panel_patch does not match $panel_patch_sha"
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
echo "PASS exported xfce4-panel ${panel_commit:0:8} and applied $(basename "$panel_patch")"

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

link_cmd="$(ninja -C "$work/build" -t commands panel/xfce4-panel.js | tail -n 1)"
python3 -I - "$work/build" "$link_cmd" "$www/xfce4-panel.js" "$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" \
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
# proc-kernel.mjs imports kernel-tty.mjs and kernel-fs.mjs; without them the
# page module does not load and no process starts
cp "$session_here/www/proc-kernel.mjs" "$session_here/www/kernel-tty.mjs" "$session_here/www/kernel-fs.mjs" \
	"$session_here/www/proc-worker.js" "$www/"
cp "$session_out"/www/xfce4-session-logout.{js,wasm,data} "$www/"
cp "$work/build/migrate/default.xml" "$www/xfce4-panel-default.xml"
cp "$here"/www/* "$www/"
ls -l "$www" > "$work/www-files.txt"
echo "PASS staged $www"
