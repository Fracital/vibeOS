#!/usr/bin/env -S node --experimental-transform-types
// Headless host-pointer to guest-cursor sync verifier for every Windows state vibeDOS ships.
// Restores each state, drives host pointer moves through the same routing the vibeDOS worker
// uses (src/dos/vibeDosWorkerEntry.ts applyMouseInput), and compares the guest kernel's own
// cursor position, found independently by a differential RAM scan plus a write test, with the
// host target after every move. The drawn cursor in the framebuffer is a second check.
//
// Usage:
//   node --experimental-transform-types tooling/verify-cursor-sync.mjs
//   node --experimental-transform-types tooling/verify-cursor-sync.mjs --os winnt4,winxp --verbose
//   node --experimental-transform-types tooling/verify-cursor-sync.mjs --json /tmp/cursor.json
//
// Options:
//   --os a,b        only these states (keys below)
//   --states-dir D  where edge-hosted states are cached (default /tmp/vibedos-cache/states)
//   --cache-dir D   disk chunk cache shared with make-vibedos-states.mjs (default /tmp/vibedos-cache)
//   --no-disk       restore without attaching the disk image
//   --json F        write per-state results as JSON
//   --verbose       print every failing move
//   --sync-module F use this guestMouseSync.ts instead of src/dos/guestMouseSync.ts

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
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

const { VibeDosMachine, inspectVibeDosSnapshot } = await import('../src/dos/vibeDos.ts');
const { IDE_SECTOR_SIZE } = await import('../src/dos/ide.ts');
// --sync-module swaps in another copy of guestMouseSync.ts (e.g. `git show HEAD:...`) for a baseline run.
const syncModuleArg = process.argv.indexOf('--sync-module');
const syncModulePath =
	syncModuleArg > 0 ? resolve(process.argv[syncModuleArg + 1]) : resolve(dirname(fileURLToPath(import.meta.url)), '../src/dos/guestMouseSync.ts');
const { GuestKernelMouseSync, hasSandboXpMouseBuffer, writeSandboXpMouseCoords } = await import(syncModulePath);

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EDGE = 'https://pages.eli.gift/vibedos';

// cpus and disks follow src/dom/vibebox/model.ts, tinyPresets.ts and tooling/make-vibedos-states.mjs.
const STATES = {
	win101: { label: 'Windows 1.01', state: 'public/vibedos-states/win101.vds.br', cpus: 2 },
	win203: {
		label: 'Windows 2.03',
		state: 'public/vibedos-states/win203.vds.br',
		cpus: 2,
		disk: { url: 'https://i.copy.sh/windows2.img', size: 4_177_920, cache: 'win203' },
	},
	win30: {
		label: 'Windows 3.0',
		state: 'public/vibedos-states/win30.vds.br',
		cpus: 2,
		disk: { url: 'https://i.copy.sh/windows30.img', size: 25_165_824, cache: 'win30' },
	},
	win31: {
		label: 'Windows 3.1',
		state: 'public/vibedos-states/win31.vds.br',
		cpus: 2,
		disk: { url: 'https://i.copy.sh/win31.img', size: 34_463_744, cache: 'win31' },
	},
	win95: {
		label: 'Windows 95',
		state: 'public/vibedos-states/win95.vds.br',
		cpus: 2,
		nicIrq: 10,
		disk: { url: `${EDGE}/images/win95.img`, size: 471_859_200, cache: 'win95' },
	},
	win98: {
		label: 'Windows 98 SE',
		state: 'public/vibedos-states/win98.vds.br',
		cpus: 2,
		disk: { url: 'https://i.copy.sh/windows98/.img', size: 314_572_800, cache: 'win98', parts: true },
	},
	winme: {
		label: 'Windows ME',
		state: 'public/vibedos-states/winme.vds.br',
		cpus: 2,
		disk: { url: 'https://i.copy.sh/windowsme-v3/.img', size: 1_073_741_824, cache: 'winme', parts: true },
	},
	winnt31: {
		label: 'Windows NT 3.1',
		state: `${EDGE}/states/winnt31.vds.br`,
		cpus: 2,
		cpuidMaxBasicLeaf: 3,
		disk: { url: `${EDGE}/images/winnt31.img`, size: 91_226_112, cache: 'winnt31' },
	},
	winnt351: {
		label: 'Windows NT 3.51',
		state: `${EDGE}/states/winnt35.vds.br`,
		cpus: 2,
		cpuidMaxBasicLeaf: 3,
		disk: { url: `${EDGE}/images/winnt351.img`, size: 163_577_856, cache: 'winnt35' },
	},
	winnt4: {
		label: 'Windows NT 4.0',
		state: 'public/vibedos-states/winnt4.vds.br',
		cpus: 2,
		cpuidMaxBasicLeaf: 3,
		disk: { url: `${EDGE}/images/winnt4.img`, size: 523_837_440, cache: 'winnt4' },
	},
	win2k: {
		label: 'Windows 2000',
		state: `${EDGE}/states/win2k.vds.br`,
		cpus: 2,
		disk: { url: 'https://i.copy.sh/windows2k-v2/.img', size: 2_147_483_648, cache: 'win2k', parts: true },
	},
	'win2k-smp': {
		label: 'Windows 2000 SMP',
		state: `${EDGE}/states/win2k-smp.vds.br`,
		cpus: 4,
		disk: { url: `${EDGE}/win2k-smp.img`, size: 2_147_483_648, cache: 'win2k-smp' },
	},
	winxp: {
		label: 'Windows XP',
		state: 'public/vibedos-states/winxp.vds.br',
		cpus: 2,
		disk: { url: `${EDGE}/images/xp.img`, size: 2_684_215_296, cache: 'winxp' },
	},
	tiny7: {
		label: 'Windows 7 (Tiny 7)',
		state: `${EDGE}/states/tiny7.vds.br`,
		cpus: 1,
		disk: { url: `${EDGE}/tiny7-x86.img`, size: 34_359_738_368, cache: 'tiny7' },
	},
	tiny10: {
		label: 'Windows 10 (Tiny 10)',
		state: `${EDGE}/states/tiny10.vds.br`,
		cpus: 1,
		disk: { url: `${EDGE}/tiny10-x86.img`, size: 4_294_967_296, cache: 'tiny10' },
	},
};

