#!/usr/bin/env bash
# Compile upstream btop's Linux collector and terminal UI, with the session
# process runtime. Run through the coordinator build slot.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
work="$repo/.parity/btop-wasm"
version=1.4.5
url="https://github.com/aristocratos/btop/archive/refs/tags/v$version.tar.gz"
sha=0ffe03d3e26a3e9bbfd5375adf34934137757994f297d6b699a46edd43c3fc02
runtime="${BTOP_RUNTIME_OBJECTS:-$repo/.parity/vibeos-session-wasm/obj}"
out="${BTOP_OUTPUT_DIR:-$work/www}"
kernel="$repo/wasm/xfce/session-wasm"
mkdir -p "$work" "$out"
tarball="$work/btop-$version.tar.gz"
if [[ ! -s "$tarball" ]]; then
    if [[ -s "$repo/.claude/upstream-src/btop-$version.tar.gz" ]]; then
        cp "$repo/.claude/upstream-src/btop-$version.tar.gz" "$tarball"
    else
        curl -fsSL --retry 3 -o "$tarball.part" "$url"
        mv "$tarball.part" "$tarball"
    fi
fi
printf '%s  %s\n' "$sha" "$tarball" | sha256sum --check --status
rm -rf -- "$work/source"
mkdir -p "$work/source"
tar -xzf "$tarball" --strip-components=1 -C "$work/source"
patch -s -p1 -d "$work/source" < "$here/patches/btop-$version-vibeos.patch"
mkdir -p "$work/rootfs/usr/share/btop" "$work/rootfs/usr/share/licenses/btop"
cp -r "$work/source/themes" "$work/rootfs/usr/share/btop/"
cp "$work/source/LICENSE" "$work/rootfs/usr/share/licenses/btop/LICENSE"
cp "$work/source/include/fmt/LICENSE.rst" "$work/rootfs/usr/share/licenses/btop/LICENSE.fmt"
if [[ "${1:-}" == --rootfs-only ]]; then
    exit 0
fi
rm -rf -- "$work/objects"
mkdir -p "$work/objects"
if [[ -f "$demo/toolchains/emsdk/emsdk_env.sh" ]]; then
    EMSDK_QUIET=1 source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null 2>&1
elif [[ -f "/home/dev/emsdk/emsdk_env.sh" ]]; then
    EMSDK_QUIET=1 source "/home/dev/emsdk/emsdk_env.sh" >/dev/null 2>&1
fi
export BINARYEN_CORES=4
export BTOP_OBJECTS="$work/objects"
export BTOP_PORT_HEADERS="$here"
(
    cd "$work/source"
    sed -e 's|@GIT_COMMIT@||' -e 's|@CONFIGURE_COMMAND@|vibeOS Emscripten|' \
        -e 's|@COMPILER@|em++|' -e "s|@COMPILER_VERSION@|$(em++ -dumpversion)|" \
        src/config.h.in > "$BTOP_OBJECTS/config.h"
    # Do not define __linux__: libc++ then selects native Linux futex symbols
    # that are not in Emscripten's libc++. Select Linux only in btop's source.
    printf '%s\n' src/*.cpp src/linux/*.cpp | xargs -P4 -I@ bash -c '
        em++ -std=c++20 -pthread -fexceptions -O2 -DFMT_HEADER_ONLY \
            -isystem include -Isrc -I"$BTOP_PORT_HEADERS" -I"$BTOP_OBJECTS" -c "$1" \
            -o "$BTOP_OBJECTS/$(basename "$1" .cpp).o"
    ' _ @
)
# Link btop's strong getloadavg over the Emscripten weak stub. No other
# native program receives this object.
emcc -std=c11 -pthread -O2 -Wall -Wextra -Werror \
    -c "$here/vibeos-btop-loadavg.c" -o "$BTOP_OBJECTS/vibeos-btop-loadavg.o"
objs=()
for f in vibeos-proc vibeos-proc-write vibeos-kfd vibeos-user vibeos-uname vibeos-cpu vibeos-kpipe vibeos-proc-poll; do
    objs+=("$runtime/$f.o")
done
for f in getpw_r getpw_a getpwent_a nscd_query getpwent getgr_a getgr_r getgrent getgrent_a getgrouplist; do
    objs+=("$runtime/musl-passwd-$f.o")
done
wraps=(_exit _Exit quick_exit setpriority getpriority fsync fdatasync fallocate posix_fallocate ioctl fcntl dup dup2 dup3 close open chdir __sigaction sigaction __ptsname_r ptsname_r write writev emscripten_futex_wait exit getpwuid getpwnam getpwent pipe pipe2)
# The measured-counter provider publishes the optional canonical live-CPU
# object. Its pthread trampoline is disabled unless the session sets
# kernel-counters=1. Old runtime object sets still support the default-off
# regression build, but cannot satisfy the positive counter gate.
if [[ -f "$runtime/vibeos-cpu-live.o" ]]; then
    objs+=("$runtime/vibeos-cpu-live.o")
    # Proxy-main is covered by pthread_create. Wrapping main is not needed;
    # the provider handles non-proxy main via its receiveInstance export.
    wraps+=(pthread_create)
fi
em++ "$BTOP_OBJECTS/"*.o "${objs[@]}" "${wraps[@]/#/-Wl,--wrap=}" \
    -pthread -fexceptions -O2 -sASSERTIONS=0 -sEXIT_RUNTIME=1 -sMODULARIZE=1 -sENVIRONMENT=web,worker \
    -sALLOW_MEMORY_GROWTH=1 -sERROR_ON_UNDEFINED_SYMBOLS=1 --js-library "$kernel/proc/vibeos-kfd.js" \
    -sEXPORTED_RUNTIME_METHODS=FS,ENV,HEAPU8,UTF8ToString -sEXPORTED_FUNCTIONS=_main,_malloc,_free \
    '-sINCOMING_MODULE_JS_API=[arguments,thisProgram,locateFile,mainScriptUrlOrBlob,instantiateWasm,print,printErr,preRun,onExit,onAbort]' \
    -sPROXY_TO_PTHREAD=1 -sPTHREAD_POOL_SIZE=4 -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 \
    -sINITIAL_MEMORY=67108864 -sEXPORT_NAME=createBtop -o "$out/btop.js"
wc -c "$out/btop.wasm" "$out/btop.js"
