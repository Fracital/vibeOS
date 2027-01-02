// vibebox --engine=legacy: the entry module V8 loads inside vibebox. It wraps the TypeScript
// vibeDOS machine (src/dos/vibeDos.ts) in a small API that rust/crates/vibe-box/src/legacy.rs
// calls once per step, so the hot loop (stepFrame chunks) stays inside V8 and crosses into
// Rust only for the clock. legacy/bundle.mjs bundles this file and src/dos into one ES module.
//
// Host functions come from vibebox on globalThis.__vibebox (see legacy.rs):
//   now() ms clock, print(text), packLoad(url) -> decompressed Uint8Array | null

import { CatalogExtentBlockDevice, parseCatalogExtentMap } from '../../../../src/dos/catalogExtentBlockDevice';
import { GuestKernelMouseSync, hasSandboXpMouseBuffer, writeSandboXpMouseCoords } from '../../../../src/dos/guestMouseSync';
import { VibeDosMachine, inspectVibeDosSnapshot } from '../../../../src/dos/vibeDos';
import { Win30DisplayResizer } from '../../../../src/dos/win30DisplayResize';

interface VibeboxHost {
	now(): number;
	print(text: string): void;
	packLoad(url: string): Uint8Array | null;
}

const host = (globalThis as unknown as { __vibebox: VibeboxHost }).__vibebox;

// Embedded V8 has no Web API globals; polyfill atob/btoa for simdFp.ts (RCP/RSQRT lookup tables) and ahci.ts.
if (typeof globalThis.atob !== 'function') {
	const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
	const REV = new Int16Array(128).fill(-1);
	for (let i = 0; i < B64.length; i++) REV[B64.charCodeAt(i)] = i;
	globalThis.atob = (input: string): string => {
		const s = input.replace(/[\t\n\f\r ]+/g, '');
		let out = '';
		for (let i = 0; i < s.length; i += 4) {
			const c0 = REV[s.charCodeAt(i) & 127];
			const c1 = REV[s.charCodeAt(i + 1) & 127];
			const ch2 = s.charCodeAt(i + 2);
			const ch3 = s.charCodeAt(i + 3);
			const c2 = ch2 === 61 || Number.isNaN(ch2) ? 0 : REV[ch2 & 127];
			const c3 = ch3 === 61 || Number.isNaN(ch3) ? 0 : REV[ch3 & 127];
			const n = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
			out += String.fromCharCode((n >>> 16) & 255);
			if (ch2 !== 61 && !Number.isNaN(ch2)) out += String.fromCharCode((n >>> 8) & 255);
			if (ch3 !== 61 && !Number.isNaN(ch3)) out += String.fromCharCode(n & 255);
		}
		return out;
	};
}
if (typeof globalThis.btoa !== 'function') {
	const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
	globalThis.btoa = (input: string): string => {
		let out = '';
		for (let i = 0; i < input.length; i += 3) {
			const a = input.charCodeAt(i) & 255;
			const hasB = i + 1 < input.length;
			const hasC = i + 2 < input.length;
			const b = hasB ? input.charCodeAt(i + 1) & 255 : 0;
			const c = hasC ? input.charCodeAt(i + 2) & 255 : 0;
			const n = (a << 16) | (b << 8) | c;
			out += B64[(n >>> 18) & 63] + B64[(n >>> 12) & 63] + (hasB ? B64[(n >>> 6) & 63] : '=') + (hasC ? B64[n & 63] : '=');
		}
		return out;
	};
}

// stepFrame chunks match vibeDosWorkerEntry.ts CHUNK_CYCLES
const CHUNK = 100_000;
const DEADLINE_CHUNK = 20_000;

let vm: VibeDosMachine | null = null;
let frameBuf: Uint8Array | null = null;
let lastHalted = false;
let totalExecuted = 0;
const pendingDisks: Array<[number, Uint8Array]> = [];
let pendingHda: CatalogExtentBlockDevice | null = null;
let traceFilters: string[] = [];
let traceCount = 0;

function machine(): VibeDosMachine {
	if (vm == null) throw new Error('no machine: restore a snapshot first');
	return vm;
}

export function attachDisk(drive: number, bytes: Uint8Array): void {
	pendingDisks.push([drive, bytes]);
}