// Edge presets without a published state today (checked 2026-12-11): tiny81, tiny11.
const SKIPPED_WITHOUT_STATE = ['tiny81', 'tiny11'];

const CHUNK_CYCLES = 100_000; // vibeDosWorkerEntry.ts CHUNK_CYCLES
const SETTLE_LIMIT_NS = 100_000_000; // a move must settle within 100 ms of guest time
const OBSERVE_NS = 160_000_000; // keep stepping past the limit to catch late drift
const HOVER_NS = 600_000_000;
const CHUNK_SAFETY = 20_000; // hard cap on chunks per observation window

function parseArgs(argv) {
	const opts = {
		os: null,
		statesDir: '/tmp/vibedos-cache/states',
		cacheDir: '/tmp/vibedos-cache',
		disk: true,
		json: null,
		verbose: false,
	};
	for (let i = 2; i < argv.length; i++) {
		const a = argv[i];
		if (a === '--os') opts.os = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
		else if (a === '--states-dir') opts.statesDir = argv[++i];
		else if (a === '--cache-dir') opts.cacheDir = argv[++i];
		else if (a === '--no-disk') opts.disk = false;
		else if (a === '--json') opts.json = argv[++i];
		else if (a === '--verbose') opts.verbose = true;
		else if (a === '--sync-module') i++;
		else throw new Error(`unknown option ${a}`);
	}
	return opts;
}

class CachedRemoteBlockDevice {
	constructor(disk, cacheDir) {
		this.url = disk.url;
		this.sizeBytes = disk.size;
		this.chunkSize = 262_144;
		this.useParts = Boolean(disk.parts);
		this.readOnly = false;
		this.totalChunks = Math.max(1, Math.ceil(this.sizeBytes / this.chunkSize));
		this.dir = join(cacheDir, disk.cache);
		mkdirSync(this.dir, { recursive: true });
		this.mem = new Map();
		this.cow = new Map();
		this.fetched = 0;
	}

	chunkUrlArgs(index) {
		const start = index * this.chunkSize;
		if (this.useParts) {
			const m = this.url.match(/\.[^.]+$/);
			const ext = m ? m[0] : '';
			let prefix = this.url.slice(0, this.url.length - ext.length);
			if (!prefix.endsWith('/')) prefix += '-';
			return [`${prefix}${start}-${start + this.chunkSize}${ext}`];
		}
		const end = Math.min(this.sizeBytes - 1, start + this.chunkSize - 1);
		return ['-r', `${start}-${end}`, this.url];
	}

