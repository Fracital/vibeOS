#!/usr/bin/env bash
# Run only after lil xan has approved the isolated TypeScript compile.
# SETTINGS_TESTS_OUT picks another output directory (the tests read it too).
set -euo pipefail
cd "$(dirname "$0")/../../../.."
out=${SETTINGS_TESTS_OUT:-.parity/settings-tests}
export SETTINGS_TESTS_OUT="$(mkdir -p "$out" && cd "$out" && pwd)"
flags=(--strict --target es2022 --module commonjs --moduleResolution node --rewriteRelativeImportExtensions --lib ES2022,DOM,DOM.Iterable --skipLibCheck)
node_modules/.bin/tsc "${flags[@]}" --noEmit src/xfce/settings/port.ts src/xfce/settings/appearance/main.ts src/xfce/settings/appearance/main.view.ts src/xfce/settings/keyboard/main.ts src/xfce/settings/keyboard/command-dialog.ts src/xfce/settings/keyboard/xfce-keyboard-settings.view.ts src/xfce/settings/keyboard/xfce-keyboard-settings.ts src/xfce/settings/mouse/main.ts src/xfce/settings/mouse/main.view.ts src/xfce/settings/mouse/xfce-device.ts src/xfce/settings/display/display-settings.ts src/xfce/settings/display/display-profiles.ts src/xfce/settings/editor/xfce-settings-editor-box.ts src/xfce/settings/editor/xfce-settings-prop-dialog.ts src/xfce/settings/editor/main.ts src/xfce/settings/editor/xfce-settings-editor-box.view.ts src/xfce/settings/mime/xfce-mime-helper.ts src/xfce/settings/mime/xfce-mime-window.ts
node_modules/.bin/tsc "${flags[@]}" --rootDir src --outDir "$out" src/xfce/settings/port.ts src/xfce/settings/appearance/main.ts src/xfce/settings/appearance/main.view.ts src/xfce/settings/keyboard/main.ts src/xfce/settings/keyboard/command-dialog.ts src/xfce/settings/keyboard/xfce-keyboard-settings.view.ts src/xfce/settings/keyboard/xfce-keyboard-settings.ts src/xfce/settings/mouse/main.ts src/xfce/settings/mouse/main.view.ts src/xfce/settings/mouse/xfce-device.ts src/xfce/settings/display/display-settings.ts src/xfce/settings/display/display-profiles.ts src/xfce/settings/editor/xfce-settings-editor-box.ts src/xfce/settings/editor/xfce-settings-prop-dialog.ts src/xfce/settings/editor/main.ts src/xfce/settings/editor/xfce-settings-editor-box.view.ts src/xfce/settings/mime/xfce-mime-helper.ts src/xfce/settings/mime/xfce-mime-window.ts
printf '%s\n' '{"type":"commonjs"}' > "$out/package.json"
node --test src/xfce/settings/tests/*.test.cjs
