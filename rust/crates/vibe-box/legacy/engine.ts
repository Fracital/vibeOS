// vibebox --engine=legacy: the entry module V8 loads inside vibebox. It wraps the TypeScript
// vibeDOS machine (src/dos/vibeDos.ts) in a small API that rust/crates/vibe-box/src/legacy.rs
// calls once per step, so the hot loop (stepFrame chunks) stays inside V8 and crosses into
// Rust only for the clock. legacy/bundle.mjs bundles this file and src/dos into one ES module.
//
// Host functions come from vibebox on globalThis.__vibebox (see legacy.rs):
//   now() ms clock, print(text), packLoad(url) -> decompressed Uint8Array | null

import { CatalogExtentBlockDevice, parseCatalogExtentMap } from '../../../../src/dos/catalogExtentBlockDevice';
import { VibeDosMachine, inspectVibeDosSnapshot } from '../../../../src/dos/vibeDos';

interface VibeboxHost {
	now(): number;
	print(text: string): void;
	packLoad(url: string): Uint8Array | null;
}

const host = (globalThis as unknown as { __vibebox: VibeboxHost }).__vibebox;

// stepFrame chunks match vibeDosWorkerEntry.ts CHUNK_CYCLES
const CHUNK = 100_000;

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

// logs each guest kernel HLE call (src/dos/guestKernelHle.ts) whose trap name matches a filter,
// with its stack or register arguments, by wrapping the call context's bind on this instance;
// tracing turns the HLE layer on, since it is off by default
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
		guestKernelHle: traceFilters.length > 0,
	});
	if (traceFilters.length > 0) installTrace(vm);
	for (const [drive, bytes] of pendingDisks) vm.attachDiskImage(drive, bytes, false);
	if (pendingHda) vm.attachHda(pendingHda, false);
	vm.restoreState(raw);
	totalExecuted = 0;
	return JSON.stringify(summary);
}

// installed HLE traps and their call counts, for --trace-dll summaries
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
		const chunk = budget > 0 ? Math.min(CHUNK, budget - executed) : CHUNK;
		const r = m.stepFrame(chunk);
		executed += r.executed;
		lastHalted = r.halted;
		if (r.terminated) break;
		if (r.executed === 0) executed += chunk;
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

export function mouseAbs(x: number, y: number, buttons: number): void {
	machine().setMouseState(x, y, buttons);
}

export function mouseRel(dx: number, dy: number, buttons: number): void {
	machine().moveMouseDelta(dx, dy, buttons);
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

export function videoDirty(): boolean {
	return machine().isVideoDirty();
}

// CPU state for --diff and breakpoints: eip, then eax ecx edx ebx esp ebp esi edi, then the
// six segment selectors (es cs ss ds fs gs), the order legacy.rs reads
export function cpuState(): number[] {
	const c = machine().cpu;
	const out: number[] = [c.eip >>> 0];
	for (let i = 0; i < 8; i++) out.push(c.regs[i] >>> 0);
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