	getChunk(index) {
		if (index < 0 || index >= this.totalChunks) return new Uint8Array(this.chunkSize);
		const hit = this.mem.get(index);
		if (hit) return hit;
		const file = join(this.dir, `chunk-${index}.bin`);
		let bytes = null;
		if (existsSync(file)) {
			const b = readFileSync(file);
			if (b.byteLength === this.chunkSize) bytes = b;
		}
		if (bytes === null) {
			const tmp = `${file}.${process.pid}.tmp`;
			try {
				execFileSync(
					'curl',
					['-fsSL', '--retry', '2', '--connect-timeout', '15', '--max-time', '60', '-o', tmp, ...this.chunkUrlArgs(index)],
					{ stdio: ['ignore', 'ignore', 'pipe'] },
				);
				const got = readFileSync(tmp);
				const padded = new Uint8Array(this.chunkSize);
				padded.set(got.subarray(0, Math.min(got.byteLength, this.chunkSize)));
				writeFileSync(tmp, padded);
				renameSync(tmp, file);
				bytes = padded;
				this.fetched++;
			} catch (err) {
				try {
					if (existsSync(tmp)) unlinkSync(tmp);
				} catch {
					// the chunk stays unfetched; a zero chunk is returned below
				}
				bytes = new Uint8Array(this.chunkSize);
			}
		}
		const out = new Uint8Array(this.chunkSize);
		out.set(bytes.subarray(0, this.chunkSize));
		this.mem.set(index, out);
		if (this.mem.size > 256) this.mem.delete(this.mem.keys().next().value);
		return out;
	}

	readSectors(lba, count) {
		const out = new Uint8Array(count * IDE_SECTOR_SIZE);
		for (let i = 0; i < count; i++) {
			const s = lba + i;
			const cow = this.cow.get(s);
			if (cow) {
				out.set(cow, i * IDE_SECTOR_SIZE);
				continue;
			}
			const off = s * IDE_SECTOR_SIZE;
			if (off >= this.sizeBytes) continue;
			const ci = Math.floor(off / this.chunkSize);
			const within = off - ci * this.chunkSize;
			out.set(this.getChunk(ci).subarray(within, within + IDE_SECTOR_SIZE), i * IDE_SECTOR_SIZE);
		}
		return out;
	}

	writeSectors(lba, src) {
		const n = Math.floor(src.byteLength / IDE_SECTOR_SIZE);
		for (let i = 0; i < n; i++) this.cow.set(lba + i, src.slice(i * IDE_SECTOR_SIZE, (i + 1) * IDE_SECTOR_SIZE));
	}

	clearDirtySectors() {
		this.cow.clear();
	}

	exportDirtySectors() {
		return [];
	}

	importDirtySectors() {}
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

function restoreMachine(spec, raw, opts) {
	const summary = inspectVibeDosSnapshot(raw);
	const vm = new VibeDosMachine({
		memoryMb: Math.max(16, Math.ceil(summary.ramSize / (1024 * 1024))),
		cpuCount: spec.cpus,
		nicIrq: spec.nicIrq,
		cpuidMaxBasicLeaf: spec.cpuidMaxBasicLeaf,
	});
	if (opts.disk && spec.disk) {
		vm.attachHda(new CachedRemoteBlockDevice(spec.disk, opts.cacheDir), false);
	}
	vm.restoreState(raw);
	vm.cpu.halted = false;
	vm.setHostDomCursorActive(true);
	return vm;
}

// Mirror of VibeDosWorker.applyMouseInput and the GuestKernelMouseSync parts of
// maybeReportMouseStatus. Keep in step with src/dos/vibeDosWorkerEntry.ts.
class WorkerPointerRoute {
	constructor(machine) {
		this.machine = machine;
		this.sync = new GuestKernelMouseSync();
		this.sync.setHostDomCursorActive(true);
		this.sandboXp = false;
		this.lastX = null;
		this.lastY = null;
		this.lastButtons = 0;
		this.lastAuxEpoch = machine.memory.getAuxReportingEpoch();
		this.lastSerialEpoch = machine.serialMouse.getInitEpoch();
		this.lastW = 0;
		this.lastH = 0;
		this.path = 'none';
		this.hostMs = 0;
	}

	apply(x, y, buttons) {
		const t0 = performance.now();
		this.applyInner(x, y, buttons);
		this.hostMs += performance.now() - t0;
	}

