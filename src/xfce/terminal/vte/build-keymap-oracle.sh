#!/usr/bin/env bash
# Requires coordinator approval and slot build.
set -euo pipefail
base=${VIBEOS_ROOT:-/home/dev/src/vibeos}
build="$base/.parity/terminal-wasm/build-vte"
private="$(pwd)/.parity/ring-oracle"
mkdir -p "$private"
cp "$build/src/libvte-2.91.a.p/keymap.cc.o" "$private/keymap-reference.obj"
source /home/dev/emsdk/emsdk_env.sh >/dev/null 2>&1
python3 - "$base" "$build" "$private" "$(pwd)" <<'PY'
import pathlib,sys,json,shlex,subprocess
base,build,private,root=map(pathlib.Path,sys.argv[1:])
entry=next(x for x in json.load(open(build/'compile_commands.json')) if x['file'].endswith('/keymap.cc'))
includes=[str((build/x[2:]).resolve()) for x in shlex.split(entry['command']) if x.startswith('-I')]
lib=base/'.parity/xfce-gtk3-build/merged-prefix/lib'
args=['em++',*('-I'+x for x in includes),'-std=gnu++20','-O2','-pthread','-DVTE_GTK=3','-DVTE_COMPILATION','-sENVIRONMENT=node','-sNODERAWFS=1','-sEXIT_RUNTIME=1',str(root/'src/xfce/terminal/vte/keymap-oracle.cc'),str(private/'keymap-reference.obj'),str(lib/'libglib-2.0.a'),str(lib/'libpcre2-8.a'),'-o',str(private/'keymap-oracle.cjs')]
subprocess.run(args,check=True)
PY
node_modules/.bin/tsc --strict --skipLibCheck --target es2022 --module nodenext --moduleResolution nodenext --rewriteRelativeImportExtensions --outDir "$private/js" src/xfce/terminal/vte/*.ts
