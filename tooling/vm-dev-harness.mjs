#!/usr/bin/env -S node --experimental-transform-types
// vm-dev-harness: hot-reloading vibeDOS development harness for agents.
//
// Restores a VM snapshot, runs it, and watches src/dos/ and src/nt/ for changes. When a .ts file
// changes it saves the VM state, re-imports the whole src/ module graph under a new generation
// (every src/ file URL gets ?v=<generation>, so edited and unedited modules load as one consistent
// set), builds a new VibeDosMachine from the new code, restores the saved state into it and
// continues. The disk object, with its copy-on-write overlay, carries over between generations.
//
// Usage:
//   node --experimental-transform-types tooling/vm-dev-harness.mjs \
//     --snapshot public/vibedos-states/winxp.vds.br --os winxp \
//     [--watch src/dos,src/nt] [--screenshot /tmp/frame.png] [--max-seconds 300]
//
// Options:
//   --os KEY              disk preset (url, size, drive) from make-vibedos-states.mjs or
//                         capture-modern-windows-states.mjs; RAM size and CPU count come from
//                         the snapshot itself
//   --cache-dir DIR       disk chunk cache (default /tmp/vibedos-cache)
//   --rewind              keep a ring of raw checkpoints (every --rewind-interval s, default 5,
//                         last --rewind-keep, default 10). On an exception, triple fault, x64
//                         fault or terminate, re-import the code and restore the newest one.
//   --breakpoint ADDR     pause when EIP/RIP equals ADDR (hex, repeatable). The VM then steps one
//                         instruction per frame, which is slow but exact. At the prompt: Enter or
//                         c continues, s saves a .vds.br next to --screenshot, r rewinds, q quits.
//   --on-change CMD       run CMD in a shell after each hot reload
//   --screenshot PATH     PNG written after each reload and at exit
//   --chunk N             instructions per frame (default 100000)
//
// Rewind points are sparse VDS1 snapshots (non-zero RAM and VRAM pages plus device state), not
// page diffs against the previous point; a 256 MiB Windows XP guest is a few tens of MiB each.
// --trace-dll is accepted for the X86HleKernel runner, which this harness does not host: vibeDOS
// snapshots run real guest DLLs, so there is no HLE dispatch to trace.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, watch, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, relative, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

const root = resolve(import.meta.dirname, '..');
const srcUrl = pathToFileURL(join(root, 'src')).href + '/';
let generation = 0;

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+(\?.*)?$/.test(specifier)) specifier += '.ts';
		const r = next(specifier, context);
		if (generation > 0 && r.url.startsWith(srcUrl) && !r.url.includes('?')) {
			return { ...r, url: `${r.url}?v=${generation}` };
		}
		return r;
	},
});

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name, fallback) => {
	const i = argv.indexOf(name);
	return i >= 0 && argv[i + 1] != null ? argv[i + 1] : fallback;
};
const options = (name) => argv.flatMap((a, i) => (a === name && argv[i + 1] != null ? [argv[i + 1]] : []));

const snapshotPath = option('--snapshot', null);
const osKey = option('--os', null);
const cacheDir = option('--cache-dir', '/tmp/vibedos-cache');
const watchDirs = (option('--watch', 'src/dos,src/nt') || '').split(',').filter(Boolean).map((d) => resolve(root, d));
const screenshotPath = option('--screenshot', null);
const maxSeconds = Number(option('--max-seconds', '300'));
const enableRewind = flag('--rewind');
const rewindIntervalSec = Number(option('--rewind-interval', '5'));
const rewindKeep = Math.max(1, Number(option('--rewind-keep', '10')));
const breakpoints = new Set(options('--breakpoint').map((a) => BigInt(a.startsWith('0x') ? a : `0x${a}`)));
const traceDll = option('--trace-dll', null);
const onChangeCmd = option('--on-change', null);
const chunk = Math.max(1, Number(option('--chunk', '100000')));

