#!/usr/bin/env bash
# Builds the GdkPixbuf PNG/GIF loader oracle (pixbuf-loader-oracle.c) from
# the gdk-pixbuf 2.44.8 and libpng 1.6.60 sources the wasm build uses, runs
# it over pixbuf-corpus.mjs and writes pixbuf-loader-oracle.json. Needs gcc,
# the host glib/gobject/gdk-pixbuf development files (for GObject and the
# GdkPixbuf core; the loaders and libpng come from the pinned sources) and
# zlib. Scratch output stays under $1 (default: a mktemp directory), about 3M.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
upstream=${XFCE_DEMO_UPSTREAM:-/home/dev/src/xfce-demo/upstream}
gdk="$upstream/gdk-pixbuf/gdk-pixbuf" png="$upstream/libpng"
grep -q "version: '2.44.8'" "$upstream/gdk-pixbuf/meson.build"
grep -q '#define PNG_LIBPNG_VER_STRING "1.6.60' "$png/png.h"
out=${1:-$(mktemp -d)}
mkdir -p "$out/inc/gdk-pixbuf" "$out/png" "$out/corpus"
cp "$png/scripts/pnglibconf.h.prebuilt" "$out/png/pnglibconf.h"
printf '#define GETTEXT_PACKAGE "gdk-pixbuf"\n#define HAVE_LRINT 1\n#define HAVE_LRINTF 1\n#define HAVE_ROUND 1\n' > "$out/inc/config.h"
sed -e 's/@GDK_PIXBUF_MAJOR@/2/;s/@GDK_PIXBUF_MINOR@/44/;s/@GDK_PIXBUF_MICRO@/8/;s/@GDK_PIXBUF_VERSION@/2.44.8/' \
	"$gdk/gdk-pixbuf-features.h.in" > "$out/inc/gdk-pixbuf/gdk-pixbuf-features.h"
cp "$out/inc/gdk-pixbuf/gdk-pixbuf-features.h" "$out/inc/"
(cd "$out" && gcc -O1 -w -I"$out/png" -I"$png" -c "$png"/png.c "$png"/pngerror.c "$png"/pngget.c "$png"/pngmem.c \
	"$png"/pngpread.c "$png"/pngread.c "$png"/pngrio.c "$png"/pngrtran.c "$png"/pngrutil.c "$png"/pngset.c \
	"$png"/pngtrans.c "$png"/pngwutil.c "$png"/pngwrite.c "$png"/pngwtran.c "$png"/pngwio.c)
flags="-O1 -w -DGDK_PIXBUF_ENABLE_BACKEND -I$out/inc -I$out/png -I$png -I$gdk -I$upstream/gdk-pixbuf $(pkg-config --cflags glib-2.0 gobject-2.0 gmodule-2.0)"
# the static libpng 1.6.60 objects bind before the host libpng16 that
# libgdk_pixbuf pulls in
gcc $flags -DORACLE_PNG "$here/pixbuf-loader-oracle.c" "$out"/png*.o -o "$out/png-oracle" \
	$(pkg-config --libs gdk-pixbuf-2.0 | sed 's/-lpng16//') -lz -lm
gcc $flags -DORACLE_GIF "$here/pixbuf-loader-oracle.c" "$gdk/io-gif-animation.c" "$gdk/lzw.c" -o "$out/gif-oracle" \
	$(pkg-config --libs gdk-pixbuf-2.0)
node --input-type=module - "$here" "$out" <<'JS'
import {writeFileSync,readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const [here,out]=process.argv.slice(2);
const {pngCorpus,gifCorpus}=await import(here+'/pixbuf-corpus.mjs');
const result={};
for(const [kind,corpus] of [['png',pngCorpus()],['gif',gifCorpus()]]){
	const names=Object.keys(corpus);
	for(const n of names)writeFileSync(out+'/corpus/'+n,corpus[n]);
	const lines=execFileSync(out+'/'+kind+'-oracle',names.map(n=>out+'/corpus/'+n),{maxBuffer:1<<28}).toString().trim().split('\n');
	names.forEach((n,i)=>{
		const [status,w,h,alpha,hex]=lines[i].split(' ');
		result[n]=status==='OK'?{width:+w,height:+h,hasAlpha:alpha==='1',sha256:createHash('sha256').update(Buffer.from(hex??'','hex')).digest('hex')}:null;
	});
}
writeFileSync(here+'/pixbuf-loader-oracle.json',JSON.stringify(result,null,'\t')+'\n');
console.log('wrote',Object.keys(result).length,'oracle results');
JS
