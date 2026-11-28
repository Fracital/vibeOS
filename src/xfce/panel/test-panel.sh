#!/usr/bin/env bash
# the panel tests import compiled modules: node's type stripping rejects the
# enums the panel uses, so compile the whole panel strictly into private scratch.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
out_dir=.parity/panel-tests
rm -rf "$out_dir"
mkdir -p "$out_dir"
tsc=${TSC:-./node_modules/.bin/tsc}
mapfile -t sources < <(find src/xfce/panel -name '*.ts' -type f | sort)
"$tsc" --strict --target es2022 --module esnext --moduleResolution bundler \
	--rewriteRelativeImportExtensions --skipLibCheck --lib es2022,dom,dom.iterable \
	--rootDir src --outDir "$out_dir" "${sources[@]}"
mapfile -t tests < <(find src/xfce/panel -name '*.test.mjs' -type f | sort)
for f in "${tests[@]}"; do
	dest="$out_dir/${f#src/}"
	mkdir -p "$(dirname "$dest")"
	sed "s/\\.ts'/.js'/g" "$f" > "$dest"
done
node --test "${tests[@]/#src\//$out_dir/}"
