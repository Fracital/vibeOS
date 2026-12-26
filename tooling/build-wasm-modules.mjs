// Builds the default-on WASM OS modules into public/vibedos-wasm/.
// Missing toolchains emit a warning and skip the affected artifact instead of
// failing the whole site build. Compile errors from an installed toolchain fail.
// Set VIBEOS_SKIP_WASM_BUILD=1 to bypass all builds.

import { execFileSync, spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripWasmNameSectionInPlace } from './strip-wasm-name.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const forceRebuild = process.argv.includes('--force') || process.env.VIBEOS_FORCE_WASM_BUILD === '1';

function newestMtimeMs(targetPath) {
	if (!existsSync(targetPath)) return 0;
	const st = statSync(targetPath);
	if (!st.isDirectory()) return st.mtimeMs;
	let max = st.mtimeMs;
	for (const entry of readdirSync(targetPath, { withFileTypes: true })) {
		const sub = newestMtimeMs(join(targetPath, entry.name));
		if (sub > max) max = sub;
	}
	return max;
}

function resolveCrateDir(mod) {
	if (mod.args && mod.args[0]) return join(root, 'rust/crates', mod.args[0]);
	if (mod.name === 'vibe-explorer.wasm') return join(root, 'src/nt/explorer/wasm');
	if (mod.name === 'vibe-regf.wasm') return join(root, 'src/nt/regf/wasm');
	const stem = mod.name.replace(/\.wasm$/, '');
	const candidate = join(root, 'rust/crates', `${stem}-wasm`);
	if (existsSync(candidate)) return candidate;
	const exact = join(root, 'rust/crates', stem);
	if (existsSync(exact)) return exact;
	return null;
}

