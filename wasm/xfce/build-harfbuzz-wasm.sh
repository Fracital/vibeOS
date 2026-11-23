#!/usr/bin/env bash
# Reproducible target-only HarfBuzz and Pango dependency probe.
# Builds upstream static wasm32 code in /tmp, never in the sibling source tree.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
work="${XFCE_HARFBUZZ_WORKDIR:-$(mktemp -d /tmp/xfce-harfbuzz-wasm-XXXXXXXX)}"
mkdir -p "$work"
echo "Audit output: $work"

harfbuzz_url='https://github.com/harfbuzz/harfbuzz/releases/download/10.4.0/harfbuzz-10.4.0.tar.xz'
harfbuzz_sha='480b6d25014169300669aa1fc39fb356c142d5028324ea52b3a27648b9beaad8'
harfbuzz_meson_sha='158f8ddf0f57c602bf51fa418eb35be804cc10946909a3a3165a4f1f2459a4df'
pango_url='https://download.gnome.org/sources/pango/1.56/pango-1.56.4.tar.xz'
pango_sha='17065e2fcc5f5a5bdbffc884c956bfc7c451a96e8c4fb2f8ad837c6413cb5a01'
pango_meson_sha='c804cc0e0f364d1e9f67cdc3ee44f93d3f0bc67be073525c60087a017455199e'

source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
cross="$demo/tooling/emscripten.cross"
export PKG_CONFIG_LIBDIR="$demo/build/prefix/lib/pkgconfig"

curl -fLsS --retry 2 "$harfbuzz_url" -o "$work/harfbuzz.tar.xz"
printf '%s  %s\n' "$harfbuzz_sha" "$work/harfbuzz.tar.xz" | sha256sum --check --status
tar -xJf "$work/harfbuzz.tar.xz" -C "$work"
printf '%s  %s\n' "$harfbuzz_meson_sha" "$work/harfbuzz-10.4.0/meson.build" | sha256sum --check --status
echo 'PASS pinned HarfBuzz 10.4.0 official archive and Meson source fingerprints'

meson setup "$work/harfbuzz-build" "$work/harfbuzz-10.4.0" \
	--wrap-mode=nofallback --cross-file "$cross" \
	--prefix="$work/harfbuzz-prefix" -Ddefault_library=static \
	-Dtests=disabled -Dutilities=disabled -Ddocs=disabled \
	-Dintrospection=disabled -Dglib=disabled -Dgobject=disabled \
	-Dfreetype=disabled -Dcairo=disabled -Dicu=disabled \
	-Dgraphite2=disabled -Dchafa=disabled \
	-Dc_args=-pthread -Dcpp_args=-pthread \
	-Dc_link_args=-pthread -Dcpp_link_args=-pthread \
	> "$work/harfbuzz-setup.log" 2>&1
meson compile -C "$work/harfbuzz-build" -j4 > "$work/harfbuzz-compile.log" 2>&1
meson install -C "$work/harfbuzz-build" --no-rebuild > "$work/harfbuzz-install.log" 2>&1
test -s "$work/harfbuzz-prefix/lib/libharfbuzz.a"
export PKG_CONFIG_LIBDIR="$work/harfbuzz-prefix/lib/pkgconfig:$demo/build/prefix/lib/pkgconfig"
test "$(pkg-config --modversion harfbuzz)" = '10.4.0'
echo 'PASS real target wasm32 static libharfbuzz.a and pkg-config'

# Font data are architecture-independent input, not a host link dependency.
# The font pathname can be changed to a licensed, compatible OpenType font.
font="${XFCE_HARFBUZZ_SMOKE_FONT:-/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf}"
test -s "$font"
emcc "$root/build-harfbuzz-smoke.c" -o "$work/hb-shape.js" \
	$(pkg-config --cflags --static --libs harfbuzz) \
	-pthread -sPTHREAD_POOL_SIZE=4 -sSTACK_SIZE=1048576 \
	--preload-file "$font@/font.ttf" > "$work/hb-shape-link.log" 2>&1
(
	cd "$work"
	"${EMSDK_NODE:-node}" hb-shape.js
) | tee "$work/hb-shape-runtime.log"

# Reuse an independently built, target-only FriBidi prefix when provided.
# Otherwise build the pinned FriBidi and Pango source locally with the
# previous audited script, keeping all outputs inside this /tmp directory.
if [[ -n "${XFCE_FRIBIDI_PREFIX:-}" && -n "${XFCE_PANGO_SOURCE:-}" ]]; then
	fribidi_prefix="$XFCE_FRIBIDI_PREFIX"
	pango_source="$XFCE_PANGO_SOURCE"
else
	XFCE_FRIBIDI_WORKDIR="$work/fribidi-deps" \
		bash "$root/build-fribidi-pango.sh" > "$work/fribidi-deps.log" 2>&1
	fribidi_prefix="$work/fribidi-deps/fribidi-prefix"
	pango_source="$work/fribidi-deps/pango-1.56.4"
fi

printf '%s  %s\n' "$pango_meson_sha" "$pango_source/meson.build" | sha256sum --check --status
if [[ -f "$work/fribidi-deps/pango.tar.xz" ]]; then
	printf '%s  %s\n' "$pango_sha" "$work/fribidi-deps/pango.tar.xz" | sha256sum --check --status
fi
export PKG_CONFIG_LIBDIR="$work/harfbuzz-prefix/lib/pkgconfig:$fribidi_prefix/lib/pkgconfig:$demo/build/prefix/lib/pkgconfig"
test "$(pkg-config --modversion fribidi)" = '1.0.16'
echo 'PASS Pango 1.56.4 pinned source and target-only HarfBuzz/FriBidi dependencies'

if meson setup "$work/pango-probe" "$pango_source" \
	--wrap-mode=nofallback --cross-file "$cross" \
	--prefix="$work/pango-prefix" -Ddefault_library=static \
	-Dintrospection=disabled -Ddocumentation=false \
	-Dbuild-testsuite=false -Dbuild-examples=false \
	-Dc_args=-pthread -Dcpp_args=-pthread \
	-Dc_link_args=-pthread -Dcpp_link_args=-pthread \
	> "$work/pango-probe.log" 2>&1; then
	echo 'PASS Pango configured; attempting genuine target compilation'
	meson compile -C "$work/pango-probe" -j4 > "$work/pango-compile.log" 2>&1
	echo 'PASS compiled target Pango'
else
	if ! grep -Fq "Dependency 'fontconfig' is required but not found" "$work/pango-probe.log"; then
		echo 'Unexpected Pango cross-Meson blocker:' >&2
		tail -40 "$work/pango-probe.log" >&2
		exit 1
	fi
	grep -E 'Run-time dependency (fribidi|harfbuzz|fontconfig) found|ERROR: Dependency' "$work/pango-probe.log"
	echo 'PASS Pango now advances to missing target Fontconfig >=2.15.0'
fi
echo "PASS source-pinned HarfBuzz audit logs: $work"
