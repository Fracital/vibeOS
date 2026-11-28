#!/usr/bin/env bash
# compile the pure model tests into this worktree's private scratch space.
# XFDESKTOP_TEST_OUT keeps concurrent agents in one checkout from sharing
# an output tree. XFDESKTOP_TEST_ROOTS (space-separated .ts paths under
# src/xfce/xfdesktop) limits compilation to those files and what they
# import, and XFDESKTOP_TESTS (space-separated test basenames) limits the
# tests run, so an agent is not blocked by another agent's unfinished file.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
source_dir=src/xfce/xfdesktop
out_dir=${XFDESKTOP_TEST_OUT:-.parity/xfdesktop-model-tests}
mkdir -p "$out_dir"
printf '{"type":"commonjs"}\n' > "$out_dir/package.json"
tsc=${TSC:-./node_modules/.bin/tsc}
if [ -n "${XFDESKTOP_TEST_ROOTS:-}" ]; then
	read -r -a sources <<< "$XFDESKTOP_TEST_ROOTS"
else
	mapfile -t sources < <(find "$source_dir" -name '*.ts' -type f)
fi
"$tsc" --strict --target ES2022 --module CommonJS --moduleResolution Node \
	--rewriteRelativeImportExtensions --skipLibCheck --outDir "$out_dir" \
	--rootDir src "${sources[@]}"
selected() {
	[ -z "${XFDESKTOP_TESTS:-}" ] && return 0
	case " $XFDESKTOP_TESTS " in *" $1 "*) return 0;; esac
	return 1
}
tests=()
if selected models.test.mjs; then
	sed "s/\\.ts'/.js'/g" "$source_dir/models.test.mjs" > "$out_dir/xfce/xfdesktop/models.test.mjs"
	tests+=("$out_dir/xfce/xfdesktop/models.test.mjs")
fi
if [ -d "$source_dir/tests/unit" ]; then
	mkdir -p "$out_dir/xfce/xfdesktop/tests/unit"
	for test in "$source_dir"/tests/unit/*.test.mjs; do
		[ -e "$test" ] || continue
		selected "$(basename "$test")" || continue
		target="$out_dir/xfce/xfdesktop/tests/unit/$(basename "$test")"
		sed "s/\\.ts'/.js'/g" "$test" > "$target"
		tests+=("$target")
	done
fi
[ ${#tests[@]} -eq 0 ] || node --test "${tests[@]}"
