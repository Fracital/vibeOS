#!/usr/bin/env bash
# Build upstream xfce4-session for wasm32 with a real XSMP stack.
#
# Stage 1  X.Org: xorgproto, xtrans (+ the wasm transport), libICE, libSM and
#          the iceauth program, from signed release tarballs pinned below.
# Stage 2  the vibeOS process runtime (spawn, wait, signals, inbox) and the
#          XSMP test programs (a libSM manager and client).
# Stage 3  upstream xfce4-session f6e8535b with
#          wasm/xfce/patches/xfce4-session-f6e8535b-broadway.patch.
# Stage 4  link the session, its logout tool and the demo client as worker
#          programs and stage the browser page.
#
# Nothing here edits other build trees: GTK, GLib, the Broadway host and the
# D-Bus modules are consumed from their own outputs (see
# docs/XFCE_SESSION_WASM.md). Every input is checked against its SHA-256.
#
# Usage: build-session-wasm.sh [--dry-run] [--stage=N]
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
out="$repo/.parity/xfce-session-wasm"
prefix="$out/prefix"
src="$out/src"
logs="$out/logs"
jobs=4
dry_run=0
only_stage=''
for arg in "$@"; do
	case "$arg" in
	--dry-run) dry_run=1 ;;
	--stage=*) only_stage="${arg#--stage=}" ;;
	*)
		echo 'Usage: build-session-wasm.sh [--dry-run] [--stage=N]' >&2
		exit 2
		;;
	esac
done

# X.Org release tarballs, all signed by the X.Org release manager (Alan
# Coopersmith, keys 3AB285232C46AE43D8E192F4DAB0F78EA6E7E2D2 and
# 2F7DBCAD5B30E668BBD516C1CFDF148828C642A7); the signatures were checked with
# gpg on November 22, 2026, and the SHA-256 below is what the build trusts.
xorg='https://xorg.freedesktop.org/releases/individual'
pins=(
	"xorgproto-2026.1 $xorg/proto/xorgproto-2026.1.tar.xz f9bfe4a9ed8c8ab9d2a3b0d49797f046052dadd06b7a8b45dbffaffb137e8290"
	"xtrans-1.6.0 $xorg/lib/xtrans-1.6.0.tar.xz faafea166bf2451a173d9d593352940ec6404145c5d1da5c213423ce4d359e92"
	"libICE-1.1.2 $xorg/lib/libICE-1.1.2.tar.xz 974e4ed414225eb3c716985df9709f4da8d22a67a2890066bc6dfc89ad298625"
	"libSM-1.2.6 $xorg/lib/libSM-1.2.6.tar.xz be7c0abdb15cbfd29ac62573c1c82e877f9d4047ad15321e7ea97d1e43d835be"
	"iceauth-1.0.11 $xorg/app/iceauth-1.0.11.tar.xz 9d633cf0d4d1d98e3ef02d18660372958b60a67016e8a72cd04093a8d8f8d4e9"
)
xtrans_patch="$here/patches/xtrans-1.6.0-wasm.patch"
xtrans_patch_sha='e90e4d5f7a1f7b52c30ece9a5d01fdf8d3aab7b580c243e92af14e2ccf9040bc'
ice_patch="$here/patches/libICE-1.1.2-wasm.patch"
ice_patch_sha='f363dd212daa286cbb60c0c3b5ed0246a9f3916218e269e74adc4aefedbc0414'

note() { printf '%s\n' "$*"; }
fail() {
	printf 'FAIL %s\n' "$*" >&2
	exit 1
}

check_sha() {
	local file="$1" want="$2"
	[[ -f "$file" ]] || fail "missing $file"
	local got
	got="$(sha256sum "$file" | cut -d' ' -f1)"
	[[ "$got" == "$want" ]] || fail "SHA-256 mismatch for $file: $got, expected $want"
}

fetch() {
	local name="$1" url="$2" sha="$3"
	local file="$out/sources/${url##*/}"
	mkdir -p "$out/sources"
	if [[ ! -f "$file" ]]; then
		((dry_run)) && fail "$file is not cached (dry run does not fetch)"
		curl -sSfL "$url" -o "$file.part"
		mv "$file.part" "$file"
	fi
	check_sha "$file" "$sha"
}

stage_wanted() {
	[[ -z "$only_stage" || "$only_stage" == "$1" ]]
}

[[ -f "$demo/toolchains/emsdk/emsdk_env.sh" ]] || fail "missing emsdk at $demo/toolchains/emsdk"
for pin in "${pins[@]}"; do
	read -r name url sha <<< "$pin"
	fetch "$name" "$url" "$sha"
done
check_sha "$xtrans_patch" "$xtrans_patch_sha"
check_sha "$ice_patch" "$ice_patch_sha"
if ((dry_run)); then
	note 'PASS dry run: toolchain, 5 X.Org archives and the xtrans and libICE patches match their pins'
	exit 0
