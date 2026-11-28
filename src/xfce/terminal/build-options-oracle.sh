#!/usr/bin/env bash
# Links options-oracle.c against the terminal-options.c object of the wasm
# xfce4-terminal bcc92696 build, the GTK gdkrgba.c object and the real
# GLib/Pango archives, so options.test.mjs compares with the code the wasm
# program runs, and main-oracle.c against the same build's main.c flags
# for the --version / --help / --color-table bytes (main.test.mjs).
# Output: $1 (default .parity/app-oracle), under 1 MB.
set -euo pipefail
base=${VIBEOS_ROOT:-/home/dev/src/vibeos}
build="$base/.parity/terminal-wasm/build-terminal"
private="${1:-$(pwd)/.parity/app-oracle}"
mkdir -p "$private"
cp "$build/terminal/xfce4-terminal.js.p/terminal-options.c.o" "$private/options-reference.obj"
cp "$base/.parity/xfce-gtk3-build/gtk-build-b28d16586dcb/gdk/libgdk-3.a.p/gdkrgba.c.o" "$private/rgba-reference.obj"
source /home/dev/emsdk/emsdk_env.sh >/dev/null 2>&1
python3 -I - "$base" "$build" "$private" "$(pwd)" <<'PY'
import pathlib,sys,json,shlex,subprocess
base,build,private,root=map(pathlib.Path,sys.argv[1:])
entry=next(x for x in json.load(open(build/'compile_commands.json')) if x['file'].endswith('/terminal-options.c'))
includes=[str((build/x[2:]).resolve()) for x in shlex.split(entry['command']) if x.startswith('-I')]
lib=base/'.parity/xfce-gtk3-build/merged-prefix/lib'
args=['emcc',*('-I'+x for x in includes),'-std=gnu11','-O2','-pthread','-sENVIRONMENT=node','-sNODERAWFS=1','-sEXIT_RUNTIME=1','-sEMULATE_FUNCTION_POINTER_CASTS=1',str(root/'src/xfce/terminal/options-oracle.c'),str(private/'options-reference.obj'),str(private/'rgba-reference.obj'),str(lib/'libpango-1.0.a'),str(lib/'libgobject-2.0.a'),str(lib/'libglib-2.0.a'),str(lib/'libpcre2-8.a'),str(lib/'libffi.a'),'-o',str(private/'options-oracle.cjs')]
subprocess.run(args,check=True)
main=next(x for x in json.load(open(build/'compile_commands.json')) if x['file'].endswith('/main.c'))
flags=[x for x in shlex.split(main['command'])[1:] if x.startswith('-D') or x.startswith('-I') or x.startswith('-std')]
flags=[('-I'+str((build/x[2:]).resolve())) if x.startswith('-I') else x for x in flags]
xfce=base/'.parity/xfce-deps/prefix/lib'
args=['emcc',*flags,'-O1','-pthread','-sENVIRONMENT=node','-sNODERAWFS=1','-sEXIT_RUNTIME=1','-sERROR_ON_UNDEFINED_SYMBOLS=0','-sWARN_ON_UNDEFINED_SYMBOLS=0',
	str(root/'src/xfce/terminal/main-oracle.c'),str(private/'options-reference.obj'),str(xfce/'libxfce4util.a'),str(lib/'libgobject-2.0.a'),str(lib/'libglib-2.0.a'),str(lib/'libpcre2-8.a'),str(lib/'libffi.a'),'-o',str(private/'main-oracle.cjs')]
subprocess.run(args,check=True)
PY
