#!/usr/bin/env bash
# The vibeOS session runtime: one page with one GTK Broadway display, one
# D-Bus session bus, one xfconfd and one process kernel, and every native
# program as a process of that kernel (docs/VIBEOS_SESSION.md).
#
# Stage 1  the kernel's C side (wasm/xfce/session-wasm/proc: processes,
#          kernel file descriptors, ptys, pipes, vfork () and execve (), the
#          shared file system), musl's passwd lookup, the GTK frame
#          (session-wasm/proc/vibeos-gtk-frame.c) and the self dlsym helper.
# Stage 2  the one root file system: the union of the root file systems
#          the programs' own builds staged, with Tango's 44, 48, 64 and 88 px icons
#          rendered from its SVGs (tango-sizes.mjs), the Xfce components'
#          hicolor icons and the Adwaita fallback icons rendered to PNG
#          (icon-data.mjs), the Arc GTK themes, the GSettings schema
#          cache and the icon theme caches compiled again for the union, one
#          "#!vibeos-wasm NAME" descriptor per program, and /etc/skel (the
#          seed of a new home directory); packed as rootfs.data (each
#          distinct content once) and rootfs.json.
# Stage 3  every program relinked as a process of this kernel from the
#          objects and the saved link script its own build left (relink.py):
#          no GTK, GLib or program code is compiled here. Each program is
#          one .js and one .wasm, with no data package of its own.
# Stage 4  the page (www/): broadwayd and broadway.js, the bus, the kernel,
#          the session page, the program table and the licenses.
#
# Inputs: the outputs of build-thunar-wasm.sh, build-mousepad-wasm.sh,
# build-appfinder-wasm.sh, build-notifyd-wasm.sh, build-xfce-settings-wasm.sh,
# build-xfwm4-settings-wasm.sh, build-taskmanager-wasm.sh,
# build-terminal-wasm.sh with build-vte-terminal.sh, build-xfce-panel-wasm.sh
# (xfce4-about and xfce4-panel), build-xfdesktop-wasm.sh, build-session-wasm.sh
# (xfce4-session, xfce4-session-logout and iceauth), build-dbus-wasm.sh (the
# bus, xfconfd, xfconf-query), build-fastfetch-wasm.sh and
# build-broadway-wasm.sh; xfwm4 is compiled here from xfwm4.c. Links run one
# at a time (BINARYEN_CORES=4).
#
# broadway.js: the page loads exactly one file of that name, copied from
# $VIBEOS_BROADWAY_JS (default: the pinned upstream GTK 3 broadway.js), so
# another build of it can be swapped in without touching this script.
#
# Usage: build-vibeos-session-wasm.sh [--stage=N] [--only=PROGRAM]
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
kernel="$repo/wasm/xfce/session-wasm"
out="$repo/.parity/vibeos-session-wasm"
obj="$out/obj"
work="$out/work"
logs="$out/logs"
www="$out/www"
parity="$repo/.parity"
deps="$parity/xfce-deps"
prefix="$deps/prefix"
gtk3="$parity/xfce-gtk3-build"
merged="$gtk3/merged-prefix/lib"
broadway="$parity/broadway-wasm"
broadway_src="$repo/wasm/xfce/broadway-wasm"
dbus="$parity/dbus-wasm"
gtk_src="$demo/upstream/gtk3"
self_dlsym="$repo/wasm/xfce/self-dlsym"
broadway_js="${VIBEOS_BROADWAY_JS:-$gtk_src/gdk/broadway/broadway.js}"
# upstream GTK gdk/broadway/broadway.js and rawinflate.min.js (the pins of
# build-vte-terminal.sh); a broadway.js swapped in is reported, not refused
broadway_js_pin='736e9237b8f2a1b3cdc1d2b0d9ff11433f6d452a78ddd6e452acda17477f1064'
rawinflate_pin='eecc22badfd43885c141c4b906ef9cd60bfe56044ffd657e816f1e891fc1bc82'
only_stage=''
only_program=''
for arg in "$@"; do
	case "$arg" in
	--stage=*) only_stage="${arg#--stage=}" ;;
	--only=*) only_program="${arg#--only=}" ;;
	*)
		echo 'Usage: build-vibeos-session-wasm.sh [--stage=N] [--only=PROGRAM]' >&2
		exit 2
		;;
	esac
done

note() { printf '%s\n' "$*"; }
fail() {
	printf 'FAIL %s\n' "$*" >&2
	exit 1
}
stage_wanted() {
	[[ -z "$only_stage" || "$only_stage" == "$1" ]]
}
check_disk() {
	local avail_kb
	avail_kb="$(df -Pk "$repo" | awk 'NR == 2 { print $4 }')"
	((avail_kb >= 8 * 1024 * 1024)) || fail "less than 8 GB free on $(df -P "$repo" | awk 'NR == 2 { print $6 }')"
}

[[ -f "$demo/toolchains/emsdk/emsdk_env.sh" ]] || fail "missing emsdk at $demo/toolchains/emsdk"
# shellcheck disable=SC1091
EMSDK_QUIET=1 source "$demo/toolchains/emsdk/emsdk_env.sh" > /dev/null 2>&1
export BINARYEN_CORES=4
export PKG_CONFIG_PATH='' PKG_CONFIG_SYSTEM_INCLUDE_PATH='' PKG_CONFIG_SYSTEM_LIBRARY_PATH=''
export PKG_CONFIG_LIBDIR="$deps/pkgconfig-tools:$broadway/prefix/lib/pkgconfig:$prefix/lib/pkgconfig:$deps/gtk-stage/lib/pkgconfig:$gtk3/pkgconfig-tools:$merged/pkgconfig:$parity/xfce-session-wasm/prefix/lib/pkgconfig:$parity/xfce-session-wasm/prefix/share/pkgconfig"
mkdir -p "$obj" "$work" "$logs" "$www"
check_disk

# the libc entry points the kernel's C side wraps (vibeos-kfd.c,
# vibeos-proc.c); exit is added by relink.py and proc_link
# write and writev wake the threads waiting in poll () (vibeos-proc-write.c);
# emscripten_futex_wait measures the CPU time of the process (vibeos-cpu.c)
wraps=(_exit _Exit quick_exit setpriority getpriority fsync fdatasync fallocate posix_fallocate ioctl fcntl dup dup2 dup3 close open chdir __sigaction sigaction __ptsname_r ptsname_r write writev emscripten_futex_wait pthread_create)
kfd_js="$kernel/proc/vibeos-kfd.js"
passwd_sources=(getpw_r getpw_a getpwent_a nscd_query getpwent getgr_a getgr_r getgrent getgrent_a getgrouplist)
passwd_objs=()
for f in "${passwd_sources[@]}"; do passwd_objs+=("$obj/musl-passwd-$f.o"); done
passwd_ldflags=(-Wl,--wrap=getpwuid -Wl,--wrap=getpwnam -Wl,--wrap=getpwent)
# every program: the kernel's C side, GLib's spawn through the kernel
# (session-wasm's patched gspawn-posix.c), the uid/gid 1000, musl's user
# and group database and uname () from the kernel (vibeos-uname.c; musl's
# gethostname () calls it too, so the host name is the kernel's "vibeos")
# and the CPU time the process used (vibeos-cpu.c, read by /proc)
runtime_objs=("$obj/vibeos-proc.o" "$obj/vibeos-proc-write.o" "$obj/vibeos-kfd.o" "$obj/gspawn-posix.o" "$obj/vibeos-user.o" "$obj/vibeos-uname.o" "$obj/vibeos-cpu.o" "$obj/vibeos-cpu-live.o" "${passwd_objs[@]}")
frame_obj="$obj/vibeos-gtk-frame.o"
# the programs relinked from their saved links (all GTK and GIO programs):
# a D-Bus call with an fd list goes without it on the session bus, which
# cannot pass fds (gdbus-no-fd-passing.c: GApplication's remote command line)
nofd_obj="$obj/gdbus-no-fd-passing.o"
nofd_wraps=(g_dbus_connection_call_with_unix_fd_list g_dbus_connection_call_with_unix_fd_list_sync)
# the same programs: a directory monitor that rescans the folder, as the wasm
# GLib has no file monitor backend and g_file_monitor_directory () returned
# NULL (gio-dir-monitor.c: xfdesktop never showed a new file on the desktop)
dirmon_obj="$obj/gio-dir-monitor.o"
dirmon_wraps=(g_local_file_monitor_new_for_path)
# xfce4-terminal only: a property set on a disposed VteTerminal does nothing
# instead of reaching VTE's throwing setters (vte-after-dispose.c)
vte_obj="$obj/vte-after-dispose.o"
vte_wraps=(gtk_widget_destroy g_object_set)
# xfconfd only: a line on stdout once it owns org.xfce.Xfconf, which the page
# waits for instead of polling with xfconf-query (xfconfd-ready.c)
xfconfd_ready_obj="$obj/xfconfd-ready.o"
# every program that links libxfconf-0: its cache answers a lookup that
# misses a fully prefetched channel without a GetProperty round trip
# (patches/xfconf-4.21.2-cache-prefetched-misses.patch). The object goes in
# ahead of libxfconf-0.a, so the archive's own xfconf-cache.c.o is not used.
xfconf_cache_obj="$obj/xfconf-cache.o"
# every GTK program that links libxfconf-0: xfce4-settings' GTK module
# xfsettingsd-gtk-settings-sync (upstream xfsettingsd/gtk-settings-module.c,
# compiled by build-xfce-settings-wasm.sh) and the loader that lets GTK_MODULES
# open it (gtk-settings-sync-loader.c), so the xsettings channel applies to
# every running program, as xfsettingsd does on X11
sync_loader_obj="$obj/gtk-settings-sync-loader.o"
sync_loader_wraps=(dlopen __dlsym dlclose)
sync_module_obj="$parity/xfce-settings-wasm/gtk-settings-module.o"
sync_common_lib="$parity/xfce-settings-wasm/build/common/libsettings-common.a"

