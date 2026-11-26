#!/usr/bin/env bash
# Requires coordinator approval and slot build.
set -euo pipefail
base=${VIBEOS_ROOT:-/home/dev/src/vibeos}
root=$(pwd)
build="$base/.parity/terminal-wasm/build-vte"
upstream="$base/.claude/upstream-src/vte-0.76.6/src"
private="$root/.parity/ring-oracle"
mkdir -p "$private"
cp "$build"/src/modes-{ecma,dec}.hh "$build"/config.h "$build"/src/libvte-2.91.a.p/{ring.cc.o,vterowdata.cc.o,vtestream.cc.o,vteunistr.cc.o} "$private/"
source /home/dev/emsdk/emsdk_env.sh >/dev/null 2>&1
python3 - "$base" "$build" "$upstream" "$root" "$private" <<'PY'
import json,pathlib,shlex,subprocess,sys
base,build,upstream,root,private=map(pathlib.Path,sys.argv[1:])
entry=next(x for x in json.load(open(build/'compile_commands.json')) if x['file'].endswith('/ring.cc'))
includes=[str((build/x[2:]).resolve()) for x in shlex.split(entry['command']) if x.startswith('-I')]
lib=base/'.parity/xfce-gtk3-build/merged-prefix/lib'
args=['em++','-I'+str(private),'-I'+str(upstream),*('-I'+x for x in includes),
      '-std=gnu++20','-O2','-pthread','-DVTE_COMPILATION','-DVTE_GTK=3','-DG_DISABLE_ASSERT','-DG_DISABLE_CAST_CHECKS',
      '-sEMULATE_FUNCTION_POINTER_CASTS=1','-sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@24','-sENVIRONMENT=node','-sNODERAWFS=1','-sEXIT_RUNTIME=1',
      str(root/'src/xfce/terminal/vte/ring-oracle.cc'),
      *(str(p) for p in private.glob('*.o')),
      str(base/'.parity/terminal-wasm/prefix/lib/libvte-2.91.a'),
      str(base/'.parity/terminal-wasm/prefix/lib/liblz4.a'),
      *(str(lib/('lib'+n+'.a')) for n in ['gio-2.0','gobject-2.0','gmodule-2.0','glib-2.0','ffi','pcre2-8','z']),
      '-o',str(private/'oracle.cjs')]
subprocess.run(args,check=True)
screen_args=args[:args.index(str(root/'src/xfce/terminal/vte/ring-oracle.cc'))]
screen_args += [str(root/'src/xfce/terminal/vte/screen-oracle.cc'),'-o',str(private/'screen-oracle.cjs')]
subprocess.run(screen_args,check=True)
PY
node_modules/.bin/tsc --strict --skipLibCheck --target es2022 --module nodenext \
  --moduleResolution nodenext --rewriteRelativeImportExtensions \
  --outDir "$private/js" src/xfce/terminal/vte/*.ts