fi

# shellcheck disable=SC1091
source "$demo/toolchains/emsdk/emsdk_env.sh" > /dev/null 2>&1
mkdir -p "$src" "$prefix" "$logs"
export PKG_CONFIG_PATH=''
export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig:$prefix/share/pkgconfig"
# every module of the session is a pthreads program (shared memory between
# the page and its workers), so every object is built with -pthread
xorg_cflags='-O2 -g -pthread'

extract() {
	local name="$1"
	rm -rf "${src:?}/$name"
	tar -C "$src" -xf "$out/sources/$name.tar.xz"
}

# Autotools X.Org packages, cross-compiled with emconfigure. emconfigure
# points pkg-config at the Emscripten sysroot, so the search path is passed
# to configure as an argument (a precious variable) instead. Transports:
# none of the socket ones (a wasm process has no Unix or TCP sockets that
# reach another process), only the wasm transport (-DWASMCONN).
xorg_configure() {
	local name="$1"
	shift
	(cd "$src/$name" && emconfigure ./configure --host=wasm32-unknown-emscripten \
		--prefix="$prefix" --disable-shared --enable-static "$@" \
		CFLAGS="$xorg_cflags" CPPFLAGS="-DWASMCONN=1 -I$prefix/include" \
		LDFLAGS="-pthread" PKG_CONFIG_LIBDIR="$PKG_CONFIG_LIBDIR" PKG_CONFIG_PATH='') > "$logs/$name-configure.log" 2>&1 ||
		fail "configure $name (see $logs/$name-configure.log)"
	(cd "$src/$name" && emmake make -j"$jobs" && emmake make install) > "$logs/$name-build.log" 2>&1 ||
		fail "build $name (see $logs/$name-build.log)"
}

