#!/usr/bin/env bash
# Build a D-Bus session bus for the vibeOS wasm32 runtime from real upstream
# code, plus upstream xfconfd, xfconf-query and a libxfconf probe client.
#
# The bus is GLib 2.86.0's own message bus (gio/gdbusdaemon.c, the code
# behind `gdbus-daemon` on Windows). Two GLib files are copied from the
# pinned xfce-demo checkout and patched under __EMSCRIPTEN__ by
# patch-glib-dbus-wasm.py: gdbusaddress.c learns a `wasm:` transport and
# gdbusdaemon.c learns to accept already-open byte streams. Their objects
# replace the matching members of the canonical libgio-2.0.a at link time.
# libxfce4util 4.21.0 and Xfconf 4.21.2 are built unmodified with Meson.
#
# Usage: build-dbus-wasm.sh [--dry-run]
# Output: .parity/dbus-wasm/ (ignored by git)
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
dry_run=0
if [[ "${1:-}" == '--dry-run' && "$#" -eq 1 ]]; then
	dry_run=1
elif [[ "$#" -ne 0 ]]; then
	echo 'Usage: build-dbus-wasm.sh [--dry-run]' >&2
	exit 2
fi

work="$repo/.parity/dbus-wasm"
gtk3="$repo/.parity/xfce-gtk3-build"
merged="$gtk3/merged-prefix/lib"
tools_pc="$gtk3/pkgconfig-tools"
glib_src="$demo/upstream/glib"
glib_build="$demo/build/glib-wasm-devbox"
cross="$demo/tooling/emscripten.cross"
prefix="$work/prefix"
jobs=4

# Same archives and pins as build-xfce-deps.sh (archive.xfce.org, checked
# against the gitlab.xfce.org tags on November 22, 2026).
pins=(
	'libxfce4util 4.21.0 https://archive.xfce.org/src/xfce/libxfce4util/4.21/libxfce4util-4.21.0.tar.xz 205677cb96b778e5079eeac80f3a636d2a909b08fcf2aa05bfe4513c69c27f29'
	'xfconf 4.21.2 https://archive.xfce.org/src/xfce/xfconf/4.21/xfconf-4.21.2.tar.xz 99aa4366e909ba7b9f746aba48b610b9e9d2933aeb283c7fa5f37a7c3dc7a3a6'
)
# The canonical libgio-2.0.a must be the one built from the GLib tree whose
# gdbusaddress.c and gdbusdaemon.c we patch.
libgio_pin='1f5b9f0acbde9b90462e9c6832817badf7ec1d434a4382f6a0e6483a0f98dde7'

missing=0
for required in "$cross" "$demo/toolchains/emsdk/emsdk_env.sh" \
	"$merged/libgio-2.0.a" "$merged/pkgconfig/gio-2.0.pc" "$tools_pc/gio-2.0.pc" \
	"$merged/glib-2.0/include/glibconfig.h" "$glib_build/config.h" \
	"$glib_build/gio/gdbus-daemon-generated.h" "$glib_src/gio/gdbusdaemon.c"; do
	if [[ ! -s "$required" ]]; then
		echo "MISSING $required" >&2
		missing=1
	fi
done
for tool in meson ninja pkg-config sha256sum curl tar python3; do
	command -v "$tool" >/dev/null || { echo "MISSING host tool $tool" >&2; missing=1; }
done
[[ "$missing" == 0 ]] || { echo 'Run wasm/xfce/build-gtk3-broadway.sh first.' >&2; exit 1; }
if [[ "$(sha256sum "$merged/libgio-2.0.a" | cut -d' ' -f1)" != "$libgio_pin" ]]; then
	echo "libgio-2.0.a does not match its pin $libgio_pin" >&2
	exit 1
fi
echo 'PASS toolchain, canonical wasm32 GLib 2.86.0 prefix and build tree present'

mkdir -p "$work/sources"
for line in "${pins[@]}"; do
	read -r name version url sha <<< "$line"
	archive="$work/sources/${url##*/}"
	if [[ ! -s "$archive" ]]; then
		cached="$repo/.parity/xfce-deps/sources/${url##*/}"
		if [[ -s "$cached" ]]; then
			cp -- "$cached" "$archive.part"
		elif [[ "$dry_run" == 1 ]]; then
			echo "PIN $name $version not cached (would fetch $url)"
			continue
		else
			curl -fLsS --retry 2 --max-time 300 "$url" -o "$archive.part"
		fi
		mv -- "$archive.part" "$archive"
	fi
	if printf '%s  %s\n' "$sha" "$archive" | sha256sum --check --status; then
		echo "PIN $name $version sha256=$sha OK"
	else
		echo "PIN $name $version SHA-256 MISMATCH: $archive" >&2
		exit 1
	fi
done
python3 -I "$here/patch-glib-dbus-wasm.py" --check "$glib_src"
if [[ "$dry_run" == 1 ]]; then
	echo 'DRY RUN ONLY: nothing extracted or compiled'
	exit 0
