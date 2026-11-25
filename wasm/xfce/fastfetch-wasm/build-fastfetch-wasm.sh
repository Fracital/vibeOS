#!/usr/bin/env bash
# Build upstream fastfetch 2.71.0 (github.com/fastfetch-cli/fastfetch, the
# release of 2026-11-06) for wasm32 as objects that the session links into
# a process of its own (vibeos-session-wasm/build-vibeos-session-wasm.sh,
# link_fastfetch): `fastfetch` in a dsh shell then runs this program in the
# native session (src/dom/nativeHost.ts registers every session program as
# a command).
#
# fastfetch is built for Linux, its own platform code: it reads
# /etc/os-release, uname (), /proc (uptime, meminfo, cpuinfo, the process
# tree), /sys/class/drm and /sys/devices/virtual/dmi, and the Xfce settings
# from xfconf. The session kernel answers /proc, /sys and uname () from what
# it knows (session-wasm/www/kernel-proc.mjs, session-wasm/proc/vibeos-uname.c),
# the session root file system has /etc/os-release, and xfconf is the
# session's xfconfd over D-Bus. Nothing in fastfetch reports vibeOS by
# itself; the patch adds only what a port needs
# (patches/fastfetch-2.71.0-vibeos.patch):
#   - CMakeLists.txt: Emscripten builds the Linux sources;
#   - packages.c: getdents () instead of syscall (SYS_getdents64), which
#     Emscripten does not have; image.c: no sendfile (); loadavg_linux.c:
#     no sysinfo (); users_linux.c: no utmp database (Emscripten's libc has
#     none of them);
#   - settings.c: the xfconf reads through libxfconf-0 (upstream reads
#     xfconf only through its D-Bus code, which needs libdbus; the session
#     has GDBus and libxfconf-0, which every Xfce program of it uses);
#   - gpu_linux.c: a card whose modalias is "of:NgpuTwebglC" and the
#     browser's WebGL renderer, which the Open Firmware parser cannot take
#     (capitals, commas); disk_linux.c: rootfs (a process's own copy of the
#     root image) is no disk, vkfs (the shared file system) is;
#   - display.c: no line wrap by default (a WebGL renderer string beside
#     the logo is wider than an 80 column terminal);
#   - the vibeOS logo (src/logo/ascii/v/vibeos.txt), picked by ID=vibeos.
#
# Paths expand with glob (3), not wordexp (3), which Emscripten does not have.
# Not built: Vulkan, OpenCL, EGL, GLX, X11, Wayland, DRM ioctls, ImageMagick,
# chafa, zlib, SQLite, RPM, Lua, ZFS, libelf and the D-Bus modules (media,
# battery over UPower, bluetooth): the session has none of them.
#
# Inputs: the session's pkg-config tree (.parity/xfce-deps for libxfconf-0
# and libxfce4util, .parity/xfce-gtk3-build for GLib), the Linux UAPI
# headers of this machine (/usr/include/linux, asm-generic and drm, for the
# struct and ioctl definitions of the Linux sources), the Emscripten of
# xfce-demo (toolchains/emsdk, the session's).
# Output: .parity/fastfetch-wasm/build (objects.txt lists the objects of the
# program) and .parity/fastfetch-wasm/rootfs (the presets and the license
# notice, a tree of the session's root file system).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
version='2.71.0'
url="https://github.com/fastfetch-cli/fastfetch/archive/refs/tags/$version.tar.gz"
sha='e71d93de41e8e4b2554c36d2ae51758112a21ecf3a8c98605a2c689251e62987'
patch_file="$here/patches/fastfetch-$version-vibeos.patch"
work="$repo/.parity/fastfetch-wasm"
src="$work/src/fastfetch-$version"
build="$work/build"
uapi="$work/uapi"
rootfs="$work/rootfs"
deps="$repo/.parity/xfce-deps"
prefix="$deps/prefix"
gtk3="$repo/.parity/xfce-gtk3-build"
merged="$gtk3/merged-prefix/lib"

note() { printf '%s\n' "$*"; }
fail() {
	printf 'FAIL %s\n' "$*" >&2
	exit 1
}

[[ -f "$demo/toolchains/emsdk/emsdk_env.sh" ]] || fail "missing emsdk at $demo/toolchains/emsdk"
# shellcheck disable=SC1091
EMSDK_QUIET=1 source "$demo/toolchains/emsdk/emsdk_env.sh" > /dev/null 2>&1
export PKG_CONFIG_PATH='' PKG_CONFIG_SYSTEM_INCLUDE_PATH='' PKG_CONFIG_SYSTEM_LIBRARY_PATH=''
export PKG_CONFIG_LIBDIR="$deps/pkgconfig-tools:$prefix/lib/pkgconfig:$deps/gtk-stage/lib/pkgconfig:$gtk3/pkgconfig-tools:$merged/pkgconfig"
pkg-config --exists libxfconf-0 || fail 'no libxfconf-0 in the session pkg-config tree (run build-xfce-deps.sh)'
for h in linux/version.h asm-generic/ioctl.h drm/drm.h; do
	[[ -f "/usr/include/$h" ]] || fail "missing /usr/include/$h (the Linux UAPI headers: linux-libc-dev, libdrm-dev)"
