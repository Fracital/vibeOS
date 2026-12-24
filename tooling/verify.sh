#!/usr/bin/env bash
# Direct, npm-free local verification and build gate for vibeOS.
# Usage:
#   bash tooling/verify.sh                     # runs: lint typecheck build test
#   bash tooling/verify.sh lint typecheck test # runs selected steps in order
#   bash tooling/verify.sh prebuild            # runs prebuild staging chain only
#   bash tooling/verify.sh astro               # runs prebuild + typecheck + astro build (no post-build protect)
#   bash tooling/verify.sh build               # runs full build (prebuild + typecheck + astro + check + protect + version)
#   bash tooling/verify.sh rust                # runs cargo test on rust/Cargo.toml
#   bash tooling/verify.sh estrogen            # runs local estrogen fmt/lint/check if nightly commands exist
#   bash tooling/verify.sh studio-e2e          # runs real Roblox Studio E2E smoke and regression harness

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

TSC_BIN="$ROOT_DIR/node_modules/.bin/tsc"
ASTRO_BIN="$ROOT_DIR/node_modules/.bin/astro"
ESTROGEN_BIN="$ROOT_DIR/node_modules/.bin/estrogen"

run_lint() {
	echo "==> [lint] node tooling/verify-windows-replays.mjs"
	node tooling/verify-windows-replays.mjs
}

run_typecheck() {
	if [[ ! -x "$TSC_BIN" ]]; then
		echo "ERROR: missing $TSC_BIN" >&2
		return 1
	fi
	local cache_dir="${XDG_CACHE_HOME:-$HOME/.cache}"
	local buildinfo="${VIBEOS_TSC_BUILDINFO:-$cache_dir/vibeos-tsc.tsbuildinfo}"
	if [[ "${VIBEOS_TSC_NO_INCREMENTAL:-0}" != "1" ]] && mkdir -p "$(dirname "$buildinfo")" 2>/dev/null && [[ -w "$(dirname "$buildinfo")" ]]; then
		echo "==> [typecheck] $TSC_BIN --project tsconfig.dom.json --noEmit --incremental --tsBuildInfoFile $buildinfo"
		"$TSC_BIN" --project tsconfig.dom.json --noEmit --incremental --tsBuildInfoFile "$buildinfo"
	else
		echo "==> [typecheck] $TSC_BIN --project tsconfig.dom.json --noEmit"
		"$TSC_BIN" --project tsconfig.dom.json --noEmit
	fi
}

run_prebuild() {
	echo "==> [prebuild] staging dusk, native, vscode, wasm modules/manifest, app bundles, snapshot manifest"
	node tooling/stage-dusk.mjs
	node tooling/stage-native.mjs
	node tooling/stage-vscode.mjs
	node tooling/build-wasm-modules.mjs
	node tooling/build-wasm-manifest.mjs
	node tooling/build-app-bundles.mjs
	node tooling/build-snapshot-manifest.mjs
}

run_astro() {
	if [[ ! -x "$ASTRO_BIN" ]]; then
		echo "ERROR: missing $ASTRO_BIN" >&2
		return 1
	fi
	run_prebuild
	run_typecheck
	echo "==> [astro] $ASTRO_BIN build"
	"$ASTRO_BIN" build
}

run_build() {
	run_astro
	echo "==> [build] check-build, protect-build, version-native, check-build --protected"
	node tooling/check-build.mjs
	node tooling/protect-build.mjs dist
	node tooling/version-native.mjs dist
	node tooling/check-build.mjs --protected
}

run_test() {
	echo "==> [test] node --experimental-transform-types --test 'src/dos/*.test.mjs' 'src/dom/**/*.test.mjs'"
	node --experimental-transform-types --test 'src/dos/*.test.mjs' 'src/dom/**/*.test.mjs'
	echo "==> [test] node --experimental-transform-types tooling/smoke-browser-imports.mjs"
	node --experimental-transform-types tooling/smoke-browser-imports.mjs
}

run_rust() {
	local target_dir="${CARGO_TARGET_DIR:-/home/dev/.cache/vibeos-cargo-target}"
	echo "==> [rust] CARGO_TARGET_DIR=$target_dir cargo test --manifest-path rust/Cargo.toml"
	CARGO_TARGET_DIR="$target_dir" cargo test --manifest-path rust/Cargo.toml
}

run_estrogen() {
	if [[ ! -x "$ESTROGEN_BIN" ]]; then
		echo "ERROR: missing $ESTROGEN_BIN" >&2
		return 1
	fi
	echo "==> [estrogen] fmt --check, lint, check --prose --changelog"
	"$ESTROGEN_BIN" fmt --check
	"$ESTROGEN_BIN" lint
	"$ESTROGEN_BIN" check --prose --changelog
}

run_studio_e2e() {
	local node_bin="/home/dev/.local/opt/node/bin/node"
	if [[ ! -x "$node_bin" ]]; then
		node_bin="node"
	fi
	echo "==> [studio-e2e] $node_bin --experimental-transform-types tooling/studio-e2e-smoke.mjs"
	"$node_bin" --experimental-transform-types tooling/studio-e2e-smoke.mjs
}

if [[ $# -eq 0 ]]; then
	STEPS=(lint typecheck build test)
else
	STEPS=("$@")
fi

for step in "${STEPS[@]}"; do
	case "$step" in
		lint) run_lint ;;
		typecheck) run_typecheck ;;
		prebuild) run_prebuild ;;
		astro) run_astro ;;
		build) run_build ;;
		test) run_test ;;
		rust) run_rust ;;
		estrogen) run_estrogen ;;
		studio-e2e) run_studio_e2e ;;
		all)
			run_lint
			run_typecheck
			run_build
			run_test
			;;
		*)
			echo "Unknown step: $step (expected: lint, typecheck, prebuild, astro, build, test, rust, estrogen, studio-e2e, all)" >&2
			exit 2
			;;
	esac
done
