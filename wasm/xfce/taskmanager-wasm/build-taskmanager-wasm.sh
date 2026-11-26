#!/usr/bin/env bash
# Build xfce4-taskmanager 1.6.0 for wasm32 as a program of the vibeOS
# session (wasm/xfce/vibeos-session-wasm, docs/VIBEOS_SESSION.md). It lists
# the session kernel's processes through /proc with the Linux backend
# (task-manager-linux.c): /proc/stat, /proc/meminfo and /proc/PID/{stat,
# status,cmdline} come from wasm/xfce/session-wasm/www/kernel-proc.mjs, the
# CPU time of each process from vibeos-cpu.c, and End, Kill, Stop and
# Continue are kill () on the kernel.
#
# Upstream is the release tarball, pinned by SHA-256, built by its own Meson
# with one pinned patch (wasm/xfce/patches/xfce4-taskmanager-1.6.0-vibeos.patch:
# libXmu only with X11, Linux backend for Emscripten, and display-only
# runtime suffixes from the vibeOS process status field).
# No X11 and no libwnck (both X11 only): the Broadway window picker uses
# the session kernel; libwnck window names and icons of the tree are not built.
#
# The output is what build-vibeos-session-wasm.sh relinks (relink.py): the
# Meson build, the saved browser link (browser-link.sh), the self dlsym
# table of the program and a root file system tree (rootfs/: the .desktop
# file and the hicolor PNG icons). With --link the saved link is also run,
# as a check that the program links on its own.
#
# Inputs (read only): .parity/xfce-gtk3-build (build-gtk3-broadway.sh),
# .parity/xfce-deps (build-xfce-deps.sh), .parity/broadway-wasm,
# .parity/dbus-wasm and .parity/xfce-session-wasm/obj (session-wasm stage 2).
# Output: .parity/taskmanager-wasm
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
cross="$demo/tooling/emscripten.cross"
tarball_url='https://archive.xfce.org/src/apps/xfce4-taskmanager/1.6/xfce4-taskmanager-1.6.0.tar.xz'
tarball_sha='29bdc7840ab8b9025f6c0e456a83a31090d1c9fd9e26b359baa4a4010cfb0b90'
patch_file="$repo/wasm/xfce/patches/xfce4-taskmanager-1.6.0-vibeos.patch"
patch_sha='18f92b710b501ff548415a1f7a5b03594e35276942e671e9fc678dcfe5397141'
parity="$repo/.parity"
deps="$parity/xfce-deps"
prefix="$deps/prefix"
gtk3="$parity/xfce-gtk3-build"
merged="$gtk3/merged-prefix/lib"
tools_pc="$gtk3/pkgconfig-tools"
broadway="$parity/broadway-wasm"
dbus="$parity/dbus-wasm"
session_obj="$parity/xfce-session-wasm/obj"
self_dlsym="$repo/wasm/xfce/self-dlsym"
proc_include="$repo/wasm/xfce/session-wasm/proc"
work="$parity/taskmanager-wasm"
jobs=4
link_program=0
for arg in "$@"; do
	case "$arg" in
	--link) link_program=1 ;;
	*)
		echo 'Usage: build-taskmanager-wasm.sh [--link]' >&2
		exit 2
		;;
	esac
done
# the process runtime of the session port (relink.py swaps these for the
# session's own by name)
proc_objs=(vibeos-proc.o gspawn-posix.o vibeos-user.o musl-passwd-getpw_r.o musl-passwd-getpw_a.o musl-passwd-getpwent_a.o
	musl-passwd-nscd_query.o musl-passwd-getpwent.o musl-passwd-getgr_a.o musl-passwd-getgr_r.o
	musl-passwd-getgrent.o musl-passwd-getgrent_a.o)
passwd_ldflags=(-Wl,--wrap=getpwuid -Wl,--wrap=getpwnam -Wl,--wrap=getpwent)
icon_sizes=(16 24 32 48 64 96 128)

fail() { echo "FAIL $*" >&2; exit 1; }

for input in "$cross" "$demo/toolchains/emsdk/emsdk_env.sh" "$patch_file" "$proc_include/vibeos-proc.h" \
	"$prefix/lib/pkgconfig/libxfce4ui-2.pc" "$prefix/lib/pkgconfig/libxfce4util-1.0.pc" \
	"$prefix/lib/pkgconfig/libxfconf-0.pc" "$deps/gtk-stage/lib/pkgconfig/gtk+-3.0.pc" \
	"$merged/pkgconfig/glib-2.0.pc" "$broadway/prefix/lib/pkgconfig/vibeos-broadway-wasm-client.pc" \
	"$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" "${proc_objs[@]/#/$session_obj/}" \
	"$deps/host-tools/bin/msgfmt" "$self_dlsym/gen-self-symbols.py" "$self_dlsym/self-dlfcn.c"; do
	[[ -s "$input" ]] || fail "missing input $input (run the builds named at the top of this script)"