function isUpToDate(mod, scriptPath) {
	const outPath = join(root, 'public/vibedos-wasm', mod.name);
	if (!existsSync(outPath)) return false;
	const outMtime = statSync(outPath).mtimeMs;
	if (newestMtimeMs(scriptPath) > outMtime) return false;
	const crateDir = resolveCrateDir(mod);
	if (!crateDir) return false;
	return newestMtimeMs(crateDir) <= outMtime;
}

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
		name: 'vibe-surface.wasm',
		script: 'tooling/build-vibe-surface-wasm.sh',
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
	{
		name: 'vibe-regf.wasm',
		script: 'tooling/build-regf-wasm.sh',
		checkMissingTool: () => (findEmcc() ? null : 'emcc (Emscripten)'),
	},
	{
		name: 'vibe-pe.wasm',
		script: 'tooling/build-vibe-pe-wasm.sh',
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-creg.wasm',
		script: 'tooling/build-vibe-creg-wasm.sh',
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-registry.wasm',
		script: 'tooling/build-vibe-registry-wasm.sh',
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-vkmap.wasm',
		script: 'tooling/build-vibe-vkmap-wasm.sh',
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-pngenc.wasm',
		script: 'tooling/build-vibe-pngenc-wasm.sh',
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-winmine.wasm',
		script: 'tooling/build-vibe-winmine-wasm.sh',
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-freecell.wasm',
		script: 'tooling/build-vibe-freecell-wasm.sh',
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-sol.wasm',
		script: 'tooling/build-vibe-sol-wasm.sh',
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-calc.wasm',
		script: 'tooling/build-vibe-calc-wasm.sh',
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-dwm.wasm',
		script: 'tooling/build-vibe-dwm-wasm.sh',
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-font.wasm',
		script: 'tooling/build-vibe-font-wasm.sh',
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-ico.wasm',
		script: 'tooling/build-vibe-ico-wasm.sh',
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-cfb.wasm',
		script: 'tooling/build-vibe-cfb-wasm.sh',
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-sndrec.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-sndrec-wasm', 'vibe-sndrec.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-magnify.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-magnify-wasm', 'vibe-magnify.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-mshearts.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-mshearts-wasm', 'vibe-mshearts.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-iexplore.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-iexplore-wasm', 'vibe-iexplore.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-win31.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-win31-wasm', 'vibe-win31.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-win31-apps.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-win31-apps-wasm', 'vibe-win31-apps.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-win31-drivers.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-win31-drivers-wasm', 'vibe-win31-drivers.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-win95-shell.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-win95-shell-wasm', 'vibe-win95-shell.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-crypto.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-crypto-wasm', 'vibe-crypto.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-audio-dsp.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-audio-dsp-wasm', 'vibe-audio-dsp.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-metafile.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-metafile-wasm', 'vibe-metafile.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-desktop.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-desktop-wasm', 'vibe-desktop.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-shell.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-shell-wasm', 'vibe-shell.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-stdio.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-stdio-wasm', 'vibe-stdio.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-moviemk.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-moviemk-wasm', 'vibe-moviemk.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-wmplayer.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-wmplayer-wasm', 'vibe-wmplayer.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-html-tok.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-html-tok-wasm', 'vibe-html-tok.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-fs.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-fs-wasm', 'vibe-fs.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-ntobj.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-ntobj-wasm', 'vibe-ntobj.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-winnet.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-winnet-wasm', 'vibe-winnet.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-win16.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-win16-wasm', 'vibe-win16.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-jvm.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-jvm-wasm', 'vibe-jvm.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-webview2.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-webview2-wasm', 'vibe-webview2.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-ne.wasm',
		script: 'tooling/build-vibe-ne-wasm.sh',
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-winver.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-winver-wasm', 'vibe-winver.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-notepad.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-notepad-wasm', 'vibe-notepad.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-taskmgr.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-taskmgr-wasm', 'vibe-taskmgr.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-regedit.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-regedit-wasm', 'vibe-regedit.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-charmap.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-charmap-wasm', 'vibe-charmap.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-clipbrd.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-clipbrd-wasm', 'vibe-clipbrd.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-sndvol.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-sndvol-wasm', 'vibe-sndvol.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-mplay.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-mplay-wasm', 'vibe-mplay.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-crt-string.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-crt-string-wasm', 'vibe-crt-string.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-crt-math.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-crt-math-wasm', 'vibe-crt-math.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-rtl.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-rtl-wasm', 'vibe-rtl.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-cmd.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-cmd-wasm', 'vibe-cmd.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-mspaint.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-mspaint-wasm', 'vibe-mspaint.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-osk.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-osk-wasm', 'vibe-osk.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-spider.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-spider-wasm', 'vibe-spider.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-dxdiag.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-dxdiag-wasm', 'vibe-dxdiag.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-wordpad.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-wordpad-wasm', 'vibe-wordpad.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-dos330.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-dos330-wasm', 'vibe-dos330.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-dos60.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-dos60-wasm', 'vibe-dos60.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-dos-utils.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-dos-utils-wasm', 'vibe-dos-utils.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-nt35.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-nt35-wasm', 'vibe-nt35.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-win2k.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-win2k-wasm', 'vibe-win2k.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-nt-admin.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-nt-admin-wasm', 'vibe-nt-admin.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-wince.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-wince-wasm', 'vibe-wince.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-wince-apps.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-wince-apps-wasm', 'vibe-wince-apps.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
	{
		name: 'vibe-win10.wasm',
		script: 'tooling/build-rust-wasm-crate.sh',
		args: ['vibe-win10-wasm', 'vibe-win10.wasm'],
		checkMissingTool: checkRustWasmTarget,
	},
];

let built = 0;
let skipped = 0;
let upToDate = 0;

for (const mod of modules) {
	const scriptPath = join(root, mod.script);
	if (!existsSync(scriptPath)) {
		console.warn(`[build-wasm-modules] warning: missing script ${mod.script}, skipping ${mod.name}`);
		skipped += 1;
		continue;
	}
	if (!forceRebuild && isUpToDate(mod, scriptPath)) {
		upToDate += 1;
		continue;
	}
	const missingTool = mod.checkMissingTool();
	if (missingTool) {
		console.warn(`[build-wasm-modules] warning: missing toolchain (${missingTool}), skipping ${mod.name}`);
		skipped += 1;
		continue;
	}
	console.log(`[build-wasm-modules] building ${mod.name} via ${mod.script}`);
	const scriptArgs = [scriptPath, ...(mod.args ?? [])];
	execFileSync('bash', scriptArgs, { cwd: root, stdio: 'inherit' });
	built += 1;
}

console.log(`[build-wasm-modules] done: built=${built} upToDate=${upToDate} skipped=${skipped}`);

const coreWasmPath = join(root, 'public/vibedos-wasm/vibe-core.wasm');
if (existsSync(coreWasmPath)) {
	const { before, after, removedBytes } = stripWasmNameSectionInPlace(coreWasmPath);
	if (removedBytes > 0) {
		console.log(`[build-wasm-modules] stripped custom:name from vibe-core.wasm: ${before} -> ${after} bytes (saved ${removedBytes} bytes)`);
	}
}