# wasm-ld can emit invalid code for a --wrap whose __real_ symbol nothing
# else pulls in (build-terminal-wasm.sh validate_wasm): every module is
# validated, and the GTK programs optimized, with wasm-opt
wasm_opt="$demo/toolchains/emsdk/upstream/bin/wasm-opt"

# xfconf-cache.c of the libxfconf-0.a build, patched, compiled with the
# command Meson recorded for it
xfconf_cache_object() {
	local xb="$deps/build-xfconf-4.21.2" src="$obj/xfconf-cache-src"
	[[ -s "$xb/compile_commands.json" ]] || fail "missing $xb/compile_commands.json (run build-xfce-deps.sh)"
	rm -rf -- "$src"
	mkdir -p "$src/xfconf"
	cp "$deps/src/xfconf-4.21.2/xfconf/xfconf-cache.c" "$src/xfconf/"
	patch -s -p1 -d "$src" < "$here/../patches/xfconf-4.21.2-cache-prefetched-misses.patch" ||
		fail 'xfconf-4.21.2-cache-prefetched-misses.patch does not apply'
	python3 -I - "$xb/compile_commands.json" "$src/xfconf/xfconf-cache.c" "$xfconf_cache_obj" "$repo" > "$work/xfconf-cache-compile.sh" <<'PY' ||
import json, re, shlex, sys
entries = [e for e in json.load(open(sys.argv[1])) if e['file'].endswith('/xfconf/xfconf-cache.c')]
if len(entries) != 1:
	sys.exit('no single compile command for xfconf-cache.c')
args = shlex.split(entries[0]['command'])
out, skip = [], 0
for n, a in enumerate(args):
	if skip:
		skip -= 1
		continue
	if a in ('-MQ', '-MF', '-o'):
		skip = 1
		continue
	if a in ('-MD', '-c') or a == entries[0]['file']:
		continue
	# build-xfce-deps.sh configures against its staging copy of the prefix
	# (xfce-deps/staging/<live prefix>), which is renamed to the live prefix
	# when the run passes: the recorded -I paths name a folder that is gone
	out.append(re.sub(r'/\S*?/xfce-deps/staging(/\S*?/xfce-deps/prefix)', r'\1', a))
print('cd ' + shlex.quote(entries[0]['directory']))
# the patched copy is under .parity: __FILE__ (g_return_if_fail) without
# the checkout path; clang tries the longer prefix first
repo = sys.argv[4]
maps = ['-ffile-prefix-map=' + repo + '/.parity/=', '-ffile-prefix-map=' + repo + '/=']
print(shlex.join(out + maps + ['-c', sys.argv[2], '-o', sys.argv[3]]))
PY
		fail 'no compile command for xfconf-cache.c'
	bash "$work/xfconf-cache-compile.sh" >> "$logs/runtime-compile.log" 2>&1 ||
		fail "xfconf-cache.c (see $logs/runtime-compile.log)"
	rm -rf -- "$src"
}

