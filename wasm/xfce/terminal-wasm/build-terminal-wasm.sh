#!/usr/bin/env bash
# The vibeOS terminal runtime and the programs that use it
# (docs/XFCE_TERMINAL_WASM.md).
#
# Stage 1  the process runtime with kernel file descriptors: the one
#          vibeOS kernel in wasm/xfce/session-wasm/proc (ptys, pipes between
#          processes, sessions, process groups, vfork (), execve () and the
#          shared file system; docs/VIBEOS_SESSION.md).
# Stage 2  the two-module pty test (tests/pty-test.c, tests/pty-child.c)
#          and its page.
# Stage 3  BusyBox (pinned release, NOMMU build: hush, ls, cat, stty, ...)
#          as a program of the runtime.
# Stage 4  xfce4-terminal relinked with the runtime (the Meson build and
#          its link script come from build-vte-terminal.sh), and the
#          terminal page with BusyBox as the login shell.
#
# Nothing here edits other build trees. Every input is checked against its
# SHA-256. Usage: build-terminal-wasm.sh [--stage=N]
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
# the kernel (C side and page side) every program of the runtime links with
kernel="$repo/wasm/xfce/session-wasm"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
out="$repo/.parity/terminal-wasm"
obj="$out/term-obj"
logs="$out/logs"
www="$out/www"
jobs=4
only_stage=''
for arg in "$@"; do
	case "$arg" in
	--stage=*) only_stage="${arg#--stage=}" ;;
	*)
		echo 'Usage: build-terminal-wasm.sh [--stage=N]' >&2
		exit 2
		;;
	esac
done

note() { printf '%s\n' "$*"; }
fail() {
	printf 'FAIL %s\n' "$*" >&2
	exit 1
}
check_sha() {
	local file="$1" want="$2" got
	[[ -f "$file" ]] || fail "missing $file"
	got="$(sha256sum "$file" | cut -d' ' -f1)"
	[[ "$got" == "$want" ]] || fail "SHA-256 mismatch for $file: $got, expected $want"
}
fetch() {
	local url="$1" sha="$2" file="$out/sources/${1##*/}"
	mkdir -p "$out/sources"
	if [[ ! -f "$file" ]]; then
		curl -sSfL "$url" -o "$file.part"
		mv "$file.part" "$file"
	fi
	check_sha "$file" "$sha"
}
stage_wanted() {
	[[ -z "$only_stage" || "$only_stage" == "$1" ]]
}

[[ -f "$demo/toolchains/emsdk/emsdk_env.sh" ]] || fail "missing emsdk at $demo/toolchains/emsdk"
# shellcheck disable=SC1091
source "$demo/toolchains/emsdk/emsdk_env.sh" > /dev/null 2>&1
mkdir -p "$obj" "$logs" "$www"
export BINARYEN_CORES=4

# the libc entry points the runtime wraps (vibeos-kfd.c, vibeos-proc.c)
wraps=(exit _exit _Exit ioctl fcntl dup dup2 dup3 close open chdir __sigaction sigaction __ptsname_r ptsname_r)
wrap_flags=()
for w in "${wraps[@]}"; do wrap_flags+=("-Wl,--wrap=$w"); done
# vibeos-user.o: the uid/gid of every vibeOS process, compiled from the
# session port's wasm/xfce/session-wasm/proc/vibeos-user.c
runtime_objs=("$obj/vibeos-proc.o" "$obj/vibeos-kfd.o" "$obj/vibeos-user.o")
kfd_js="$kernel/proc/vibeos-kfd.js"

# wasm-ld (Emscripten 7.0.1) can emit invalid code for a --wrap whose
# __real_ symbol is a lazy archive member nothing else pulls in (a call to
# function 0); V8 rejects such a module only when it loads, so every link
# is parsed and validated here
binaryen="$demo/toolchains/emsdk/upstream/bin"
validate_wasm() {
	"$binaryen/wasm-opt" --all-features "$1" -o /dev/null > "$logs/validate-$(basename "$1").log" 2>&1 ||
		fail "$1 is not a valid wasm module: $(head -1 "$logs/validate-$(basename "$1").log")"
}