done
printf '%s  %s\n' "$patch_sha" "$patch_file" | sha256sum --check --status ||
	fail "patch pin: $patch_file does not match $patch_sha"

mkdir -p "$work/dl" "$work/logs"
log="$work/logs"
tarball="$work/dl/xfce4-taskmanager-1.6.0.tar.xz"
if ! printf '%s  %s\n' "$tarball_sha" "$tarball" | sha256sum --check --status 2>/dev/null; then
	curl -fLsS --retry 2 --max-time 300 "$tarball_url" -o "$tarball"
fi
printf '%s  %s\n' "$tarball_sha" "$tarball" | sha256sum --check --status || fail "pin mismatch: $tarball"
echo "PASS pinned inputs: xfce4-taskmanager-1.6.0.tar.xz sha256=$tarball_sha, patch sha256=$patch_sha"

EMSDK_QUIET=1 source "$demo/toolchains/emsdk/emsdk_env.sh" > /dev/null
export BINARYEN_CORES="${BINARYEN_CORES:-4}"
export PKG_CONFIG_PATH='' PKG_CONFIG_SYSTEM_INCLUDE_PATH='' PKG_CONFIG_SYSTEM_LIBRARY_PATH=''
export PKG_CONFIG_LIBDIR="$deps/pkgconfig-tools:$broadway/prefix/lib/pkgconfig:$prefix/lib/pkgconfig:$deps/gtk-stage/lib/pkgconfig:$tools_pc:$merged/pkgconfig"
# glib-compile-resources (the dialog's GtkBuilder files) and msgfmt (the
# .desktop file) of the build host
resource_tool="$(PKG_CONFIG_LIBDIR="$tools_pc:$merged/pkgconfig" pkg-config --variable=glib_compile_resources gio-2.0)"
export PATH="$deps/host-tools/bin:$(dirname "$resource_tool"):$PATH"

# 1. the release tarball and the patch
src="$work/src/xfce4-taskmanager-1.6.0"
rm -rf -- "$work/src" "$work/build" "$work/destdir"
mkdir -p "$work/src"
tar -xJf "$tarball" -C "$work/src"
(cd "$src" && patch -p1 --forward --quiet) < "$patch_file" || fail "apply $patch_file"
echo "PASS extracted xfce4-taskmanager-1.6.0 and applied $(basename "$patch_file")"

# 2. configure and build with Meson: no X11, no libwnck; the program links
# GTK (fpcast emulation, wider limit) and the vibeOS Broadway host in its
# CLIENT role, as the other session programs do
# The Meson probe link has no session process runtime. The saved browser
# link below removes this exception and requires all symbols.
link_args="-sERROR_ON_UNDEFINED_SYMBOLS=0 -pthread -sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@24 --profiling-funcs"
meson setup "$work/build" "$src" \
	--cross-file "$cross" --prefix=/usr --wrap-mode=nofallback \
	-Ddefault_library=static -Dprefer_static=true "-Dc_args=-pthread -I$proc_include" "-Dc_link_args=$link_args" \
	-Dx11=disabled -Dwnck=disabled \
	> "$log/setup.log" 2>&1 || { tail -30 "$log/setup.log" >&2; fail 'xfce4-taskmanager meson setup'; }
grep -q -- '-DHAVE_LIBX11\|-DHAVE_WNCK' "$work/build/build.ninja" && fail 'X11 or libwnck enabled'
grep -q 'task-manager-linux\.c' "$work/build/build.ninja" || fail 'the Linux backend (task-manager-linux.c) is not built'
begin=$SECONDS
ninja -C "$work/build" -j"$jobs" > "$log/compile.log" 2>&1 || {
	grep -E '^FAILED|error:|undefined symbol|duplicate symbol' "$log/compile.log" | head -40 >&2
	fail 'xfce4-taskmanager build'
}
meson install -C "$work/build" --destdir "$work/destdir" --no-rebuild > "$log/install.log" 2>&1 || fail 'meson install (destdir)'
echo "PASS built xfce4-taskmanager with Meson in $((SECONDS - begin)) s ($(grep -c 'warning:' "$log/compile.log" || true) compiler warnings, $log/compile.log)"

# 3. the root file system tree the session merges (rootfs.py union): the
# .desktop file (Applications menu, System) and the PNG icons. The SVGs are
# not staged: the wasm gdk-pixbuf has no SVG loader. Encode the upstream
# symbolic picker SVG at both supported device scales, as GTK does.
root="$work/rootfs"
inst="$work/destdir/usr/share"
rm -rf -- "$root"
mkdir -p "$root/usr/share/applications"
cp "$inst/applications/xfce4-taskmanager.desktop" "$root/usr/share/applications/"
grep -q '^Exec=xfce4-taskmanager$' "$root/usr/share/applications/xfce4-taskmanager.desktop" || fail 'xfce4-taskmanager.desktop Exec'
for size in "${icon_sizes[@]}"; do
	d="usr/share/icons/hicolor/${size}x${size}/apps"
	mkdir -p "$root/$d"
	cp "$work/destdir/$d/org.xfce.taskmanager.png" "$root/$d/" || fail "icon ${size}x${size}"
