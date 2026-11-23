#!/usr/bin/env bash
# Probe real Pango/GObject wasm32 callback ABIs with copied upstream code.
# Source files under xfce-demo are read-only; all results are ignored artifacts.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$root/../.." && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
staging="${XFCE_PANGO_ABI_STAGING:-$repo/.parity/xfce-pango-strict}"
mkdir -p "$staging"
work="$(mktemp -d "$staging/probe-XXXXXXXX")"
deps="${XFCE_FONTCONFIG_SOURCE_DIR:-$staging/dependency-chain}"
echo "STRICT_ABI_LOG_DIR=$work"
echo "TARGET_DEPENDENCY_DIR=$deps"

source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
export PATH="$demo/build/host-tools:$PATH"
cross="$demo/tooling/emscripten.cross"
target_pc="$demo/build/prefix/lib/pkgconfig"
if [[ ! -s "$deps/prefix/lib/libpangocairo-1.0.a" ]]; then
  if [[ -e "$deps" ]]; then
    echo "Incomplete prior dependency stage: $deps (select a new XFCE_FONTCONFIG_SOURCE_DIR)" >&2
    exit 1
  fi
  XFCE_FONTCONFIG_WORKDIR="$deps" bash "$root/build-fontconfig-wasm.sh" > "$work/dependency-build.log" 2>&1
fi

pango_source="$deps/text-chain/fribidi-deps/pango-1.56.4"
glib_source="$demo/upstream/glib/gobject"
prefix="$deps/prefix"
fribidi_prefix="$deps/text-chain/fribidi-deps/fribidi-prefix"
export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig:$fribidi_prefix/lib/pkgconfig:$target_pc"

# Strict source pins. The existing GObject patcher independently checks the
# gobject.c and gparam.c hashes before transforming them.
printf '%s  %s\n' \
  '17065e2fcc5f5a5bdbffc884c956bfc7c451a96e8c4fb2f8ad837c6413cb5a01' \
  "$deps/text-chain/fribidi-deps/pango.tar.xz" | sha256sum --check --status
printf '%s  %s\n' \
  '1b6616bcbc17a08e9dee76f5d292ecf7e497d813bb12abd4bbe1ddbbe2de0daa' \
  "$demo/upstream/glib/gio/glistmodel.c" | sha256sum --check --status
echo 'PASS SHA256 pinned upstream Pango 1.56.4 and Gio GListModel sources'

python3 "$root/patch-pango-strict-abi.py" \
  --gtype "$demo/build/prefix/include/glib-2.0/gobject/gtype.h" \
  --pango "$pango_source" \
  --overlay "$work/overlay" --patched-pango "$work/pango-source" \
  --gobject "$glib_source/gobject.c" --patched-gobject "$work/gobject.c" \
  > "$work/source-patch.log"
python3 "$root/patch-gobject-wasm.py" "$glib_source/gparam.c" "$work/gparam.c" \
  >> "$work/source-patch.log"

# Preserve upstream compile contexts from the existing source-built GLib,
# replacing only the source and destination object paths in a disposable dir.
# The include overlay gives G_DEFINE_TYPE/G_DEFINE_INTERFACE the exact
# two-argument class/default callbacks; GLib GObject and Gio are also rebuilt.
python3 - "$demo" "$work" <<'PY'
import json
import shlex
import subprocess
import sys
from pathlib import Path

demo, work = [Path(p) for p in sys.argv[1:]]
entries = json.loads((demo / 'build/glib-wasm-devbox/compile_commands.json').read_text())
for filename in ('gobject.c', 'gparam.c', 'glistmodel.c'):
    entry = next((item for item in entries if item['file'].endswith('/' + filename)), None)
    if entry is None:
        raise RuntimeError(f'No existing wasm32 compile database entry for {filename}')
    args = shlex.split(entry['command'])
    args.insert(1, '-DGOBJECT_COMPILATION')
    args.insert(2, f'-include{work}/overlay/gobject/gtype.h')
    args[args.index('-o') + 1] = str(work / (filename + '.o'))
    if filename != 'glistmodel.c':
        args[-1] = str(work / filename)
    log = work / (filename + '.compile.log')
    with log.open('w') as out:
        subprocess.run(args, cwd=entry['directory'], stdout=out,
                       stderr=subprocess.STDOUT, check=True)
    print(f'PASS target-only patched {filename}')