# common link flags of a non-GTK process (one module per Web Worker)
proc_link=(
	-pthread -O1 -sASSERTIONS=0 -sEXIT_RUNTIME=1 -sMODULARIZE=1 -sENVIRONMENT=web,worker "${wrap_flags[@]}"
	-sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1048576 -sERROR_ON_UNDEFINED_SYMBOLS=1
	--js-library "$kfd_js"
	-sEXPORTED_RUNTIME_METHODS=FS,ENV,HEAPU8,UTF8ToString -sEXPORTED_FUNCTIONS=_main,_malloc,_free
	"-sINCOMING_MODULE_JS_API=[arguments,thisProgram,locateFile,mainScriptUrlOrBlob,print,printErr,preRun,onExit,onAbort]"
)

# --------------------------------------------------------------------
# Stage 1: the runtime
# --------------------------------------------------------------------
stage1() {
	local cflags=(-O2 -g -pthread -Wall -Wno-unused-function -I"$kernel/proc") f
	: > "$logs/runtime-compile.log"
	for f in vibeos-proc vibeos-kfd vibeos-kpipe vibeos-proc-poll; do
		emcc "${cflags[@]}" -c "$kernel/proc/$f.c" -o "$obj/$f.o" >> "$logs/runtime-compile.log" 2>&1 ||
			fail "$f.c (see $logs/runtime-compile.log)"
	done
	emcc "${cflags[@]}" -c "$repo/wasm/xfce/session-wasm/proc/vibeos-user.c" -o "$obj/vibeos-user.o" \
		>> "$logs/runtime-compile.log" 2>&1 || fail "vibeos-user.c (see $logs/runtime-compile.log)"
	if grep -q 'warning:' "$logs/runtime-compile.log"; then
		grep 'warning:' "$logs/runtime-compile.log" >&2
		fail 'the runtime compiles with warnings'
	fi
	note "PASS terminal runtime: vibeos-proc.o vibeos-kfd.o vibeos-kpipe.o vibeos-proc-poll.o vibeos-user.o, $(emnm "$obj/vibeos-kfd.o" | grep -c ' T ') + $(emnm "$obj/vibeos-proc.o" | grep -c ' T ') global functions"
}

# --------------------------------------------------------------------
# Stage 2: the two-module pty test
# --------------------------------------------------------------------
stage2() {
	local root="$out/test-rootfs" prog
	rm -rf "$root"
	mkdir -p "$root/bin" "$root/tmp"
	# the program descriptors execve () reads: "#!vibeos-wasm NAME"
	printf '#!vibeos-wasm pty-child\n' > "$root/bin/pty-child"
	chmod 755 "$root/bin/pty-child"
	for prog in pty-test pty-child; do
		emcc -O2 -g -pthread -Wall -I"$kernel/proc" "$here/tests/$prog.c" "${runtime_objs[@]}" "$obj/vibeos-kpipe.o" \
			"$obj/vibeos-proc-poll.o" -Wl,--wrap=pipe -Wl,--wrap=pipe2 "${proc_link[@]}" -sPTHREAD_POOL_SIZE=2 \
			-sEXPORT_NAME="create_${prog//-/_}" --preload-file "$root@/" -o "$www/$prog.js" \
			> "$logs/link-$prog.log" 2>&1 || fail "link $prog (see $logs/link-$prog.log)"
		validate_wasm "$www/$prog.wasm"
		note "PASS linked $prog.js ($(stat -c %s "$www/$prog.wasm") bytes, validated)"
	done
	cp "$kernel/www/proc-worker.js" "$kernel/www/proc-kernel.mjs" "$kernel/www/kernel-tty.mjs" "$kernel/www/kernel-fs.mjs" \
		"$here/www/pty.html" "$here/www/pty-page.mjs" "$www/"
	note "PASS staged $www"
}

# --------------------------------------------------------------------
# Stage 3: BusyBox
# --------------------------------------------------------------------
busybox_url='https://busybox.net/downloads/busybox-1.37.0.tar.bz2'
# the value of upstream's busybox-1.37.0.tar.bz2.sha256
busybox_sha='3311dff32e746499f4df0d5df04d7eb396382d7e108bb9250e7b519b837043a4'
busybox_config="$here/busybox/busybox-1.37.0.config"
bb_src="$out/src/busybox-1.37.0"
bb_root="$out/busybox-rootfs"

