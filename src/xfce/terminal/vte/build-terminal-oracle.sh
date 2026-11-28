#!/usr/bin/env bash
# Links terminal-oracle.cc against the real libvte-2.91.a, GTK 3 and their
# dependencies from the existing VTE wasm build (build-vte-terminal.sh), with
# the same Emscripten (xfce-demo toolchains/emsdk 7.0.1) that built them.
# Output: .parity/terminal-oracle/oracle.cjs (about 15 MB). Run from the
# worktree root through the coordinator build slot:
#   /home/dev/.cache/vibeos-coord/slot build bash src/xfce/terminal/vte/build-terminal-oracle.sh
set -euo pipefail
base=${VIBEOS_ROOT:-/home/dev/src/vibeos}
root=$(pwd)
build="$base/.parity/terminal-wasm/build-vte"
upstream="$base/.claude/upstream-src/vte-0.76.6/src"
private="$root/.parity/terminal-oracle"
mkdir -p "$private"
sha256sum "$base/.parity/terminal-wasm/prefix/lib/libvte-2.91.a" > "$private/object-sha256.txt"
source /home/dev/src/xfce-demo/toolchains/emsdk/emsdk_env.sh >/dev/null 2>&1
python3 - "$base" "$build" "$upstream" "$root" "$private" <<'PY'
import json,pathlib,shlex,subprocess,sys
base,build,upstream,root,private=map(pathlib.Path,sys.argv[1:])
entry=next(x for x in json.load(open(build/'compile_commands.json')) if x['file'].endswith('/vte.cc'))
includes=[x[2:] if x[2:].startswith('/') else str((build/x[2:]).resolve()) for x in shlex.split(entry['command']) if x.startswith('-I')]
merged=base/'.parity/xfce-gtk3-build/merged-prefix/lib'
gtk=base/'.parity/xfce-deps/gtk-stage/lib'
libs=[gtk/'libgtk-3.a',gtk/'libgdk-3.a',
      base/'.parity/terminal-wasm/prefix/lib/libvte-2.91.a',base/'.parity/terminal-wasm/prefix/lib/liblz4.a',
      *(merged/('lib'+n+'.a') for n in ['pangocairo-1.0','pangoft2-1.0','pango-1.0','harfbuzz','freetype','fontconfig',
        'expat','atk-1.0','cairo-gobject','cairo','pixman-1','gdk_pixbuf-2.0','png16','epoxy','fribidi','gio-2.0',
        'gobject-2.0','gmodule-2.0','glib-2.0','ffi','pcre2-8','z'])]
args=['em++','-I'+str(build/'src'),'-I'+str(build),'-I'+str(upstream),*('-I'+x for x in includes),
      '-std=gnu++20','-O1','-pthread','-DVTE_COMPILATION','-DVTE_GTK=3','-DG_DISABLE_ASSERT','-DG_DISABLE_CAST_CHECKS',
      '-DPCRE2_STATIC','-UPARSER_INCLUDE_NOP','-Wno-everything',
      # the GLib type system in these archives needs the same cast emulation as the terminal link
      '-sEMULATE_FUNCTION_POINTER_CASTS=1','-sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@24',
      '-sENVIRONMENT=node','-sNODERAWFS=1','-sEXIT_RUNTIME=1','-sALLOW_MEMORY_GROWTH=1','-sSTACK_SIZE=4194304',
      # GDK's Broadway transport is never opened without a display
      '-sERROR_ON_UNDEFINED_SYMBOLS=0','--profiling-funcs',
      '-Wl,--wrap=gtk_widget_get_style_context','-Wl,--wrap=_gtk_style_new_for_path','-Wl,--wrap=gtk_widget_style_get',
      '-Wl,--wrap=_ZN3vte8platform6Widget20clipboard_offer_dataENS0_13ClipboardTypeENS0_15ClipboardFormatE',
      str(root/'src/xfce/terminal/vte/terminal-oracle.cc'),
      '-Wl,--start-group',*map(str,libs),'-Wl,--end-group','-ldl','-o',str(private/'oracle.cjs')]
r=subprocess.run(args,stderr=subprocess.PIPE,text=True)
sys.stderr.write(''.join(l for l in r.stderr.splitlines(True) if not l.startswith('warning: undefined symbol') and 'pthreads-mem-growth' not in l))
sys.exit(r.returncode)
PY
# plain `node --test` imports this tsc output; node --experimental-transform-types
# runs the TS sources instead
node_modules/.bin/tsc --strict --skipLibCheck --target es2022 --module nodenext \
  --moduleResolution nodenext --rewriteRelativeImportExtensions \
  --outDir "$private/js" src/xfce/terminal/vte/*.ts
