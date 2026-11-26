#!/usr/bin/env bash
# Requires coordinator approval. Run through slot build in the private worktree.
set -euo pipefail
base=${VIBEOS_ROOT:-/home/dev/src/vibeos}
root=$(pwd)
build="$base/.parity/terminal-wasm/build-vte"
upstream="$base/.claude/upstream-src/vte-0.76.6/src"
private="$root/.parity/parser-oracle"
mkdir -p "$private"
cp "$build"/src/parser-*.hh "$build/config.h" "$build"/src/libvte-2.91.a.p/{parser.cc.o,utf8.cc.o} "$private/"
sha256sum "$private"/{parser.cc.o,utf8.cc.o} > "$private/object-sha256.txt"
source /home/dev/emsdk/emsdk_env.sh >/dev/null 2>&1
python3 - "$build" "$upstream" "$root" "$private" <<'PY'
import json, pathlib, shlex, subprocess, sys
build, upstream, root, private = map(pathlib.Path, sys.argv[1:])
entry = next(x for x in json.load(open(build/'compile_commands.json')) if x['file'].endswith('/parser.cc'))
includes = [str((build/x[2:]).resolve()) for x in shlex.split(entry['command']) if x.startswith('-I')]
args = ['em++', '-I'+str(private), '-I'+str(upstream), *('-I'+x for x in includes),
        '-std=gnu++20', '-O2', '-pthread', '-DVTE_COMPILATION', '-DVTE_GTK=3',
        '-DG_DISABLE_ASSERT', '-DG_DISABLE_CAST_CHECKS', '-UPARSER_INCLUDE_NOP',
        '-sENVIRONMENT=node', '-sNODERAWFS=1', '-sEXIT_RUNTIME=1',
        str(root/'src/xfce/terminal/vte/wasm-oracle.cc'),
        str(private/'parser.cc.o'), str(private/'utf8.cc.o'),
        '/home/dev/src/xfce-demo/build/prefix/lib/libglib-2.0.a',
        '-o', str(private/'oracle.cjs')]
subprocess.run(args, check=True)
PY
node_modules/.bin/tsc --strict --skipLibCheck --target es2022 --module nodenext \
  --moduleResolution nodenext --rewriteRelativeImportExtensions \
  --outDir "$private/js" src/xfce/terminal/vte/*.ts