stage1() {
	local marker="$out/.stage1"
	local fingerprint
	fingerprint="$(cat "$xtrans_patch" "$ice_patch" "$here/xtrans/Xtranswasm.c" | sha256sum | cut -d' ' -f1)"
	if [[ -f "$marker" && "$(cat "$marker")" == "$fingerprint" ]]; then
		note 'PASS stage 1 up to date (xorgproto, xtrans + wasm, libICE, libSM, iceauth)'
		return
	fi
	rm -rf "${prefix:?}"
	mkdir -p "$prefix"

	extract xorgproto-2026.1
	(cd "$src/xorgproto-2026.1" && emconfigure ./configure --host=wasm32-unknown-emscripten --prefix="$prefix" &&
		make install) > "$logs/xorgproto-build.log" 2>&1 || fail "xorgproto (see $logs/xorgproto-build.log)"
	note "PASS xorgproto 2026.1 headers and .pc files installed"

	extract xtrans-1.6.0
	(cd "$src/xtrans-1.6.0" && patch -p1 < "$xtrans_patch") > "$logs/xtrans-patch.log" 2>&1 ||
		fail "xtrans patch (see $logs/xtrans-patch.log)"
	cp "$here/xtrans/Xtranswasm.c" "$src/xtrans-1.6.0/"
	(cd "$src/xtrans-1.6.0" && emconfigure ./configure --host=wasm32-unknown-emscripten --prefix="$prefix" &&
		make install) > "$logs/xtrans-build.log" 2>&1 || fail "xtrans (see $logs/xtrans-build.log)"
	# xtrans installs its sources as headers; the transport is one more
	cp "$here/xtrans/Xtranswasm.c" "$prefix/include/X11/Xtrans/Xtranswasm.c"
	note "PASS xtrans 1.6.0 with the wasm transport (patch $xtrans_patch_sha)"

	extract libICE-1.1.2
	(cd "$src/libICE-1.1.2" && patch -p1 < "$ice_patch") > "$logs/libICE-patch.log" 2>&1 ||
		fail "libICE patch (see $logs/libICE-patch.log)"
	xorg_configure libICE-1.1.2 --disable-docs --disable-specs --without-xmlto --without-fop \
		--without-xsltproc --disable-unix-transport --disable-tcp-transport --disable-local-transport \
		--disable-ipv6 --disable-lint-library
	note "PASS libICE 1.1.2 ($(emnm "$prefix/lib/libICE.a" 2>/dev/null | grep -c ' T ') global functions)"

	extract libSM-1.2.6
	# without libuuid and without TCP, SmsGenerateClientID () returns NULL,
	# which upstream documents and xfce4-session handles with its own ids
	xorg_configure libSM-1.2.6 --disable-docs --without-xmlto --without-fop --without-xsltproc \
		--without-libuuid --disable-unix-transport --disable-tcp-transport --disable-local-transport \
		--disable-ipv6 --disable-lint-library
	note "PASS libSM 1.2.6 ($(emnm "$prefix/lib/libSM.a" 2>/dev/null | grep -c ' T ') global functions)"

	local symbols
	symbols="$(emnm "$prefix/lib/libICE.a" 2> /dev/null)"
	[[ "$symbols" != *_IceTransSocket* ]] || fail 'libICE contains a socket transport'
	[[ "$symbols" == *_IceTransWasmFuncs* ]] || fail 'libICE has no wasm transport'

	# iceauth: upstream's ICE authority editor, which xfce4-session runs to
	# publish its cookies. Its objects are linked as a process in stage 2.
	extract iceauth-1.0.11
	(cd "$src/iceauth-1.0.11" && emconfigure ./configure --host=wasm32-unknown-emscripten --prefix="$prefix" \
		CFLAGS="$xorg_cflags" LDFLAGS="-pthread" PKG_CONFIG_LIBDIR="$PKG_CONFIG_LIBDIR" PKG_CONFIG_PATH='' &&
		emmake make -j"$jobs") > "$logs/iceauth-build.log" 2>&1 || fail "iceauth (see $logs/iceauth-build.log)"
	ls "$src"/iceauth-1.0.11/*.o > /dev/null || fail 'iceauth objects missing'
	note "PASS iceauth 1.0.11 objects ($(ls "$src"/iceauth-1.0.11/*.o | wc -l) files)"
	echo "$fingerprint" > "$marker"
}

# --------------------------------------------------------------------
# Stage 2: process runtime, patched GLib spawn, XSMP smoke programs
# --------------------------------------------------------------------
glib_src="$demo/upstream/glib"
glib_build="$demo/build/glib-wasm-devbox"
gtk3="$repo/.parity/xfce-gtk3-build"
merged="$gtk3/merged-prefix/lib"
gspawn_in_sha='f89484aaa09ac36378617f122f49a4f7fb541bfc0ab407f3b31eebc1a5bd10c4'
gspawn_out_sha='e43a9616676feb8cae9e18629915c6b164f30ab7b6ea746a9491487bd352d550'
gspawn_patch="$here/patches/glib-2.86.0-gspawn-wasm.patch"
gspawn_patch_sha='55cddece72b2297efc383c6c7e4bdbc7b8ab0f766e57065c3216a00c0eb2c25a'
obj="$out/obj"
www="$out/www"

# the libc entry points the kernel's C side wraps (vibeos-kfd.c,
# vibeos-proc.c), and its JS library: every process links them
# (docs/VIBEOS_SESSION.md)
kfd_wraps=(-Wl,--wrap=_exit -Wl,--wrap=_Exit -Wl,--wrap=quick_exit -Wl,--wrap=setpriority -Wl,--wrap=getpriority -Wl,--wrap=fsync -Wl,--wrap=fdatasync -Wl,--wrap=fallocate -Wl,--wrap=posix_fallocate -Wl,--wrap=ioctl -Wl,--wrap=fcntl -Wl,--wrap=dup -Wl,--wrap=dup2 -Wl,--wrap=dup3
	-Wl,--wrap=close -Wl,--wrap=open -Wl,--wrap=chdir -Wl,--wrap=__sigaction -Wl,--wrap=sigaction -Wl,--wrap=__ptsname_r -Wl,--wrap=ptsname_r
	--js-library "$here/proc/vibeos-kfd.js")
# common link flags of every process (one module per Web Worker)
proc_link=(
	-pthread -O1 -sASSERTIONS=0 -sEXIT_RUNTIME=1 -sMODULARIZE=1 -sENVIRONMENT=web,worker -Wl,--wrap=exit "${kfd_wraps[@]}"
	-sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1048576 -sERROR_ON_UNDEFINED_SYMBOLS=1
	-sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@20
	-sEXPORTED_RUNTIME_METHODS=FS,ENV,HEAPU8,UTF8ToString -sEXPORTED_FUNCTIONS=_main,_malloc,_free
	"-sINCOMING_MODULE_JS_API=[arguments,thisProgram,locateFile,mainScriptUrlOrBlob,print,printErr,preRun,onExit,onAbort]"
)

# the GLib objects every GLib process links instead of the archive member
glib_objects() {
	check_sha "$glib_src/glib/gspawn-posix.c" "$gspawn_in_sha"
	check_sha "$gspawn_patch" "$gspawn_patch_sha"
	mkdir -p "$out/glib-patched/glib" "$obj"
	cp "$glib_src/glib/gspawn-posix.c" "$out/glib-patched/glib/gspawn-posix.c"
	(cd "$out/glib-patched" && patch -p1 < "$gspawn_patch") > "$logs/gspawn-patch.log" 2>&1 ||
		fail "gspawn patch (see $logs/gspawn-patch.log)"
	check_sha "$out/glib-patched/glib/gspawn-posix.c" "$gspawn_out_sha"
	# the exact command that built the archive member, on the patched copy
	local cmd
	cmd="$(python3 -c '
import json, sys
for e in json.load(open(sys.argv[1] + "/compile_commands.json")):
    if e["file"].endswith("glib/gspawn-posix.c"):
        print(e["command"])
        break
' "$glib_build")"
	[[ -n "$cmd" ]] || fail "no compile command for gspawn-posix.c in $glib_build"
	cmd="${cmd/-MD -MQ glib\/libglib-2.0.a.p\/gspawn-posix.c.o -MF glib\/libglib-2.0.a.p\/gspawn-posix.c.o.d/}"
	cmd="${cmd/-o glib\/libglib-2.0.a.p\/gspawn-posix.c.o/-o $obj/gspawn-posix.o}"
	cmd="${cmd/..\/..\/upstream\/glib\/glib\/gspawn-posix.c/$out/glib-patched/glib/gspawn-posix.c}"
	# __FILE__ of the patched copy (it is under .parity) without the checkout
	# path; clang tries the longer prefix first
	cmd="$cmd -ffile-prefix-map=$repo/.parity/= -ffile-prefix-map=$repo/="
	(cd "$glib_build" && eval "$cmd") > "$logs/gspawn-compile.log" 2>&1 ||
		fail "compile patched gspawn-posix.c (see $logs/gspawn-compile.log)"
	note "PASS GLib 2.86.0 gspawn-posix.c with $(basename "$gspawn_patch") (result $gspawn_out_sha)"
}

# The user database. Emscripten 7.0.1's libc leaves musl's src/passwd out
# (tools/system_libs.py ignores the directory) and links weak stubs that
# answer ENOENT for every getpwuid_r ()/getpwnam_r () (emscripten_libc_stubs.c),
# so GLib names the user "somebody". These objects are musl's own lookup
# from the same Emscripten tree, compiled with the flags Emscripten uses for
# its musl (MuslInternalLibrary): getpwuid_r () reads /etc/passwd from the
# process's virtual file system (rootfs/etc/passwd, staged by stage 4 and
# by the panel build) and, for a user not listed there, asks nscd, which
# does not exist, so the answer is "no such user". Strong definitions,
# linked as objects, replace the weak stubs; nothing else changes. The group
# database (getgrgid (), getgrnam (): libxfce4util's kiosk reads the user's
# groups) is the same: musl's src/passwd/getgr*.c over weak stubs.
#
# getpwuid (), getpwnam () and getpwent () are the exception: their stubs
# are strong, so musl's getpwent.c is compiled with those three renamed to
# __wrap_* and every program links with -Wl,--wrap= for them (passwd_ldflags),
# the way it already wraps exit (): each reference goes to musl's lookup and
# the stub stays unreferenced.
passwd_sources=(getpw_r.c getpw_a.c getpwent_a.c nscd_query.c getpwent.c getgr_a.c getgr_r.c getgrent.c getgrent_a.c)
passwd_objs=()
for f in "${passwd_sources[@]}"; do passwd_objs+=("$obj/musl-passwd-${f%.c}.o"); done
passwd_ldflags=(-Wl,--wrap=getpwuid -Wl,--wrap=getpwnam -Wl,--wrap=getpwent)
passwd_objects() {
	local musl="$demo/toolchains/emsdk/upstream/emscripten/system/lib/libc/musl" f
	local cflags=(-O2 -g -pthread -std=c99 -D_XOPEN_SOURCE=700 -Wno-unused-result
		-I"$musl/arch/emscripten" -I"$musl/arch/generic" -I"$musl/src/internal" -I"$musl/src/include"
		-I"$musl/include" -I"$musl/../.." -I"$musl/../../../pthread")
	for f in "${passwd_sources[@]}"; do
		local rename=()
		[[ "$f" == getpwent.c ]] && rename=(-Dgetpwuid=__wrap_getpwuid -Dgetpwnam=__wrap_getpwnam -Dgetpwent=__wrap_getpwent)
		emcc "${cflags[@]}" "${rename[@]}" -c "$musl/src/passwd/$f" -o "$obj/musl-passwd-${f%.c}.o" 2>> "$logs/proc-compile.log" ||
			fail "musl $f (see $logs/proc-compile.log)"
	done
	note "PASS musl passwd and group lookup from Emscripten $(emcc -dumpversion) (${passwd_sources[*]}): getpwuid (), getpwuid_r () and getgrgid () read /etc/passwd and /etc/group"
}

stage2() {
	mkdir -p "$obj" "$www"
	glib_objects
	local cflags=(-O2 -g -pthread -I"$here/proc" -I"$prefix/include" "-ffile-prefix-map=$repo/=")
	emcc "${cflags[@]}" -c "$here/proc/vibeos-proc.c" -o "$obj/vibeos-proc.o" 2> "$logs/proc-compile.log" ||
		fail "vibeos-proc.c (see $logs/proc-compile.log)"
	emcc "${cflags[@]}" -c "$here/proc/vibeos-proc-poll.c" -o "$obj/vibeos-proc-poll.o" 2>> "$logs/proc-compile.log" ||
		fail "vibeos-proc-poll.c (see $logs/proc-compile.log)"
	emcc "${cflags[@]}" -c "$here/proc/vibeos-kfd.c" -o "$obj/vibeos-kfd.o" 2>> "$logs/proc-compile.log" ||
		fail "vibeos-kfd.c (see $logs/proc-compile.log)"
	# the user every process runs as (uid and gid 1000 of rootfs/etc/passwd);
	# every vibeOS program links this object, not only the session's
	emcc "${cflags[@]}" -c "$here/proc/vibeos-user.c" -o "$obj/vibeos-user.o" 2>> "$logs/proc-compile.log" ||
		fail "vibeos-user.c (see $logs/proc-compile.log)"
	note 'PASS vibeOS process runtime (inbox, spawn, wait4, kill, getpid, worker poll) and vibeos-user.o (uid/gid 1000)'
	passwd_objects

	local glib_cflags glib_libs
	glib_cflags="$(PKG_CONFIG_LIBDIR="$merged/pkgconfig" pkg-config --cflags glib-2.0)"
	glib_libs="$(PKG_CONFIG_LIBDIR="$merged/pkgconfig" pkg-config --libs --static glib-2.0)"
	local runtime=("$obj/vibeos-proc.o" "$obj/vibeos-kfd.o" "$obj/vibeos-proc-poll.o" "$obj/gspawn-posix.o" "$obj/vibeos-user.o")

	# iceauth: upstream objects, linked as a process
	emcc "$src"/iceauth-1.0.11/iceauth.o "$src"/iceauth-1.0.11/process.o "$obj/vibeos-proc.o" "$obj/vibeos-kfd.o" "$obj/vibeos-proc-poll.o" "$obj/vibeos-user.o" \
		-L"$prefix/lib" -lICE "${proc_link[@]}" -sPTHREAD_POOL_SIZE=2 -sEXPORT_NAME=createIceauth \
		-o "$www/iceauth.js" > "$logs/link-iceauth.log" 2>&1 || fail "link iceauth (see $logs/link-iceauth.log)"
	note 'PASS linked iceauth.js (upstream iceauth 1.0.11, libICE with the wasm transport)'

	local prog
	for prog in xsmp-manager xsmp-client; do
		# shellcheck disable=SC2086
		emcc -O2 -g -pthread -I"$prefix/include" $glib_cflags "$here/tests/$prog.c" "${runtime[@]}" \
			-L"$prefix/lib" -lSM -lICE $glib_libs "${proc_link[@]}" -sPTHREAD_POOL_SIZE=4 \
			-sEXPORT_NAME="create_${prog//-/_}" -o "$www/$prog.js" > "$logs/link-$prog.log" 2>&1 ||
			fail "link $prog (see $logs/link-$prog.log)"
		note "PASS linked $prog.js (libSM 1.2.6, GLib with the wasm spawn)"
	done
	cp "$here/www/proc-worker.js" "$here/www/proc-kernel.mjs" "$here/www/kernel-tty.mjs" "$here/www/kernel-fs.mjs" "$here/www/xsmp.html" "$www/"
	note "PASS staged $www"
}

# --------------------------------------------------------------------
# Stage 3: upstream xfce4-session with the pinned Broadway/XSMP patch
# --------------------------------------------------------------------
session_checkout="$demo/upstream/xfce4-session"
session_commit='f6e8535b698fa8ade9ba8c304920131bbf4b1b4e'
session_patch="$repo/wasm/xfce/patches/xfce4-session-f6e8535b-broadway.patch"
session_patch_sha='85fce7efc057b93461360d47e3f72d5735edcd6b69201161563bd503d68d93e3'
deps="$repo/.parity/xfce-deps"
broadway="$repo/.parity/broadway-wasm"
dbus="$repo/.parity/dbus-wasm"
session_src="$src/xfce4-session-${session_commit:0:8}"
session_build="$out/build"
# programs Meson links; xfsm-shutdown-helper is not among them (see
# docs/XFCE_SESSION_WASM.md, "Privileged helpers")
session_targets=(xfce4-session/xfce4-session.js xfce4-session-logout/xfce4-session-logout.js
	settings/xfce4-session-settings.js libxfce4session-client/libxfce4session-client-1.a)

session_env() {
	local tools_pc="$gtk3/pkgconfig-tools" resource_tool
	resource_tool="$(PKG_CONFIG_LIBDIR="$tools_pc:$merged/pkgconfig" pkg-config --variable=glib_compile_resources gio-2.0)"
	export PATH="$deps/host-tools/bin:$deps/src/libxfce4util-4.21.0:$(dirname "$resource_tool"):$PATH"
	export PKG_CONFIG_SYSTEM_INCLUDE_PATH='' PKG_CONFIG_SYSTEM_LIBRARY_PATH=''
	# the X.Org prefix of stage 1 last: ice and sm come only from there
	export PKG_CONFIG_LIBDIR="$deps/pkgconfig-tools:$broadway/prefix/lib/pkgconfig:$deps/prefix/lib/pkgconfig:$deps/gtk-stage/lib/pkgconfig:$tools_pc:$merged/pkgconfig:$prefix/lib/pkgconfig:$prefix/share/pkgconfig"
}

stage3() {
	local input
	for input in "$session_patch" "$broadway/prefix/lib/pkgconfig/vibeos-broadway-wasm-client.pc" \
		"$deps/prefix/lib/pkgconfig/libxfce4ui-2.pc" "$deps/prefix/lib/pkgconfig/libxfconf-0.pc" \
		"$deps/gtk-stage/lib/pkgconfig/gdk-broadway-3.0.pc" "$prefix/lib/pkgconfig/sm.pc" \
		"$deps/host-tools/bin/msgfmt" "$deps/pkgconfig-tools/gdk-pixbuf-2.0.pc"; do
		[[ -s "$input" ]] || fail "missing input $input (stage 1, or the builds named in docs/XFCE_SESSION_WASM.md)"
	done
	check_sha "$session_patch" "$session_patch_sha"
	git -C "$session_checkout" cat-file -e "$session_commit^{commit}" || fail "xfce4-session commit $session_commit missing"
	session_env
	[[ "$(pkg-config --variable=role vibeos-broadway-wasm-client)" == client ]] || fail 'vibeos-broadway-wasm-client.pc has no client role'

	rm -rf -- "$session_src" "$session_build"
	mkdir -p "$session_src"
	git -C "$session_checkout" archive "$session_commit" | tar -x -C "$session_src"
	(cd "$session_src" && patch -p1 --forward --quiet) < "$session_patch" || fail 'apply the xfce4-session patch'
	note "PASS exported xfce4-session ${session_commit:0:8} and applied $(basename "$session_patch") ($session_patch_sha)"

	# iceauth is a program of this system, not of the build host: the
	# session runs it as /usr/bin/iceauth (stage 2's iceauth.js)
	cat > "$out/iceauth.cross" <<'CROSS'
[binaries]
iceauth = '/usr/bin/iceauth'
CROSS
	local broadway_libs link_args
	broadway_libs="$(pkg-config --libs --maximum-traverse-depth=2 vibeos-broadway-wasm-client)"
	link_args="-pthread -sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@24 $broadway_libs"
	meson setup "$session_build" "$session_src" \
		--cross-file "$demo/tooling/emscripten.cross" --cross-file "$out/iceauth.cross" \
		--prefix=/usr --sysconfdir=/etc --wrap-mode=nofallback \
		-Ddefault_library=static -Dprefer_static=true -Dc_args=-pthread "-Dc_link_args=$link_args" \
		-Dx11=disabled -Dwayland=disabled -Dbroadway=enabled -Dpolkit=disabled \
		-Dintrospection=false -Dvala=disabled -Dgtk-doc=false -Dvisibility=false \
		> "$logs/session-setup.log" 2>&1 || {
		tail -30 "$logs/session-setup.log" >&2
		fail "xfce4-session meson setup (see $logs/session-setup.log)"
	}
	grep -E 'Run-time dependency (gdk-broadway-3.0|ice|sm|libxfce4ui-2|libxfconf-0)|Program iceauth|_IceTransNoListen' \
		"$logs/session-setup.log" | sed 's/^/  meson: /' || true
	grep -q -- '-DENABLE_XSMP=1' "$session_build/build.ninja" || fail 'ENABLE_XSMP not defined'
	note 'PASS configured xfce4-session with -Dbroadway=enabled (ENABLE_BROADWAY, ENABLE_XSMP)'
	local begin=$SECONDS
	ninja -C "$session_build" -j"$jobs" -d keeprsp "${session_targets[@]}" > "$logs/session-compile.log" 2>&1 || {
		grep -E '^FAILED|error:|undefined symbol|duplicate symbol' "$logs/session-compile.log" | head -40 >&2
		fail "xfce4-session build (see $logs/session-compile.log)"
	}
	# a call through a mismatched prototype links as a trap on wasm32
	if grep -q 'function signature mismatch' "$logs/session-compile.log"; then
		grep -A2 'function signature mismatch' "$logs/session-compile.log" >&2
		fail 'wasm-ld reported a function signature mismatch'
	fi
	note "PASS built ${session_targets[*]} with Meson in $((SECONDS - begin)) s"
}

# --------------------------------------------------------------------
# Stage 4: browser modules (one per Web Worker) and the session page
# --------------------------------------------------------------------
font_dir="${XFCE_BROADWAY_FONT_DIR:-/usr/share/fonts/truetype/dejavu}"
icon_sizes=(16x16 22x22 24x24 32x32 48x48)

# relinks a program from Meson's own link command for a worker: the vibeOS
# process runtime and patched GLib spawn ahead of libglib-2.0.a, the D-Bus
# transport (wasm: bus addresses) ahead of libgio-2.0.a, PROXY_TO_PTHREAD
# so the worker's thread stays free for the Broadway pipes and the ICE and
# D-Bus bytes, and the data package
browser_link() {
	local target="$1" name="$2" factory="$3"
	local link_cmd script="$out/browser-link-$name.sh"
	link_cmd="$(ninja -C "$session_build" -t commands "$target" | tail -n 1)"
	python3 -I - "$session_build" "$link_cmd" "$www/$name.js" \
		"$obj/vibeos-proc.o" "$obj/vibeos-kfd.o" "$obj/gspawn-posix.o" "$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" \
		"${passwd_objs[@]}" "$obj/vibeos-user.o" \
		> "$script" <<'PY'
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
	local flags=(
		-sPROXY_TO_PTHREAD=1 -sEXIT_RUNTIME=1 -sPTHREAD_POOL_SIZE=8 -Wl,--wrap=exit "${kfd_wraps[@]}" "${passwd_ldflags[@]}"
		-sSTACK_SIZE=4194304 -sDEFAULT_PTHREAD_STACK_SIZE=1048576
		-sINITIAL_MEMORY=134217728 -sALLOW_MEMORY_GROWTH=1
		-sMODULARIZE=1 "-sEXPORT_NAME=$factory" -sENVIRONMENT=web,worker
		-sERROR_ON_UNDEFINED_SYMBOLS=1 -sASSERTIONS=0 -O0 --profiling-funcs
		-sEXPORTED_FUNCTIONS=_main,_malloc,_free,_broadway_wasm_client_deliver
		-sEXPORTED_RUNTIME_METHODS=UTF8ToString,HEAPU8,ENV,FS,wasmMemory
		"-sINCOMING_MODULE_JS_API=[arguments,thisProgram,locateFile,mainScriptUrlOrBlob,print,printErr,preRun,onExit,onAbort]"
		--preload-file "$out/rootfs@/"
	)
	printf ' %q' "${flags[@]}" >> "$script"
	echo >> "$script"
	local begin=$SECONDS
	(cd "$session_build" && bash "$script") > "$logs/browser-link-$name.log" 2>&1 || {
		grep -E 'error|undefined symbol|duplicate symbol' "$logs/browser-link-$name.log" | head -30 >&2
		fail "browser link of $name (see $logs/browser-link-$name.log)"
	}
	local linked
	linked=$(stat -c %s "$www/$name.wasm")
	# emcc's own -O2 runs --post-emscripten after --fpcast-emu, which breaks
	# validation (docs/XFCE_BROADWAY_BROWSER.md, "Optimized link")
	BINARYEN_CORES=4 "$demo/toolchains/emsdk/upstream/bin/wasm-opt" "$www/$name.wasm" -O2 -g -o "$www/$name.wasm" \
		>> "$logs/browser-link-$name.log" 2>&1 || fail "wasm-opt of $name.wasm"
	note "PASS linked $name.wasm for a Web Worker in $((SECONDS - begin)) s: $linked bytes, -O2 $(stat -c %s "$www/$name.wasm") bytes"
}

# xfce4-session's own icons from the pinned source, installed where its
# icons/meson.build installs them (hicolor apps and actions; the PNGs, since
# the wasm gdk-pixbuf has no SVG loader). The logout dialog asks for
# xfsm-logout, xfsm-reboot and xfsm-shutdown first (xfsm-logout-dialog.c)
# at 48 px, which Tango (largest 32 px for system-log-out) does not have.
install_session_icons() {
	local root="$1" size name
	for size in 16 24 32 48 64 96 128; do
		mkdir -p "$root/usr/share/icons/hicolor/${size}x${size}/apps"
		cp "$session_src/icons/${size}x${size}/org.xfce.session.png" "$root/usr/share/icons/hicolor/${size}x${size}/apps/"
	done
	for size in 24 48 96; do
		mkdir -p "$root/usr/share/icons/hicolor/${size}x${size}/actions"
		for name in xfsm-hibernate xfsm-lock xfsm-logout xfsm-reboot xfsm-shutdown xfsm-suspend xfsm-switch-user; do
			cp "$session_src/icons/${size}x${size}-actions/$name.png" "$root/usr/share/icons/hicolor/${size}x${size}/actions/"
		done
	done
}

stage4() {
	local gtk_src="$demo/upstream/gtk3" fc_prefix="$gtk3/fontconfig-chain/prefix" root="$out/rootfs"
	session_env
	mkdir -p "$www"
	# the file system every GTK process of the session starts with: fonts,
	# the Tango and hicolor icon themes (the logout dialog's action icons),
	# GTK settings and the xfce4-session system defaults
	rm -rf -- "$root"
	mkdir -p "$root/etc/fonts" "$root/usr/share/fonts/truetype/dejavu" "$root/usr/share/icons/Tango" \
		"$root/usr/share/icons/hicolor" "$root/etc/xdg/gtk-3.0" "$root/etc/xdg/xfce4/xfconf/xfce-perchannel-xml"
	cp -rL "$fc_prefix/etc/fonts/." "$root/etc/fonts/"
	cp "$font_dir/DejaVuSans.ttf" "$font_dir/DejaVuSans-Bold.ttf" "$root/usr/share/fonts/truetype/dejavu/"
	cp /usr/share/icons/Tango/index.theme "$root/usr/share/icons/Tango/"
	local size
	for size in "${icon_sizes[@]}"; do
		[[ -d "/usr/share/icons/Tango/$size" ]] && cp -rL "/usr/share/icons/Tango/$size" "$root/usr/share/icons/Tango/"
	done
	cp /usr/share/icons/hicolor/index.theme "$root/usr/share/icons/hicolor/"
	install_session_icons "$root"
	# GTK reads settings.ini from its built-in sysconfdir, which in this
	# build is a build-host path (GTK_SYSCONFDIR in the GTK build's config.h),
	# and from every XDG_CONFIG_DIRS entry (gtksettings.c), so it goes to
	# /etc/xdg/gtk-3.0, where the pages' XDG_CONFIG_DIRS finds it
	cat > "$root/etc/xdg/gtk-3.0/settings.ini" <<'INI'
[Settings]
gtk-icon-theme-name=Tango
gtk-font-name=DejaVu Sans 9
INI
	cp "$session_src/settings/xfce4-session.xml" "$root/etc/xdg/xfce4/xfconf/xfce-perchannel-xml/"
	# the user database read by musl's getpwuid_r () (stage 2)
	cp "$here/rootfs/etc/passwd" "$here/rootfs/etc/group" "$root/etc/"
	note "INFO data: Tango $(dpkg-query -W -f='${Version}' tango-icon-theme 2>/dev/null) index.theme sha256=$(sha256sum /usr/share/icons/Tango/index.theme | cut -d' ' -f1), $(find "$root/usr/share/icons" -name '*.png' | wc -l) PNG icons, /etc/passwd: $(cut -d: -f1,3,6 "$root/etc/passwd" | paste -sd " ")"

	browser_link xfce4-session/xfce4-session.js xfce4-session createXfce4Session
	browser_link xfce4-session-logout/xfce4-session-logout.js xfce4-session-logout createXfce4SessionLogout

	# the page: broadwayd and broadway.js, the D-Bus bus and xfconfd, the
	# process kernel
	cp "$gtk_src/gdk/broadway/broadway.js" "$gtk_src/gdk/broadway/rawinflate.min.js" "$www/"
	cp "$gtk_src/COPYING" "$www/COPYING.gtk"
	cp "$broadway"/www/broadwayd.{js,wasm} "$www/"
	cp "$repo"/wasm/xfce/broadway-wasm/www/broadway-socket.js "$repo"/wasm/xfce/broadway-wasm/www/broadway-split.js "$www/"
	local m
	for m in gdbus-wasm-bus xfconfd xfconf-query; do
		cp "$dbus/www/$m.mjs" "$dbus/www/$m.wasm" "$www/"
	done
	cp "$dbus/www/dbus-wasm-host.mjs" "$www/"
	cp "$here/www/proc-worker.js" "$here/www/proc-kernel.mjs" "$here/www/kernel-tty.mjs" "$here/www/kernel-fs.mjs" "$here/www/session.html" "$here/www/session-page.mjs" \
		"$here/www/vibeos-session.xml" "$www/"
	# xfconfd's /etc/xdg layer of the xfce4-session channel: upstream's file
	cp "$session_src/settings/xfce4-session.xml" "$www/xfce4-session.xml"
	ls -l "$www" > "$out/www-files.txt"
	note "PASS staged $www"
}

stage_wanted 1 && stage1
stage_wanted 2 && stage2
stage_wanted 3 && stage3
stage_wanted 4 && stage4
note "PASS build-session-wasm.sh finished"
