#!/usr/bin/env -S node --experimental-transform-types
// Renders public/vibedos-previews/vibedos-<key>.png from the shipped vibeDOS states at the guest's
// own framebuffer resolution. The manager shows this picture while the VM loads, so it is the
// restored state's first frame, pixel for pixel, with no scaling.
//
// Usage:
//   node --experimental-transform-types tooling/render-vibedos-previews.mjs
//   node --experimental-transform-types tooling/render-vibedos-previews.mjs --os win2k-smp,tiny10
//
// Options:
//   --os a,b        only these presets (keys below, without the vibedos- prefix)
//   --states-dir D  where edge-hosted states are cached (default /tmp/vibedos-cache/states)
//   --out D         output directory (default public/vibedos-previews)
//   --steps N       run N million guest cycles after the restore before rendering
//                   (default 0: the frame the state was saved with)

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { encodePreviewPng } from './preview-png.mjs';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { VibeDosMachine, inspectVibeDosSnapshot } = await import('../src/dos/vibeDos.ts');

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EDGE = 'https://pages.eli.gift/vibedos';

// cpus follow src/dom/vibebox/model.ts and tinyPresets.ts; a state restores only on the CPU count
// it was saved with
const PRESETS = {
	msdos: { state: 'public/vibedos-states/msdos.vds.br', cpus: 2 },
	msdos622: { state: 'public/vibedos-states/msdos622.vds.br', cpus: 2 },
	freedos: { state: 'public/vibedos-states/freedos.vds.br', cpus: 2 },
	freegem: { state: 'public/vibedos-states/freegem.vds.br', cpus: 2 },
	drdos: { state: 'public/vibedos-states/drdos.vds.br', cpus: 2 },
	win101: { state: 'public/vibedos-states/win101.vds.br', cpus: 2 },
	win203: { state: 'public/vibedos-states/win203.vds.br', cpus: 2 },
	win30: { state: 'public/vibedos-states/win30.vds.br', cpus: 2 },
	win31: { state: 'public/vibedos-states/win31.vds.br', cpus: 2 },
	win95: { state: 'public/vibedos-states/win95.vds.br', cpus: 2, nicIrq: 10 },
	win98: { state: 'public/vibedos-states/win98.vds.br', cpus: 2 },
	winme: { state: 'public/vibedos-states/winme.vds.br', cpus: 2 },
	winnt31: { state: `${EDGE}/states/winnt31.vds.br`, cpus: 2, cpuidMaxBasicLeaf: 3 },
	winnt35: { state: `${EDGE}/states/winnt35.vds.br`, cpus: 2, cpuidMaxBasicLeaf: 3 },
	winnt4: { state: 'public/vibedos-states/winnt4.vds.br', cpus: 2, cpuidMaxBasicLeaf: 3 },
	win2k: { state: `${EDGE}/states/win2k.vds.br`, cpus: 2 },
	'win2k-smp': { state: `${EDGE}/states/win2k-smp.vds.br`, cpus: 4 },
	winxp: { state: 'public/vibedos-states/winxp.vds.br', cpus: 2 },
	tiny7: { state: `${EDGE}/states/tiny7.vds.br`, cpus: 1 },
	tiny10: { state: `${EDGE}/states/tiny10.vds.br`, cpus: 1 },
};

function parseArgs(argv) {
	const opts = { os: null, statesDir: '/tmp/vibedos-cache/states', out: 'public/vibedos-previews', steps: 0 };
	for (let i = 2; i < argv.length; i++) {
		const a = argv[i];
		if (a === '--os') opts.os = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
		else if (a === '--states-dir') opts.statesDir = argv[++i];
		else if (a === '--out') opts.out = argv[++i];
		else if (a === '--steps') opts.steps = Number(argv[++i]);
		else throw new Error(`unknown option ${a}`);
	}
	return opts;
}

function loadStateBytes(spec, opts) {
	let path;
	if (spec.state.startsWith('https://')) {
		mkdirSync(opts.statesDir, { recursive: true });
		path = join(opts.statesDir, spec.state.split('/').pop());
		if (!existsSync(path)) {
			const tmp = `${path}.${process.pid}.tmp`;
			execFileSync('curl', ['-fsSL', '--retry', '2', '-o', tmp, spec.state], { stdio: ['ignore', 'ignore', 'pipe'] });
			renameSync(tmp, path);
		}
	} else {
		path = resolve(REPO_ROOT, spec.state);
	}
	return new Uint8Array(zlib.brotliDecompressSync(readFileSync(path)));
}

function frameStats(frame) {
	const px = frame.width * frame.height;
	let nonBlack = 0;
	const colors = new Set();
	for (let i = 0; i < px; i++) {
		const o = i * 4;
		const r = frame.rgba[o];
		const g = frame.rgba[o + 1];
		const b = frame.rgba[o + 2];
		if (r > 15 || g > 15 || b > 15) nonBlack++;
		if (colors.size < 4096) colors.add((r << 16) | (g << 8) | b);
	}
	return { nonBlack: nonBlack / px, colors: colors.size };
}

const opts = parseArgs(process.argv);
const keys = opts.os ?? Object.keys(PRESETS);
const outDir = resolve(REPO_ROOT, opts.out);
mkdirSync(outDir, { recursive: true });

for (const key of keys) {
	const spec = PRESETS[key];
	if (!spec) throw new Error(`unknown preset ${key}`);
	const outPath = join(outDir, `vibedos-${key}.png`);
	const before = existsSync(outPath) ? statSync(outPath).size : 0;
	const raw = loadStateBytes(spec, opts);
	const summary = inspectVibeDosSnapshot(raw);
	const vm = new VibeDosMachine({
		memoryMb: Math.max(16, Math.ceil(summary.ramSize / (1024 * 1024))),
		cpuCount: spec.cpus,
		nicIrq: spec.nicIrq,
		cpuidMaxBasicLeaf: spec.cpuidMaxBasicLeaf,
	});
	vm.restoreState(raw);
	if (opts.steps > 0) {
		vm.cpu.halted = false;
		// stepFrame takes cycles; 100k per call matches vibeDosWorkerEntry.ts CHUNK_CYCLES
		for (let left = opts.steps * 1_000_000; left > 0; left -= 100_000) vm.stepFrame(100_000);
	}
	const f = vm.renderFrame();
	const frame = { width: f.width, height: f.height, rgba: new Uint8Array(f.rgba) };
	const st = frameStats(frame);
	const png = encodePreviewPng(frame);
	writeFileSync(outPath, png);
	console.log(
		`${key}\t${frame.width}x${frame.height}\tnonBlack=${(st.nonBlack * 100).toFixed(1)}%\tcolors=${st.colors}\t${before} -> ${png.length} bytes`,
	);
}