# musl's user and group database, compiled from Emscripten's own musl
# tree with the flags Emscripten builds its libc with (the session port's
# method, build-session-wasm.sh passwd_objects): Emscripten 7.0.1 leaves
# src/passwd out of its libc and links stubs that answer "no such user",
# and has no getgrouplist () at all (BusyBox id).
passwd_sources=(getpw_r.c getpw_a.c getpwent_a.c nscd_query.c getpwent.c getgr_a.c getgr_r.c getgrent.c getgrent_a.c getgrouplist.c)
passwd_objs=()
for f in "${passwd_sources[@]}"; do passwd_objs+=("$obj/musl-passwd-${f%.c}.o"); done
passwd_ldflags=(-Wl,--wrap=getpwuid -Wl,--wrap=getpwnam -Wl,--wrap=getpwent)
passwd_objects() {
	local musl="$demo/toolchains/emsdk/upstream/emscripten/system/lib/libc/musl" f
	local cflags=(-O2 -g -pthread -std=c99 -D_XOPEN_SOURCE=700 -Wno-unused-result
		-I"$musl/arch/emscripten" -I"$musl/arch/generic" -I"$musl/src/internal" -I"$musl/src/include"
		-I"$musl/include" -I"$musl/../.." -I"$musl/../../../pthread")
	: > "$logs/passwd-compile.log"
	for f in "${passwd_sources[@]}"; do
		local rename=()
		[[ "$f" == getpwent.c ]] && rename=(-Dgetpwuid=__wrap_getpwuid -Dgetpwnam=__wrap_getpwnam -Dgetpwent=__wrap_getpwent)
		emcc "${cflags[@]}" "${rename[@]}" -c "$musl/src/passwd/$f" -o "$obj/musl-passwd-${f%.c}.o" >> "$logs/passwd-compile.log" 2>&1 ||
			fail "musl $f (see $logs/passwd-compile.log)"
	done
	note "PASS musl passwd and group lookup (${passwd_sources[*]})"
}

