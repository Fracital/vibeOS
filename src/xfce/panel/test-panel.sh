#!/usr/bin/env bash
# the panel tests import compiled modules: node's type stripping rejects the
# enums the panel uses, so compile the whole panel strictly into private scratch.
# usage: test-panel.sh [test file glob under src/xfce/panel, default all]
# PANEL_TEST_OUT picks the scratch dir, so parallel runs do not share output.
# PANEL_TSC_OWN=regex reports only tsc errors in matching files and still runs
# the tests, for work in a tree where other files are mid-edit.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
out_dir=${PANEL_TEST_OUT:-.parity/panel-tests}
rm -rf "$out_dir"
mkdir -p "$out_dir"
tsc=${TSC:-./node_modules/.bin/tsc}
mapfile -t sources < <(find src/xfce/panel -name '*.ts' -type f | sort)
set +e
"$tsc" --strict --target es2022 --module esnext --moduleResolution bundler \
	--rewriteRelativeImportExtensions --skipLibCheck --lib es2022,dom,dom.iterable \
	--rootDir src --outDir "$out_dir" "${sources[@]}" > "$out_dir.tsc.log" 2>&1
status=$?
set -e
if [ -n "${PANEL_TSC_OWN:-}" ]; then
	if grep -E 'error TS' "$out_dir.tsc.log" | grep -E "$PANEL_TSC_OWN"; then exit 1; fi
	other=$(grep -cE 'error TS' "$out_dir.tsc.log" || true)
	[ "$other" = 0 ] || echo "test-panel: $other tsc errors outside PANEL_TSC_OWN, ignored"
elif [ "$status" != 0 ]; then
	cat "$out_dir.tsc.log"
	exit "$status"
fi
pattern=${1:-*.test.mjs}
mapfile -t tests < <(find src/xfce/panel -name "$pattern" -name '*.test.mjs' -type f | sort)
for f in "${tests[@]}"; do
	dest="$out_dir/${f#src/}"
	mkdir -p "$(dirname "$dest")"
	sed "s/\\.ts'/.js'/g" "$f" > "$dest"
done
node --test "${tests[@]/#src\//$out_dir/}"
