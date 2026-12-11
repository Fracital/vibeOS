#!/usr/bin/env -S node --experimental-transform-types
// vibebox --legacy: the same headless run as `vibebox run`, on the TypeScript vibeDOS engine
// (src/dos/vibeDos.ts) that vibeBox (Legacy) uses in the browser, so the two engines can be
// compared step by step on one snapshot. vibebox passes its arguments through unchanged:
//
//   node --experimental-transform-types run.mjs <snapshot.vds[.br]> [--cpus N] [--disk N=img]
//       [--run N] [--ms N] [--type TEXT] [--png out.png]

import { readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const REPO_ROOT = process.env.VIBEOS_ROOT ?? resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const { VibeDosMachine, inspectVibeDosSnapshot } = await import(resolve(REPO_ROOT, 'src/dos/vibeDos.ts'));
const { CatalogExtentBlockDevice, parseCatalogExtentMap } = await import(resolve(REPO_ROOT, 'src/dos/catalogExtentBlockDevice.ts'));
const { encodePreviewPng } = await import(resolve(REPO_ROOT, 'tooling/preview-png.mjs'));

// set 1 make codes, the same table as rust/crates/vibe-box/src/main.rs
const ROW = '1234567890-=qwertyuiop[]asdfghjkl;\'`\\zxcvbnm,./ \r\t';
const ROW_CODES = [
	0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17,
	0x18, 0x19, 0x1a, 0x1b, 0x1e, 0x1f, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2b, 0x2c, 0x2d, 0x2e,
	0x2f, 0x30, 0x31, 0x32, 0x33, 0x34, 0x35, 0x39, 0x1c, 0x0f,
];
const SHIFTED = { '!': '1', '@': '2', '#': '3', $: '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0', _: '-', '+': '=', ':': ';', '"': '\'', '<': ',', '>': '.', '?': '/', '|': '\\', '~': '`' };

function scancode(c) {
	if (c >= 'A' && c <= 'Z') {
		const s = scancode(c.toLowerCase());
		return s && [s[0], true];
	}
	if (SHIFTED[c]) {
		const s = scancode(SHIFTED[c]);
		return s && [s[0], true];
	}
	const i = ROW.indexOf(c);
	return i < 0 ? null : [ROW_CODES[i], false];
}

const args = process.argv.slice(2);
const path = args[0];
if (!path) {
	console.error('usage: run.mjs <snapshot.vds[.br]> [--cpus N] [--disk N=img] [--run N] [--ms N] [--type TEXT] [--png out.png]');
	process.exit(2);
}
const t0 = performance.now();
const rawFile = readFileSync(path);
const raw = new Uint8Array(path.endsWith('.br') ? zlib.brotliDecompressSync(rawFile) : rawFile);
const tDecode = performance.now();
const summary = inspectVibeDosSnapshot(raw);
let cpus = 2;
for (let i = 1; i < args.length; i++) if (args[i] === '--cpus') cpus = Number(args[i + 1]);
const vm = new VibeDosMachine({ memoryMb: Math.max(16, Math.ceil(summary.ramSize / (1024 * 1024))), cpuCount: cpus });
for (let i = 1; i < args.length; i++) {
	if (args[i] !== '--disk') continue;
	const [d, p] = args[i + 1].split('=');
	const drive = d.startsWith('0x') ? parseInt(d.slice(2), 16) : Number(d);
	vm.attachDiskImage(drive, new Uint8Array(readFileSync(p)), false);
}
// --vext URL: a streamed hard disk from the shared pack cache (the same file names as
// legacy.rs load_pack), decompressed here with node's brotli
for (let i = 1; i < args.length; i++) {
	if (args[i] !== '--vext') continue;
	const packCache = join(homedir(), '.cache/vibeos-vpack');
	const cached = (url) => join(packCache, url.replace(/^https?:\/\//, '').replace(/[^A-Za-z0-9._-]+/g, '_'));
	const load = (url) => {
		const bytes = readFileSync(cached(url));
		return new Uint8Array(url.endsWith('.br') ? zlib.brotliDecompressSync(bytes) : bytes);
	};
	const map = parseCatalogExtentMap(load(args[i + 1]));
	const urls = map.packUrls.slice();
	map.packUrls = map.packUrls.map((u) => u.replace(/\.br$/, ''));
	vm.attachHda(new CatalogExtentBlockDevice(map, { readOnly: false, syncPackLoader: (id) => load(urls[id]) }), false);
}
vm.restoreState(raw);
const tRestore = performance.now();
console.log(`decode ${(tDecode - t0).toFixed(1)} ms, restore ${(tRestore - tDecode).toFixed(1)} ms`);

// stepFrame chunks match vibeDosWorkerEntry.ts CHUNK_CYCLES
const runFor = (budget, deadline) => {
	let executed = 0;
	let halted = false;
	const start = performance.now();
	while ((budget == null || executed < budget) && (deadline == null || performance.now() < deadline)) {
		const chunk = budget == null ? 100_000 : Math.min(100_000, budget - executed);
		const r = vm.stepFrame(chunk);
		executed += r.executed;
		halted = r.halted;
		if (r.terminated) break;
		// a halted guest waits for its timer interrupt; stepFrame advances guest time while halted
		if (r.executed === 0 && budget != null) executed += chunk;
	}
	return { executed, halted, ms: performance.now() - start };
};

const typeKey = (code) => {
	vm.injectHardwareScancode(code);
	runFor(20_000, null);
};

for (let i = 1; i < args.length; i++) {
	const a = args[i];
	if (a === '--disk' || a === '--cpus' || a === '--vext') {
		i++;
	} else if (a === '--run') {
		const r = runFor(Number(args[++i]), null);
		const mips = r.executed / (r.ms / 1000) / 1e6;
		console.log(`ran ${r.executed} instructions in ${r.ms.toFixed(1)} ms (${mips.toFixed(1)} MIPS), halted=${r.halted}`);
	} else if (a === '--ms') {
		const ms = Number(args[++i]);
		const r = runFor(null, performance.now() + ms);
		console.log(`ran ${r.executed} instructions in ${ms} ms real time`);
	} else if (a === '--type') {
		for (const c of args[++i].replaceAll('\\r', '\r')) {
			const s = scancode(c);
			if (!s) continue;
			if (s[1]) typeKey(0x2a);
			typeKey(s[0]);
			typeKey(s[0] | 0x80);
			if (s[1]) typeKey(0xaa);
		}
	} else if (a === '--png') {
		const f = vm.renderFrame();
		const frame = { width: f.width, height: f.height, rgba: new Uint8Array(f.rgba) };
		writeFileSync(args[++i], encodePreviewPng(frame));
		console.log(`wrote ${args[i]} (${frame.width}x${frame.height})`);
	}
}
