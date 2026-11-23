#!/usr/bin/env bash
# Build the XfceSMClient browser proof: xfce-smclient-test.c, a GTK program
# that uses libxfce4ui's XfceSMClient (libxfce4ui 4.21.9 with
# patches/libxfce4ui-4.21.9-broadway.patch, built by build-xfce-deps.sh
# against the wasm32 libSM and libICE), linked as a worker process of the
# vibeOS process runtime, and stage a copy of the xfce4-session page that
# starts it as the session's client.
#
# Inputs (consumed, never modified): .parity/xfce-deps (libxfce4ui-2 and the
# staged GTK), .parity/xfce-session-wasm (the process runtime objects, the
# root file system and the built session page), .parity/broadway-wasm (the
# Broadway CLIENT role archive) and .parity/dbus-wasm (the wasm: D-Bus
# transport). Output: .parity/smclient-wasm/www.
#
# Usage: build-smclient-wasm.sh
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
out="$repo/.parity/smclient-wasm"
www="$out/www"
logs="$out/logs"
deps="$repo/.parity/xfce-deps"
session="$repo/.parity/xfce-session-wasm"
broadway="$repo/.parity/broadway-wasm"
dbus="$repo/.parity/dbus-wasm"
gtk3="$repo/.parity/xfce-gtk3-build"

# the session port's user database objects (build-session-wasm.sh
# passwd_objects) and the uid/gid of every vibeOS process (vibeos-user.o)
passwd_objs=()
for f in getpw_r getpw_a getpwent_a nscd_query getpwent getgr_a getgr_r getgrent getgrent_a; do
	passwd_objs+=("$session/obj/musl-passwd-$f.o")
done
passwd_ldflags=(-Wl,--wrap=getpwuid -Wl,--wrap=getpwnam -Wl,--wrap=getpwent)

note() { printf '%s\n' "$*"; }
fail() {
	printf 'FAIL %s\n' "$*" >&2
	exit 1
}

for input in "$deps/prefix/lib/pkgconfig/libxfce4ui-2.pc" "$deps/prefix/include/xfce4/libxfce4ui-2/libxfce4ui/xfce-sm-client.h" \
	"$deps/gtk-stage/lib/pkgconfig/gtk+-3.0.pc" "$broadway/prefix/lib/pkgconfig/vibeos-broadway-wasm-client.pc" \
	"$session/obj/vibeos-proc.o" "$session/obj/gspawn-posix.o" "$session/obj/vibeos-user.o" "${passwd_objs[@]}" \
	"$session/rootfs/etc/xdg/gtk-3.0/settings.ini" "$session/rootfs/etc/passwd" \
	"$session/www/proc-kernel.mjs" "$session/www/xfce4-session.js" "$session/www/xfce4-session-logout.js" \
	"$session/www/session-page.mjs" "$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" \
	"$here/xfce-smclient-test.c" "$here/www/smclient.html" "$here/www/smclient-page.mjs" "$here/www/smclient-session.xml"; do
	[[ -s "$input" ]] || fail "missing input $input (build-xfce-deps.sh, build-session-wasm.sh, build-broadway-wasm.sh and the D-Bus build first)"
done

EMSDK_QUIET=1 source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
export PKG_CONFIG_PATH='' PKG_CONFIG_SYSTEM_INCLUDE_PATH='' PKG_CONFIG_SYSTEM_LIBRARY_PATH=''
# the search path every libxfce4ui consumer already has: sm and ice resolve
# through the xfce-deps prefix, with no X.Org directory of their own
export PKG_CONFIG_LIBDIR="$broadway/prefix/lib/pkgconfig:$deps/prefix/lib/pkgconfig:$deps/gtk-stage/lib/pkgconfig:$gtk3/pkgconfig-tools:$gtk3/merged-prefix/lib/pkgconfig"
[[ "$(pkg-config --modversion libxfce4ui-2)" == 4.21.9 ]] || fail 'libxfce4ui-2 4.21.9 not found'
pkg-config --print-requires libxfce4ui-2 | grep -q '^sm ' || fail 'libxfce4ui-2 was built without libSM (rerun build-xfce-deps.sh)'
[[ "$(pkg-config --variable=role vibeos-broadway-wasm-client)" == client ]] || fail 'vibeos-broadway-wasm-client.pc has no client role'
note "PASS inputs: libxfce4ui-2 $(pkg-config --modversion libxfce4ui-2) (Requires $(pkg-config --print-requires libxfce4ui-2 | grep -E '^(sm|ice) ' | tr '\n' ' ' | sed 's/ $//')), libSM $(pkg-config --modversion sm), libICE $(pkg-config --modversion ice)"

rm -rf -- "$www" "$out/rootfs"
mkdir -p "$www" "$logs"