fi

# Emscripten emits CommonJS glue for the Meson test executables; vibeOS's
# package.json says type=module.
printf '{"type":"commonjs"}\n' > "$work/package.json"
log="$work/logs"
mkdir -p "$log" "$prefix"
EMSDK_QUIET=1 source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
export PKG_CONFIG_PATH=''
export PKG_CONFIG_SYSTEM_INCLUDE_PATH=''
export PKG_CONFIG_SYSTEM_LIBRARY_PATH=''
resource_tool="$(PKG_CONFIG_LIBDIR="$tools_pc:$merged/pkgconfig" pkg-config --variable=glib_compile_resources gio-2.0)"
export PATH="$(dirname "$resource_tool"):$PATH"
export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig:$tools_pc:$merged/pkgconfig"

# a marker names the install prefix: one from a build for $prefix itself
# does not count, and the stage is rebuilt for /usr
complete() { [[ "$(cat "$work/.stage-$1" 2>/dev/null)" == 'complete prefix=/usr' ]]; }
mark_complete() { printf 'complete prefix=/usr\n' > "$work/.stage-$1"; }
# Xfconf and libxfce4util compile their install directories in (LOCALEDIR,
# DATADIR, SYSCONFDIR). They are configured for /usr and /etc, the layout of
# the vibeOS root file systems, and installed through a destdir whose usr
# and etc lead into $prefix.
dest="$work/destdir"
mkdir -p "$dest" "$prefix/etc"
ln -sfn "$prefix" "$dest/usr"
ln -sfn "$prefix/etc" "$dest/etc"
# __FILE__ of the patched GLib objects and the vibeOS sources, without the
# build machine's checkout path (clang tries the longer prefix first)
prefix_map=("-ffile-prefix-map=$repo/.parity/=" "-ffile-prefix-map=$repo/=")


meson_build() {
	local name="$1" stage="$2"
	shift 2
	rm -rf -- "$work/src/$name" "$work/build-$name"
	mkdir -p "$work/src"
	tar -xf "$(ls "$work/sources/$name".tar.*)" -C "$work/src"
	export PATH="$work/src/$name:$PATH"
	meson setup "$work/build-$name" "$work/src/$name" \
		--cross-file "$cross" --prefix=/usr --libdir=lib --wrap-mode=nofallback \
		-Ddefault_library=static -Dc_args=-pthread \
		'-Dc_link_args=-pthread -sEMULATE_FUNCTION_POINTER_CASTS=1' "$@" \
		> "$log/$stage-setup.log" 2>&1 || { tail -30 "$log/$stage-setup.log" >&2; return 1; }
	meson compile -C "$work/build-$name" -j"$jobs" > "$log/$stage-compile.log" 2>&1 \
		|| { tail -30 "$log/$stage-compile.log" >&2; return 1; }
	meson install -C "$work/build-$name" --no-rebuild --destdir "$dest" > "$log/$stage-install.log" 2>&1
	find "$prefix/lib/pkgconfig" -maxdepth 1 -type f -name '*.pc' \
		-exec sed -i "s|^prefix=/usr\$|prefix=$prefix|" {} +
}

if ! complete util; then
	meson_build libxfce4util-4.21.0 util \
		-Dintrospection=false -Dvala=disabled -Dgtk-doc=false -Dvisibility=false
	mark_complete util
fi
if ! complete xfconf; then
	meson_build xfconf-4.21.2 xfconf \
		-Dintrospection=false -Dvala=disabled -Dgtk-doc=false \
		-Dvisibility=false -Dtests=false -Dgsettings-backend=false
	mark_complete xfconf
fi
echo "PASS upstream libxfce4util 4.21.0 and Xfconf 4.21.2 built in $work"

# Patched GLib objects, compiled with the exact flags the canonical libgio
# used (taken from the GLib build's compile_commands.json).
obj="$work/obj"
mkdir -p "$obj"
python3 -I "$here/patch-glib-dbus-wasm.py" "$glib_src" "$work/glib-patched" > "$log/glib-patch.log"
cat "$log/glib-patch.log"
for name in gdbusaddress gdbusdaemon; do
	diff -u --label "a/gio/$name.c" --label "b/gio/$name.c" \
		"$glib_src/gio/$name.c" "$work/glib-patched/$name.c" > "$work/glib-patched/$name.c.diff" || true
