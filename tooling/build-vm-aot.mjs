#!/usr/bin/env -S node --experimental-transform-types
// Server-side precompiled guest code for vibeDOS snapshots (src/dos/vmAot.ts).
//
//   record: resumes a snapshot headless, compiles every block on first touch (hot threshold 1) for
//           --seconds of wall time, and writes each emitted wasm function body with the hashes of
//           the guest pages it came from to <out>/<state>.aot.br.
//   bench:  resumes the snapshot with the normal JIT and reports MIPS for each second of the
//           first --seconds, with or without an .aot.br loaded before the CPU starts.
//
// Usage:
//   node --experimental-transform-types tooling/build-vm-aot.mjs record --state winxp [--os winxp]
//     [--seconds 8] [--out ~/.cache/vibeos-vm-aot]
//   node --experimental-transform-types tooling/build-vm-aot.mjs bench --state winxp [--aot FILE]
//     [--seconds 5] [--json]
//   node --experimental-transform-types tooling/build-vm-aot.mjs record-all [--seconds 8]
//     records every shipped state: public/vibedos-states/*.vds.br, whose .aot.br is copied beside
//     the state when it holds any blocks, and the edge states in EDGE_STATE_NAMES (states cached in
//     /tmp/vibedos-cache/states), which stay in --out for the upload step
//   node --experimental-transform-types tooling/build-vm-aot.mjs upload [--out DIR]
//     prints the rsync command that puts the edge states' .aot.br files beside them on edge
//
// The files are tied to the emitter in src/dos/dosWasmJit.ts: a machine re-emits its first
// precompiled blocks and drops the file when the bytes differ, so rerun record-all after a
// change to the JIT's code generation and ship the new files with it.
//
// --state names public/vibedos-states/<state>.vds.br, or a path or https URL to a .vds.br; --os
// picks the disk preset (defaults to the state name). Disk chunks come from /tmp/vibedos-cache.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { homedir, loadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

const root = resolve(import.meta.dirname, '..');
registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+(\?.*)?$/.test(specifier)) specifier += '.ts';
		return next(specifier, context);
	},
});

const argv = process.argv.slice(2);
const cmd = argv[0];
const option = (name, fallback) => {
	const i = argv.indexOf(name);
	return i >= 0 && argv[i + 1] != null ? argv[i + 1] : fallback;
};
const flag = (name) => argv.includes(name);
const expand = (p) => p.replace(/^~/, homedir());
const stateArg = option('--state', null);
const outDir = resolve(expand(option('--out', '~/.cache/vibeos-vm-aot')));
const seconds = Number(option('--seconds', cmd === 'record' ? '8' : '5'));
const cacheDir = option('--cache-dir', '/tmp/vibedos-cache');
const EDGE_STATES_DIR = '/srv/static/pages.eli.gift/vibedos/states';
// states referenced by src/dom/vibebox/model.ts and tinyPresets.ts at pages.eli.gift/vibedos/states
const EDGE_STATE_NAMES = ['win2k', 'win2k-smp', 'winnt35', 'winnt31', 'tiny7', 'tiny10'];

function statePath(arg) {
	if (/^https?:\/\//.test(arg)) {
		const file = join(cacheDir, 'states', arg.split('/').pop());
		if (!existsSync(file)) {
			mkdirSync(join(cacheDir, 'states'), { recursive: true });
			execFileSync('curl', ['-fsSL', '--retry', '2', '-o', `${file}.tmp`, arg]);
			renameSync(`${file}.tmp`, file);
		}
		return file;
	}
	if (arg.includes('/') || arg.endsWith('.br')) return resolve(arg);
	return join(root, 'public/vibedos-states', `${arg}.vds.br`);
}

function stateName(arg) {
	return arg.split('/').pop().replace(/\.vds(\.br)?$/, '');
}

// disk presets live in the capture tools, which run on import, so read their source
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
		return { kind: str('kind') ?? 'remote', url: str('url'), localPath: str('localPath'), totalSize: num('totalSize'), chunkSize: num('chunkSize') ?? 262_144, drive: num('drive') ?? 0x80 };
	}
	return null;
}

function makeDisk(key, preset) {
	if (preset.kind === 'local') return { bytes: new Uint8Array(readFileSync(join(root, preset.localPath))), drive: preset.drive };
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
			return [];
		},
		importDirtySectors() {},
	};
}