	applyInner(x, y, buttons) {
		const m = this.machine;
		const tx = Math.round(x);
		const ty = Math.round(y);
		const mask = buttons & 0x07;
		const ram = m.memory.ram;
		if (!this.sandboXp && hasSandboXpMouseBuffer(ram)) this.sandboXp = true;
		if (this.sandboXp) {
			this.path = 'sandboxp';
			writeSandboXpMouseCoords(ram, tx, ty);
			if (mask !== this.lastButtons) {
				m.moveMouseDelta(0, 0, mask);
				this.lastButtons = mask;
			}
			this.lastX = tx;
			this.lastY = ty;
			this.report();
			return;
		}
		if (m.vmmouse.isAbsoluteActive() && this.sync.isActive() && this.sync.apply(m, tx, ty, mask)) {
			this.path = `vmmouse+kernel:${this.sync.getTarget()?.kind}`;
			this.lastX = tx;
			this.lastY = ty;
			this.lastButtons = mask;
			this.report();
			return;
		}
		if (m.isAbsoluteMouseActive()) {
			this.path = m.vmmouse.isAbsoluteActive() ? 'vmmouse' : 'usb-tablet';
			if (this.lastX === tx && this.lastY === ty && mask === this.lastButtons) return;
			m.setMouseState(tx, ty, mask);
			this.lastX = tx;
			this.lastY = ty;
			this.lastButtons = mask;
			this.report();
			return;
		}
		if (this.sync.apply(m, tx, ty, mask)) {
			this.path = `kernel:${this.sync.getTarget()?.kind}`;
			this.lastX = tx;
			this.lastY = ty;
			this.lastButtons = mask;
			this.report();
			return;
		}
		this.path = 'relative';
		const screen = m.getScreenSize();
		const auxEpoch = m.memory.getAuxReportingEpoch();
		const serialEpoch = m.serialMouse.getInitEpoch();
		const reinit = auxEpoch !== this.lastAuxEpoch || serialEpoch !== this.lastSerialEpoch;
		const resized = this.lastW !== 0 && (screen.width !== this.lastW || screen.height !== this.lastH);
		this.lastAuxEpoch = auxEpoch;
		this.lastSerialEpoch = serialEpoch;
		this.lastW = screen.width;
		this.lastH = screen.height;
		const first = this.lastX === null || this.lastY === null;
		const notDragging = this.lastButtons === 0;
		const press = mask !== 0 && mask !== this.lastButtons;
		if ((first || reinit || resized) && notDragging) {
			if (press) {
				if (first) {
					m.homeAndSyncMouse(tx, ty, 0);
					m.setMouseState(tx, ty, mask);
				} else {
					m.setMouseState(tx, ty, mask);
				}
			} else if (mask === 0) {
				m.homeAndSyncMouse(tx, ty, 0);
			} else {
				m.setMouseState(tx, ty, mask);
			}
			this.lastX = tx;
			this.lastY = ty;
			this.lastButtons = mask;
			this.report();
			return;
		}
		if (this.lastX === tx && this.lastY === ty && mask === this.lastButtons) return;
		m.setMouseState(tx, ty, mask);
		this.lastX = tx;
		this.lastY = ty;
		this.lastButtons = mask;
		this.report();
	}

