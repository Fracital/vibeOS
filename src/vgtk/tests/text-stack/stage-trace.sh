#!/bin/bash
# Only writes to the supplied private stage directory. Owner git trees read-only.
set -euo pipefail
main=${1:?main repository}
stage=${2:?private stage directory}
tool=$(cd "$(dirname "$0")" && pwd)
test ! -e "$stage"
mkdir -p "$stage"
base=${TRACE_BASE:-02d36131a12616be3842126c521077d7ca93bb4f}
w="$main/.claude/worktrees"
git -C "$main" archive "$base" src tooling wasm astro.config.mjs package.json tsconfig.json tsconfig.dom.json tsconfig.desktop.json | tar -x -C "$stage"
printf 'base %s\n' "$base" > "$stage/provenance.txt"
# Main composition does not yet have these five ports. Read the actual owner
# app directories, keeping the base shared runtime unchanged.
for app in panel xfdesktop notifyd mousepad taskmanager; do
 owner="$w/port-$app"
 case "$app" in
 panel) head=8fec6ef2ff60ad3e40a1aae4577052efa28192c6;;
 xfdesktop) head=bfbb8eb4013c4bd7476c4691932475b61d35a184;;
 notifyd) head=1404a698d65693a2ad3ee2928ec7ff1026fb725a;;
 mousepad) head=7df2e860ced78ef287c7486876d9d03fd47b58f1;;
 taskmanager) head=6c11b0696165c3b22cb72bf89c49e86d0bb7974f;;
 esac
 printf '%s %s\n' "$app" "$head" >> "$stage/provenance.txt"
 git -C "$owner" archive "$head" "src/xfce/$app" | tar -x -C "$stage"
done
# Existing shared menu/image dependency from the owner branches.
git -C "$main" show 171a7b2d --format= -- src/vgtk/widgets/image.ts src/vgtk/widgets/imageSource.ts src/vgtk/widgets/menu.ts | (cd "$stage"; patch -p1)
printf 'menu dependency 171a7b2d1055d938057b5d22460c38197d6f5d57\n' >> "$stage/provenance.txt"
# Exact raw adapter from the requested terminal merge. It is deliberately
# substituted only in this private build. No owner runtime file changes.
git -C "$main" show 6921d4d5:src/vgtk/theme/textRasterizer.ts > "$stage/src/vgtk/theme/textRasterizer.ts"
cp "$tool/trace-bridge.ts" "$stage/src/vgtk/theme/trace-bridge.ts"
node --input-type=module - "$stage" <<'JS'
import fs from 'node:fs';const dir=process.argv[2]+'/src/vgtk/theme/';
function edit(file,changes){let s=fs.readFileSync(dir+file,'utf8');for(const [from,to] of changes){if(!s.includes(from))throw Error('missing anchor '+from);s=s.replace(from,to);}fs.writeFileSync(dir+file,s);}
edit('textRasterizer.ts',[
 ["import type {PangoFontWidthMetrics}","import {traceModule,traceLayout} from './trace-bridge';\nimport type {PangoFontWidthMetrics}"],
 ["this.map=module.ccall(","this.module=traceModule(module);\n\t\tthis.map=this.module.ccall("],
 ["return layout;","return traceLayout(layout,options);"]
]);
edit('guestText.ts',[
 ["import {PangoTextRasterizer","import {traceLayout} from './trace-bridge';\nimport {PangoTextRasterizer"],
 ["return this.rasterizer.createLayout({...this.fontOptions(node),...overrides});","const options={...this.fontOptions(node),...overrides};\n\t\treturn traceLayout(this.rasterizer.createLayout(options),options,themeScopeOf(node));"]
]);
JS
ln -s "$main/node_modules" "$stage/node_modules"
mkdir -p "$stage/wasm/vibeos-kernel/build"
cp "$main"/wasm/vibeos-kernel/build/vibeos-kfs.{mjs,wasm} "$stage/wasm/vibeos-kernel/build/"
# Astro copies public assets into the private dist directory.
ln -s "$main/public" "$stage/public"
# The stock Astro build is small enough with its private public copy.
cd "$stage"
node_modules/.bin/astro build
mkdir -p dist/native/session
node --input-type=module -e "import {build} from 'vite';await build({configFile:false,publicDir:false,logLevel:'error',build:{outDir:'trace-worker',emptyOutDir:true,copyPublicDir:false,target:'es2022',lib:{entry:'src/vgtk/platform/worker.ts',formats:['es'],fileName:()=> 'native-port-worker.mjs'},rollupOptions:{output:{inlineDynamicImports:true}},sourcemap:false}})"
cp trace-worker/native-port-worker.mjs dist/native/session/
raw="$w/port-terminal/.parity/raw-pango-stack/runtime"
cp "$raw"/native-text-rasterizer.{mjs,wasm} dist/native/session/
printf '%s  %s\n' 1a03cfd2f7e987d4cd26d48646a1bbaf1f13bafe3b0c1417a730aa6f50884d9b dist/native/session/native-text-rasterizer.wasm | sha256sum -c -
sha256sum dist/native/session/native-text-rasterizer.{mjs,wasm} dist/native/session/native-port-worker.mjs dist/_astro/*js >> provenance.txt
node --input-type=module <<'JS'
import fs from 'node:fs';import {createHash} from 'node:crypto';const root='dist/native/session';const m=JSON.parse(fs.readFileSync(root+'/manifest.json'));for(const r of m.files??[]){const p=root+'/'+r.path;if(fs.existsSync(p)&&['native-port-worker.mjs','native-text-rasterizer.mjs','native-text-rasterizer.wasm'].includes(r.path)){const b=fs.readFileSync(p);r.bytes=b.length;r.sha256=createHash('sha256').update(b).digest('hex');}}fs.writeFileSync(root+'/manifest.json',JSON.stringify(m,null,2)+'\n');
JS
du -sh "$stage"