done
glib_compile() {
	local file="$1" out="$2"
	python3 -I - "$glib_build/compile_commands.json" "$file" "$out" "${prefix_map[@]}" <<'PY' > "$obj/$(basename "$out").cmd"
import json, shlex, sys
db, src, out, *prefix_map = sys.argv[1:]
name = src.rsplit('/', 1)[-1]
for e in json.load(open(db)):
	if e['file'].endswith('gio/' + name):
		args = shlex.split(e['command'])
		cleaned, skip = [], False
		for a in args:
			if skip:
				skip = False
				continue
			if a in ('-MQ', '-MF', '-o'):
				skip = True
				continue
			if a == '-MD' or a == '-c' or a.endswith('gio/' + name):
				continue
			cleaned.append(a)
		print(shlex.join(cleaned + prefix_map + ['-c', src, '-o', out]))
		break
else:
	raise SystemExit('no compile command for ' + name)
PY
	(cd "$glib_build" && bash "$obj/$(basename "$out").cmd") >> "$log/glib-compile.log" 2>&1 \
		|| { tail -20 "$log/glib-compile.log" >&2; exit 1; }
}
: > "$log/glib-compile.log"
glib_compile "$work/glib-patched/gdbusaddress.c" "$obj/gdbusaddress.o"
glib_compile "$work/glib-patched/gdbusdaemon.c" "$obj/gdbusdaemon.o"

# vibeOS sources
# shellcheck disable=SC2046
cflags=($(pkg-config --cflags gio-unix-2.0 libxfconf-0) -pthread -O2 -g -Wall "${prefix_map[@]}")
: > "$log/vibeos-compile.log"
for name in gdbus-wasm-transport gdbus-wasm-bus xfconf-probe; do
	emcc "${cflags[@]}" -I"$here" -c "$here/$name.c" -o "$obj/$name.o" >> "$log/vibeos-compile.log" 2>&1 \
		|| { cat "$log/vibeos-compile.log" >&2; exit 1; }
done
# the uid/gid every vibeOS process runs as (session-wasm/proc/vibeos-user.c)
emcc -O2 -g -pthread "${prefix_map[@]}" -c "$here/../session-wasm/proc/vibeos-user.c" -o "$obj/vibeos-user.o" >> "$log/vibeos-compile.log" 2>&1 \
	|| { cat "$log/vibeos-compile.log" >&2; exit 1; }

out="$work/www"
mkdir -p "$out"
xb="$work/build-xfconf-4.21.2"
# shellcheck disable=SC2046
glib_libs=($(pkg-config --libs --static gio-unix-2.0 gthread-2.0))
link_common=(-pthread -sPROXY_TO_PTHREAD=1 -sEXIT_RUNTIME=1 -sPTHREAD_POOL_SIZE=8
	-sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576
	-sEMULATE_FUNCTION_POINTER_CASTS=1 -sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@20
	-sINITIAL_MEMORY=67108864 -sALLOW_MEMORY_GROWTH=1 -sERROR_ON_UNDEFINED_SYMBOLS=1
	-sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=web,worker,node -sASSERTIONS=0
	-sEXPORTED_FUNCTIONS=_main,_malloc,_free
	-sEXPORTED_RUNTIME_METHODS=UTF8ToString,HEAPU8,ENV,FS,IDBFS,NODEFS,addRunDependency,removeRunDependency
	-lidbfs.js -lnodefs.js -O1 -g2)
transport=("$obj/gdbus-wasm-transport.o" "$obj/gdbusaddress.o" "$obj/vibeos-user.o")

link_module() {
	local name="$1" export_name="$2"
	shift 2
	emcc -o "$out/$name.mjs" "$@" "${transport[@]}" \
		-L"$merged" -Wl,--start-group "${glib_libs[@]}" -Wl,--end-group \
		-sEXPORT_NAME="$export_name" "${link_common[@]}" > "$log/link-$name.log" 2>&1 \
		|| { grep -E 'error|undefined|duplicate' "$log/link-$name.log" | head -30 >&2; exit 1; }
	echo "linked $out/$name.mjs ($(stat -c %s "$out/$name.wasm") bytes wasm)"
}

# Meson names the shared xfconf-types object .._common_xfconf-types.c.o
shopt -s dotglob
link_module gdbus-wasm-bus createGDBusWasmBus "$obj/gdbus-wasm-bus.o" "$obj/gdbusdaemon.o"
link_module xfconfd createXfconfd "$xb"/xfconfd/xfconfd.js.p/*.o \
	"$xb/common/libxfconf-common.a" "$xb/common/libxfconf-dbus.a" \
	"$xb/common/libxfconf-gvaluefuncs.a" "$prefix/lib/libxfce4util.a"
link_module xfconf-query createXfconfQuery "$xb/xfconf-query/xfconf-query.js.p/main.c.o" \
	"$xb/common/libxfconf-gvaluefuncs.a" "$xb/xfconf/libxfconf-0.a" "$prefix/lib/libxfce4util.a"
link_module xfconf-probe createXfconfProbe "$obj/xfconf-probe.o" \
	"$xb/xfconf/libxfconf-0.a" "$prefix/lib/libxfce4util.a"
cp "$here/dbus-wasm-host.mjs" "$here/dbus-wasm-scenario.mjs" "$here/dbus-wire.mjs" "$here/gdbus-daemon.mjs" "$here/dbus-js-client.mjs" "$here/dbus-activation.mjs" "$here/dbus-wasm-bus-worker.mjs" "$out/"
cp "$here/www/index.html" "$out/"
echo "PASS linked gdbus-wasm-bus, xfconfd, xfconf-query and xfconf-probe into $out"
