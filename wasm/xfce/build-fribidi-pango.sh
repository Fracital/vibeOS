#!/usr/bin/env bash
# SHA256-pinned upstream FriBidi build and Pango 1.56.4 target dependency probe.
# All network sources and wasm32 outputs remain inside a fresh /tmp directory.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
work="${XFCE_FRIBIDI_WORKDIR:-$(mktemp -d /tmp/xfce-fribidi-pango-XXXXXXXX)}"
mkdir -p "$work"
echo "Audit output: $work"

fribidi_url='https://github.com/fribidi/fribidi/releases/download/v1.0.16/fribidi-1.0.16.tar.xz'
fribidi_sha='1b1cde5b235d40479e91be2f0e88a309e3214c8ab470ec8a2744d82a5a9ea05c'
fribidi_meson_sha='484ec5aa67a62a7917dcecd229cdf823d9ddc477f2c4e3de399494e19a97b511'
pango_url='https://download.gnome.org/sources/pango/1.56/pango-1.56.4.tar.xz'
pango_sha='17065e2fcc5f5a5bdbffc884c956bfc7c451a96e8c4fb2f8ad837c6413cb5a01'
pango_meson_sha='c804cc0e0f364d1e9f67cdc3ee44f93d3f0bc67be073525c60087a017455199e'

if [[ ! -f "$demo/toolchains/emsdk/emsdk_env.sh" ||
      ! -f "$demo/tooling/emscripten.cross" ]]; then
	echo "Missing sibling toolchain/cross file under $demo" >&2
	exit 1
fi
source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
export PKG_CONFIG_LIBDIR="$demo/build/prefix/lib/pkgconfig"
cross="$demo/tooling/emscripten.cross"
curl -fLsS --retry 2 "$fribidi_url" -o "$work/fribidi.tar.xz"
printf '%s  %s\n' "$fribidi_sha" "$work/fribidi.tar.xz" | sha256sum --check --status
tar -xJf "$work/fribidi.tar.xz" -C "$work"
printf '%s  %s\n' "$fribidi_meson_sha" "$work/fribidi-1.0.16/meson.build" | sha256sum --check --status
echo 'PASS pinned FriBidi 1.0.16 archive and Meson source fingerprints'

meson setup "$work/fribidi-build" "$work/fribidi-1.0.16" \
	--wrap-mode=nofallback --cross-file "$cross" \
	--prefix="$work/fribidi-prefix" -Ddefault_library=static \
	-Dbin=false -Dtests=false -Ddocs=false \
	-Dc_args=-pthread -Dc_link_args=-pthread \
	> "$work/fribidi-setup.log" 2>&1
meson compile -C "$work/fribidi-build" -j4 > "$work/fribidi-compile.log" 2>&1
meson install -C "$work/fribidi-build" --no-rebuild > "$work/fribidi-install.log" 2>&1
test -s "$work/fribidi-prefix/lib/libfribidi.a"
export PKG_CONFIG_LIBDIR="$work/fribidi-prefix/lib/pkgconfig:$demo/build/prefix/lib/pkgconfig"
test "$(pkg-config --modversion fribidi)" = '1.0.16'
echo 'PASS real wasm32 static libfribidi.a and target-only pkg-config'

emcc "$root/fribidi-smoke.c" -o "$work/fribidi-smoke.js" \
	$(pkg-config --cflags --static --libs fribidi) \
	-pthread -sPTHREAD_POOL_SIZE=4 -sASSERTIONS=2 \
	> "$work/fribidi-link.log" 2>&1
"${EMSDK_NODE:-node}" "$work/fribidi-smoke.js" | tee "$work/fribidi-runtime.log"

curl -fLsS --retry 2 "$pango_url" -o "$work/pango.tar.xz"
printf '%s  %s\n' "$pango_sha" "$work/pango.tar.xz" | sha256sum --check --status
tar -xJf "$work/pango.tar.xz" -C "$work"
printf '%s  %s\n' "$pango_meson_sha" "$work/pango-1.56.4/meson.build" | sha256sum --check --status
echo 'PASS pinned Pango 1.56.4 archive and Meson source fingerprints'

# No subproject downloads or host ABI leakage. This stops at the next genuine
# required Pango dependency, HarfBuzz, until its wasm32 archive is provided.
if meson setup "$work/pango-build" "$work/pango-1.56.4" \
	--wrap-mode=nofallback --cross-file "$cross" \
	--prefix="$work/pango-prefix" -Ddefault_library=static \
	-Dintrospection=disabled -Ddocumentation=false \
	-Dbuild-testsuite=false -Dbuild-examples=false \
	-Dc_args=-pthread -Dc_link_args=-pthread \
	> "$work/pango-setup.log" 2>&1; then
	echo 'Pango configured, inspect its generated dependency report before compiling'
	meson compile -C "$work/pango-build" -j4 > "$work/pango-compile.log" 2>&1
	echo 'PASS Pango compiled with the available wasm32 target dependencies'
else
	if ! grep -Fq "Dependency 'harfbuzz' is required but not found" "$work/pango-setup.log"; then
		echo 'Unexpected Pango dependency failure:' >&2
		tail -40 "$work/pango-setup.log" >&2
		exit 1
	fi
	echo 'PASS Pango found FriBidi 1.0.16 and advances to missing HarfBuzz >=8.4.0'
fi
echo "PASS audit logs retained in $work"
