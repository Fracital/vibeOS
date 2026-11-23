#!/usr/bin/env bash
# Source-verified FreeType, Expat, Fontconfig and Pango wasm32 dependency proof.
# All artifacts stay in /tmp; the existing xfce-demo checkout is read-only.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
work="${XFCE_FONTCONFIG_WORKDIR:-$(mktemp -d /tmp/xfce-fontconfig-wasm-XXXXXXXX)}"
mkdir -p "$work"
echo "Audit output: $work"
source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
cross="$demo/tooling/emscripten.cross"
target="$demo/build/prefix/lib/pkgconfig"
prefix="$work/prefix"
mkdir -p "$prefix"
export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig:$target"

fetch() {
  local name="$1" url="$2" sha="$3" archive="$4" source="$5" meson_sha="${6:-}"
  curl -fLsS --retry 2 --max-time 120 "$url" -o "$work/$archive"
  printf '%s  %s\n' "$sha" "$work/$archive" | sha256sum --check --status
  mkdir -p "$work/$name"
  tar -xf "$work/$archive" -C "$work/$name"
  test -d "$work/$name/$source"
  if [[ -n "$meson_sha" ]]; then
    printf '%s  %s\n' "$meson_sha" "$work/$name/$source/meson.build" | sha256sum --check --status
  fi
  echo "PASS pinned upstream $name archive and source"
}

fetch expat https://github.com/libexpat/libexpat/releases/download/R_2_7_3/expat-2.7.3.tar.xz \
  71df8f40706a7bb0a80a5367079ea75d91da4f8c65c58ec59bcdfbf7decdab9f expat.tar.xz expat-2.7.3
fetch freetype https://download.savannah.gnu.org/releases/freetype/freetype-2.13.3.tar.xz \
  0550350666d427c74daeb85d5ac7bb353acba5f76956395995311a9c6f063289 freetype.tar.xz freetype-2.13.3 \
  a94ca09a4454bcdcc2922df40368cfc7ee61ff1e29f011720837e032328231df
fetch fontconfig https://gitlab.freedesktop.org/api/v4/projects/890/packages/generic/fontconfig/2.17.1/fontconfig-2.17.1.tar.xz \
  9f5cae93f4fffc1fbc05ae99cdfc708cd60dfd6612ffc0512827025c026fa541 fontconfig.tar.xz fontconfig-2.17.1 \
  139985a3d8bcfbd6f8cb8a6a61bc94e7c14d2e99cbf8445d838431497c7a0134
fetch gperf https://ftp.gnu.org/pub/gnu/gperf/gperf-3.1.tar.gz \
  588546b945bba4b70b6a3a616e80b4ab466e3f33024a352fc2198112cdbb3ae2 gperf.tar.gz gperf-3.1

# gperf runs on the build machine to generate C source; it never enters wasm.
(
  cd "$work/gperf/gperf-3.1"
  ./configure --prefix="$work/gperf-host" > "$work/gperf-configure.log" 2>&1
  make -j4 > "$work/gperf-compile.log" 2>&1
  make install > "$work/gperf-install.log" 2>&1
)
export PATH="$work/gperf-host/bin:$PATH"
"$work/gperf-host/bin/gperf" --version > "$work/gperf-version.log"

emcmake cmake -S "$work/expat/expat-2.7.3" -B "$work/expat-build" \
  -DCMAKE_INSTALL_PREFIX="$prefix" -DEXPAT_SHARED_LIBS=OFF \
  -DEXPAT_BUILD_TOOLS=OFF -DEXPAT_BUILD_TESTS=OFF \
  -DEXPAT_BUILD_EXAMPLES=OFF -DEXPAT_BUILD_DOCS=OFF \
  -DCMAKE_C_FLAGS=-pthread > "$work/expat-setup.log" 2>&1
cmake --build "$work/expat-build" -j4 > "$work/expat-compile.log" 2>&1
cmake --install "$work/expat-build" > "$work/expat-install.log" 2>&1
test -s "$prefix/lib/libexpat.a"
echo 'PASS Emscripten wasm32 Expat 2.7.3'