done

mkdir -p "$work/sources"
tarball="$work/sources/fastfetch-$version.tar.gz"
if [[ ! -s "$tarball" ]]; then
	curl -fsSL --retry 3 -o "$tarball.part" "$url" || fail "download of $url"
	mv "$tarball.part" "$tarball"
fi
printf '%s  %s\n' "$sha" "$tarball" | sha256sum --check --status || fail "pin mismatch: $tarball"

rm -rf -- "$src" "$build" "$rootfs"
mkdir -p "$work/src" "$build"
tar -xzf "$tarball" -C "$work/src"
patch -s -p1 -d "$src" < "$patch_file" || fail "$(basename "$patch_file") does not apply"

# the Linux UAPI headers alone: Emscripten's libc has its own linux/ and
# asm/ for what it supports, and the host's /usr/include would bring glibc
rm -rf -- "$uapi"
mkdir -p "$uapi"
ln -s /usr/include/linux "$uapi/linux"
ln -s /usr/include/asm-generic "$uapi/asm-generic"
ln -s /usr/include/asm-generic "$uapi/asm"
ln -s /usr/include/drm "$uapi/drm"

# -D__linux__: Emscripten defines only __EMSCRIPTEN__, and fastfetch picks
# its platform code by __linux__
cflags="-D__linux__=1 -D__linux=1 -pthread -isystem $uapi -DFF_HAVE_LIBXFCONF=1 $(pkg-config --cflags libxfconf-0)"
off=(VULKAN WAYLAND XCB_RANDR XRANDR DRM VADRM VAX11 VDPAU GIO DCONF EET DBUS SQLITE3 RPM EGL GLX OPENCL ELF
	IMAGEMAGICK7 IMAGEMAGICK6 CHAFA ZLIB LUA LIBZFS LTO)
options=()
for f in "${off[@]}"; do options+=("-DENABLE_$f=OFF"); done
(cd "$build" && emcmake cmake "$src" -DCMAKE_BUILD_TYPE=Release -DCMAKE_C_FLAGS="$cflags" "${options[@]}" \
	-DENABLE_WORDEXP=OFF -DBUILD_FLASHFETCH=OFF -DSET_TWEAK=OFF -DIS_MUSL=ON -DENABLE_THREADS=ON > "$work/configure.log" 2>&1) ||
	fail "cmake (see $work/configure.log)"
# the objects only: the program is linked with the session runtime
make -C "$build" -j"$(nproc)" libfastfetch > "$work/build.log" 2>&1 || fail "make libfastfetch (see $work/build.log)"
make -C "$build" src/fastfetch.c.o >> "$work/build.log" 2>&1 || fail "make src/fastfetch.c.o (see $work/build.log)"
if grep -q 'warning:' "$work/build.log"; then
	note "INFO $(grep -c 'warning:' "$work/build.log") compiler warnings in fastfetch (see $work/build.log)"
fi
find "$build/CMakeFiles/libfastfetch.dir" "$build/CMakeFiles/fastfetch.dir" -name '*.o' | sort > "$build/objects.txt"
(($(wc -l < "$build/objects.txt") > 100)) || fail "too few objects in $build/objects.txt"

# the presets (fastfetch -c NAME looks in /usr/share/fastfetch/presets) and
# the license notice, beside them as distributions install it
mkdir -p "$rootfs/usr/share/fastfetch" "$rootfs/usr/share/licenses/fastfetch"
cp -r "$src/presets" "$rootfs/usr/share/fastfetch/presets"
cp "$src/LICENSE" "$rootfs/usr/share/licenses/fastfetch/LICENSE"
# the bundled yyjson (src/3rdparty/yyjson, linked into every object that
# reads JSON) has its MIT notice only in the head comment of yyjson.h
sed -n '2,20{s/^ //;p}' "$src/src/3rdparty/yyjson/yyjson.h" > "$rootfs/usr/share/licenses/fastfetch/LICENSE.yyjson"
grep -q 'Copyright (c) 2020 YaoYuan' "$rootfs/usr/share/licenses/fastfetch/LICENSE.yyjson" || fail 'no yyjson notice at the head of yyjson.h'
note "PASS fastfetch $version: $(wc -l < "$build/objects.txt") objects, $(find "$rootfs/usr/share/fastfetch/presets" -name '*.jsonc' | wc -l) presets"