PY

mkdir -p "$work/abi-archives"
cp "$demo/build/prefix/lib/libgobject-2.0.a" "$work/abi-archives/libgobject-2.0.a"
cp "$demo/build/prefix/lib/libgio-2.0.a" "$work/abi-archives/libgio-2.0.a"
emar r "$work/abi-archives/libgobject-2.0.a" "$work/gobject.c.o" "$work/gparam.c.o"
emar r "$work/abi-archives/libgio-2.0.a" "$work/glistmodel.c.o"
echo 'PASS staged patched GObject/Gio target archives, source prefix unchanged'

glib="$demo/build/prefix"
meson setup "$work/pango-build" "$work/pango-source" \
  --wrap-mode=nofallback --cross-file "$cross" --prefix="$work/pango-prefix" \
  -Ddefault_library=static -Dintrospection=disabled -Ddocumentation=false \
  -Dbuild-testsuite=false -Dbuild-examples=false -Dxft=disabled \
  "-Dc_args=-pthread -I$glib/include/glib-2.0 -I$glib/lib/glib-2.0/include -I$glib/include -D__GLIB_GOBJECT_H_INSIDE__ -include $work/overlay/gobject/gtype.h" \
  -Dcpp_args=-pthread -Dc_link_args=-pthread -Dcpp_link_args=-pthread \
  > "$work/pango-meson.log" 2>&1
meson compile -C "$work/pango-build" -j4 > "$work/pango-compile.log" 2>&1
meson install -C "$work/pango-build" --no-rebuild > "$work/pango-install.log" 2>&1
test -s "$work/pango-prefix/lib/libpangocairo-1.0.a"
echo 'PASS disposable signature-correct Pango 1.56.4 static wasm32 compile'

# Library search order matters: select the patched Pango and GObject/Gio
# copies before the original target archives. Font bytes are data only.
export PKG_CONFIG_LIBDIR="$work/pango-prefix/lib/pkgconfig:$PKG_CONFIG_LIBDIR"
font="${XFCE_PANGO_ABI_FONT:-/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf}"
test -s "$font"
emcc "$root/pango-strict-layout-smoke.c" -o "$work/strict-layout.js" \
  -L"$work/pango-prefix/lib" -L"$work/abi-archives" -L"$prefix/lib" \
  $(pkg-config --cflags --static --libs pangocairo) \
  -pthread -sPTHREAD_POOL_SIZE=4 -sSTACK_SIZE=1048576 -sASSERTIONS=2 \
  --profiling-funcs \
  --preload-file "$prefix/etc/fonts@$prefix/etc/fonts" \
  --preload-file "$font@/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf" \
  > "$work/strict-link.log" 2>&1
# The ignored .parity directory sits under vibeOS's ESM package.json;
# explicitly use .cjs for Emscripten's CommonJS/worker_threads loader.
mv "$work/strict-layout.js" "$work/strict-layout.cjs"
if (cd "$work" && "${EMSDK_NODE:-node}" strict-layout.cjs) > "$work/strict-runtime.log" 2>&1; then
  cat "$work/strict-runtime.log"
  echo 'PASS strict wasm32 Pango/Cairo text layout, no function-pointer cast emulation'
else
  echo 'BLOCKED strict wasm32 Pango/Cairo text layout. Symbolized stack:'
  tail -28 "$work/strict-runtime.log"
  echo "STRICT_ABI_LOG_DIR=$work"
  exit 2
fi