// a streamed hard disk (.vext extent map); packs load synchronously through host.packLoad,
// which reads the shared pack cache and decompresses brotli in Rust, so the URLs handed to
// the device drop their .br suffix to keep it from decoding a second time in JS
export function attachExtentHda(mapBytes: Uint8Array): number {
	const map = parseCatalogExtentMap(mapBytes);
	const original = map.packUrls.slice();
	map.packUrls = map.packUrls.map((u) => u.replace(/\.br$/, ''));
	pendingHda = new CatalogExtentBlockDevice(map, {
		readOnly: false,
		syncPackLoader: (packId) => host.packLoad(original[packId]),
	});
	return original.length;
}

// --trace-dll: names (case-insensitive substrings of a trap's 'module.dll!Export' key) to log
export function setTrace(filters: string): void {
	traceFilters = filters
		.split(',')
		.map((f) => f.trim().toLowerCase())
		.filter((f) => f.length > 0);
}

// logs each guest kernel HRT call (src/dos/guestKernelHle.ts) whose trap name matches a filter,
// with its stack or register arguments, by wrapping the call context's bind on this instance;
// tracing turns the HRT layer on, since it is off by default
function installTrace(m: VibeDosMachine): void {
	const traps = m.guestKernelHle.traps as unknown as {
		ctx: { bind(cpu: unknown, trap: { spec: { name: string; argCount: number } }): { arg(i: number): bigint } };
	};
	const ctx = traps.ctx;
	const bind = ctx.bind;
	ctx.bind = function (cpu, trap) {
		const bound = bind.call(this, cpu, trap);
		const name = trap.spec.name;
		const lower = name.toLowerCase();
		if (traceFilters.some((f) => lower.includes(f))) {
			const args: string[] = [];
			for (let i = 0; i < trap.spec.argCount; i++) args.push('0x' + bound.arg(i).toString(16));
			traceCount++;
			host.print(`hle #${traceCount} ${name}(${args.join(', ')})`);
		}
		return bound;
	};
}

export function restore(raw: Uint8Array, cpus: number): string {
	const summary = inspectVibeDosSnapshot(raw);
	vm = new VibeDosMachine({
		memoryMb: Math.max(16, Math.ceil(summary.ramSize / (1024 * 1024))),
		cpuCount: cpus,
		guestKernelHle: true,
	});
	if (traceFilters.length > 0) installTrace(vm);
	for (const [drive, bytes] of pendingDisks) vm.attachDiskImage(drive, bytes, false);
	if (pendingHda) vm.attachHda(pendingHda, false);
	vm.restoreState(raw);
	mouseSync.reset();
	win30DisplayResizer.reset();
	win30DisplayResizer.onRestore(vm);
	sandboXpMouse = false;
	lastX = lastY = null;
	lastButtons = 0;
	totalExecuted = 0;
	return JSON.stringify(summary);
}

// Cold-boots the attached disk image (floppy or streamed hard disk) without a saved snapshot.
export function bootCold(memoryMb: number, cpus: number): string {
	const mem = Math.max(16, Math.round(memoryMb || 256));
	vm = new VibeDosMachine({
		memoryMb: mem,
		cpuCount: Math.max(1, Math.round(cpus || 1)),
		guestKernelHle: true,
	});
	if (traceFilters.length > 0) installTrace(vm);
	for (const [drive, bytes] of pendingDisks) vm.attachDiskImage(drive, bytes, false);
	if (pendingHda) vm.attachHda(pendingHda, false);

	const floppy = pendingDisks.find(([d]) => d === 0x00);
	const hdd = pendingDisks.find(([d]) => d === 0x80);
	let booted = false;
	if (pendingHda) {
		booted = vm.bootDiskImage(pendingHda, 0x80);
	} else if (hdd) {
		booted = vm.bootDiskImage(hdd[1], 0x80);
	} else if (floppy) {
		booted = vm.bootDiskImage(floppy[1], 0x00);
	} else if (pendingDisks.length > 0) {
		const [drive, bytes] = pendingDisks[0];
		booted = vm.bootDiskImage(bytes, drive);
	} else {
		throw new Error('cold boot needs at least one disk image (--disk or --vext)');
	}
	if (!booted) {
		throw new Error('cold boot failed: attached disk has no bootable sector (0x55AA)');
	}
	mouseSync.reset();
	win30DisplayResizer.reset();
	sandboXpMouse = false;
	lastX = lastY = null;
	lastButtons = 0;
	totalExecuted = 0;
	return JSON.stringify({ ramSize: mem * 1024 * 1024, cold: true });
}