	report() {
		const t0 = performance.now();
		const m = this.machine;
		const s = m.getScreenSize();
		if (!this.sync.isActive()) this.sync.detect(m.memory.ram, s.width, s.height);
		this.hostMs += performance.now() - t0;
	}
}

function guestNs(vm) {
	return vm.guestTimeNs;
}

// Runs the guest the way the worker slice loop does, calling the per-slice status report: a slice
// ends when the guest halts (one chunk) or after its cycle budget (taken as 8 chunks here).
function runFor(vm, route, ns, onChunk) {
	const start = guestNs(vm);
	let chunks = 0;
	let sinceReport = 0;
	while (guestNs(vm) - start < ns && chunks < CHUNK_SAFETY) {
		const res = vm.stepFrame(CHUNK_CYCLES);
		chunks++;
		sinceReport++;
		if (res?.halted || sinceReport >= 8) {
			route.report();
			sinceReport = 0;
		}
		if (onChunk && onChunk(guestNs(vm) - start) === true) break;
	}
}

function int32View(ram) {
	return new Int32Array(ram.buffer, ram.byteOffset, ram.byteLength >>> 2);
}

function rd16(ram, off) {
	const v = ram[off] | (ram[off + 1] << 8);
	return v >= 0x8000 ? v - 0x10000 : v;
}

function rd32(ram, off) {
	return ram[off] | (ram[off + 1] << 8) | (ram[off + 2] << 16) | (ram[off + 3] << 24);
}

function wr16(ram, off, v) {
	ram[off] = v & 0xff;
	ram[off + 1] = (v >> 8) & 0xff;
}

function wr32(ram, off, v) {
	ram[off] = v & 0xff;
	ram[off + 1] = (v >>> 8) & 0xff;
	ram[off + 2] = (v >>> 16) & 0xff;
	ram[off + 3] = (v >>> 24) & 0xff;
}

// 16-bit candidates may sit at odd addresses (Win16 USER.EXE ptCursor does), so access is bytewise.
function readPair(ram, cand) {
	if (cand.width === 4) return { x: rd32(ram, cand.addr), y: rd32(ram, cand.addr + 4) };
	return { x: rd16(ram, cand.addr), y: rd16(ram, cand.addr + 2) };
}

function writePair(ram, cand, x, y) {
	if (cand.width === 4) {
		wr32(ram, cand.addr, x);
		wr32(ram, cand.addr + 4, y);
		return;
	}
	wr16(ram, cand.addr, x);
	wr16(ram, cand.addr + 2, y);
}

// Raw relative packet straight into the first listening relative device, bypassing every
// absolute and kernel-RAM path, so the write test exercises the guest's own move handler.
function rawRelativeNudge(vm, dx, dy) {
	// a VMMouse in absolute mode takes PS/2 bytes only as a doorbell; its relative packet is the delta
	if (vm.vmmouse.isAbsoluteActive()) {
		vm.vmmouse.pushRelativePacket(dx, dy, 0);
	} else if (vm.memory.isAuxEnabled() && vm.memory.isAuxReporting()) {
		vm.memory.pushPs2MousePacket(dx, -dy, 0, 127);
	} else if (vm.serialMouse.isListening()) {
		vm.serialMouse.onPointerMove(dx, dy, 0, 127);
	} else if (vm.inPortMouse.isListening()) {
		vm.inPortMouse.onPointerMove(dx, dy, 0);
	} else {
		return false;
	}
	vm.cpu.halted = false;
	return true;
}

// Independent discovery of the guest's own cursor variable: pairs of 16- or 32-bit integers that
// follow three host moves in direction, then a write test that picks the copy every other copy
// follows after one raw relative packet (the guest reads it, adds the delta and redraws).
function discoverGuestCursor(vm, route) {
	const s = vm.getScreenSize();
	const W = s.width;
	const H = s.height;
	const ram = vm.memory.ram;
	const pts = [
		[Math.floor(W * 0.3), Math.floor(H * 0.3)],
		[Math.floor(W * 0.6), Math.floor(H * 0.55)],
		[Math.floor(W * 0.42), Math.floor(H * 0.75)],
	];
	const settle = () => runFor(vm, route, 120_000_000);
	route.apply(pts[0][0], pts[0][1], 0);
	settle();
	const snapA = ram.slice();
	route.apply(pts[1][0], pts[1][1], 0);
	settle();
	const inRange = (x, y) => x >= -2 && x <= W + 2 && y >= -2 && y <= H + 2;
	const cands = [];
	const scan32 = () => {
		const a = int32View(snapA);
		const b = int32View(ram);
		for (let i = 0; i + 1 < a.length; i++) {
			const bx = b[i];
			const ax = a[i];
			if (bx <= ax) continue;
			const by = b[i + 1];
			const ay = a[i + 1];
			if (by <= ay || !inRange(ax, ay) || !inRange(bx, by)) continue;
			cands.push({ addr: i * 4, width: 4, b: { x: bx, y: by } });
		}
	};
	// 16-bit pairs only exist below 16 MiB on Win16 and inside Win9x's shared arena; scan bytewise
	// at every offset because USER.EXE keeps ptCursor at an odd address.
	const scan16 = () => {
		const end = Math.min(ram.length, 64 * 1024 * 1024) - 4;
		for (let off = 0; off < end; off++) {
			if (ram[off] === snapA[off] && ram[off + 1] === snapA[off + 1]) continue;
			const bx = rd16(ram, off);
			const ax = rd16(snapA, off);
			if (bx <= ax) continue;
			const by = rd16(ram, off + 2);
			const ay = rd16(snapA, off + 2);
			if (by <= ay || !inRange(ax, ay) || !inRange(bx, by)) continue;
			cands.push({ addr: off, width: 2, b: { x: bx, y: by } });
		}
	};
	scan32();
	scan16();
	route.apply(pts[2][0], pts[2][1], 0);
	settle();
	const live = cands.filter((c) => {
		const p = readPair(ram, c);
		return p.x < c.b.x && p.y > c.b.y && inRange(p.x, p.y);
	});
	if (live.length === 0) return null;
	// taken before the write test below rewrites candidate copies
	const exact = live.find((c) => {
		const p = readPair(ram, c);
		return p.x === pts[2][0] && p.y === pts[2][1];
	});
	const sample = [...live.filter((c) => c.width === 4).slice(0, 32), ...live.filter((c) => c.width === 2).slice(0, 32)];
	let best = null;
	for (let k = 0; k < sample.length; k++) {
		const c = sample[k];
		const X = Math.floor(W * 0.2) + ((k * 37) % Math.floor(W * 0.5));
		const Y = Math.floor(H * 0.2) + ((k * 23) % Math.floor(H * 0.5));
		writePair(ram, c, X, Y);
		if (!rawRelativeNudge(vm, 1, 0)) break;
		runFor(vm, route, 60_000_000);
		let follow = 0;
		for (const o of sample) {
			const p = readPair(ram, o);
			if (Math.abs(p.x - X) <= 24 && Math.abs(p.y - Y) <= 24) follow++;
		}
		if (!best || follow > best.follow || (follow === best.follow && c.width > best.width)) {
			best = { ...c, follow };
		}
	}
	if (best && best.follow >= 2) return { addr: best.addr, width: best.width, method: 'write-test' };
	// absolute-only guests ignore raw relative packets: take the copy that matched the last host target
	return exact ? { addr: exact.addr, width: exact.width, method: 'exact-match' } : null;
}

// Pixels that changed near the target between the frames before and after a move, relative to
// the target. The first far move of a run becomes the cursor template.
function changedPixelsNear(before, after, tx, ty) {
	if (before.width !== after.width || before.height !== after.height) return [];
	const w = after.width;
	const out = [];
	const x0 = Math.max(0, tx - 8);
	const y0 = Math.max(0, ty - 8);
	const x1 = Math.min(w - 1, tx + 40);
	const y1 = Math.min(after.height - 1, ty + 40);
	for (let y = y0; y <= y1; y++) {
		for (let x = x0; x <= x1; x++) {
			const i = (y * w + x) * 4;
			const a = after.rgba;
			const b = before.rgba;
			if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) {
				out.push({ rx: x - tx, ry: y - ty, rgb: (a[i] << 16) | (a[i + 1] << 8) | a[i + 2] });
			}
		}
	}
	return out;
}

