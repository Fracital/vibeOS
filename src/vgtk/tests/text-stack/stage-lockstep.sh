#!/bin/bash
# Private lockstep stage: the worktree's committed tree plus the test-only
# lockstep bridge. vgtk-text=js runs the TS text stack and replays every
# call on the shipping wasm module; vgtk-text=wasm is the unchanged wasm
# path. Writes only inside the given stage directory.
set -euo pipefail
repo=${1:?repository checkout}
stage=${2:?private stage directory}
oracle=${3:?directory with native-text-oracle.mjs and .wasm}
native=${4:-/home/dev/.cache/vibeos-coord/native-current/public-native}
tool=$(cd "$(dirname "$0")" && pwd)
test ! -e "$stage"
mkdir -p "$stage"
git -C "$repo" archive HEAD | tar -x -C "$stage"
# Uncommitted fixes under test come from the working tree of the TS path.
# patch, not git apply: a stage inside the worktree is itself inside a git
# repository, where git apply silently skips paths outside the cwd.
(cd "$repo" && git diff HEAD -- src) | (cd "$stage" && patch -p1 --no-backup-if-mismatch -s)
(cd "$repo" && git ls-files --others --exclude-standard -- src) | while read -r f; do mkdir -p "$stage/$(dirname "$f")"; cp "$repo/$f" "$stage/$f"; done
printf 'base %s\n' "$(git -C "$repo" rev-parse HEAD)" > "$stage/provenance.txt"
(cd "$repo" && git diff HEAD --stat -- src) >> "$stage/provenance.txt"
# Unmerged port directories from owner branches, as REF:PATH pairs.
for overlay in ${STAGE_OVERLAY:-}; do
	git -C "$repo" archive "${overlay%%:*}" "${overlay#*:}" | tar -x -C "$stage"
	printf 'overlay %s %s\n' "$overlay" "$(git -C "$repo" rev-parse "${overlay%%:*}")" >> "$stage/provenance.txt"
done
cp "$tool/lockstep-bridge.ts" "$stage/src/vgtk/theme/lockstep-bridge.ts"
# Every working-tree source under test must be in the stage.
(cd "$repo" && { git diff HEAD --name-only -- src; git ls-files --others --exclude-standard -- src; }) | while read -r f; do cmp -s "$repo/$f" "$stage/$f" || { echo "stage differs from worktree: $f" >&2; exit 1; }; done
node --input-type=module - "$stage" <<'JS'
import fs from 'node:fs';const root=process.argv[2]+'/src/vgtk/';
function edit(file,changes){let s=fs.readFileSync(root+file,'utf8');for(const [from,to] of changes){if(!s.includes(from))throw Error('missing anchor '+file+': '+from);s=s.replace(from,to);}fs.writeFileSync(root+file,s);}
edit('theme/guestTextBackend.ts',[
 ["import {compositeCairoTextPath","import {createLockstepModule} from './lockstep-bridge';\nimport {compositeCairoTextPath"],
 ["const peer=await loadTs();","const peer=await loadTs();\n const ref=await loadNative();if(!ref)throw Error('lockstep needs the wasm text module');\n const base=(globalThis as unknown as {__vgtkTextBase:string}).__vgtkTextBase;\n const {default:createOracle}=await import(/* @vite-ignore */new URL('native-text-oracle.mjs',base).href) as {default:()=>Promise<TextModule>};\n const oracle=await createOracle();"],
 ["return peer.createTsGuestTextModule(guestGlyphCompositor,env);","return createLockstepModule(peer.createTsGuestTextModule(guestGlyphCompositor,env),ref,oracle);"],
]);
edit('theme/guestText.ts',[
 ["this.cairo=createCairoRasterizer(module,cairoBackend);","this.cairo=(module as unknown as {__lockstepCairo?:()=>CairoSurfaceFactory}).__lockstepCairo?.()??createCairoRasterizer(module,cairoBackend);"],
]);
edit('platform/sessionPage.ts',[
 ["const module=await selectGuestTextModule(search,","(globalThis as unknown as {__vgtkTextBase:string}).__vgtkTextBase=base;\n\t\t\t\tconst module=await selectGuestTextModule(search,"],
]);
JS
ln -s /home/dev/src/vibeos/node_modules "$stage/node_modules"
mkdir -p "$stage/wasm/vibeos-kernel/build"
cp /home/dev/src/vibeos/wasm/vibeos-kernel/build/vibeos-kfs.{mjs,wasm} "$stage/wasm/vibeos-kernel/build/"
mkdir -p "$stage/public/native"
cp -a "$native/." "$stage/public/native/"
chmod -R u+w "$stage/public/native"
cp "$oracle"/native-text-oracle.{mjs,wasm} "$stage/public/native/session/"
sha256sum "$stage"/public/native/session/native-text-{rasterizer,oracle}.* >> "$stage/provenance.txt"
cd "$stage"
node tooling/stage-dusk.mjs
node_modules/.bin/astro build
du -sh "$stage"