// installed HRT traps and their call counts, for --trace-dll summaries
export function hleStats(): string {
	const traps = machine().guestKernelHle.traps.installed;
	return traps
		.filter((t) => t.stats.calls > 0)
		.map((t) => `${t.spec.name} ${t.stats.calls}`)
		.join('\n');
}

export function save(): Uint8Array {
	return machine().saveState();
}

// runs `budget` instructions (or until `deadlineMs` on host.now() when budget is 0); returns
// the executed count. A halted guest advances its timers inside stepFrame, so idle chunks
// count as their full budget, the same as legacy/run.mjs.
export function run(budget: number, deadlineMs: number): number {
	const m = machine();
	let executed = 0;
	while (budget > 0 ? executed < budget : host.now() < deadlineMs) {
		// deadline runs take smaller chunks so a 60 Hz frame does not overrun its slot
		const chunk = budget > 0 ? Math.min(CHUNK, budget - executed) : DEADLINE_CHUNK;
		const r = m.stepFrame(chunk);
		executed += r.executed;
		lastHalted = r.halted;
		if (r.terminated) break;
		if (budget > 0) {
			if (r.executed === 0) executed += chunk;
			else if (r.halted && r.executed < chunk) executed += chunk - r.executed;
		} else if (r.halted) {
			// Yield to Rust run_until so halted deadline runs sleep instead of warping timers at 100% CPU.
			break;
		}
	}
	totalExecuted += executed;
	return executed;
}

export function halted(): boolean {
	return lastHalted;
}

export function key(code: number): void {
	machine().injectHardwareScancode(code);
}

// host pointer state, the same bookkeeping as applyMouseInput in src/dos/vibeDosWorkerEntry.ts
const mouseSync = new GuestKernelMouseSync();
const win30DisplayResizer = new Win30DisplayResizer();
let sandboXpMouse = false;
let lastX: number | null = null;
let lastY: number | null = null;
let lastButtons = 0;
let lastAuxEpoch = -1;
let lastSerialEpoch = -1;
let lastScreenW = 0;
let lastScreenH = 0;

// an absolute host pointer position in guest pixels; follows the worker's order: SandboXP RAM
// driver, absolute hardware pointers (VMMouse, USB tablet), the direct kernel cursor sync for
// Windows 1.01 to XP, then the relative PS/2 or serial mouse with corner homing on first sync
export function mouseAbs(x: number, y: number, buttons: number): void {
	const m = machine();
	const tx = Math.round(x);
	const ty = Math.round(y);
	const mask = buttons & 0x07;
	const done = () => {
		lastX = tx;
		lastY = ty;
		lastButtons = mask;
	};
	const ram = m.memory.ram;
	if (!sandboXpMouse && hasSandboXpMouseBuffer(ram)) sandboXpMouse = true;
	if (sandboXpMouse) {
		writeSandboXpMouseCoords(ram, tx, ty);
		if (mask !== lastButtons) m.moveMouseDelta(0, 0, mask);
		done();
		return;
	}
	if (m.vmmouse.isAbsoluteActive() && mouseSync.isActive() && mouseSync.apply(m, tx, ty, mask)) {
		done();
		return;
	}
	if (m.isAbsoluteMouseActive()) {
		if (lastX === tx && lastY === ty && mask === lastButtons) return;
		m.setMouseState(tx, ty, mask);
		done();
		return;
	}
	if (mouseSync.apply(m, tx, ty, mask)) {
		done();
		return;
	}
	const screen = m.getScreenSize();
	const auxEpoch = m.memory.getAuxReportingEpoch();
	const serialEpoch = m.serialMouse.getInitEpoch();
	const reinit = auxEpoch !== lastAuxEpoch || serialEpoch !== lastSerialEpoch;
	const resized = lastScreenW !== 0 && (screen.width !== lastScreenW || screen.height !== lastScreenH);
	lastAuxEpoch = auxEpoch;
	lastSerialEpoch = serialEpoch;
	lastScreenW = screen.width;
	lastScreenH = screen.height;
	const first = lastX === null || lastY === null;
	if ((first || reinit || resized) && lastButtons === 0) {
		const press = mask !== 0 && mask !== lastButtons;
		if (press && first) {
			m.homeAndSyncMouse(tx, ty, 0);
			m.setMouseState(tx, ty, mask);
		} else if (mask === 0) {
			m.homeAndSyncMouse(tx, ty, 0);
		} else {
			m.setMouseState(tx, ty, mask);
		}
		done();
		return;
	}
	if (lastX === tx && lastY === ty && mask === lastButtons) return;
	m.setMouseState(tx, ty, mask);
	done();
}

