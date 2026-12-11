#!/usr/bin/env -S node --experimental-transform-types
// Checks that a captured vibeDOS state answers keyboard and mouse input: resumes a raw or .br
// checkpoint, settles, then runs a script of steps and writes a PNG after each one, with the
// share of pixels that changed against the frame before the step.
//
//   node --experimental-transform-types tooling/probe-vds-input.mjs --os tiny81 --resume /tmp/x.vds \
//     --out-dir /tmp/probe --steps "settle:20;key:5b;wait:15;click:24,748;wait:15"
//
// steps: settle:<s> and wait:<s> run the guest that many wall seconds; key:<hex set 1 scancode>
// presses and releases it (e0-prefixed codes as e05b); move:<x>,<y> and click:<x>,<y> drive the
// mouse in screen pixels.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import zlib from 'node:zlib';
import { encodePreviewPng } from './preview-png.mjs';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return next(specifier + '.ts', context);
		return next(specifier, context);
	},
});

const { VibeDosMachine } = await import('../src/dos/vibeDos.ts');
const { IDE_SECTOR_SIZE } = await import('../src/dos/ide.ts');

const PRESETS = {
	tiny81: { url: 'https://pages.eli.gift/vibedos/tiny81-x86.img', size: 12_884_901_888, memoryMb: 1536, cpus: 4 },
	tiny11: { url: 'https://pages.eli.gift/vibedos/tiny11-x64.img', size: 21_474_836_480, memoryMb: 2048, cpus: 4 },
	tiny10: { url: 'https://pages.eli.gift/vibedos/tiny10-x86.img', size: 4_294_967_296, memoryMb: 1536, cpus: 4 },
};

const args = Object.fromEntries(
	process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const preset = PRESETS[args.os];
if (!preset || !args.resume) throw new Error('need --os tiny81|tiny11|tiny10 and --resume <vds>');
const outDir = args['out-dir'] ?? '/tmp/probe-vds-input';
mkdirSync(outDir, { recursive: true });

// the same chunk cache capture-modern-windows-states.mjs fills
const CHUNK = 262_144;
const cacheDir = join(args['cache-dir'] ?? '/tmp/vibedos-cache', args.os);
const { execFileSync } = await import('node:child_process');
const { existsSync, renameSync } = await import('node:fs');
const mem = new Map();
const chunk = (i) => {
	let c = mem.get(i);
	if (c) return c;
	const f = join(cacheDir, `chunk-${i}.bin`);
	if (!existsSync(f)) {
		const tmp = `${f}.${process.pid}.tmp`;
		execFileSync('curl', ['-fsSL', '--retry', '2', '-r', `${i * CHUNK}-${i * CHUNK + CHUNK - 1}`, '-o', tmp, preset.url]);
		const b = readFileSync(tmp);
		const p = new Uint8Array(CHUNK);
		p.set(b.subarray(0, CHUNK));
		writeFileSync(tmp, p);
		renameSync(tmp, f);
	}
	c = new Uint8Array(readFileSync(f));
	if (mem.size > 512) mem.delete(mem.keys().next().value);
	mem.set(i, c);
	return c;
};
const cow = new Map();
const disk = {
	sizeBytes: preset.size,
	readOnly: false,
	readSectors(lba, count) {
		const out = new Uint8Array(count * IDE_SECTOR_SIZE);
		for (let k = 0; k < count; k++) {
			const s = cow.get(lba + k);
			if (s) {
				out.set(s, k * IDE_SECTOR_SIZE);
				continue;
			}
			const off = (lba + k) * IDE_SECTOR_SIZE;
			const ci = Math.floor(off / CHUNK);
			out.set(chunk(ci).subarray(off - ci * CHUNK, off - ci * CHUNK + IDE_SECTOR_SIZE), k * IDE_SECTOR_SIZE);
		}
		return out;
	},
	writeSectors(lba, src) {
		for (let k = 0; k * IDE_SECTOR_SIZE < src.byteLength; k++) cow.set(lba + k, src.slice(k * IDE_SECTOR_SIZE, (k + 1) * IDE_SECTOR_SIZE));
	},
	clearDirtySectors: () => cow.clear(),
	exportDirtySectors: () => [...cow.entries()].sort((a, b) => a[0] - b[0]).map(([lba, data]) => ({ lba, data })),
	importDirtySectors(list) {
		cow.clear();
		for (const e of list) cow.set(e.lba, new Uint8Array(e.data));
	},
};

const vm = new VibeDosMachine({ memoryMb: preset.memoryMb, cpuCount: preset.cpus });
if (!vm.bootDiskImage(disk, 0x80)) throw new Error('boot failed');
const raw = readFileSync(args.resume);
vm.restoreState(new Uint8Array(args.resume.endsWith('.br') ? zlib.brotliDecompressSync(raw) : raw));
vm.cpu.halted = false;
vm.cpu.x64.halted = false;

const run = (sec) => {
	const end = Date.now() + sec * 1000;
	let n = 0;
	while (Date.now() < end) n += Math.max(0, vm.stepFrame(100_000).executed);
	return n;
};
let prev = vm.renderFrame().rgba.slice();
let step = 0;
const snap = (label) => {
	const f = vm.renderFrame();
	let diff = 0;
	for (let i = 0; i < f.rgba.length; i += 4) if (f.rgba[i] !== prev[i] || f.rgba[i + 1] !== prev[i + 1] || f.rgba[i + 2] !== prev[i + 2]) diff++;
	const file = join(outDir, `${String(step).padStart(2, '0')}-${label.replace(/[^a-z0-9]+/gi, '_')}.png`);
	writeFileSync(file, encodePreviewPng(f));
	console.log(`${label.padEnd(16)} changed ${((100 * diff) / (f.width * f.height)).toFixed(2)}%  ${file}`);
	prev = f.rgba.slice();
	step++;
};
const press = (hex) => {
	const code = parseInt(hex, 16);
	const bytes = code > 0xff ? [0xe0, code & 0xff] : [code];
	for (const b of bytes) vm.injectHardwareScancode(b);
	run(0.2);
	for (const b of bytes) vm.injectHardwareScancode(b === 0xe0 ? 0xe0 : b | 0x80);
};

for (const s of (args.steps ?? 'settle:20').split(';')) {
	const [op, arg = ''] = s.split(':');
	if (op === 'settle' || op === 'wait') {
		const n = run(Number(arg) || 5);
		console.log(`${s} ran ${(n / 1e6).toFixed(1)}M insns`);
	} else if (op === 'key') {
		press(arg);
	} else if (op === 'move' || op === 'click') {
		const [x, y] = arg.split(',').map(Number);
		vm.injectMouse(x, y, 0);
		run(0.3);
		if (op === 'click') {
			vm.injectMouse(x, y, 1);
			run(0.2);
			vm.injectMouse(x, y, 0);
		}
	}
	snap(s);
}
if (args['ckpt-out']) {
	writeFileSync(args['ckpt-out'], vm.saveState());
	console.log(`saved ${args['ckpt-out']}`);
}