if (!snapshotPath || !osKey) {
	console.error('Usage: node --experimental-transform-types tooling/vm-dev-harness.mjs --snapshot <path.vds[.br]> --os <preset> [options]');
	console.error('  --watch src/dos,src/nt    directories to watch');
	console.error('  --rewind                  checkpoint ring and auto-rewind on a crash');
	console.error('  --breakpoint 0x7FFE0000   pause at an address (repeatable)');
	console.error('  --screenshot /tmp/f.png   PNG after each reload');
	process.exit(1);
}
if (traceDll) {
	console.log(`[vm-dev-harness] --trace-dll ${traceDll}: vibeDOS snapshots run real guest DLLs, nothing to trace here`);
}

// disk presets live in the two capture tools, which run on import, so read their source
function findDiskPreset(key) {
	for (const file of ['tooling/make-vibedos-states.mjs', 'tooling/capture-modern-windows-states.mjs']) {
		const text = readFileSync(join(root, file), 'utf8');
		const m = text.match(new RegExp(`\\n\\t'?${key.replace(/[-]/g, '\\-')}'?: \\{([\\s\\S]*?)\\n\\t\\},`));
		if (!m) continue;
		const body = m[1];
		const str = (k) => body.match(new RegExp(`\\b${k}: '([^']+)'`))?.[1] ?? null;
		const num = (k) => {
			const v = body.match(new RegExp(`\\b${k}: (0x[0-9a-fA-F]+|[0-9_]+)`))?.[1];
			return v == null ? null : Number(v.replace(/_/g, ''));
		};
		return {
			kind: str('kind') ?? 'remote',
			url: str('url'),
			localPath: str('localPath'),
			totalSize: num('totalSize'),
			chunkSize: num('chunkSize') ?? 262_144,
			drive: num('drive') ?? 0x80,
		};
	}
	throw new Error(`no disk preset named ${key}`);
}

function makeDisk(key, preset) {
	if (preset.kind === 'local') {
		const bytes = new Uint8Array(readFileSync(join(root, preset.localPath)));
		return { bytes, drive: preset.drive };
	}
	const dir = join(cacheDir, key);
	mkdirSync(dir, { recursive: true });
	const CH = preset.chunkSize;
	const mem = new Map();
	const chunkAt = (i) => {
		let b = mem.get(i);
		if (b) return b;
		const f = join(dir, `chunk-${i}.bin`);
		if (!existsSync(f)) {
			const tmp = `${f}.${process.pid}.tmp`;
			const end = Math.min(preset.totalSize - 1, i * CH + CH - 1);
			execFileSync('curl', ['-fsSL', '--retry', '2', '--max-time', '45', '-r', `${i * CH}-${end}`, '-o', tmp, preset.url]);
			const pad = new Uint8Array(CH);
			pad.set(readFileSync(tmp).subarray(0, CH));
			writeFileSync(tmp, pad);
			renameSync(tmp, f);
		}
		b = new Uint8Array(readFileSync(f));
		mem.set(i, b);
		if (mem.size > 512) mem.delete(mem.keys().next().value);
		return b;
	};
	const overlay = new Map();
	return {
		sizeBytes: preset.totalSize,
		drive: preset.drive,
		readOnly: false,
		readSectors(lba, count) {
			const out = new Uint8Array(count * 512);
			for (let k = 0; k < count; k++) {
				const o = overlay.get(lba + k);
				if (o) {
					out.set(o, k * 512);
					continue;
				}
				const off = (lba + k) * 512;
				if (off >= preset.totalSize) continue;
				out.set(chunkAt(Math.floor(off / CH)).subarray(off % CH, (off % CH) + 512), k * 512);
			}
			return out;
		},
		writeSectors(lba, src) {
			for (let k = 0; k < src.byteLength / 512; k++) overlay.set(lba + k, src.slice(k * 512, k * 512 + 512));
		},
		clearDirtySectors() {
			overlay.clear();
		},
		exportDirtySectors() {
			return [...overlay].sort((a, b) => a[0] - b[0]).map(([lba, data]) => ({ lba, data: new Uint8Array(data) }));
		},
		importDirtySectors(list) {
			overlay.clear();
			for (const e of list) overlay.set(e.lba, new Uint8Array(e.data));
		},
	};
}

function readSnapshot(path) {
	const buf = readFileSync(path);
	return new Uint8Array(path.endsWith('.br') ? zlib.brotliDecompressSync(buf) : buf);
}