done
for size in 16 32; do
	d="$root/usr/share/icons/hicolor/${size}x${size}/actions"
	mkdir -p "$d"
	gtk-encode-symbolic-svg -o "$d" "$src/data/icons/scalable/xc_crosshair-symbolic.svg" "${size}x${size}"
	[[ -s "$d/xc_crosshair-symbolic.symbolic.png" ]] || fail "picker icon ${size}x${size}"
done
cp "$src/COPYING" "$work/COPYING.xfce4-taskmanager"
echo "PASS root file system tree: $(find "$root" -type f | wc -l) files"

# 4. the saved browser link and its self dlsym table (GtkBuilder's type
# lookup in the window and the settings dialog)
mkdir -p "$work/proc-obj" "$work/www"
cp "${proc_objs[@]/#/$session_obj/}" "$work/proc-obj/"
python3 -I "$self_dlsym/gen-self-symbols.py" "$work/build/src/xfce4-taskmanager.wasm" '[a-z0-9_]+_get_type' \
	"$work/self-symbols.c" > "$log/self-symbols.log" || fail 'gen-self-symbols.py'
emcc -pthread -O2 -c "$work/self-symbols.c" -o "$work/self-symbols.o"
emcc -pthread -O2 -c "$self_dlsym/self-dlfcn.c" -o "$work/self-dlfcn.o"
link_cmd="$(ninja -C "$work/build" -t commands src/xfce4-taskmanager.js | tail -n 1)"
python3 -I - "$work/build" "$link_cmd" "$work/www/xfce4-taskmanager.js" \
	"$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" "$work/self-dlfcn.o" "$work/self-symbols.o" \
	"${proc_objs[@]/#/$work/proc-obj/}" > "$work/browser-link.sh" <<'PY'
import os, shlex, sys
build, cmd, out, *objects = sys.argv[1:]
args = []
for a in shlex.split(cmd):
	# Ninja passes long link lines through a response file
	if a.startswith('@'):
		args += shlex.split(open(os.path.join(build, a[1:])).read())
	else:
		args.append(a)
args = [a for a in args if a != '-sERROR_ON_UNDEFINED_SYMBOLS=0']
i = args.index('-o')
args[i + 1] = out
args[i + 2:i + 2] = objects
print(shlex.join(args), end='')
PY
browser_flags=(
	-sPROXY_TO_PTHREAD=1 -sEXIT_RUNTIME=1 -sPTHREAD_POOL_SIZE=8 -Wl,--wrap=exit "${passwd_ldflags[@]}"
	-sSTACK_SIZE=4194304 -sDEFAULT_PTHREAD_STACK_SIZE=1048576
	-sINITIAL_MEMORY=268435456 -sALLOW_MEMORY_GROWTH=1
	-sMODULARIZE=1 -sEXPORT_NAME=createXfce4Taskmanager -sENVIRONMENT=web,worker
	-sERROR_ON_UNDEFINED_SYMBOLS=1 -sASSERTIONS=0 -O0 --profiling-funcs
	-sEXPORTED_FUNCTIONS=_main,_malloc,_free,_broadway_wasm_client_deliver
	-sEXPORTED_RUNTIME_METHODS=UTF8ToString,HEAPU8,ENV,FS,wasmMemory
	"-sINCOMING_MODULE_JS_API=[arguments,thisProgram,locateFile,mainScriptUrlOrBlob,print,printErr,preRun,onExit,onAbort]"
)
printf ' %q' "${browser_flags[@]}" >> "$work/browser-link.sh"
echo >> "$work/browser-link.sh"
if ((link_program)); then
	begin=$SECONDS
	(cd "$work/build" && bash "$work/browser-link.sh") > "$log/browser-link.log" 2>&1 || {
		grep -E 'error|undefined symbol|duplicate symbol' "$log/browser-link.log" | head -30 >&2
		fail 'browser link of xfce4-taskmanager'
	}
	echo "PASS linked xfce4-taskmanager.wasm on its own in $((SECONDS - begin)) s: $(stat -c %s "$work/www/xfce4-taskmanager.wasm") bytes"
	rm -f -- "$work/www/xfce4-taskmanager.js" "$work/www/xfce4-taskmanager.wasm" "$work/www/"*.worker.js
fi
echo "PASS saved link $work/browser-link.sh (createXfce4Taskmanager); self dlsym table: $(cat "$log/self-symbols.log")"
echo 'PASS build-taskmanager-wasm.sh finished'
