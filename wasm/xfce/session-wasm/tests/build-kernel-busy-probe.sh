#!/bin/bash
set -euo pipefail
p="${COUNTER_PROBE_OUT:-$PWD/.parity/browser-counters}"
mkdir -p "$p/abi-probe"
source /home/dev/src/xfce-demo/toolchains/emsdk/emsdk_env.sh >/dev/null
export PATH="/home/dev/src/xfce-demo/toolchains/emsdk/upstream/bin:$PATH" BINARYEN_CORES=4
runtime="${COUNTER_PROBE_RUNTIME:-/home/dev/src/vibeos/.parity/hotfix-composition-3/runtime-exact/obj}"
proc=wasm/xfce/session-wasm/proc
wraps=(_exit _Exit quick_exit setpriority getpriority fsync fdatasync fallocate posix_fallocate ioctl fcntl dup dup2 dup3 close open chdir __sigaction sigaction __ptsname_r ptsname_r write writev emscripten_futex_wait pthread_create)
emcc -pthread -O2 -D__wrap_emscripten_futex_wait=probe_old_wait -c "$proc/vibeos-cpu.c" -o "$p/old-cpu.o"
emcc -pthread -O2 -Wall -c wasm/xfce/session-wasm/tests/kernel-busy-probe.c -o "$p/probe.o"
emcc "$p/probe.o" "$p/old-cpu.o" "$runtime"/{vibeos-proc,vibeos-proc-write,vibeos-kfd,vibeos-proc-poll,vibeos-user,vibeos-kpipe,vibeos-uname}.o \
 "$runtime"/musl-passwd-*.o -pthread -O1 -sASSERTIONS=0 -sEXIT_RUNTIME=1 -sMODULARIZE=1 -sENVIRONMENT=web,worker \
 -Wl,--wrap=exit "${wraps[@]/#/-Wl,--wrap=}" -Wl,--wrap=getpwuid -Wl,--wrap=getpwnam -Wl,--wrap=getpwent -Wl,--wrap=pipe -Wl,--wrap=pipe2 \
 -sALLOW_MEMORY_GROWTH=1 -sERROR_ON_UNDEFINED_SYMBOLS=1 --js-library "$proc/vibeos-kfd.js" \
 -sEXPORTED_RUNTIME_METHODS=FS,ENV,HEAPU8,UTF8ToString -sEXPORTED_FUNCTIONS=_main,_malloc,_free \
 '-sINCOMING_MODULE_JS_API=[arguments,thisProgram,locateFile,mainScriptUrlOrBlob,instantiateWasm,print,printErr,preRun,onExit,onAbort]' \
 -sPROXY_TO_PTHREAD=1 -sPTHREAD_POOL_SIZE=4 -sSTACK_SIZE=1048576 -sEXPORT_NAME=createCounterProbe -o "$p/abi-probe/probe.js"
wasm-opt --all-features "$p/abi-probe/probe.wasm" -o /dev/null
sha256sum "$p/abi-probe/"*