stage3() {
	local applet dir libs=()
	fetch "$busybox_url" "$busybox_sha"
	rm -rf "$bb_src"
	tar -C "$out/src" -xjf "$out/sources/busybox-1.37.0.tar.bz2"
	# allnoconfig, then exactly the options of the config file
	(cd "$bb_src" && make allnoconfig HOSTCC=gcc) > "$logs/busybox-config.log" 2>&1 || fail 'busybox allnoconfig'
	python3 -I - "$bb_src/.config" "$busybox_config" <<'PY'
import re, sys
conf, frag = sys.argv[1:]
want = {}
for line in open(frag):
	line = line.strip()
	if line and not line.startswith('#'):
		k, v = line.split('=', 1)
		want[k] = v
out = []
for line in open(conf):
	m = re.match(r'# (CONFIG_\w+) is not set|(CONFIG_\w+)=', line)
	if m and (m.group(1) or m.group(2)) in want:
		continue
	out.append(line)
out += [f'# {k} is not set\n' if v == 'n' else f'{k}={v}\n' for k, v in want.items()]
open(conf, 'w').writelines(out)
PY
	(cd "$bb_src" && { yes '' || :; } | make oldconfig HOSTCC=gcc) >> "$logs/busybox-config.log" 2>&1 || fail 'busybox oldconfig'
	python3 -I - "$bb_src/.config" "$busybox_config" <<'PY' || fail 'busybox .config differs from the config file'
import sys
conf = open(sys.argv[1]).read().split('\n')
for line in open(sys.argv[2]):
	line = line.strip()
	if not line or line.startswith('#'):
		continue
	k, v = line.split('=', 1)
	ok = f'# {k} is not set' in conf or not any(l.startswith(k + '=') for l in conf) if v == 'n' else f'{k}={v}' in conf
	if not ok:
		sys.exit(f'{k}={v} did not survive oldconfig')
PY
	note "PASS BusyBox 1.37.0 configured from $(basename "$busybox_config") ($(grep -c '=y' "$bb_src/.config") options)"

	# the objects, with vfork () from the runtime (vibeos-vfork.h); BusyBox's
	# own final link (scripts/trylink) is for ELF, so the link is below
	(cd "$bb_src" && make -j"$jobs" CC=emcc AR=emar HOSTCC=gcc STRIP=true SKIP_STRIP=y \
		EXTRA_CFLAGS="-pthread -I$kernel/proc -include $kernel/proc/vibeos-vfork.h" busybox_unstripped) \
		> "$logs/busybox-build.log" 2>&1 || true
	[[ -f "$bb_src/applets/built-in.o" && -f "$bb_src/shell/lib.a" ]] || {
		grep -E ' error|Error ' "$logs/busybox-build.log" | head -20 >&2
		fail "busybox objects (see $logs/busybox-build.log)"
	}
	if grep -q 'error: implicit declaration' "$logs/busybox-build.log"; then
		grep 'error: implicit declaration' "$logs/busybox-build.log" >&2
		fail 'busybox has implicit declarations'
	fi
	(cd "$bb_src" && make busybox.links HOSTCC=gcc) > "$logs/busybox-links.log" 2>&1 || fail 'busybox.links'
	for dir in archival archival/libarchive console-tools coreutils coreutils/libcoreutils debianutils klibc-utils e2fsprogs \
		editors findutils init libbb libpwdgrp loginutils mailutils miscutils modutils networking networking/libiproute \
		networking/udhcp printutils procps runit selinux shell sysklogd util-linux util-linux/volume_id; do
		[[ -f "$bb_src/$dir/lib.a" ]] && libs+=("$bb_src/$dir/lib.a")
		[[ -f "$bb_src/$dir/built-in.o" ]] && libs+=("$bb_src/$dir/built-in.o")
	done
	passwd_objects

	# its file system: every applet is a program descriptor for busybox,
	# which picks the applet by argv[0], as with BusyBox's own links
	rm -rf "$bb_root"
	mkdir -p "$bb_root/bin" "$bb_root/usr/bin" "$bb_root/etc" "$bb_root/home/xfce" "$bb_root/tmp"
	printf '#!vibeos-wasm busybox\n' > "$bb_root/bin/busybox"
	while read -r applet; do
		mkdir -p "$bb_root$(dirname "$applet")"
		cp "$bb_root/bin/busybox" "$bb_root$applet"
	done < "$bb_src/busybox.links"
	chmod -R 755 "$bb_root/bin" "$bb_root/usr/bin"
	cp "$repo/wasm/xfce/session-wasm/rootfs/etc/passwd" "$repo/wasm/xfce/session-wasm/rootfs/etc/group" "$bb_root/etc/"
	cp "$here/busybox/profile" "$bb_root/etc/profile"
	cp "$bb_src/LICENSE" "$www/COPYING.busybox"

	emcc -o "$www/busybox.js" "$bb_src/applets/built-in.o" -Wl,--start-group "${libs[@]}" -Wl,--end-group \
		"${runtime_objs[@]}" "$obj/vibeos-kpipe.o" "$obj/vibeos-proc-poll.o" "${passwd_objs[@]}" \
		-Wl,--wrap=pipe -Wl,--wrap=pipe2 "${passwd_ldflags[@]}" "${proc_link[@]}" -sPTHREAD_POOL_SIZE=2 \
		-sEXPORT_NAME=create_busybox --preload-file "$bb_root@/" > "$logs/link-busybox.log" 2>&1 || {
		grep -E 'error|undefined' "$logs/link-busybox.log" | head -30 >&2
		fail "link busybox (see $logs/link-busybox.log)"
	}
	validate_wasm "$www/busybox.wasm"
	note "PASS linked busybox.js: BusyBox 1.37.0, $(wc -l < "$bb_src/busybox.links") applets with hush as sh, $(stat -c %s "$www/busybox.wasm") bytes"
}

stage_wanted 1 && stage1
stage_wanted 2 && stage2
stage_wanted 3 && stage3
note 'PASS build-terminal-wasm.sh finished'