# the session page and every program it runs, copied from the session
# build; the vibeOS files of this proof are added next to them
cp -- "$session"/www/* "$www/"
rm -f -- "$www/session.html" "$www/session-page.mjs" "$www/vibeos-session.xml"
cp -- "$here/www/smclient.html" "$here/www/smclient-page.mjs" "$here/www/smclient-session.xml" "$www/"
# the root file system of the session's GTK processes (fonts, icons, GTK
# settings, the xfce4-session system defaults), copied so that a rebuild of
# the session cannot change it under this link
cp -a -- "$session/rootfs" "$out/rootfs"

# one worker process: the vibeOS process runtime and the patched GLib spawn
# ahead of libglib-2.0.a, the D-Bus transport for wasm: bus addresses ahead
# of libgio-2.0.a, main () on a pthread (PROXY_TO_PTHREAD) so the worker's
# own thread stays free for the Broadway, ICE and D-Bus bytes; the same
# flags as build-session-wasm.sh's browser_link
link=(
	-sPROXY_TO_PTHREAD=1 -sEXIT_RUNTIME=1 -sPTHREAD_POOL_SIZE=8 -Wl,--wrap=exit "${passwd_ldflags[@]}"
	-sSTACK_SIZE=4194304 -sDEFAULT_PTHREAD_STACK_SIZE=1048576
	-sINITIAL_MEMORY=134217728 -sALLOW_MEMORY_GROWTH=1
	-sMODULARIZE=1 -sEXPORT_NAME=createXfceSmclientTest -sENVIRONMENT=web,worker
	-sERROR_ON_UNDEFINED_SYMBOLS=1 -sASSERTIONS=0 -O0 --profiling-funcs
	-sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@24
	-sEXPORTED_FUNCTIONS=_main,_malloc,_free,_broadway_wasm_client_deliver
	-sEXPORTED_RUNTIME_METHODS=UTF8ToString,HEAPU8,ENV,FS,wasmMemory
	"-sINCOMING_MODULE_JS_API=[arguments,thisProgram,locateFile,mainScriptUrlOrBlob,print,printErr,preRun,onExit,onAbort]"
	--preload-file "$out/rootfs@/"
)
begin=$SECONDS
# shellcheck disable=SC2046
emcc -pthread -g -O1 $(pkg-config --cflags libxfce4ui-2 gtk+-3.0) -c "$here/xfce-smclient-test.c" \
	-o "$out/xfce-smclient-test.o" > "$logs/compile-xfce-smclient-test.log" 2>&1 || {
	cat "$logs/compile-xfce-smclient-test.log" >&2
	fail 'compile xfce-smclient-test.c'
}
# shellcheck disable=SC2046
emcc "$out/xfce-smclient-test.o" \
	"$session/obj/vibeos-proc.o" "$session/obj/gspawn-posix.o" "$dbus/obj/gdbus-wasm-transport.o" "$dbus/obj/gdbusaddress.o" \
	"$session/obj/vibeos-user.o" "${passwd_objs[@]}" \
	$(pkg-config --libs --maximum-traverse-depth=2 vibeos-broadway-wasm-client) \
	$(pkg-config --libs --static libxfce4ui-2 gtk+-3.0) \
	"${link[@]}" -o "$www/xfce-smclient-test.js" > "$logs/link-xfce-smclient-test.log" 2>&1 || {
	grep -E 'error|undefined symbol|duplicate symbol' "$logs/link-xfce-smclient-test.log" | head -30 >&2
	fail "link xfce-smclient-test (see $logs/link-xfce-smclient-test.log)"
}
if grep -q 'function signature mismatch' "$logs/link-xfce-smclient-test.log"; then
	grep -A2 'function signature mismatch' "$logs/link-xfce-smclient-test.log" >&2
	fail 'wasm-ld reported a function signature mismatch (such a call links as a trap)'
fi
linked=$(stat -c %s "$www/xfce-smclient-test.wasm")
# emcc's own -O2 runs --post-emscripten after --fpcast-emu, which breaks
# validation (docs/XFCE_BROADWAY_BROWSER.md, "Optimized link")
BINARYEN_CORES=4 "$demo/toolchains/emsdk/upstream/bin/wasm-opt" "$www/xfce-smclient-test.wasm" -O2 -g \
	-o "$www/xfce-smclient-test.wasm" >> "$logs/link-xfce-smclient-test.log" 2>&1 || fail 'wasm-opt of xfce-smclient-test.wasm'
# the real XSMP client is in the module, not a stand-in
for symbol in xfce_sm_client_connect _SmcProcessMessage IceOpenConnection IceProcessMessages _IceTransWasmConnect; do
	grep -q "$symbol" "$www/xfce-smclient-test.wasm" || fail "xfce-smclient-test.wasm lacks $symbol"
done
note "PASS linked xfce-smclient-test.wasm for a Web Worker in $((SECONDS - begin)) s: $linked bytes, -O2 $(stat -c %s "$www/xfce-smclient-test.wasm") bytes (XfceSMClient, libSM, libICE with the wasm transport)"
ls -l "$www" > "$out/www-files.txt"
note "PASS staged $www"