meson setup "$work/freetype-build" "$work/freetype/freetype-2.13.3" \
  --wrap-mode=nofallback --cross-file "$cross" --prefix="$prefix" \
  -Ddefault_library=static -Dbrotli=disabled -Dbzip2=disabled \
  -Dharfbuzz=disabled -Dpng=disabled -Dzlib=disabled -Dtests=disabled \
  -Dc_args=-pthread -Dc_link_args=-pthread > "$work/freetype-setup.log" 2>&1
meson compile -C "$work/freetype-build" -j4 > "$work/freetype-compile.log" 2>&1
meson install -C "$work/freetype-build" --no-rebuild > "$work/freetype-install.log" 2>&1
test -s "$prefix/lib/libfreetype.a"
echo 'PASS Emscripten wasm32 FreeType 2.13.3'

meson setup "$work/fontconfig-build" "$work/fontconfig/fontconfig-2.17.1" \
  --wrap-mode=nofallback --cross-file "$cross" --prefix="$prefix" \
  -Ddefault_library=static -Dxml-backend=expat -Ddoc=disabled \
  -Dnls=disabled -Dtests=disabled -Dtools=disabled \
  -Dcache-build=disabled -Dfontations=disabled \
  -Dc_args=-pthread -Dc_link_args=-pthread > "$work/fontconfig-setup.log" 2>&1
meson compile -C "$work/fontconfig-build" -j4 > "$work/fontconfig-compile.log" 2>&1
meson install -C "$work/fontconfig-build" --no-rebuild > "$work/fontconfig-install.log" 2>&1
test -s "$prefix/lib/libfontconfig.a"
test "$(pkg-config --modversion fontconfig)" = '2.17.1'
echo 'PASS Emscripten wasm32 Fontconfig 2.17.1 with target Expat and FreeType'

# Existing source-pinned HarfBuzz/FriBidi tools reproduce dependencies and
# are rerun in /tmp rather than relying on a previous machine's missing files.
XFCE_HARFBUZZ_WORKDIR="$work/text-chain" \
  bash "$root/build-harfbuzz-wasm.sh" > "$work/text-chain.log" 2>&1
harfbuzz_source="$work/text-chain/harfbuzz-10.4.0"
fribidi_prefix="$work/text-chain/fribidi-deps/fribidi-prefix"
pango_source="$work/text-chain/fribidi-deps/pango-1.56.4"

# Pango's FT backend includes hb-ft.h; recompile HarfBuzz against the real
# target FreeType archive, instead of the earlier FreeType-disabled build.
meson setup "$work/harfbuzz-ft-build" "$harfbuzz_source" \
  --wrap-mode=nofallback --cross-file "$cross" --prefix="$prefix" \
  -Ddefault_library=static -Dtests=disabled -Dutilities=disabled \
  -Ddocs=disabled -Dintrospection=disabled -Dglib=disabled \
  -Dgobject=disabled -Dfreetype=enabled -Dcairo=disabled -Dicu=disabled \
  -Dgraphite2=disabled -Dchafa=disabled \
  -Dc_args=-pthread -Dcpp_args=-pthread \
  -Dc_link_args=-pthread -Dcpp_link_args=-pthread > "$work/harfbuzz-ft-setup.log" 2>&1
meson compile -C "$work/harfbuzz-ft-build" -j4 > "$work/harfbuzz-ft-compile.log" 2>&1
meson install -C "$work/harfbuzz-ft-build" --no-rebuild > "$work/harfbuzz-ft-install.log" 2>&1
test -s "$prefix/include/harfbuzz/hb-ft.h"
echo 'PASS Emscripten wasm32 HarfBuzz 10.4.0 with FreeType integration'

# Cairo in the original target prefix was built without FreeType and
# Fontconfig. Rebuild from already pinned upstream source to expose cairo-ft.
printf '%s  %s\n' \
  '3c2cad58d9c9f757e9cff46bc886184c330917d4200b945a219a2ad0859001dd' \
  "$demo/upstream/cairo/meson.build" | sha256sum --check --status
