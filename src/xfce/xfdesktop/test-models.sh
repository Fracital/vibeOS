#!/usr/bin/env bash
# compile the pure model tests into this worktree's private scratch space.
# XFDESKTOP_TEST_OUT keeps concurrent agents in one checkout from sharing
# an output tree.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
source_dir=src/xfce/xfdesktop
out_dir=${XFDESKTOP_TEST_OUT:-.parity/xfdesktop-model-tests}
mkdir -p "$out_dir"
printf '{"type":"commonjs"}\n' > "$out_dir/package.json"
tsc=${TSC:-./node_modules/.bin/tsc}
mapfile -t sources < <(find "$source_dir" -name '*.ts' -type f)
"$tsc" --strict --target ES2022 --module CommonJS --moduleResolution Node \
	--rewriteRelativeImportExtensions --skipLibCheck --outDir "$out_dir" \
	--rootDir src "${sources[@]}"
sed "s/\\.ts'/.js'/g" "$source_dir/models.test.mjs" > "$out_dir/xfce/xfdesktop/models.test.mjs"
tests=("$out_dir/xfce/xfdesktop/models.test.mjs")
if [ -d "$source_dir/tests/unit" ]; then
	mkdir -p "$out_dir/xfce/xfdesktop/tests/unit"
	for test in "$source_dir"/tests/unit/*.test.mjs; do
		[ -e "$test" ] || continue
		target="$out_dir/xfce/xfdesktop/tests/unit/$(basename "$test")"
		sed "s/\\.ts'/.js'/g" "$test" > "$target"
		tests+=("$target")
	done
fi
node --test "${tests[@]}"