function memoryGate() {
	const stat = readFileSync('/sys/fs/cgroup/memory.stat', 'utf8');
	const get = (k) => Number(stat.match(new RegExp(`^${k} (\\d+)`, 'm'))?.[1] ?? 0);
	const gb = (get('anon') + get('shmem')) / 2 ** 30;
	if (gb > 65) {
		console.error(`[vm-aot] anon+shmem ${gb.toFixed(1)} GiB is over 65 GiB; not starting a VM`);
		process.exit(3);
	}
}

async function bootMachine(arg) {
	memoryGate();
	const name = stateName(arg);
	const preset = findDiskPreset(option('--os', name));
	const raw = new Uint8Array(zlib.brotliDecompressSync(readFileSync(statePath(arg))));
	const len = new DataView(raw.buffer, raw.byteOffset).getUint32(8, true);
	const meta = JSON.parse(new TextDecoder().decode(raw.subarray(12, 12 + len)));
	const memoryMb = Math.round((meta.memory?.ramSize ?? 16 * 1048576) / 1048576);
	const cpuCount = meta.machine?.cpuCount ?? (meta.apCpus?.length ?? 0) + 1;
	const mod = await import(pathToFileURL(join(root, 'src/dos/vibeDos.ts')).href);
	const vm = new mod.VibeDosMachine({ memoryMb, cpuCount });
	if (preset) {
		const disk = makeDisk(option('--os', name), preset);
		if (disk.bytes) vm.attachDiskImage(disk.drive, disk.bytes, false);
		else if (!vm.bootDiskImage(disk, disk.drive)) throw new Error('boot disk rejected');
	}
	return { vm, raw, name, memoryMb, cpuCount };
}

function allJits(vm) {
	return [vm.cpu.jit, ...(vm.apCpus ?? []).map((a) => a.jit)];
}

function startRunning(vm) {
	vm.cpu.halted = false;
	if (vm.cpu.x64) vm.cpu.x64.halted = false;
}

/** Runs for `secs` of wall time in 25 ms slices; returns per-second instruction counts. */
function runFor(vm, secs) {
	const per = [];
	const t0 = performance.now();
	let sec = 0;
	let count = 0;
	while (true) {
		const now = performance.now();
		const s = Math.floor((now - t0) / 1000);
		if (s !== sec) {
			per.push(count);
			count = 0;
			sec = s;
			if (sec >= secs) break;
		}
		const res = vm.stepFrame(100_000);
		count += res.executed;
		if (res.terminated) {
			per.push(count);
			break;
		}
	}
	return per;
}

async function record() {
	const { vm, raw, name, memoryMb, cpuCount } = await bootMachine(stateArg);
	const { encodeVmAot, hashPage, VMAOT_COUNTS_INSNS, VMAOT_IS32, VMAOT_PAGED, VMAOT_PM16, VMAOT_SELF_LOOP, VMAOT_USER, VMAOT_USES_ES, VMAOT_USES_FS, VMAOT_USES_XMM } = await import(pathToFileURL(join(root, 'src/dos/vmAot.ts')).href);
	const ram = vm.memory.ram;
	const words = new Int32Array(ram.buffer, ram.byteOffset, ram.byteLength >>> 2);
	const seen = new Map();
	const records = [];
	const recorder = (e, csLimit, isPm16) => {
		const [hashA, hashB] = hashPage(words, e.physPage);
		const [hash2A, hash2B] = e.secondPhysPage >= 0 ? hashPage(words, e.secondPhysPage) : [0, 0];
		const id = `${e.key}:${e.startEip}:${e.csBase}:${hashA}:${hashB}:${hash2A}`;
		if (seen.has(id)) return;
		seen.set(id, true);
		const flags =
			(e.isSelfLoop ? VMAOT_SELF_LOOP : 0) | (e.countsInstructions ? VMAOT_COUNTS_INSNS : 0) | (e.is32 ? VMAOT_IS32 : 0) |
			(e.isPaged ? VMAOT_PAGED : 0) | (e.isUser ? VMAOT_USER : 0) | (e.usesFs ? VMAOT_USES_FS : 0) | (e.usesEs ? VMAOT_USES_ES : 0) |
			(e.usesXmm ? VMAOT_USES_XMM : 0) | (isPm16 ? VMAOT_PM16 : 0);
		records.push({
			key: e.key, startEip: e.startEip, endEip: e.endEip, csBase: e.csBase, physPage: e.physPage, secondPhysPage: e.secondPhysPage,
			physStart: e.physStart, physEnd: e.physEnd, instrCount: e.instrCount, flags, targetEip: e.targetEip, fallthroughEip: e.fallthroughEip,
			csLimit, hashA, hashB, hash2A, hash2B, code: Uint8Array.from(e.code), hints: e.branchHints.map((h) => ({ offset: h.offset, likely: h.likely })),
		});
	};
	for (const j of allJits(vm)) {
		j.aotRecorder = recorder;
		j.hotThreshold = 1;
	}
	vm.restoreState(raw);
	startRunning(vm);
	const per = runFor(vm, seconds);
	const total = per.reduce((a, b) => a + b, 0);
	mkdirSync(outDir, { recursive: true });
	const body = encodeVmAot({ jit: 'dos', version: 1, state: name, ramSize: ram.byteLength, seconds, builtAt: new Date().toISOString() }, records);
	const br = zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9, [zlib.constants.BROTLI_PARAM_LGWIN]: 24 } });
	const file = join(outDir, `${name}.aot.br`);
	writeFileSync(file, br);
	console.log(JSON.stringify({ state: name, memoryMb, cpuCount, seconds, instructions: total, blocks: records.length, rawBytes: body.length, brBytes: br.length, file }));
}