meson setup "$work/cairo-ft-build" "$demo/upstream/cairo" \
  --wrap-mode=nofallback --cross-file "$cross" --prefix="$prefix" \
  -Ddefault_library=static -Dglib=enabled -Dfontconfig=enabled \
  -Dfreetype=enabled -Dxlib=disabled -Dxcb=disabled -Dxlib-xcb=disabled \
  -Dpng=disabled -Dzlib=disabled -Dtests=disabled \
  -Dgtk2-utils=disabled -Dsymbol-lookup=disabled -Dgtk_doc=false \
  -Dc_args=-pthread -Dc_link_args=-pthread > "$work/cairo-ft-setup.log" 2>&1
meson compile -C "$work/cairo-ft-build" -j4 > "$work/cairo-ft-compile.log" 2>&1
meson install -C "$work/cairo-ft-build" --no-rebuild > "$work/cairo-ft-install.log" 2>&1
test -s "$prefix/lib/pkgconfig/cairo-ft.pc"
echo 'PASS Emscripten wasm32 Cairo with real FreeType/Fontconfig font backend'

export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig:$fribidi_prefix/lib/pkgconfig:$target"
meson setup "$work/pango-build" "$pango_source" \
  --wrap-mode=nofallback --cross-file "$cross" --prefix="$prefix" \
  -Ddefault_library=static -Dintrospection=disabled -Ddocumentation=false \
  -Dbuild-testsuite=false -Dbuild-examples=false -Dxft=disabled \
  -Dc_args=-pthread -Dcpp_args=-pthread \
  -Dc_link_args=-pthread -Dcpp_link_args=-pthread > "$work/pango-setup.log" 2>&1
echo 'PASS Pango 1.56.4 target-only Meson configuration'
if ! meson compile -C "$work/pango-build" -j4 > "$work/pango-compile.log" 2>&1; then
  echo 'Pango compile failed; exact compiler diagnostic:' >&2
  grep -E 'fatal error:|error:|FAILED:' "$work/pango-compile.log" | head -28 >&2 || true
  echo "Logs: $work"
  exit 1
fi
meson install -C "$work/pango-build" --no-rebuild > "$work/pango-install.log" 2>&1
echo 'PASS Pango 1.56.4 native wasm32 static archives compiled'

# Record strict-signature failure rather than silently masking this
# additional native GObject ABI obstacle. Actual runtime success below
# explicitly opts into Emscripten's call-signature cast compatibility mode.
emcc "$root/build-fontconfig-layout-smoke.c" -o "$work/pango-layout-strict.js" \
  $(pkg-config --cflags --static --libs pangocairo) \
  -pthread -sPTHREAD_POOL_SIZE=4 -sSTACK_SIZE=1048576 \
  > "$work/pango-layout-strict-link.log" 2>&1
if (
  cd "$work"
  "${EMSDK_NODE:-node}" pango-layout-strict.js
) > "$work/pango-layout-strict-runtime.log" 2>&1; then
  echo 'PASS strict wasm32 Pango layout runtime also succeeded'
else
  if ! grep -Fq 'null function or function signature mismatch' "$work/pango-layout-strict-runtime.log"; then
    echo 'Unexpected strict wasm32 runtime error:' >&2
    tail -24 "$work/pango-layout-strict-runtime.log" >&2
    exit 1
  fi
  echo 'KNOWN BLOCKER strict wasm32 GObject indirect-call signature mismatch'
fi

font="${XFCE_LAYOUT_FONT:-/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf}"
test -s "$font"
emcc "$root/build-fontconfig-layout-smoke.c" -o "$work/pango-layout.js" \
  $(pkg-config --cflags --static --libs pangocairo) \
  -pthread -sPTHREAD_POOL_SIZE=4 -sSTACK_SIZE=1048576 \
  -sEMULATE_FUNCTION_POINTER_CASTS=1 -sASSERTIONS=2 \
  --preload-file "$prefix/etc/fonts@$prefix/etc/fonts" \
  --preload-file "$font@/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf" \
  > "$work/pango-layout-link.log" 2>&1
(
  cd "$work"
  "${EMSDK_NODE:-node}" pango-layout.js
) | tee "$work/pango-layout-runtime.log"
echo "PASS source-verified target libraries and Pango layout under explicit signature compatibility, logs: $work"
