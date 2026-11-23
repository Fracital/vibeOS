#!/usr/bin/env bash
set -euo pipefail

# Build only disposable /tmp artifacts. Do not modify the xfce-demo checkout.
root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
out="$(mktemp -d /tmp/xfce-gobject-wasm-XXXXXXXX)"
echo "Disposable output: $out"

if [[ ! -f "$demo/toolchains/emsdk/emsdk_env.sh" ]]; then
	echo "Missing sibling Emscripten toolchain: $demo" >&2
	exit 1
fi
source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null
export PATH="$demo/build/host-tools:$PATH"
export PKG_CONFIG_LIBDIR="$out/pkgconfig"

python3 - "$demo" "$out" <<'PY'
import base64
from pathlib import Path
import shutil
import sys

demo, out = map(Path, sys.argv[1:])
shutil.copytree(demo / 'build/prefix/include/glib-2.0',
                out / 'include/glib-2.0')
shutil.copytree(demo / 'build/prefix/lib/pkgconfig',
                out / 'pkgconfig')
shutil.copytree(demo / 'upstream/gdk-pixbuf',
                out / 'gdk-src', ignore=shutil.ignore_patterns('.git'))
pc = out / 'pkgconfig/glib-2.0.pc'
original = pc.read_text()
old = 'Cflags: -I${includedir}/glib-2.0'
if original.count(old) != 1:
    raise SystemExit('Unexpected GLib pkg-config Cflags')
pc.write_text(original.replace(old, f'Cflags: -I{out}/include/glib-2.0'))
(out / 'fixture.gif').write_bytes(
    base64.b64decode('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='))
PY

python3 "$root/patch-gobject-wasm.py" \
	"$demo/upstream/glib/gobject/gtype.h" \
	"$out/include/glib-2.0/gobject/gtype.h"
python3 "$root/patch-gobject-wasm.py" \
	"$demo/upstream/glib/gobject/gobject.c" "$out/gobject.c"
python3 "$root/patch-gobject-wasm.py" \
	"$demo/upstream/glib/gobject/gparam.c" "$out/gparam.c"
python3 "$root/patch-gobject-wasm.py" \
	"$demo/upstream/gdk-pixbuf/gdk-pixbuf/gdk-pixbuf.c" "$out/gdk-pixbuf.c"

meson setup "$out/gdk-build" "$out/gdk-src" \
	--cross-file "$demo/tooling/emscripten.cross" --prefix="$out/install" \
	-Ddefault_library=static -Dauto_features=disabled \
	-Dtests=false -Dinstalled_tests=false -Dintrospection=disabled \
	-Dman=false -Ddocumentation=false -Dgio_sniffing=false \
	-Dgif=enabled -Dpng=enabled -Dbuiltin_loaders=png,gif \
	-Dc_args=-pthread -Dc_link_args=-pthread > "$out/meson-setup.log" 2>&1
meson compile -C "$out/gdk-build" -j4 > "$out/meson-compile.log" 2>&1

# Replace individual objects only in archives copied to /tmp. Other GLib,
# libffi, libpng and Cairo archives are linked from the existing wasm prefix.
python3 - "$demo" "$out" <<'PY'
import json
from pathlib import Path
import shlex
import subprocess
import sys

demo, out = map(Path, sys.argv[1:])
glib_commands = demo / 'build/glib-wasm-devbox/compile_commands.json'
pixbuf_commands = out / 'gdk-build/compile_commands.json'
sources = [
    (pixbuf_commands, 'gdk-pixbuf.c'),
    (glib_commands, 'gobject.c'),
    (glib_commands, 'gparam.c'),
    (glib_commands, 'gicon.c'),
    (glib_commands, 'gloadableicon.c'),
]
for database, filename in sources:
    entries = json.loads(database.read_text())
    entry = next((e for e in entries if e['file'].endswith('/' + filename)), None)
    if entry is None:
        raise SystemExit(f'No exact compile command for {filename} in {database}')
    cmd = shlex.split(entry['command'])
    if filename in ('gicon.c', 'gloadableicon.c'):
        cmd.insert(1, f'-I{out}/include/glib-2.0')
    cmd[cmd.index('-o') + 1] = str(out / (filename + '.o'))
    if filename in ('gdk-pixbuf.c', 'gobject.c', 'gparam.c'):
        cmd[-1] = str(out / filename)
    with (out / (filename + '.log')).open('w') as log:
        subprocess.run(cmd, cwd=entry['directory'],
                       stdout=log, stderr=subprocess.STDOUT, check=True)
    print(f'PASS wasm compile {filename}')
PY

cp "$demo/build/prefix/lib/libgobject-2.0.a" "$out/libgobject-2.0.a"
cp "$demo/build/prefix/lib/libgio-2.0.a" "$out/libgio-2.0.a"
cp "$out/gdk-build/gdk-pixbuf/libgdk_pixbuf-2.0.a" "$out/libgdk_pixbuf-2.0.a"
emar r "$out/libgobject-2.0.a" "$out/gobject.c.o" "$out/gparam.c.o"
emar r "$out/libgio-2.0.a" "$out/gicon.c.o" "$out/gloadableicon.c.o"
emar r "$out/libgdk_pixbuf-2.0.a" "$out/gdk-pixbuf.c.o"

emcc "$root/gdk-pixbuf-decode-smoke.c" -o "$out/decode.js" \
	-L"$out" $(pkg-config --cflags --static --libs gdk-pixbuf-2.0) \
	-pthread -sPTHREAD_POOL_SIZE=4 -sSTACK_SIZE=1048576 \
	-sASSERTIONS=2 -g2 \
	--preload-file "$demo/upstream/libpng/pngbar.png@/fixture.png" \
	--preload-file "$out/fixture.gif@/fixture.gif"

node_binary="${EMSDK_NODE:-node}"
"$node_binary" --version
(
	cd "$out"
	"$node_binary" decode.js
)
echo "PASS isolated GdkPixbuf PNG/GIF wasm32 decode: $out"
