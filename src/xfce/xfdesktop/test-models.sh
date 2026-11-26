#!/usr/bin/env bash
# compile the pure model tests into this worktree's private scratch space.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
source_dir=src/xfce/xfdesktop
out_dir=.parity/xfdesktop-model-tests
mkdir -p "$out_dir"
printf '{"type":"commonjs"}\n' > "$out_dir/package.json"
tsc=${TSC:-./node_modules/.bin/tsc}
mapfile -t sources < <(find "$source_dir" -name '*.ts' -type f)
"$tsc" --strict --target ES2022 --module CommonJS --moduleResolution Node \
	--rewriteRelativeImportExtensions --skipLibCheck --outDir "$out_dir" \
	--rootDir src "${sources[@]}"
sed "s/\\.ts'/.js'/g" "$source_dir/models.test.mjs" > "$out_dir/xfce/xfdesktop/models.test.mjs"
node --test "$out_dir/xfce/xfdesktop/models.test.mjs"
