#!/bin/bash
# Run under the coordinator build slot. Shared GLib sources and archives
# are read only. This is an isolated probe, not a full session rebuild.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
shared="${VIBEOS_GTK_PREFIX:-/home/dev/src/vibeos/.parity/xfce-gtk3-build}"
glib_build="$demo/build/glib-wasm-devbox"
out="$repo/.parity/dbus-system-fd"
mkdir -p "$out/glib" "$out/obj"
EMSDK_QUIET=1 source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
export PKG_CONFIG_PATH='' PKG_CONFIG_SYSTEM_INCLUDE_PATH='' PKG_CONFIG_SYSTEM_LIBRARY_PATH=''
export PKG_CONFIG_LIBDIR="$shared/pkgconfig-tools:$shared/merged-prefix/lib/pkgconfig"
python3 "$here/patch-glib-system-fds.py" "$demo/upstream/glib" "$out/glib"
python3 "$here/patch-glib-dbus-wasm.py" "$demo/upstream/glib" "$out/glib"
for name in gdbusconnection gdbusprivate gdbusaddress; do
	python3 - "$glib_build/compile_commands.json" "$out/glib/$name.c" "$out/obj/$name.o" <<'PY' > "$out/obj/$name.cmd"
import json, shlex, sys
db, src, out = sys.argv[1:]
name = src.rsplit('/', 1)[-1]
for e in json.load(open(db)):
    if e['file'].endswith('gio/' + name):
        cleaned, skip = [], False
        for a in shlex.split(e['command']):
            if skip:
                skip = False
                continue
            if a in ('-MQ', '-MF', '-o'):
                skip = True
                continue
            if a == '-MD' or a == '-c' or a.endswith('gio/' + name):
                continue
            cleaned.append(a)
        print(shlex.join(cleaned + ['-c', src, '-o', out]))
        break
else:
    raise SystemExit('no compile command for ' + name)
PY
	(cd "$glib_build" && bash "$out/obj/$name.cmd")
done
# shellcheck disable=SC2046
emcc $(pkg-config --cflags gio-unix-2.0) -pthread -O2 -g -Wall -I"$here" -c "$here/gdbus-wasm-transport.c" -o "$out/obj/transport.o"
emcc $(pkg-config --cflags gio-unix-2.0) -pthread -O2 -g -Wall -c "$here/system-fd-probe.c" -o "$out/obj/probe.o"
emcc -O2 -g -pthread -c "$here/../session-wasm/proc/vibeos-user.c" -o "$out/obj/user.o"
emcc -o "$out/system-fd-probe.mjs" "$out/obj/"{probe,transport,user,gdbusaddress,gdbusconnection,gdbusprivate}.o \
	-Wl,--start-group $(pkg-config --libs --static gio-unix-2.0 gthread-2.0) -Wl,--end-group \
	-pthread -sPROXY_TO_PTHREAD=1 -sEXIT_RUNTIME=1 -sPTHREAD_POOL_SIZE=8 \
	-sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 \
	-sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@20 \
	-sINITIAL_MEMORY=67108864 -sALLOW_MEMORY_GROWTH=1 -sERROR_ON_UNDEFINED_SYMBOLS=1 \
	-sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=node,worker,web -sASSERTIONS=0 \
	-sEXPORTED_FUNCTIONS=_main,_malloc,_free \
	-sEXPORTED_RUNTIME_METHODS=UTF8ToString,HEAPU8,ENV,FS,IDBFS,NODEFS,addRunDependency,removeRunDependency \
	-lidbfs.js -lnodefs.js -O1 -g2
echo "PASS system FD probe linked: $(stat -c %s "$out/system-fd-probe.wasm") bytes"