function snapshotShape(raw) {
	const len = new DataView(raw.buffer, raw.byteOffset).getUint32(8, true);
	const meta = JSON.parse(new TextDecoder().decode(raw.subarray(12, 12 + len)));
	return {
		memoryMb: Math.round((meta.memory?.ramSize ?? 16 * 1048576) / 1048576),
		cpuCount: meta.machine?.cpuCount ?? (meta.apCpus?.length ?? 0) + 1,
	};
}

const diskPreset = findDiskPreset(osKey);
const disk = makeDisk(osKey, diskPreset);
const baseRaw = readSnapshot(resolve(root, snapshotPath));
const shape = snapshotShape(baseRaw);
console.log(`[vm-dev-harness] ${snapshotPath}: ${shape.memoryMb} MiB, ${shape.cpuCount} CPU(s), disk ${osKey}`);
console.log(`[vm-dev-harness] watching ${watchDirs.map((d) => relative(root, d)).join(', ')}`);

let mod = null;
let png = null;
async function loadModules() {
	const q = generation > 0 ? `?v=${generation}` : '';
	mod = await import(pathToFileURL(join(root, 'src/dos/vibeDos.ts')).href + q);
	png ??= await import(pathToFileURL(join(root, 'tooling/preview-png.mjs')).href);
}

function buildMachine(raw) {
	const vm = new mod.VibeDosMachine({ memoryMb: shape.memoryMb, cpuCount: shape.cpuCount });
	if (disk.bytes) vm.attachDiskImage(disk.drive, disk.bytes, false);
	else if (!vm.bootDiskImage(disk, disk.drive)) throw new Error('boot disk rejected');
	vm.restoreState(raw);
	vm.cpu.halted = false;
	if (vm.cpu.x64) vm.cpu.x64.halted = false;
	vm.cpu.lastX64Fault = null;
	return vm;
}

function pc(vm) {
	const c = vm.cpu;
	if (c.isLongMode64?.()) return c.x64.rip;
	return BigInt((c.segCache?.[1]?.base ?? 0) + (c.eip >>> 0)) & 0xFFFFFFFFn;
}

function describe(vm) {
	const c = vm.cpu;
	if (c.isLongMode64?.()) {
		const r = Array.from(c.x64.regs, (v, i) => `r${i}=${v.toString(16)}`).join(' ');
		return `LM64 cs=${c.x64.cs.toString(16)} rip=${c.x64.rip.toString(16)} rflags=${c.x64.rflags.toString(16)} cpl=${c.x64.cpl}\n  ${r}`;
	}
	const names = ['eax', 'ecx', 'edx', 'ebx', 'esp', 'ebp', 'esi', 'edi'];
	const r = names.map((n, i) => `${n}=${(c.regs[i] >>> 0).toString(16)}`).join(' ');
	return `cs=${c.cs.toString(16)} eip=${(c.eip >>> 0).toString(16)} eflags=${(c.eflags >>> 0).toString(16)} cpl=${c.cpl}\n  ${r}`;
}

function screenshot(vm, tag) {
	if (!screenshotPath) return;
	writeFileSync(screenshotPath, png.encodePreviewPng(vm.renderFrame()));
	console.log(`[vm-dev-harness] ${tag}: screenshot ${screenshotPath}`);
}

await loadModules();
let vm = buildMachine(baseRaw);
screenshot(vm, 'restored');

const ring = [];
let lastRewindAt = performance.now();
let pendingReload = null;
let paused = false;
let quit = false;
let crashRetries = 0;

async function reload(why) {
	const t0 = performance.now();
	const raw = vm.saveState();
	const oldClass = mod.VibeDosMachine;
	generation++;
	try {
		await loadModules();
		if (mod.VibeDosMachine === oldClass) console.warn('[vm-dev-harness] module cache was not bypassed');
		vm = buildMachine(raw);
	} catch (err) {
		console.error(`[vm-dev-harness] reload ${generation} failed, keeping the old code: ${err?.stack ?? err}`);
		return;
	}
	console.log(`[vm-dev-harness] generation ${generation} (${why}) in ${(performance.now() - t0).toFixed(0)} ms`);
	screenshot(vm, `generation ${generation}`);
	if (onChangeCmd) spawnSync(onChangeCmd, { shell: true, stdio: 'inherit', cwd: root });
}

