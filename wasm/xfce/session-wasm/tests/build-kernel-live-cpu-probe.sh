#!/bin/bash
set -euo pipefail
p="${PROBE_DIR:-$PWD/.parity/browser-counters/lifecycle}"
mkdir -p "$p/abi-probe"
source /home/dev/src/xfce-demo/toolchains/emsdk/emsdk_env.sh >/dev/null
export PATH="/home/dev/src/xfce-demo/toolchains/emsdk/upstream/bin:$PATH" BINARYEN_CORES=4
runtime=${PROBE_RUNTIME_OBJ:-/home/dev/src/vibeos/.parity/hotfix-composition-3/runtime-exact/obj}
proc=wasm/xfce/session-wasm/proc
for f in vibeos-cpu vibeos-cpu-live vibeos-proc; do
 emcc -pthread -O2 -Wall -I"$proc" -c "$proc/$f.c" -o "$p/$f.o"
done
emcc -pthread -O2 -Wall -c wasm/xfce/session-wasm/tests/kernel-live-cpu-probe.c -o "$p/probe.o"
wraps=(_exit _Exit quick_exit setpriority getpriority fsync fdatasync fallocate posix_fallocate ioctl fcntl dup dup2 dup3 close open chdir __sigaction sigaction __ptsname_r ptsname_r write writev emscripten_futex_wait pthread_create)
for mode in direct proxy; do
 args=(); if [[ "$mode" == proxy ]]; then args+=(-sPROXY_TO_PTHREAD=1); fi
 emcc "$p/probe.o" "$p"/{vibeos-proc,vibeos-cpu,vibeos-cpu-live}.o "$runtime"/{vibeos-proc-write,vibeos-kfd,vibeos-proc-poll,vibeos-user,vibeos-kpipe,vibeos-uname}.o \
  "$runtime"/musl-passwd-*.o -pthread -O1 -sASSERTIONS=0 -sEXIT_RUNTIME=1 -sMODULARIZE=1 -sENVIRONMENT=web,worker \
  -Wl,--wrap=exit "${wraps[@]/#/-Wl,--wrap=}" -Wl,--wrap=getpwuid -Wl,--wrap=getpwnam -Wl,--wrap=getpwent -Wl,--wrap=pipe -Wl,--wrap=pipe2 \
  -sALLOW_MEMORY_GROWTH=1 -sERROR_ON_UNDEFINED_SYMBOLS=1 --js-library "$proc/vibeos-kfd.js" \
  -sEXPORTED_RUNTIME_METHODS=FS,ENV,HEAPU8,UTF8ToString -sEXPORTED_FUNCTIONS=_main,_malloc,_free \
  '-sINCOMING_MODULE_JS_API=[arguments,thisProgram,locateFile,mainScriptUrlOrBlob,instantiateWasm,print,printErr,preRun,onExit,onAbort]' \
  "${args[@]}" -sPTHREAD_POOL_SIZE=4 -sSTACK_SIZE=1048576 -sEXPORT_NAME=createLiveProbe -o "$p/abi-probe/$mode.js"
 wasm-opt --all-features "$p/abi-probe/$mode.wasm" -o /dev/null
done
sha256sum "$p/abi-probe/"*
