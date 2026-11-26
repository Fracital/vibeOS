#!/usr/bin/env bash
# Run with the integrated kernel and GuestFileSystem exclusive-operation stack.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
out_dir=.parity/xfdesktop-exclusive-tests
mkdir -p "$out_dir"
printf '{"type":"commonjs"}\n' > "$out_dir/package.json"
"${TSC:-./node_modules/.bin/tsc}" --strict --target ES2022 --module CommonJS --moduleResolution Node --skipLibCheck --rewriteRelativeImportExtensions --outDir "$out_dir" --rootDir src src/vgtk/platform/guestFs.ts src/xfce/xfdesktop/file-utils.ts
node --test src/xfce/xfdesktop/tests/exclusiveFileCreation.test.mjs