async function bench() {
	const { vm, raw, name } = await bootMachine(stateArg);
	const aotFile = option('--aot', null);
	let store = null;
	let loadMs = 0;
	vm.restoreState(raw);
	if (aotFile) {
		const { VmAotStore } = await import(pathToFileURL(join(root, 'src/dos/vmAot.ts')).href);
		const t0 = performance.now();
		const bytes = new Uint8Array(zlib.brotliDecompressSync(readFileSync(resolve(expand(aotFile)))));
		store = new VmAotStore(bytes);
		// the browser compiles while the state downloads; here the compile is awaited and timed
		await store.attach(vm.cpu.jit.vmAotContext());
		loadMs = performance.now() - t0;
		vm.cpu.jit.vmAot = store;
	}
	startRunning(vm);
	const before = { ...vm.cpu.jit.stats };
	const per = runFor(vm, seconds);
	const total = per.reduce((a, b) => a + b, 0);
	const st = vm.cpu.jit.stats;
	const out = {
		state: name,
		aot: Boolean(store),
		load: loadavg()[0],
		aotLoadMs: Math.round(loadMs),
		mipsPerSecond: per.map((n) => +(n / 1e6).toFixed(2)),
		mips: +(total / 1e6 / per.length).toFixed(2),
		jitShare: +((st.jitInstructions - before.jitInstructions) / Math.max(1, total)).toFixed(3),
		compiled: st.compiledBlocks - before.compiledBlocks,
		aotStats: store ? store.stats : null,
	};
	console.log(JSON.stringify(out));
}

async function recordAll() {
	const { readdirSync, copyFileSync } = await import('node:fs');
	const self = join(root, 'tooling/build-vm-aot.mjs');
	const run = (args) => {
		const out = execFileSync(process.execPath, ['--experimental-transform-types', self, 'record', ...args, '--out', outDir, '--seconds', String(seconds)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
		return JSON.parse(out.trim().split('\n').filter((l) => l.startsWith('{')).pop());
	};
	const publicDir = join(root, 'public/vibedos-states');
	for (const f of readdirSync(publicDir).filter((n) => n.endsWith('.vds.br')).sort()) {
		const name = f.replace(/\.vds\.br$/, '');
		const r = run(['--state', name]);
		if (r.blocks > 0) copyFileSync(r.file, join(publicDir, `${name}.aot.br`));
		console.log(`${name}: ${r.blocks} blocks, ${r.brBytes} bytes${r.blocks > 0 ? ' (public)' : ' (not shipped)'}`);
	}
	for (const name of EDGE_STATE_NAMES) {
		const local = join(cacheDir, 'states', `${name}.vds.br`);
		const r = run(['--state', existsSync(local) ? local : `https://pages.eli.gift/vibedos/states/${name}.vds.br`, '--os', name]);
		console.log(`${name}: ${r.blocks} blocks, ${r.brBytes} bytes (edge)`);
	}
}

if (cmd === 'record') await record();
else if (cmd === 'record-all') await recordAll();
else if (cmd === 'bench') await bench();
else if (cmd === 'upload') {
	const files = EDGE_STATE_NAMES.map((n) => join(outDir, `${n}.aot.br`)).filter((f) => existsSync(f));
	console.log(`rsync -av ${files.join(' ')} edge:${EDGE_STATES_DIR}/`);
} else {
	console.error('usage: build-vm-aot.mjs record|bench|upload --state NAME (see the header)');
	process.exit(2);
}
process.exit(0);
