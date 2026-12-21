// Builds the default-on WASM OS modules into public/vibedos-wasm/.
// Missing toolchains emit a warning and skip the affected artifact instead of
// failing the whole site build. Compile errors from an installed toolchain fail.
// Set VIBEOS_SKIP_WASM_BUILD=1 to bypass all builds.

import { execFileSync, spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

if (process.env.VIBEOS_SKIP_WASM_BUILD === '1') {
	console.log('[build-wasm-modules] VIBEOS_SKIP_WASM_BUILD=1, skipping WASM module builds.');
	process.exit(0);
}

function isExecutable(filePath) {
	try {
		accessSync(filePath, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

function hasCommand(cmd) {
	const res = spawnSync('sh', ['-c', `command -v "${cmd}"`], { stdio: 'ignore' });
	return res.status === 0;
}

function findEmcc() {
	if (process.env.EMCC !== undefined) {
		return process.env.EMCC && isExecutable(process.env.EMCC) ? process.env.EMCC : null;
	}
	const defaultEmcc = '/home/dev/emsdk/upstream/emscripten/emcc';
	if (isExecutable(defaultEmcc)) return defaultEmcc;
	if (hasCommand('emcc')) return 'emcc';
	return null;
}

function checkRustWasmTarget() {
	if (!hasCommand('cargo')) return 'cargo';
	if (hasCommand('rustup')) {
		try {
			const installed = execFileSync('rustup', ['target', 'list', '--installed'], { encoding: 'utf8' });
			if (installed.split(/\r?\n/).includes('wasm32-unknown-unknown')) return null;
			return 'rustup target wasm32-unknown-unknown';
		} catch {
			return 'rustup target wasm32-unknown-unknown';
		}
	}
	if (hasCommand('rustc')) {
		const res = spawnSync('rustc', ['--target', 'wasm32-unknown-unknown', '--print', 'target-libdir'], {
			stdio: 'ignore',
		});
		if (res.status === 0) return null;
	}
	return 'rustc target wasm32-unknown-unknown';
}

const modules = [
	{
		name: 'vibe-explorer.wasm',
		script: 'tooling/build-explorer-wasm.sh',
		checkMissingTool: () => (findEmcc() ? null : 'emcc (Emscripten)'),
	},
	{
		name: 'vibe-ddraw.wasm',
		script: 'tooling/build-vibe-ddraw-wasm.sh',
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-gdi.wasm',
		script: 'tooling/build-vibe-gdi-wasm.sh',
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-gfx.wasm',
		script: 'tooling/build-vibe-gfx-wasm.sh',
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-crt-num.wasm',
		script: 'tooling/build-vibe-crt-num-wasm.sh',
		checkMissingTool: checkRustWasmTarget,
	},
];

let built = 0;
let skipped = 0;

for (const mod of modules) {
	const scriptPath = join(root, mod.script);
	if (!existsSync(scriptPath)) {
		console.warn(`[build-wasm-modules] warning: missing script ${mod.script}, skipping ${mod.name}`);
		skipped += 1;
		continue;
	}
	const missingTool = mod.checkMissingTool();
	if (missingTool) {
		console.warn(`[build-wasm-modules] warning: missing toolchain (${missingTool}), skipping ${mod.name}`);
		skipped += 1;
		continue;
	}
	console.log(`[build-wasm-modules] building ${mod.name} via ${mod.script}`);
	execFileSync('bash', [scriptPath], { cwd: root, stdio: 'inherit' });
	built += 1;
}

console.log(`[build-wasm-modules] done: built=${built} skipped=${skipped}`);