// Template match of the drawn cursor around the target: the shift with the most template pixels
// matching wins, so a black outline over a black background only lowers every score alike.
function drawnCursorShift(template, after, tx, ty) {
	const w = after.width;
	const h = after.height;
	const score = (sx, sy) => {
		let n = 0;
		for (const p of template) {
			const x = tx + p.rx + sx;
			const y = ty + p.ry + sy;
			if (x < 0 || y < 0 || x >= w || y >= h) continue;
			const i = (y * w + x) * 4;
			if (((after.rgba[i] << 16) | (after.rgba[i + 1] << 8) | after.rgba[i + 2]) === p.rgb) n++;
		}
		return n;
	};
	const at0 = score(0, 0);
	let best = { dx: 0, dy: 0, n: at0 };
	for (let sy = -6; sy <= 6; sy++) {
		for (let sx = -6; sx <= 6; sx++) {
			const n = score(sx, sy);
			if (n > best.n) best = { dx: sx, dy: sy, n };
		}
	}
	return { ...best, at0, size: template.length };
}

function snapshotFrame(vm) {
	const f = vm.renderFrame();
	return { width: f.width, height: f.height, rgba: new Uint8Array(f.rgba) };
}

function buildPlan(W, H) {
	const xs = [0, Math.floor(W / 4), Math.floor(W / 2), Math.floor((3 * W) / 4), W - 1];
	const ys = [0, Math.floor(H / 4), Math.floor(H / 2), Math.floor((3 * H) / 4), H - 1];
	const plan = [];
	for (let r = 0; r < ys.length; r++) {
		const row = r % 2 === 0 ? xs : [...xs].reverse();
		for (const x of row) plan.push({ kind: 'grid', x, y: ys[r], buttons: 0 });
	}
	for (const [x, y] of [
		[0, 0],
		[W - 1, H - 1],
		[W - 1, 0],
		[0, H - 1],
		[Math.floor(W / 2), Math.floor(H / 2)],
		[3, H - 2],
		[W - 3, 2],
	]) {
		plan.push({ kind: 'jump', x, y, buttons: 0 });
	}
	const cx = Math.floor(W / 2) - 20;
	const cy = Math.floor(H / 2) - 20;
	for (let i = 1; i <= 12; i++) plan.push({ kind: 'slow', x: cx + i, y: cy, buttons: 0 });
	for (let i = 1; i <= 12; i++) plan.push({ kind: 'slow', x: cx + 12, y: cy + i, buttons: 0 });
	for (let i = 1; i <= 8; i++) plan.push({ kind: 'slow', x: cx + 12 - i, y: cy + 12 - i, buttons: 0 });
	// 120 Hz host burst: intermediate points 4 ms of guest time apart, only the last one settles
	const burst = [];
	const bx0 = Math.floor(W * 0.15);
	const by0 = Math.floor(H * 0.2);
	const bx1 = Math.floor(W * 0.8);
	const by1 = Math.floor(H * 0.7);
	for (let i = 1; i <= 16; i++) {
		burst.push([Math.round(bx0 + ((bx1 - bx0) * i) / 16), Math.round(by0 + ((by1 - by0) * i) / 16)]);
	}
	plan.push({ kind: 'jump', x: bx0, y: by0, buttons: 0 });
	plan.push({ kind: 'burst', path: burst, buttons: 0 });
	// click on the desktop background near the lower middle
	const kx = Math.floor(W * 0.55);
	const ky = Math.floor(H * 0.62);
	plan.push({ kind: 'click', x: kx, y: ky, buttons: 0 });
	plan.push({ kind: 'click', x: kx, y: ky, buttons: 1 });
	plan.push({ kind: 'click', x: kx, y: ky, buttons: 0 });
	// drag a selection rectangle
	plan.push({ kind: 'drag', x: kx - 60, y: ky - 40, buttons: 0 });
	plan.push({ kind: 'drag', x: kx - 60, y: ky - 40, buttons: 1 });
	for (let i = 1; i <= 6; i++) plan.push({ kind: 'drag', x: kx - 60 + i * 15, y: ky - 40 + i * 9, buttons: 1 });
	plan.push({ kind: 'drag', x: kx + 30, y: ky + 14, buttons: 0 });
	plan.push({ kind: 'hover', x: Math.floor(W * 0.25), y: Math.floor(H * 0.4), buttons: 0 });
	return plan;
}