# --------------------------------------------------------------------
# Stage 1: the kernel's C side
# --------------------------------------------------------------------
stage1() {
	local cflags=(-O2 -g -pthread -Wall -Wno-unused-function -I"$kernel/proc") f
	local musl="$demo/toolchains/emsdk/upstream/emscripten/system/lib/libc/musl"
	local musl_cflags=(-O2 -g -pthread -std=c99 -D_XOPEN_SOURCE=700 -Wno-unused-result
		-I"$musl/arch/emscripten" -I"$musl/arch/generic" -I"$musl/src/internal" -I"$musl/src/include"
		-I"$musl/include" -I"$musl/../.." -I"$musl/../../../pthread")
	: > "$logs/runtime-compile.log"
	for f in vibeos-proc vibeos-proc-write vibeos-kfd vibeos-kpipe vibeos-proc-poll vibeos-user vibeos-spawn vibeos-uname vibeos-cpu vibeos-cpu-live; do
		emcc "${cflags[@]}" -c "$kernel/proc/$f.c" -o "$obj/$f.o" >> "$logs/runtime-compile.log" 2>&1 ||
			fail "$f.c (see $logs/runtime-compile.log)"
	done
	if grep -q 'warning:' "$logs/runtime-compile.log"; then
		grep 'warning:' "$logs/runtime-compile.log" >&2
		fail 'the kernel C side compiles with warnings'
	fi
	# musl's passwd and group lookup (build-session-wasm.sh passwd_objects;
	# getgrouplist () for BusyBox id, build-terminal-wasm.sh)
	for f in "${passwd_sources[@]}"; do
		local rename=()
		[[ "$f" == getpwent ]] && rename=(-Dgetpwuid=__wrap_getpwuid -Dgetpwnam=__wrap_getpwnam -Dgetpwent=__wrap_getpwent)
		emcc "${musl_cflags[@]}" "${rename[@]}" -c "$musl/src/passwd/$f.c" -o "$obj/musl-passwd-$f.o" >> "$logs/runtime-compile.log" 2>&1 ||
			fail "musl $f.c (see $logs/runtime-compile.log)"
	done
	# GLib's posix spawn patched to start processes through the kernel:
	# the object build-session-wasm.sh compiles (stage 2, glib_objects)
	[[ -s "$parity/xfce-session-wasm/obj/gspawn-posix.o" ]] || fail 'missing gspawn-posix.o (run build-session-wasm.sh --stage=2)'
	cp "$parity/xfce-session-wasm/obj/gspawn-posix.o" "$obj/gspawn-posix.o"
	# the frame of a GTK program's main window (session-wasm/proc/vibeos-gtk-frame.c)
	# shellcheck disable=SC2046
	emcc -pthread -O2 $(pkg-config --cflags gtk+-3.0) -c "$kernel/proc/vibeos-gtk-frame.c" -o "$frame_obj" \
		>> "$logs/runtime-compile.log" 2>&1 || fail "vibeos-gtk-frame.c (see $logs/runtime-compile.log)"
	emcc -pthread -O2 -c "$self_dlsym/self-dlfcn.c" -o "$obj/self-dlfcn.o" >> "$logs/runtime-compile.log" 2>&1 ||
		fail "self-dlfcn.c (see $logs/runtime-compile.log)"
	# shellcheck disable=SC2046
	emcc -pthread -O2 -g -Wall $(pkg-config --cflags gio-unix-2.0) -c "$here/gdbus-no-fd-passing.c" -o "$nofd_obj" \
		>> "$logs/runtime-compile.log" 2>&1 || fail "gdbus-no-fd-passing.c (see $logs/runtime-compile.log)"
	# shellcheck disable=SC2046
	emcc -pthread -O2 -g -Wall $(pkg-config --cflags gio-2.0) -c "$here/gio-dir-monitor.c" -o "$dirmon_obj" \
		>> "$logs/runtime-compile.log" 2>&1 || fail "gio-dir-monitor.c (see $logs/runtime-compile.log)"
	# shellcheck disable=SC2046
	emcc -pthread -O2 -g -Wall $(pkg-config --cflags gtk+-3.0) -c "$here/vte-after-dispose.c" -o "$vte_obj" \
		>> "$logs/runtime-compile.log" 2>&1 || fail "vte-after-dispose.c (see $logs/runtime-compile.log)"
	# shellcheck disable=SC2046
	emcc -pthread -O2 -g -Wall $(pkg-config --cflags gio-2.0) -c "$here/xfconfd-ready.c" -o "$xfconfd_ready_obj" \
		>> "$logs/runtime-compile.log" 2>&1 || fail "xfconfd-ready.c (see $logs/runtime-compile.log)"
	emcc -pthread -O2 -g -Wall -c "$here/gtk-settings-sync-loader.c" -o "$sync_loader_obj" \
		>> "$logs/runtime-compile.log" 2>&1 || fail "gtk-settings-sync-loader.c (see $logs/runtime-compile.log)"
	xfconf_cache_object
	(cd "$obj" && sha256sum ./*.o) > "$out/runtime-objects.txt"
	note "PASS kernel C side: vibeos-proc.o vibeos-proc-write.o vibeos-kfd.o vibeos-kpipe.o vibeos-proc-poll.o vibeos-user.o vibeos-spawn.o vibeos-uname.o vibeos-cpu.o ($(emnm "$obj/vibeos-kfd.o" | grep -c ' T ') + $(emnm "$obj/vibeos-proc.o" | grep -c ' T ') global functions), gspawn-posix.o, musl passwd, vibeos-gtk-frame.o, self-dlfcn.o, gdbus-no-fd-passing.o, gio-dir-monitor.o, vte-after-dispose.o, xfconfd-ready.o, xfconf-cache.o, gtk-settings-sync-loader.o"
}

# --------------------------------------------------------------------
# The program table: NAME FACTORY DISPLAY LINK. LINK is the saved link
# script relinked by relink.py (relative to .parity) with the directory it
# runs in, or "own" for a link this script writes (xfce4-about, xfconfd,
# xfconf-query, busybox). Aliases: ALIAS=NAME (a descriptor that starts NAME).
# --------------------------------------------------------------------
programs=(
	"thunar createThunar 1 thunar-wasm/browser-link.sh thunar-wasm/build"
	"mousepad createMousepad 1 mousepad-wasm/browser-link.sh mousepad-wasm/build"
	"xfce4-terminal createXfce4Terminal 1 terminal-wasm/xfce4-terminal-browser-link.sh terminal-wasm/build-terminal"
	"xfce4-appfinder createXfceAppfinder 1 appfinder-wasm/browser-link.sh appfinder-wasm/build"
	"gtk-client createGtkClientProcess 1 appfinder-wasm/gtk-client-link.sh appfinder-wasm/build"
	"xfce4-settings-manager createXfceSettingsManager 1 xfce-settings-wasm/xfce4-settings-manager-browser-link.sh xfce-settings-wasm/build"
	"xfce4-appearance-settings createXfceAppearanceSettings 1 xfce-settings-wasm/xfce4-appearance-settings-browser-link.sh xfce-settings-wasm/build"
	"xfce4-mime-settings createXfceMimeSettings 1 xfce-settings-wasm/xfce4-mime-settings-browser-link.sh xfce-settings-wasm/build"
	"xfce4-settings-editor createXfceSettingsEditor 1 xfce-settings-wasm/xfce4-settings-editor-browser-link.sh xfce-settings-wasm/build"
	"xfce4-mime-helper createXfceMimeHelper 1 xfce-settings-wasm/xfce4-mime-helper-browser-link.sh xfce-settings-wasm/build"
	"xfwm4-settings createXfwm4Settings 1 xfwm4-settings-wasm/xfwm4-settings-browser-link.sh xfwm4-settings-wasm/build"
	"xfwm4-tweaks-settings createXfwm4TweaksSettings 1 xfwm4-settings-wasm/xfwm4-tweaks-settings-browser-link.sh xfwm4-settings-wasm/build"
	"xfwm4-workspace-settings createXfwm4WorkspaceSettings 1 xfwm4-settings-wasm/xfwm4-workspace-settings-browser-link.sh xfwm4-settings-wasm/build"
	"xfce4-notifyd createXfce4Notifyd 1 notifyd-wasm/xfce4-notifyd-browser-link.sh notifyd-wasm/build"
	"xfce4-notifyd-config createXfce4NotifydConfig 1 notifyd-wasm/xfce4-notifyd-config-browser-link.sh notifyd-wasm/build"
	"notify-send createNotifySend 0 notifyd-wasm/notify-send-browser-link.sh notifyd-wasm/libnotify-build"
	"xfce4-about createXfce4About 1 own -"
	"xfce4-panel createXfcePanel 1 xfce-panel-wasm/browser-link.sh xfce-panel-wasm/build"
	"wrapper-2.0 createXfcePanelWrapper 1 xfce-panel-wasm/wrapper-browser-link.sh xfce-panel-wasm/build"
	"xfce4-popup-whiskermenu createXfcePopupWhiskermenu 0 xfce-panel-wasm/popup-whiskermenu-browser-link.sh xfce-panel-wasm/build"
	"xfce4-popup-applicationsmenu createXfcePopupApplicationsmenu 0 xfce-panel-wasm/popup-applicationsmenu-browser-link.sh xfce-panel-wasm/build"
	"xfdesktop createXfdesktop 1 xfdesktop-wasm/browser-link.sh xfdesktop-wasm/build"
	"xfdesktop-settings createXfdesktopSettings 1 xfdesktop-wasm/settings-browser-link.sh xfdesktop-wasm/build"
	"xfce4-taskmanager createXfce4Taskmanager 1 taskmanager-wasm/browser-link.sh taskmanager-wasm/build"
	"xfce4-session createXfce4Session 1 xfce-session-wasm/browser-link-xfce4-session.sh xfce-session-wasm/build"
	"xfce4-session-logout createXfce4SessionLogout 1 xfce-session-wasm/browser-link-xfce4-session-logout.sh xfce-session-wasm/build"
	"iceauth createIceauth 0 own -"
	"xfconfd createXfconfd 0 own -"
	"xfconf-query createXfconfQuery 0 own -"
	"busybox create_busybox 0 own -"
	"fastfetch createFastfetch 0 own -"
	"btop createBtop 0 own -"
	"xfwm4 createXfwm4 0 own -"
	"vibeos-window-icon createWindowIcon 0 own -"
)
aliases=(xfrun4=xfce4-appfinder Thunar=thunar)
# programs whose descriptor is not in /usr/bin: NAME=PATH, where upstream
# installs them (the panel starts wrapper-2.0 from HELPERDIR, /usr/lib/xfce4/panel)
helpers=(wrapper-2.0=/usr/lib/xfce4/panel/wrapper-2.0)

# Shared modules: NAME FACTORY PROGRAM... One module holds these programs,
# with GTK and the rest of the stack once (multicall.py): every process of
# them is an instance of that module, which the page compiles once, and the
# program table names it as their script with the program as "entry". The
# programs keep their rows above; their own .js/.wasm are not linked. The
# panel, the desktop and the notification daemon are what the session starts
# at login, so they share one module. The settings dialogs, the application
# finder, the notification settings and the logout dialog share another,
# which loads when the first of them starts. Every other program still loads
# only when it is started. A module is one program for licensing: VTE has
# GPL-3.0-or-later files and xfce4-settings and xfconf GPL-2.0-only ones, so
# xfce4-terminal never shares a module with those. xfwm4's settings dialogs
# are GPL-2.0-or-later, which can join the GPL-2.0-only module.
shared=(
	"gtk-shell createVibeosGtkShell xfce4-panel xfdesktop xfce4-notifyd"
	"gtk-apps createVibeosGtkApps xfce4-settings-manager xfce4-appearance-settings xfce4-mime-settings xfce4-settings-editor xfce4-mime-helper xfwm4-settings xfwm4-tweaks-settings xfwm4-workspace-settings xfce4-notifyd-config xfce4-appfinder xfce4-session-logout"
)
# the shared module of program $1, or nothing
shared_module() {
	local entry module
	for entry in "${shared[@]}"; do
		read -r module _ members <<< "$entry"
		[[ " $members " == *" $1 "* ]] && { printf '%s\n' "$module"; return; }
	done
	return 0
}

# --------------------------------------------------------------------
# Stage 2: the root file system
# --------------------------------------------------------------------
trees=(
	"$parity/thunar-wasm/rootfs"
	"$parity/mousepad-wasm/rootfs"
	"$parity/appfinder-wasm/rootfs"
	"$parity/notifyd-wasm/rootfs"
	"$parity/xfce-settings-wasm/rootfs"
	"$parity/xfwm4-settings-wasm/rootfs"
	"$parity/terminal-wasm/rootfs"
	"$parity/xfce-panel-wasm/rootfs"
	"$parity/xfdesktop-wasm/rootfs"
	"$parity/xfce-session-wasm/rootfs"
	"$parity/fastfetch-wasm/rootfs"
	"$parity/btop-wasm/rootfs"
	"$parity/taskmanager-wasm/rootfs"
)
# what the shell programs' trees have that the session does not take: their
# demo home seeds (xfdesktop's sample Desktop files) and the session port's
# user database (stage 2 writes the session's own). /etc/fonts is the
# fontconfig chain's own configuration, which each tree copied when its
# program was built: stage 2 takes it from the chain, so a tree built before
# a fontconfig rebuild does not conflict with one built after it.
union_skip=(/home/xfce/Desktop /etc/passwd /etc/group /etc/fonts)
fc_etc="$gtk3/fontconfig-chain/prefix/etc/fonts"
stage2() {
	local root="$work/rootfs" t entry name f
	"$here/../btop-wasm/build-btop-wasm.sh" --rootfs-only
	for t in "${trees[@]}"; do
		[[ -d "$t" ]] || fail "missing root file system $t"
	done
	rm -rf -- "$root"
	python3 -I "$here/rootfs.py" union "$root" "${trees[@]}" --skip "${union_skip[@]}" > "$logs/rootfs.log" 2>&1 || fail "rootfs union (see $logs/rootfs.log)"
	[[ -s "$fc_etc/fonts.conf" ]] || fail "missing $fc_etc/fonts.conf (run build-gtk3-broadway.sh)"
	mkdir -p "$root/etc/fonts" "$root/opt"
	cp -rL -- "$fc_etc/." "$root/etc/fonts/"
	# one descriptor per program, and the aliases (xfrun4 is
	# xfce4-appfinder started under that name, as upstream's symlink;
	# Thunar is the session manager's spelling of thunar)
	for entry in "${programs[@]}"; do
		read -r name _ <<< "$entry"
		[[ "$name" == busybox || " ${helpers[*]} " == *" $name="* ]] && continue
		printf '#!vibeos-wasm %s\n' "$name" > "$root/usr/bin/$name"
	done
	for entry in "${helpers[@]}"; do
		mkdir -p "$root/$(dirname "${entry#*=}")"
		printf '#!vibeos-wasm %s\n' "${entry%%=*}" > "$root/${entry#*=}"
		chmod 755 "$root/${entry#*=}"
	done
	for entry in "${aliases[@]}"; do
		rm -f -- "$root/usr/bin/${entry%%=*}"
		printf '#!vibeos-wasm %s\n' "${entry#*=}" > "$root/usr/bin/${entry%%=*}"
	done
	# upstream session service files, with Exec paths for the guest rootfs
	mkdir -p "$root/usr/share/dbus-1/services"
	cp "$repo"/wasm/xfce/dbus-wasm/services/*.service "$root/usr/share/dbus-1/services/"
	# a descriptor of a program this session does not have (notify-watch,
	# the notifyd page's test client) goes
	for f in $(grep -lr '^#!/usr/lib/vibeos/wasm-program' "$root/usr/bin" "$root/bin" || true); do
		note "INFO no program for ${f#"$root"}: descriptor left out"
		rm -f -- "$f"
	done
	# the user (docs/UNIFIED_KERNEL.md): user, uid 1000, home /home/user and
	# the shell dsh, as in the vibeOS kernel; the programs' own trees carry
	# the session port's xfce user, which this overlay replaces
	cp "$here"/rootfs/etc/{passwd,group,profile,os-release} "$root/etc/"
	# the descriptor of a host program: a program of the vibeOS kernel
	# (dsh, its commands, node), started by the page's host bridge
	# (src/dom/nativeHost.ts). The page points the names of the vibeOS
	# kernel's commands at this one file (vibeos-session.mjs); /bin/dsh is
	# the user's shell
	mkdir -p "$root/usr/lib/vibeos"
	printf '#!vibeos-wasm vibeos-host\n' > "$root/usr/lib/vibeos/host-command"
	cp "$root/usr/lib/vibeos/host-command" "$root/bin/dsh"
	chmod 755 "$root"/usr/bin/* "$root"/bin/* "$root/usr/lib/vibeos/host-command"
	# the system xsettings channel (xfce4-settings' own xfsettingsd/xsettings.xml,
	# staged by build-xfce-settings-wasm.sh), where distributions install it
	mkdir -p "$root/etc/xdg/xfce4/xfconf/xfce-perchannel-xml"
	cp "$parity/xfce-settings-wasm/www/xsettings-default.xml" "$root/etc/xdg/xfce4/xfconf/xfce-perchannel-xml/xsettings.xml"
	# the native shell's system channels. An explicit xfce4-session starts only
	# programs present in this runtime. The session page does not start it or
	# the shell at boot: window.vibeosSession leaves that policy to the frontend
	cp "$parity/xfce-panel-wasm/www/xfce4-panel-default.xml" "$root/etc/xdg/xfce4/xfconf/xfce-perchannel-xml/xfce4-panel.xml"
	cp "$parity/xfdesktop-wasm/www/xfce4-desktop.xml" "$root/etc/xdg/xfce4/xfconf/xfce-perchannel-xml/xfce4-desktop.xml"
	cp "$here/rootfs/etc/xdg/xfce4/xfconf/xfce-perchannel-xml/xfce4-session.xml" "$root/etc/xdg/xfce4/xfconf/xfce-perchannel-xml/xfce4-session.xml"
	# Tango at 44, 48, 64 and 88 px, rendered from its SVGs: the programs'
	# trees carry its PNGs up to 32 px, from which GTK scaled the bottom
	# panel's 44 px launchers and xfdesktop's 48 px icons up. 44 and 88 are
	# those launchers at scale 1 and 2 (tango-sizes.mjs lists them in
	# index.theme), so GTK draws them unscaled
	node "$here/tango-sizes.mjs" "$root" 44 48 64 88 >> "$logs/rootfs.log" || fail "tango-sizes.mjs (see $logs/rootfs.log)"
	# the icons the programs ask for that their trees lack: the Xfce
	# components' hicolor icons where upstream installs them (xfce4-about's
	# component list, Default Applications) and the Adwaita fallback theme
	# that holds the symbolic icons, rendered from SVG (icon-data.mjs)
	node "$here/icon-data.mjs" "$root" "$demo" "$deps/src" "$parity/xfwm4-settings-wasm/src/xfwm4-4.20.0" >> "$logs/rootfs.log" || fail "icon-data.mjs (see $logs/rootfs.log)"
	# GTK 3 themes beside GTK's builtin Adwaita, Adwaita-dark and
	# HighContrast: Arc and its variants, the theme family the HTML desktop
	# draws (src/dom/gtkTheme.ts, public/themes/arc), from the build host's
	# Debian arc-theme package (release 20221218, the release
	# public/themes/arc/SOURCE names). Their assets are PNG in gtk.gresource,
	# which the wasm gdk-pixbuf loads.
	for t in Arc Arc-Dark Arc-Darker Arc-Lighter; do
		[[ -s "/usr/share/themes/$t/gtk-3.0/gtk.gresource" ]] || fail "missing /usr/share/themes/$t/gtk-3.0 (install arc-theme on the build host)"
		mkdir -p "$root/usr/share/themes/$t/gtk-3.0"
		cp "/usr/share/themes/$t/index.theme" "$root/usr/share/themes/$t/"
		cp "/usr/share/themes/$t/gtk-3.0/"{gtk.css,gtk-dark.css,gtk.gresource,thumbnail.png} "$root/usr/share/themes/$t/gtk-3.0/"
	done
	note "INFO GTK themes: $(cd "$root/usr/share/themes" && for t in *; do [[ -d "$t/gtk-3.0" ]] && printf '%s ' "$t"; done)($(dpkg-query -W -f='${Package} ${Version}' arc-theme 2>/dev/null))"
	# Tango has no application-x-generic, the icon GIO falls back to for a type
	# without its own (g_content_type_get_icon ()): an empty file, which is
	# application/x-zerosize, showed on the desktop as a label with no icon
	# (Create Document > Empty File). Tango's own generic file is unknown.
	for f in "$root"/usr/share/icons/Tango/*/mimetypes/unknown.png; do
		[[ -e "${f%/*}/application-x-generic.png" ]] || cp "$f" "${f%/*}/application-x-generic.png"
	done
	[[ -s "$root/usr/share/icons/Tango/48x48/mimetypes/application-x-generic.png" ]] ||
		fail 'Tango has no 48 px application-x-generic icon'
	# the caches the union invalidates, compiled again from its sources
	glib-compile-schemas --strict "$root/usr/share/glib-2.0/schemas" || fail 'glib-compile-schemas'
	# GIO takes a type's applications (Thunar's Open and Open With, the
	# recommended list) from mimeinfo.cache only, never from the MimeType
	# lines themselves (gdesktopappinfo.c desktop_file_dir_unindexed_read_mimeapps_lists),
	# so without it no file type has an application
	update-desktop-database --quiet "$root/usr/share/applications" || fail 'update-desktop-database'
	grep -q '^text/plain=.*org[.]xfce[.]mousepad[.]desktop' "$root/usr/share/applications/mimeinfo.cache" ||
		fail 'mimeinfo.cache names no application for text/plain'
	for t in "$root"/usr/share/icons/*/; do
		[[ -f "$t/index.theme" ]] || continue
		gtk-update-icon-cache --force --quiet "$t" || fail "gtk-update-icon-cache $t"
	done
	python3 -I "$here/rootfs.py" pack "$root" "$www/rootfs.data" "$www/rootfs.json" >> "$logs/rootfs.log" || fail "rootfs pack (see $logs/rootfs.log)"
	note "PASS root file system: $(tail -1 "$logs/rootfs.log"); rootfs.data $(stat -c %s "$www/rootfs.data") bytes; $(find "$root/etc/skel" -type f | wc -l) files in /etc/skel"
}

# --------------------------------------------------------------------
# Stage 3: the programs
# --------------------------------------------------------------------
validate() {
	"$wasm_opt" --all-features "$1" -o /dev/null > "$logs/validate-$(basename "$1").log" 2>&1 ||
		fail "$1 is not a valid wasm module: $(head -1 "$logs/validate-$(basename "$1").log")"
}
optimize() {
	# emcc's own -O2 runs --post-emscripten after --fpcast-emu, which breaks
	# validation (docs/XFCE_BROADWAY_BROWSER.md, "Optimized link")
	"$wasm_opt" "$1" -O2 -g -o "$1" >> "$logs/$(basename "$1" .wasm)-link.log" 2>&1 || fail "wasm-opt of $1"
}
no_signature_mismatch() {
	if grep -q 'function signature mismatch' "$1"; then
		grep -A2 'function signature mismatch' "$1" >&2
		fail "wasm-ld reported a function signature mismatch ($1)"
	fi
}
# the link flags of a process without GTK (build-terminal-wasm.sh proc_link)
proc_link=(
	-pthread -O1 -sASSERTIONS=0 -sEXIT_RUNTIME=1 -sMODULARIZE=1 -sENVIRONMENT=web,worker
	-Wl,--wrap=exit "${wraps[@]/#/-Wl,--wrap=}" "${passwd_ldflags[@]}"
	-sALLOW_MEMORY_GROWTH=1 -sERROR_ON_UNDEFINED_SYMBOLS=1 --js-library "$kfd_js"
	-sEXPORTED_RUNTIME_METHODS=FS,ENV,HEAPU8,UTF8ToString -sEXPORTED_FUNCTIONS=_main,_malloc,_free
	"-sINCOMING_MODULE_JS_API=[arguments,thisProgram,locateFile,mainScriptUrlOrBlob,instantiateWasm,print,printErr,preRun,onExit,onAbort]"
)

sync_objects() {
	[[ -s "$sync_loader_obj" ]] || fail "missing $sync_loader_obj (run --stage=1)"
	[[ -s "$sync_module_obj" && -s "$sync_common_lib" ]] ||
		fail "missing $sync_module_obj or $sync_common_lib (run build-xfce-settings-wasm.sh)"
}

# writes $work/NAME-link.sh, the session link of a program from its saved
# link (relink.py)
relink_saved() {
	# every GTK program of the session gets the GTK frame (relink.py adds it
	# to a link with GTK only): without it GTK draws its own client-side
	# titlebar, shadow and window buttons inside the vibeOS frame
	# (xfce4-notifyd-config, xfce4-notifyd, gtk-client did)
	local name="$1" factory="$2" script="$parity/$3" dir="$parity/$4" add_frame=1 extra_exports=''
	[[ -s "$script" ]] || fail "missing saved link $script (run that program's build)"
	[[ -s "$nofd_obj" ]] || fail "missing $nofd_obj (run --stage=1)"
	[[ -s "$dirmon_obj" ]] || fail "missing $dirmon_obj (run --stage=1)"
	case "$name" in
	# the window list of the panel's libxfce4windowing (the tasklist,
	# Docklike in wrapper-2.0), fed by the page (proc-worker.js nativeShell)
	xfce4-panel | wrapper-2.0)
		extra_exports='_vibeos_native_shell_begin,_vibeos_native_shell_window,_vibeos_native_shell_end,_vibeos_native_shell_icon'
		;;
	esac
	local extra_objs="$nofd_obj $dirmon_obj" extra_wraps="${nofd_wraps[*]} ${dirmon_wraps[*]}"
	if grep -Eq -- '(libxfconf-0\.a|-lxfconf-0)\b' "$script"; then
		[[ -s "$xfconf_cache_obj" ]] || fail "missing $xfconf_cache_obj (run --stage=1)"
		extra_objs+=" $xfconf_cache_obj"
		if grep -q -- '-lvibeos-broadway-wasm-client' "$script"; then
			sync_objects
			extra_objs+=" $sync_loader_obj $sync_common_lib"
			# the settings dialogs' own links have the module already
			grep -q 'gtk-settings-module\.o' "$script" || extra_objs+=" $sync_module_obj"
			extra_wraps+=" ${sync_loader_wraps[*]}"
		fi
	fi
	if [[ "$name" == xfce4-terminal ]]; then
		[[ -s "$vte_obj" ]] || fail "missing $vte_obj (run --stage=1)"
		extra_objs+=" $vte_obj"
		extra_wraps+=" ${vte_wraps[*]}"
	fi
	python3 -I "$here/relink.py" "$script" "$dir" "$www/$name.js" "$kfd_js" "${runtime_objs[*]} $extra_objs" "${wraps[*]} $extra_wraps" "$frame_obj" "$add_frame" "$extra_exports" \
		> "$work/$name-link.sh" 2> "$logs/$name-relink.log" || fail "relink.py $name: $(cat "$logs/$name-relink.log")"
	grep -q -- "-sEXPORT_NAME=$factory\b" "$work/$name-link.sh" || fail "$name: the saved link does not export $factory"
}

# A failed relink must not leave the previous link in $www: stage 4 would
# stage it as if it were current (gtk-shell.wasm on 2026-11-25, when the
# chain that ran stage 3 lost its exit status), so each link removes its
# old output first and stage 4 reports "missing program" instead.
link_saved() {
	local name="$1" begin=$SECONDS
	rm -f -- "$www/$name.js" "$www/$name.wasm"
	relink_saved "$@"
	bash "$work/$name-link.sh" > "$logs/$name-link.log" 2>&1 || {
		grep -E 'error|undefined symbol|duplicate symbol' "$logs/$name-link.log" | head -30 >&2
		fail "link of $name (see $logs/$name-link.log)"
	}
	no_signature_mismatch "$logs/$name-link.log"
	# proc-worker.js passes the script to its pthread workers this way
	grep -q 'Module\["mainScriptUrlOrBlob"\]' "$www/$name.js" || fail "$name.js does not take mainScriptUrlOrBlob"
	validate "$www/$name.wasm"
	optimize "$www/$name.wasm"
	rm -f -- "$www/$name.data"
	note "PASS linked $name in $((SECONDS - begin)) s: $(stat -c %s "$www/$name.wasm") bytes ($(cat "$logs/$name-relink.log"))"
}

# one module for several programs: their session links merged (multicall.py)
link_shared() {
	local module="$1" factory="$2" begin=$SECONDS entry name f link dir args=()
	shift 2
	rm -f -- "$www/$module.js" "$www/$module.wasm"
	for name in "$@"; do
		for entry in "${programs[@]}"; do
			read -r f _ _ link dir <<< "$entry"
			[[ "$f" == "$name" ]] || continue
			read -r _ f _ <<< "$entry"
			relink_saved "$name" "$f" "$link" "$dir"
			args+=("$name=$work/$name-link.sh")
			rm -f -- "$www/$name.js" "$www/$name.wasm" "$www/$name.data"
		done
	done
	(($# == ${#args[@]})) || fail "$module: a program of the module is not in the program table"
	rm -rf -- "${work:?}/${module:?}"
	python3 -I "$here/multicall.py" "$www/$module.js" "$factory" "$work/$module" "$demo/toolchains/emsdk/upstream/bin" "$obj/self-dlfcn.o" "${args[@]}" \
		> "$work/$module-link.sh" 2> "$logs/$module-relink.log" || fail "multicall.py $module: $(cat "$logs/$module-relink.log")"
	bash "$work/$module-link.sh" > "$logs/$module-link.log" 2>&1 || {
		grep -E 'error|undefined symbol|duplicate symbol' "$logs/$module-link.log" | head -30 >&2
		fail "link of $module (see $logs/$module-link.log)"
	}
	no_signature_mismatch "$logs/$module-link.log"
	grep -q 'Module\["mainScriptUrlOrBlob"\]' "$www/$module.js" || fail "$module.js does not take mainScriptUrlOrBlob"
	grep -q 'Module\["instantiateWasm"\]' "$www/$module.js" || fail "$module.js does not take instantiateWasm"
	validate "$www/$module.wasm"
	optimize "$www/$module.wasm"
	rm -f -- "$www/$module.data"
	note "PASS linked $module ($*) in $((SECONDS - begin)) s: $(stat -c %s "$www/$module.wasm") bytes ($(cat "$logs/$module-relink.log"))"
}

link_about() {
	local about="$parity/xfce-panel-wasm/xfce4-about" begin=$SECONDS broadway_libs
	[[ -s "$about/main.o" && -s "$about/self-symbols.o" ]] || fail 'missing xfce4-about objects (run build-xfce-panel-wasm.sh)'
	broadway_libs="$(pkg-config --libs --maximum-traverse-depth=2 vibeos-broadway-wasm-client)"
	# build-xfce-panel-wasm.sh step 4: libxfce4ui whole (GtkBuilder finds
	# XfceTitledDialog by its *_get_type (), self dlsym)
	# shellcheck disable=SC2046,SC2086
	[[ -s "$xfconf_cache_obj" ]] || fail "missing $xfconf_cache_obj (run --stage=1)"
	sync_objects
	emcc "$about/main.o" "${runtime_objs[@]}" "$xfconf_cache_obj" "$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" \
		"$sync_loader_obj" "$sync_module_obj" "$sync_common_lib" "${sync_loader_wraps[@]/#/-Wl,--wrap=}" \
		"$obj/self-dlfcn.o" "$about/self-symbols.o" "$frame_obj" \
		$broadway_libs -L"$prefix/lib" -Wl,--whole-archive -lxfce4ui-2 -Wl,--no-whole-archive \
		$(pkg-config --libs --static libxfce4ui-2 libxfce4util-1.0 gtk+-3.0) \
		-pthread -sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@24 \
		-sERROR_ON_UNDEFINED_SYMBOLS=1 -sPROXY_TO_PTHREAD=1 -sEXIT_RUNTIME=1 -sPTHREAD_POOL_SIZE=8 \
		-Wl,--wrap=exit "${wraps[@]/#/-Wl,--wrap=}" "${passwd_ldflags[@]}" --js-library "$kfd_js" \
		-Wl,--wrap=gtk_init,--wrap=gtk_init_check,--wrap=gtk_init_with_args \
		-sSTACK_SIZE=4194304 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 -sINITIAL_MEMORY=134217728 -sALLOW_MEMORY_GROWTH=1 \
		-sMODULARIZE=1 -sEXPORT_NAME=createXfce4About -sENVIRONMENT=web,worker -sASSERTIONS=0 -O0 --profiling-funcs \
		-sEXPORTED_FUNCTIONS=_main,_malloc,_free,_broadway_wasm_client_deliver \
		-sEXPORTED_RUNTIME_METHODS=UTF8ToString,HEAPU8,ENV,FS,wasmMemory \
		"-sINCOMING_MODULE_JS_API=[arguments,thisProgram,locateFile,mainScriptUrlOrBlob,instantiateWasm,print,printErr,preRun,onExit,onAbort]" \
		-o "$www/xfce4-about.js" > "$logs/xfce4-about-link.log" 2>&1 || {
		grep -E 'error|undefined symbol|duplicate symbol' "$logs/xfce4-about-link.log" | head -30 >&2
		fail "link of xfce4-about (see $logs/xfce4-about-link.log)"
	}
	no_signature_mismatch "$logs/xfce4-about-link.log"
	validate "$www/xfce4-about.wasm"
	optimize "$www/xfce4-about.wasm"
	note "PASS linked xfce4-about in $((SECONDS - begin)) s: $(stat -c %s "$www/xfce4-about.wasm") bytes"
}

# xfconfd and xfconf-query: build-dbus-wasm.sh links them as ES modules
# for a page; here they are processes, so xfconfd keeps the user's
# channels in the shared home (~/.config/xfce4/xfconf) and xfconf-query
# runs from a shell like any program
link_xfconf() {
	local name="$1" factory="$2" begin=$SECONDS xb="$dbus/build-xfconf-4.21.2" objs glib_libs
	shift 2
	# shellcheck disable=SC2207
	glib_libs=($(pkg-config --libs --static gio-unix-2.0 gthread-2.0))
	emcc -o "$www/$name.js" "$@" "${runtime_objs[@]}" "$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" \
		-L"$merged" -Wl,--start-group "${glib_libs[@]}" -Wl,--end-group \
		-sPROXY_TO_PTHREAD=1 -sPTHREAD_POOL_SIZE=8 -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 \
		-sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@20 \
		-sINITIAL_MEMORY=67108864 -sEXPORT_NAME="$factory" "${proc_link[@]}" -g2 \
		> "$logs/$name-link.log" 2>&1 || {
		grep -E 'error|undefined symbol|duplicate symbol' "$logs/$name-link.log" | head -30 >&2
		fail "link of $name (see $logs/$name-link.log)"
	}
	no_signature_mismatch "$logs/$name-link.log"
	validate "$www/$name.wasm"
	note "PASS linked $name in $((SECONDS - begin)) s: $(stat -c %s "$www/$name.wasm") bytes"
}

# iceauth has no GLib code: relink the real upstream objects with libICE and
# the process runtime exactly as build-session-wasm.sh stage 2 does. xfce4-session
# runs it as a child to publish and remove the XSMP authority entries.
link_iceauth() {
	local ice="$parity/xfce-session-wasm/src/iceauth-1.0.11" begin=$SECONDS
	[[ -s "$ice/iceauth.o" && -s "$ice/process.o" ]] || fail 'missing iceauth objects (run build-session-wasm.sh --stage=1)'
	emcc "$ice/iceauth.o" "$ice/process.o" \
		"$obj/vibeos-proc.o" "$obj/vibeos-proc-write.o" "$obj/vibeos-kfd.o" "$obj/vibeos-proc-poll.o" "$obj/vibeos-user.o" "$obj/vibeos-cpu.o" "$obj/vibeos-cpu-live.o" \
		-L"$parity/xfce-session-wasm/prefix/lib" -lICE "${proc_link[@]}" \
		-sSTACK_SIZE=1048576 -sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@20 \
		-sPTHREAD_POOL_SIZE=2 -sEXPORT_NAME=createIceauth -o "$www/iceauth.js" \
		> "$logs/iceauth-link.log" 2>&1 || {
		grep -E 'error|undefined symbol|duplicate symbol' "$logs/iceauth-link.log" | head -30 >&2
		fail "link of iceauth (see $logs/iceauth-link.log)"
	}
	no_signature_mismatch "$logs/iceauth-link.log"
	validate "$www/iceauth.wasm"
	note "PASS linked iceauth in $((SECONDS - begin)) s: upstream iceauth 1.0.11, $(stat -c %s "$www/iceauth.wasm") bytes"
}

# xfwm4 (xfwm4.c): the session's xfwm4, which stands for the HTML window
# manager. xfce4-appearance-settings offers "Set matching Xfwm4 theme" only
# when an xfwm4 is in PATH. No GLib: musl and the process runtime.
link_xfwm4() {
	local begin=$SECONDS
	emcc -pthread -O2 -Wall -c "$here/xfwm4.c" -o "$obj/xfwm4.o" > "$logs/xfwm4-link.log" 2>&1 ||
		fail "xfwm4.c (see $logs/xfwm4-link.log)"
	emcc "$obj/xfwm4.o" \
		"$obj/vibeos-proc.o" "$obj/vibeos-proc-write.o" "$obj/vibeos-kfd.o" "$obj/vibeos-proc-poll.o" "$obj/vibeos-user.o" "$obj/vibeos-cpu.o" "$obj/vibeos-cpu-live.o" \
		"${proc_link[@]}" -sSTACK_SIZE=1048576 -sPTHREAD_POOL_SIZE=1 -sEXPORT_NAME=createXfwm4 -o "$www/xfwm4.js" \
		>> "$logs/xfwm4-link.log" 2>&1 || {
		grep -E 'error|undefined symbol|duplicate symbol' "$logs/xfwm4-link.log" | head -30 >&2
		fail "link of xfwm4 (see $logs/xfwm4-link.log)"
	}
	no_signature_mismatch "$logs/xfwm4-link.log"
	validate "$www/xfwm4.wasm"
	note "PASS linked xfwm4 in $((SECONDS - begin)) s: the session's xfwm4 (xfwm4.c), $(stat -c %s "$www/xfwm4.wasm") bytes"
}

# GtkIconTheme lookup for page-native windows. No GTK window or display
# connection is created; the theme is the native xsettings channel value.
link_window_icon() {
	local begin=$SECONDS broadway_libs
	broadway_libs="$(pkg-config --libs --maximum-traverse-depth=2 vibeos-broadway-wasm-client)"
	# shellcheck disable=SC2046,SC2086
	emcc -pthread -O2 -I"$gtk_src/gdk/broadway" $(pkg-config --cflags gtk+-3.0) -c "$here/window-icon.c" -o "$obj/window-icon.o" > "$logs/window-icon-link.log" 2>&1 ||
		fail "window-icon.c (see $logs/window-icon-link.log)"
	rm -f "$www/vibeos-window-icon.js" "$www/vibeos-window-icon.wasm"
	# shellcheck disable=SC2046,SC2086
	emcc "$obj/window-icon.o" "${runtime_objs[@]}" "$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" \
		$broadway_libs $(pkg-config --libs --static gtk+-3.0) \
		"${proc_link[@]}" -sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@24 \
		-sPROXY_TO_PTHREAD=1 -sSTACK_SIZE=1048576 -sPTHREAD_POOL_SIZE=2 -sEXPORT_NAME=createWindowIcon \
		-o "$www/vibeos-window-icon.js" >> "$logs/window-icon-link.log" 2>&1 ||
		fail "link of window-icon (see $logs/window-icon-link.log)"
	no_signature_mismatch "$logs/window-icon-link.log"
	validate "$www/vibeos-window-icon.wasm"
	note "PASS linked GTK window icon helper in $((SECONDS - begin)) s"
}

link_busybox() {
	local bb="$parity/terminal-wasm/src/busybox-1.37.0" dir libs=() begin=$SECONDS
	[[ -f "$bb/applets/built-in.o" ]] || fail 'missing BusyBox objects (run build-terminal-wasm.sh --stage=3)'
	for dir in archival archival/libarchive console-tools coreutils coreutils/libcoreutils debianutils klibc-utils e2fsprogs \
		editors findutils init libbb libpwdgrp loginutils mailutils miscutils modutils networking networking/libiproute \
		networking/udhcp printutils procps runit selinux shell sysklogd util-linux util-linux/volume_id; do
		[[ -f "$bb/$dir/lib.a" ]] && libs+=("$bb/$dir/lib.a")
		[[ -f "$bb/$dir/built-in.o" ]] && libs+=("$bb/$dir/built-in.o")
	done
	emcc -o "$www/busybox.js" "$bb/applets/built-in.o" -Wl,--start-group "${libs[@]}" -Wl,--end-group \
		"${runtime_objs[@]}" "$obj/vibeos-kpipe.o" "$obj/vibeos-proc-poll.o" -Wl,--wrap=pipe -Wl,--wrap=pipe2 \
		"${proc_link[@]}" -sSTACK_SIZE=1048576 -sPTHREAD_POOL_SIZE=2 -sEXPORT_NAME=create_busybox \
		> "$logs/busybox-link.log" 2>&1 || {
		grep -E 'error|undefined symbol' "$logs/busybox-link.log" | head -30 >&2
		fail "link of busybox (see $logs/busybox-link.log)"
	}
	validate "$www/busybox.wasm"
	note "PASS linked busybox in $((SECONDS - begin)) s: BusyBox 1.37.0, $(stat -c %s "$www/busybox.wasm") bytes"
}

# fastfetch: the objects of build-fastfetch-wasm.sh with the runtime, the
# kernel's pipes and poll () (it reads the output of the programs it starts),
# posix_spawn () on vfork () (vibeos-spawn.c) and libxfconf-0 over the
# session bus (the Xfce theme, icon, font and cursor settings)
link_fastfetch() {
	local ff="$parity/fastfetch-wasm/build" xb="$dbus/build-xfconf-4.21.2" begin=$SECONDS objs glib_libs
	[[ -s "$ff/objects.txt" ]] || fail 'missing fastfetch objects (run fastfetch-wasm/build-fastfetch-wasm.sh)'
	mapfile -t objs < "$ff/objects.txt"
	# shellcheck disable=SC2207
	glib_libs=($(pkg-config --libs --static gio-unix-2.0 gthread-2.0))
	emcc -o "$www/fastfetch.js" "${objs[@]}" "${runtime_objs[@]}" "$obj/vibeos-kpipe.o" "$obj/vibeos-proc-poll.o" \
		"$obj/vibeos-spawn.o" -Wl,--wrap=pipe -Wl,--wrap=pipe2 \
		"$xb/xfconf/libxfconf-0.a" "$xb/common/libxfconf-gvaluefuncs.a" "$prefix/lib/libxfce4util.a" \
		"$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" \
		-L"$merged" -Wl,--start-group "${glib_libs[@]}" -Wl,--end-group \
		-sPROXY_TO_PTHREAD=1 -sPTHREAD_POOL_SIZE=8 -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 \
		-sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@20 \
		-sINITIAL_MEMORY=67108864 -sEXPORT_NAME=createFastfetch "${proc_link[@]}" -g2 \
		> "$logs/fastfetch-link.log" 2>&1 || {
		grep -E 'error|undefined symbol|duplicate symbol' "$logs/fastfetch-link.log" | head -30 >&2
		fail "link of fastfetch (see $logs/fastfetch-link.log)"
	}
	no_signature_mismatch "$logs/fastfetch-link.log"
	validate "$www/fastfetch.wasm"
	note "PASS linked fastfetch in $((SECONDS - begin)) s: fastfetch 2.71.0, $(stat -c %s "$www/fastfetch.wasm") bytes"
}

stage3() {
	local entry name factory display link dir module members xb="$dbus/build-xfconf-4.21.2"
	shopt -s dotglob
	for entry in "${shared[@]}"; do
		read -r module factory members <<< "$entry"
		# shellcheck disable=SC2086
		[[ -n "$only_program" && "$only_program" != "$module" && " $members " != *" $only_program "* ]] && continue
		check_disk
		# shellcheck disable=SC2086
		link_shared "$module" "$factory" $members
	done
	for entry in "${programs[@]}"; do
		read -r name factory display link dir <<< "$entry"
		[[ -n "$only_program" && "$only_program" != "$name" ]] && continue
		[[ -n "$(shared_module "$name")" ]] && continue
		check_disk
		case "$name" in
		xfce4-about) link_about ;;
		iceauth) link_iceauth ;;
		xfconfd)
			[[ -s "$xfconfd_ready_obj" ]] || fail "missing $xfconfd_ready_obj (run --stage=1)"
			link_xfconf xfconfd createXfconfd "$xb"/xfconfd/xfconfd.js.p/*.o "$xfconfd_ready_obj" -Wl,--wrap=g_bus_own_name \
				"$xb/common/libxfconf-common.a" "$xb/common/libxfconf-dbus.a" \
				"$xb/common/libxfconf-gvaluefuncs.a" "$prefix/lib/libxfce4util.a"
			;;
		xfconf-query)
			link_xfconf xfconf-query createXfconfQuery "$xb/xfconf-query/xfconf-query.js.p/main.c.o" \
				"$xb/common/libxfconf-gvaluefuncs.a" "$xb/xfconf/libxfconf-0.a" "$prefix/lib/libxfce4util.a"
			;;
		busybox) link_busybox ;;
		fastfetch) link_fastfetch ;;
		btop)
			BTOP_RUNTIME_OBJECTS="$obj" BTOP_OUTPUT_DIR="$www" "$here/../btop-wasm/build-btop-wasm.sh"
			validate "$www/btop.wasm"
			;;
		xfwm4) link_xfwm4 ;;
			vibeos-window-icon) link_window_icon ;;
		*) link_saved "$name" "$factory" "$link" "$dir" ;;
		esac
	done
	shopt -u dotglob
}

# --------------------------------------------------------------------
# Stage 4: the page
# --------------------------------------------------------------------
stage4() {
	local entry name factory display link dir f module script first=1
	for entry in "${programs[@]}"; do
		read -r name _ <<< "$entry"
		module="$(shared_module "$name")"
		[[ -s "$www/${module:-$name}.js" && -s "$www/${module:-$name}.wasm" ]] || fail "missing program $name (stage 3)"
		[[ -z "$module" || ! -e "$www/$name.wasm" ]] || fail "$www/$name.wasm is left from before $name was in $module (run --stage=3)"
	done
	[[ -s "$www/rootfs.data" && -s "$www/rootfs.json" ]] || fail 'missing root file system (stage 2)'
	printf '%s  %s\n' "$rawinflate_pin" "$gtk_src/gdk/broadway/rawinflate.min.js" | sha256sum --check --status ||
		fail 'pin mismatch: rawinflate.min.js'
	if printf '%s  %s\n' "$broadway_js_pin" "$broadway_js" | sha256sum --check --status; then
		note "INFO broadway.js: pinned upstream $broadway_js"
	else
		[[ "$broadway_js" != "$gtk_src/gdk/broadway/broadway.js" ]] || fail 'pin mismatch: upstream broadway.js'
		note "INFO broadway.js: $broadway_js (VIBEOS_BROADWAY_JS, sha256 $(sha256sum "$broadway_js" | cut -d' ' -f1))"
	fi
	# the program table the page reads: name -> { script, factory, display },
	# and the program's name in the module as entry for a shared module
	{
		printf '{\n'
		for entry in "${programs[@]}"; do
			read -r name factory display link dir <<< "$entry"
			[[ $first == 1 ]] || printf ',\n'
			first=0
			module="$(shared_module "$name")"
			if [[ -n "$module" ]]; then
				for f in "${shared[@]}"; do
					read -r script factory _ <<< "$f"
					[[ "$script" == "$module" ]] && break
				done
				printf '\t"%s": { "script": "%s.js", "factory": "%s", "display": %s, "entry": "%s" }' "$name" "$module" "$factory" "$([[ $display == 1 ]] && echo true || echo false)" "$name"
			else
				printf '\t"%s": { "script": "%s.js", "factory": "%s", "display": %s }' "$name" "$name" "$factory" "$([[ $display == 1 ]] && echo true || echo false)"
			fi
		done
		for entry in "${aliases[@]}"; do
			printf ',\n\t"%s": { "alias": "%s" }' "${entry%%=*}" "${entry#*=}"
		done
		printf '\n}\n'
	} > "$www/programs.json"
	python3 -I -c 'import json,sys; json.load(open(sys.argv[1]))' "$www/programs.json" || fail 'programs.json is not JSON'

	cp "$broadway_js" "$www/broadway.js"
	if [[ "$broadway_js" == "$gtk_src/gdk/broadway/broadway.js" ]]; then
		patch --batch --forward "$www/broadway.js" "$here/../patches/gtk-3.24.53-broadway-damage.patch"
	fi
	cp "$gtk_src/gdk/broadway/rawinflate.min.js" "$www/"
	cp "$broadway"/www/broadwayd.{js,wasm} "$www/"
	cp "$broadway_src"/www/{broadway-socket.js,broadway-split.js,broadway-display-page.js,broadway-display-worker.js} "$www/"
	cp "$kernel"/www/{proc-kernel.mjs,kernel-tty.mjs,kernel-fs.mjs,kernel-proc.mjs,kernel-counters.mjs,kernel-loadavg.mjs,kernel-browser-memory.mjs,proc-worker.js,pthread-port.js,kernel-worker.mjs,kernel-page.mjs,kernel-host-rpc.mjs,kernel-worker-broker.mjs,kernel-ice-rpc.mjs} "$www/"
	cp "$dbus"/www/{gdbus-wasm-bus.mjs,gdbus-wasm-bus.wasm} "$www/"
	# the bus runs in its own Worker (dbus-wasm-bus-worker.mjs); both files
	# come from the source, the bus module from build-dbus-wasm.sh
	cp "$repo"/wasm/xfce/dbus-wasm/{dbus-wasm-host.mjs,dbus-wasm-bus-worker.mjs,dbus-wire.mjs,gdbus-daemon.mjs,dbus-activation.mjs,dbus-js-client.mjs,dbus-helpers.mjs,dbus-system.mjs,dbus-fd-grants.mjs,udisks2-service.mjs} "$www/"
	cp "$here"/www/{index.html,vibeos-session.mjs,guest-timezone.mjs} "$www/"
	cp "$here/tzdata/zoneinfo.json" "$www/"
	rm -f -- "$www"/*.data.part
	for f in "$www"/*.js "$www"/*.mjs; do
		node --check "$f" > /dev/null 2>&1 || [[ "$f" == *.mjs ]] || fail "$f does not parse"
	done
	(cd "$www" && ls -l) > "$out/www-files.txt"
	note "PASS staged $www: $(find "$www" -type f | wc -l) files, $(du -sb "$www" | cut -f1) bytes"
}

stage_wanted 1 && stage1
stage_wanted 2 && stage2
stage_wanted 3 && stage3
stage_wanted 4 && stage4
note 'PASS build-vibeos-session-wasm.sh finished'