async function rewind(why) {
	const raw = ring.length > 0 ? ring[ring.length - 1] : baseRaw;
	generation++;
	await loadModules();
	vm = buildMachine(raw);
	console.log(`[vm-dev-harness] rewound (${why}) to ${ring.length > 0 ? `checkpoint ${ring.length}` : 'the base snapshot'}, generation ${generation}`);
	screenshot(vm, 'rewind');
}

for (const dir of watchDirs) {
	watch(dir, { recursive: true }, (_ev, name) => {
		if (!name || !name.endsWith('.ts') || name.endsWith('.d.ts')) return;
		if (pendingReload) clearTimeout(pendingReload.timer);
		const entry = { name: join(relative(root, dir), name), ready: false, timer: null };
		entry.timer = setTimeout(() => { entry.ready = true; }, 300);
		pendingReload = entry;
		console.log(`[vm-dev-harness] change: ${entry.name}`);
	});
}

const rl = createInterface({ input: process.stdin });
let promptResolve = null;
rl.on('line', (line) => {
	if (promptResolve) {
		const r = promptResolve;
		promptResolve = null;
		r(line.trim());
	}
});
rl.on('close', () => {
	if (promptResolve) promptResolve('q');
});

async function pause(why) {
	paused = true;
	console.log(`[vm-dev-harness] paused: ${why}\n  ${describe(vm)}`);
	screenshot(vm, 'pause');
	while (paused && !quit) {
		process.stdout.write('[c]ontinue / [s]ave / [r]ewind / [q]uit > ');
		const cmd = await new Promise((r) => { promptResolve = r; });
		if (cmd === '' || cmd === 'c') paused = false;
		else if (cmd === 'q') quit = true;
		else if (cmd === 'r') {
			await rewind('prompt');
			paused = false;
		} else if (cmd === 's') {
			const out = (screenshotPath ?? join(root, 'vm-dev-harness.png')).replace(/\.png$/, '') + `-gen${generation}.vds.br`;
			writeFileSync(out, zlib.brotliCompressSync(vm.saveState(), { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }));
			console.log(`[vm-dev-harness] saved ${out}`);
		}
	}
}

const tStart = performance.now();
let lastReport = tStart;
let executed = 0;
while (!quit && performance.now() - tStart < maxSeconds * 1000) {
	const sliceEnd = performance.now() + 25;
	let crash = null;
	while (performance.now() < sliceEnd) {
		const n = breakpoints.size > 0 ? 1 : chunk;
		try {
			const res = vm.stepFrame(n);
			executed += res.executed;
			if (vm.cpu.lastX64Fault) crash = `x64 fault: ${vm.cpu.lastX64Fault.message}`;
			else if (res.terminated) crash = vm.resetRequested ? 'guest reset' : 'terminated';
		} catch (err) {
			crash = `exception: ${err?.stack ?? err}`;
		}
		if (crash) break;
		if (breakpoints.size > 0 && breakpoints.has(pc(vm))) {
			await pause(`breakpoint ${pc(vm).toString(16)}`);
			break;
		}
	}
	if (crash) {
		console.error(`[vm-dev-harness] ${crash}\n  ${describe(vm)}`);
		if (enableRewind && crashRetries < 3) {
			crashRetries++;
			await rewind(crash.split('\n')[0]);
		} else {
			await pause(crash.split('\n')[0]);
			crashRetries = 0;
		}
	}
	if (pendingReload?.ready) {
		const name = pendingReload.name;
		pendingReload = null;
		crashRetries = 0;
		await reload(name);
	}
	const now = performance.now();
	if (enableRewind && now - lastRewindAt >= rewindIntervalSec * 1000) {
		lastRewindAt = now;
		ring.push(vm.saveState());
		if (ring.length > rewindKeep) ring.shift();
	}
	if (now - lastReport >= 10_000) {
		console.log(`[vm-dev-harness] gen ${generation} | ${(executed / 1e6).toFixed(1)}M insns | ${(executed / 1e6 / ((now - lastReport) / 1000)).toFixed(1)} MIPS | pc=${pc(vm).toString(16)}`);
		lastReport = now;
		executed = 0;
	}
	// yield so fs.watch and stdin events run between slices
	await new Promise((r) => setImmediate(r));
}

screenshot(vm, 'exit');
rl.close();
process.exit(0);