function verifyState(key, spec, opts) {
	const t0 = performance.now();
	const raw = loadStateBytes(spec, opts);
	const result = {
		key,
		label: spec.label,
		points: 0,
		failures: 0,
		maxErr: 0,
		meanSettleMs: 0,
		maxSettleMs: 0,
		fbChecked: 0,
		fbMismatch: 0,
		path: '',
		detect: '',
		auth: '',
		hostMs: 0,
		wallSec: 0,
		failuresList: [],
	};

	// discovery on its own restore so the measured run starts from the pristine state
	{
		const vm = restoreMachine(spec, raw, opts);
		const route = new WorkerPointerRoute(vm);
		runFor(vm, route, 20_000_000);
		const auth = discoverGuestCursor(vm, route);
		if (!auth) {
			result.auth = 'not found';
			result.failures = 1;
			result.failuresList.push('guest cursor variable not found');
			result.wallSec = (performance.now() - t0) / 1000;
			return result;
		}
		result.authCand = auth;
		result.auth = `${auth.width === 4 ? 'i32' : 'i16'}@0x${auth.addr.toString(16)} (${auth.method})`;
	}

	const vm = restoreMachine(spec, raw, opts);
	const route = new WorkerPointerRoute(vm);
	runFor(vm, route, 20_000_000);
	const auth = result.authCand;
	delete result.authCand;
	const screen = vm.getScreenSize();
	const plan = buildPlan(screen.width, screen.height);
	let settleSum = 0;
	let settleCount = 0;
	let template = null;
	let prev = null;

	const record = (label, tx, ty, settleNs, final) => {
		result.points++;
		const err = Math.max(Math.abs(final.x - tx), Math.abs(final.y - ty));
		if (err > result.maxErr) result.maxErr = err;
		const settleMs = settleNs < 0 ? Infinity : settleNs / 1e6;
		if (Number.isFinite(settleMs)) {
			settleSum += settleMs;
			settleCount++;
			if (settleMs > result.maxSettleMs) result.maxSettleMs = settleMs;
		}
		if (err !== 0 || !(settleNs >= 0 && settleNs <= SETTLE_LIMIT_NS)) {
			result.failures++;
			const msg = `${label} -> (${tx},${ty}) got (${final.x},${final.y}) settle=${Number.isFinite(settleMs) ? settleMs.toFixed(1) + 'ms' : 'never'}`;
			result.failuresList.push(msg);
			if (opts.verbose) console.log(`    FAIL ${key} ${msg}`);
		}
	};

	// steps until the guest cursor equals the target and stays there for the rest of the window
	const observe = (tx, ty, windowNs) => {
		let settledAt = -1;
		let p = readPair(vm.memory.ram, auth);
		if (p.x === tx && p.y === ty) settledAt = 0;
		runFor(vm, route, windowNs, (elapsed) => {
			p = readPair(vm.memory.ram, auth);
			if (p.x === tx && p.y === ty) {
				if (settledAt < 0) settledAt = elapsed;
			} else {
				settledAt = -1;
			}
		});
		return { settledAt, final: readPair(vm.memory.ram, auth) };
	};

	for (const step of plan) {
		if (step.kind === 'burst') {
			for (let i = 0; i < step.path.length - 1; i++) {
				route.apply(step.path[i][0], step.path[i][1], step.buttons);
				runFor(vm, route, 4_000_000);
			}
			const [tx, ty] = step.path[step.path.length - 1];
			route.apply(tx, ty, step.buttons);
			const o = observe(tx, ty, OBSERVE_NS);
			record('burst', tx, ty, o.settledAt, o.final);
			prev = [tx, ty];
			continue;
		}
		const before = snapshotFrame(vm);
		route.apply(step.x, step.y, step.buttons);
		const o = observe(step.x, step.y, step.kind === 'hover' ? HOVER_NS : OBSERVE_NS);
		record(step.kind, step.x, step.y, o.settledAt, o.final);
		const far = prev === null || Math.abs(prev[0] - step.x) > 48 || Math.abs(prev[1] - step.y) > 48;
		if (far && step.buttons === 0 && step.x < screen.width - 40 && step.y < screen.height - 40) {
			const after = snapshotFrame(vm);
			if (template === null) {
				const px = changedPixelsNear(before, after, step.x, step.y);
				if (px.length >= 8) template = px;
			} else {
				const m = drawnCursorShift(template, after, step.x, step.y);
				result.fbChecked++;
				if (m.dx !== 0 || m.dy !== 0) {
					result.fbMismatch++;
					if (opts.verbose) {
						console.log(`    FB ${key} (${step.x},${step.y}) drawn cursor best at shift (${m.dx},${m.dy}) ${m.n}/${m.size} vs ${m.at0} at target`);
					}
				}
			}
		}
		prev = [step.x, step.y];
	}

	result.meanSettleMs = settleCount > 0 ? settleSum / settleCount : 0;
	result.path = route.path;
	const target = route.sync.getTarget();
	result.detect = target ? `${target.kind}@0x${target.addr.toString(16)}` : 'none';
	result.hostMs = route.hostMs;
	result.wallSec = (performance.now() - t0) / 1000;
	return result;
}

