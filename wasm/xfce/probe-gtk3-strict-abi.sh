#!/usr/bin/env bash
# Link native upstream GtkAdjustment without emulated function-pointer casts.
# Recompile source-verified GTK objects only in ignored private staging.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$root/../.." && pwd)"
demo="${XFCE_DEMO:-/home/dev/src/xfce-demo}"
canonical="$repo/.parity/xfce-gtk3-build"
strict_pango="$repo/.parity/xfce-pango-strict/probe-NOFh7JNC"
out="${XFCE_GTK3_STRICT_OUT:-$repo/.parity/xfce-gtk3-strict}"
mkdir -p "$out"
source "$demo/toolchains/emsdk/emsdk_env.sh" >/dev/null

gtk_build="$canonical/gtk-build"
merged="$canonical/merged-prefix/lib"
for file in "$gtk_build/compile_commands.json" "$gtk_build/gtk/libgtk-3.a" \
            "$gtk_build/gdk/libgdk-3.a" \
            "$strict_pango/overlay/gobject/gtype.h" \
            "$strict_pango/abi-archives/libgobject-2.0.a" \
            "$strict_pango/pango-prefix/lib/libpangocairo-1.0.a"; do
  test -s "$file" || { echo "Missing canonical target input: $file" >&2; exit 1; }
done

python3 "$root/patch-gtk3-strict-adjustment.py" \
  "$demo/upstream/gtk3/gtk/gtkadjustment.c" "$out/gtkadjustment.c"
python3 - "$gtk_build/compile_commands.json" "$out" "$strict_pango/overlay/gobject/gtype.h" <<'PY'
import json
from pathlib import Path
import shlex
import subprocess
import sys

database, out, header = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
entries = json.loads(database.read_text())
entry = next((e for e in entries if e['file'].endswith('/gtkadjustment.c')), None)
if not entry:
    raise SystemExit('Missing canonical gtkadjustment compile command')
cmd = shlex.split(entry['command'])
cmd.insert(1, '-D__GLIB_GOBJECT_H_INSIDE__')
cmd.insert(2, '-include' + str(header))
cmd[cmd.index('-o') + 1] = str(out / 'gtkadjustment.c.o')
cmd[-1] = str(out / 'gtkadjustment.c')
with (out / 'gtkadjustment-compile.log').open('w') as log:
    subprocess.run(cmd, cwd=entry['directory'], stdout=log,
                   stderr=subprocess.STDOUT, check=True)
print('PASS isolated source-pinned GtkAdjustment compiled with two-argument GType callbacks')
PY
emar cr "$out/libgtk-adjustment-strict.a" "$out/gtkadjustment.c.o"

export PKG_CONFIG_PATH=''
export PKG_CONFIG_LIBDIR="$strict_pango/pango-prefix/lib/pkgconfig:$canonical/pkgconfig-tools:$merged/pkgconfig"
emcc "$root/gtk-adjustment-smoke.c" -o "$out/gtk-adjustment.js" \
  -I"$gtk_build" -I"$gtk_build/gtk" -I"$gtk_build/gdk" \
  -I"$demo/upstream/gtk3" -I"$demo/upstream/gtk3/gtk" -I"$demo/upstream/gtk3/gdk" \
  -L"$strict_pango/pango-prefix/lib" -L"$strict_pango/abi-archives" -L"$merged" \
  $(pkg-config --cflags --static atk pangocairo cairo-gobject epoxy gdk-pixbuf-2.0 gio-unix-2.0) \
  -pthread -Wl,--start-group "$out/libgtk-adjustment-strict.a" \
  "$gtk_build/gtk/libgtk-3.a" "$gtk_build/gdk/libgdk-3.a" \
  $(pkg-config --libs --static atk pangocairo cairo-gobject epoxy gdk-pixbuf-2.0 gio-unix-2.0) \
  -Wl,--end-group -sERROR_ON_UNDEFINED_SYMBOLS=1 \
  -sPTHREAD_POOL_SIZE=4 -sSTACK_SIZE=1048576 -sASSERTIONS=2 --profiling-funcs \
  > "$out/link.log" 2>&1
mv -f "$out/gtk-adjustment.js" "$out/gtk-adjustment.cjs"
if (cd "$out" && "${EMSDK_NODE:-node}" gtk-adjustment.cjs) > "$out/runtime.log" 2>&1; then
  cat "$out/runtime.log"
  echo 'PASS strict GTK Adjustment source-pinned wasm32 behavior'
else
  echo 'BLOCKED strict GTK Adjustment, symbolized runtime stack:' >&2
  tail -26 "$out/runtime.log" >&2
  exit 2
fi
