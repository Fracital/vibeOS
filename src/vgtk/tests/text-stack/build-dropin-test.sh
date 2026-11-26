#!/bin/bash
# Compile the unchanged terminal bridge wrapper and renderer primitives in
# private scratch. No owner checkout or shared runtime source is edited.
set -euo pipefail
out=${1:?private scratch directory}
renderer=${2:?renderer git checkout}
mkdir -p "$out/wrapper-src" "$out/compositor-src"
git show 6921d4d5:src/vgtk/theme/textRasterizer.ts > "$out/wrapper-src/textRasterizer.ts"
for f in fontMetrics guestText scope; do
 git show 6921d4d5:src/vgtk/theme/"$f.ts" > "$out/wrapper-src/$f.ts"
done
printf '%s  %s\n' 99b6934b1a1a87bab2473ec5357a897def18f1379ffa7c0bdbbeac4216f2f555 "$out/wrapper-src/textRasterizer.ts" | sha256sum -c -
for path in $(git -C "$renderer" ls-tree -r --name-only 3ab5540c src/vgtk/theme/cairo | grep '\.ts$'); do
 git -C "$renderer" show "3ab5540c:$path" > "$out/compositor-src/${path##*/}"
done
tsc=node_modules/.bin/tsc
flags=(--target ES2022 --module ES2022 --moduleResolution bundler --strict --skipLibCheck)
"$tsc" "${flags[@]}" --rootDir src/vgtk/theme --outDir "$out/ts" src/vgtk/theme/textRasterizerTs.ts
"$tsc" "${flags[@]}" --rootDir "$out/wrapper-src" --outDir "$out/wrapper" "$out/wrapper-src/guestText.ts"
# The original TS uses bundler-relative imports. Only adjust the emitted
# guestText.js specifiers for direct Node ESM execution.
sed -i -e "s|'./textRasterizer'|'./textRasterizer.js'|" -e "s|'./scope'|'./scope.js'|" "$out/wrapper/guestText.js"
"$tsc" "${flags[@]}" --rootDir "$out/compositor-src" --outDir "$out/compositor" "$out/compositor-src/"*.ts
# Native renderer TS uses bundler-relative imports; resolve emitted Node ESM.
sed -i -E "s@(from '\./[[:alnum:]_]+)'@\1.js'@g" "$out/compositor/"*.js