function printTable(results) {
	const head = ['state', 'points', 'failures', 'max err px', 'mean settle ms', 'max settle ms', 'fb checked/mismatch', 'path', 'guest cursor var', 'host ms'];
	const rows = results.map((r) => [
		r.label,
		String(r.points),
		String(r.failures),
		String(r.maxErr),
		r.meanSettleMs.toFixed(2),
		r.maxSettleMs.toFixed(2),
		`${r.fbChecked}/${r.fbMismatch}`,
		r.path,
		r.auth,
		r.hostMs.toFixed(0),
	]);
	const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
	const line = (cells) => '| ' + cells.map((c, i) => c.padEnd(widths[i])).join(' | ') + ' |';
	console.log(line(head));
	console.log('|' + widths.map((w) => '-'.repeat(w + 2)).join('|') + '|');
	for (const r of rows) console.log(line(r));
}

function main() {
	const opts = parseArgs(process.argv);
	const keys = opts.os ?? Object.keys(STATES);
	const results = [];
	for (const key of keys) {
		const spec = STATES[key];
		if (!spec) {
			if (SKIPPED_WITHOUT_STATE.includes(key)) {
				console.log(`[${key}] skipped: no published state`);
				continue;
			}
			throw new Error(`unknown state ${key}; valid: ${Object.keys(STATES).join(', ')}`);
		}
		console.log(`[${key}] ${spec.label}`);
		const r = verifyState(key, spec, opts);
		console.log(
			`[${key}] points=${r.points} failures=${r.failures} maxErr=${r.maxErr} meanSettle=${r.meanSettleMs.toFixed(2)}ms ` +
				`path=${r.path} detect=${r.detect} auth=${r.auth} wall=${r.wallSec.toFixed(1)}s`,
		);
		if (!opts.verbose) {
			for (const f of r.failuresList.slice(0, 6)) console.log(`    ${f}`);
		}
		results.push(r);
	}
	console.log('');
	printTable(results);
	if (opts.json) {
		writeFileSync(opts.json, JSON.stringify(results, null, '\t'));
	}
	const failed = results.reduce((n, r) => n + r.failures, 0);
	process.exitCode = failed === 0 ? 0 : 1;
}

main();