export function mouseRel(dx: number, dy: number, buttons: number): void {
	const m = machine();
	m.moveMouseDelta(dx, dy, buttons & 0x07);
	mouseSync.syncButtons(buttons & 0x07);
	lastX = m.bios.mouse.x;
	lastY = m.bios.mouse.y;
	lastButtons = buttons & 0x07;
}

// renders into one reused buffer; legacy.rs copies the pixels out of its backing store
export function frame(): Uint8Array {
	const m = machine();
	const size = m.getScreenSize();
	const need = size.width * size.height * 4;
	if (frameBuf == null || frameBuf.length < need) frameBuf = new Uint8Array(need);
	const f = m.renderFrame(frameBuf);
	frameWidth = f.width;
	frameHeight = f.height;
	return f.rgba as unknown as Uint8Array;
}

let frameWidth = 0;
let frameHeight = 0;

export function frameSize(): number[] {
	return [frameWidth, frameHeight];
}

export function requestDisplayResize(width: number, height: number): number[] {
	const m = machine();
	m.requestDisplayResize(width, height);
	if (win30DisplayResizer.tryResize(m, width, height)) {
		mouseSync.reset();
		const next = m.getScreenSize();
		mouseSync.detect(m.memory.ram, next.width, next.height, false, false);
		lastScreenW = next.width;
		lastScreenH = next.height;
		return [next.width, next.height];
	}
	const sz = m.getScreenSize();
	return [sz.width, sz.height];
}

export function videoDirty(): boolean {
	return machine().isVideoDirty();
}

// CPU state for --diff and breakpoints: exact 64-bit eip + 8 GPRs split into (lo, hi) u32
// pairs (avoiding IEEE-754 double rounding of low bits on 64-bit BigInts), then the six segment
// selectors (es cs ss ds fs gs), matching legacy.rs.
export function cpuState(): number[] {
	const c = machine().cpu;
	const long64 = c.isLongMode64();
	const out: number[] = [];
	const push64 = (v: bigint): void => {
		out.push(Number(v & 0xffffffffn));
		out.push(Number((v >> 32n) & 0xffffffffn));
	};
	if (long64) {
		push64(c.x64.rip);
		for (let i = 0; i < 8; i++) push64(c.x64.regs[i]);
	} else {
		out.push(c.eip >>> 0, 0);
		for (let i = 0; i < 8; i++) out.push(c.regs[i] >>> 0, 0);
	}
	for (let i = 0; i < 6; i++) out.push(c.sregs[i] & 0xffff);
	return out;
}

// the text screen as lines, like Machine::text_screen in vibe-dev; empty in graphics modes
export function textScreen(): string {
	const m = machine();
	if (m.svga.isEnabled() || !m.vga.isTextMode()) return '';
	const ram = m.memory.ram;
	const cols = m.vga.textCols;
	const rows = m.vga.textRows;
	let s = '';
	for (let r = 0; r < rows; r++) {
		let line = '';
		for (let c = 0; c < cols; c++) {
			const ch = ram[0xb8000 + (r * cols + c) * 2];
			line += ch >= 0x20 && ch < 0x7f ? String.fromCharCode(ch) : ' ';
		}
		s += line.trimEnd() + '\n';
	}
	return s;
}

export function totals(): number {
	return totalExecuted;
}

host.print('');
