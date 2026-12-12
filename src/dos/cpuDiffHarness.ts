// headless differential test entry for the TypeScript CPUs (cpu16.ts, x64.ts and their wasm JITs).
// rust/crates/vibe-cpu-diff drives it: one JSON case per stdin line, one JSON result per stdout line.
// run: node --experimental-transform-types src/dos/cpuDiffHarness.ts
//
// case:   { id, eng: 'x64'|'c16', mode: 64|32|16, jit: 0|1, n, rip, fl, g: [hex], fsb?, gsb?,
//           x?: hex (16 or 32 bytes per register), mx?: hex, f?: { cw, sw, tw, st: [hex f64] },
//           mm?: hex (MM0..MM7, 8 bytes each, cpu16 only),
//           p: [{ a: hex page address, s: seed, w?: [[offset, hex bytes]] }], cmp: 'vfm' subset }
// result: { id, s: [state after each instruction], err?, jit? }
//         state = { rip, fl, g, sg, x?, mx?, f?, mm?, m: [[hex addr, hex bytes]], e?: fault vector }
// the page content generator (mulberry32) and the address layout must match vibe-cpu-diff.

import { registerHooks } from 'node:module';
import { createInterface } from 'node:readline';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { DosMemory } = await import('./memory.ts');
const { Cpu16 } = await import('./cpu16.ts');
const x64mod = await import('./x64.ts');
const x87mod = await import('./x87Mmx.ts');

type Cpu16T = InstanceType<typeof Cpu16>;
type X64T = InstanceType<typeof x64mod.X64Engine>;
type PhysT = InstanceType<typeof x64mod.SimplePhysMemory>;

interface PageSpec {
	a: string;
	s: number;
	w?: [number, string][];
}

interface FpuSpec {
	cw: number;
	sw: number;
	tw: number;
	st: string[];
}

interface CaseSpec {
	id: number;
	eng: 'x64' | 'c16';
	mode: 64 | 32 | 16;
	jit: number;
	n: number;
	rip: string;
	fl: string;
	g: string[];
	fsb?: string;
	gsb?: string;
	x?: string;
	mx?: string;
	f?: FpuSpec;
	mm?: string;
	p: PageSpec[];
	cmp?: string;
}

interface StateOut {
	rip: string;
	fl: string;
	g: string[];
	sg: number[];
	x?: string;
	mx?: string;
	f?: { cw: number; sw: number; tw: number; st: string[] };
	mm?: string;
	m: [string, string][];
	e?: number;
	msg?: string;
}

// layout shared with vibe-cpu-diff (src/layout.rs)
const SEG16_BASE = 0x00020000;
const FS32_BASE = 0x7FFD0000;
const GDT_LINEAR = 0xFFFFE000;
const LDT_LINEAR = 0xFFFFD000;
const SEL_CODE32 = 0x23;
const SEL_DATA = 0x2B;
const SEL_CODE64 = 0x33;
const SEL_LDT_CODE16 = 0x07;
const SEL_LDT_DATA16 = 0x0F;
const SEL_LDT_FS32 = 0x17;

function mulberryFill(seed: number, out: Uint8Array): void {
	let a = seed >>> 0;
	for (let i = 0; i < out.length; i += 4) {
		a = (a + 0x6D2B79F5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		const v = (t ^ (t >>> 14)) >>> 0;
		out[i] = v & 0xFF;
		out[i + 1] = (v >>> 8) & 0xFF;
		out[i + 2] = (v >>> 16) & 0xFF;
		out[i + 3] = (v >>> 24) & 0xFF;
	}
}

function hexToBytes(h: string): Uint8Array {
	const out = new Uint8Array(h.length >>> 1);
	for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
	return out;
}

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

function bytesToHex(b: Uint8Array): string {
	let s = '';
	for (let i = 0; i < b.length; i++) s += HEX[b[i]];
	return s;
}

function pageBytes(p: PageSpec): Uint8Array {
	const buf = new Uint8Array(4096);
	mulberryFill(p.s, buf);
	for (const [off, hex] of p.w ?? []) buf.set(hexToBytes(hex), off);
	return buf;
}

// a mapped case page: its linear address and where it lives in emulator physical memory
interface Mapped {
	lin: bigint;
	phys: number;
	prev: Uint8Array;
}

// diff every mapped page against its previous snapshot; runs of changed bytes become [addr, hex]
function diffPages(ram: Uint8Array, mapped: Mapped[]): [string, string][] {
	const out: [string, string][] = [];
	for (const mp of mapped) {
		const cur = ram.subarray(mp.phys, mp.phys + 4096);
		let i = 0;
		while (i < 4096) {
			if (cur[i] === mp.prev[i]) {
				i++;
				continue;
			}
			const start = i;
			while (i < 4096 && cur[i] !== mp.prev[i]) i++;
			out.push([(mp.lin + BigInt(start)).toString(16), bytesToHex(cur.subarray(start, i))]);
		}
		mp.prev.set(cur);
	}
	return out;
}

function f64HexToNumber(h: string): number {
	const dv = new DataView(new ArrayBuffer(8));
	dv.setBigUint64(0, BigInt('0x' + h), false);
	return dv.getFloat64(0, false);
}

// big-endian hex of an 80-bit register image (the x87 unit keeps NaN payloads and
// loaded images that a double cannot hold)
function f80Hex(b: Uint8Array): string {
	let s = '';
	for (let i = 9; i >= 0; i--) s += HEX[b[i]];
	return s;
}

type X87Unit = InstanceType<typeof x87mod.X87MmxUnit>;

// the x87 input state: ST(i) as doubles, the abridged tag byte expanded to tag classes
function loadX87(x87: X87Unit, c: CaseSpec): void {
	x87.reset();
	if (c.f) {
		x87.cw = c.f.cw;
		x87.setStatusWord(c.f.sw);
		for (let i = 0; i < 8; i++) x87.st[(x87.top + i) & 7] = f64HexToNumber(c.f.st[i]);
		let tw = 0;
		for (let p = 0; p < 8; p++) {
			const v = x87.st[p];
			const cls = (c.f.tw & (1 << p)) === 0 ? 3 : v === 0 ? 1 : Number.isFinite(v) ? 0 : 2;
			tw |= cls << (p * 2);
		}
		x87.tw = tw;
	}
	if (c.mm) x87.mmBytes.set(hexToBytes(c.mm));
}

function snapX87(x87: X87Unit): NonNullable<StateOut['f']> {
	let ftw = 0;
	for (let p = 0; p < 8; p++) if (x87.getTag(p) !== 3) ftw |= 1 << p;
	const sts: string[] = [];
	for (let i = 0; i < 8; i++) sts.push(f80Hex(x87.stBytes80(i)));
	return { cw: x87.cw & 0xFFFF, sw: x87.getStatusWord() & 0xFFFF, tw: ftw, st: sts };
}

class HarnessFault extends Error {
	constructor(readonly vector: number) {
		super(`fault ${vector}`);
	}
}

// ---------------------------------------------------------------- cpu16 (16 and 32-bit modes)

const C16_PD = 0x200000;
const C16_PT_BASE = 0x201000;
const C16_FRAME_BASE = 0x300000;

class Cpu16Runner {
	readonly mem = new DosMemory({ memoryMb: 16 });
	readonly cpu: Cpu16T;
	fault: number | null = null;
	private ptNext = C16_PT_BASE;
	private frameNext = C16_FRAME_BASE;
	private readonly usedPts = new Map<number, number>();
	private readonly ram: Uint8Array;

	constructor() {
		this.cpu = new Cpu16(this.mem);
		this.ram = this.mem.ram;
		this.mem.picMaster.imr = 0xFF;
		this.mem.picSlave.imr = 0xFF;
		const self = this;
		const cpuAny = this.cpu as unknown as Record<string, unknown>;

		// record faults instead of dispatching them through an IDT the harness does not build
		cpuAny.raiseException = function (err: { vector: number }, faultEip: number): void {
			self.cpu.eip = faultEip >>> 0;
			self.fault = err.vector;
			self.cpu.halted = true;
		};
		cpuAny.softwareInterrupt = function (vec: number): void {
			self.fault = 0x100 | vec;
			self.cpu.halted = true;
		};
	}

	private mapPage(lin: number, phys: number, user: boolean): void {
		const pdi = lin >>> 22;
		const pti = (lin >>> 12) & 0x3FF;
		let pt = this.usedPts.get(pdi);
		if (pt === undefined) {
			pt = this.ptNext;
			this.ptNext += 0x1000;
			this.ram.fill(0, pt, pt + 0x1000);
			this.usedPts.set(pdi, pt);
			this.mem.write32(C16_PD + pdi * 4, pt | 0x07);
		}
		this.mem.write32(pt + pti * 4, (phys | (user ? 0x07 : 0x03)) >>> 0);
	}

	private allocFrame(): number {
		const f = this.frameNext;
		this.frameNext += 0x1000;
		return f;
	}

	private writeDesc(addr: number, base: number, limit: number, access: number, flags: number): void {
		this.mem.write16(addr, limit & 0xFFFF);
		this.mem.write16(addr + 2, base & 0xFFFF);
		this.mem.write8(addr + 4, (base >>> 16) & 0xFF);
		this.mem.write8(addr + 5, access);
		this.mem.write8(addr + 6, ((flags & 0xF) << 4) | ((limit >>> 16) & 0xF));
		this.mem.write8(addr + 7, (base >>> 24) & 0xFF);
	}

	private seg(selector: number, base: number, limit: number, access: number, is32: boolean, gran: number) {
		return {
			selector,
			base: base >>> 0,
			limit: limit >>> 0,
			access,
			granularity: gran,
			is32,
			isLong: false,
			dpl: (access >>> 5) & 3,
			present: true,
			type: access & 0xF,
		};
	}

	run(c: CaseSpec): { states: StateOut[]; jitIns?: number } {
		const cpu = this.cpu;
		this.ram.fill(0, C16_PD, C16_PD + 0x1000);
		this.usedPts.clear();
		this.ptNext = C16_PT_BASE;
		this.frameNext = C16_FRAME_BASE;

		// descriptor tables mirror what Linux gives a 64-bit process (GDT) plus the LDT that
		// vibe-cpu-diff installs in its reference child with modify_ldt
		const gdtFrame = this.allocFrame();
		const ldtFrame = this.allocFrame();
		this.ram.fill(0, gdtFrame, gdtFrame + 0x2000);
		this.writeDesc(gdtFrame + 0x20, 0, 0xFFFFF, 0xFB, 0xC);
		this.writeDesc(gdtFrame + 0x28, 0, 0xFFFFF, 0xF3, 0xC);
		this.writeDesc(gdtFrame + 0x30, 0, 0xFFFFF, 0xFB, 0xA);
		this.writeDesc(ldtFrame + 0x00, SEG16_BASE, 0xFFFF, 0xFB, 0x0);
		this.writeDesc(ldtFrame + 0x08, SEG16_BASE, 0xFFFF, 0xF3, 0x0);
		this.writeDesc(ldtFrame + 0x10, FS32_BASE, 0xFFFF, 0xF3, 0x4);
		this.mapPage(GDT_LINEAR, gdtFrame, false);
		this.mapPage(LDT_LINEAR, ldtFrame, false);

		const mapped: Mapped[] = [];
		for (const p of c.p) {
			const lin = Number(BigInt('0x' + p.a));
			const frame = this.allocFrame();
			const bytes = pageBytes(p);
			this.ram.set(bytes, frame);
			this.mapPage(lin, frame, true);
			mapped.push({ lin: BigInt(lin), phys: frame, prev: bytes });
		}

		// CR4.OSFXSR, OSXMMEXCPT and OSXSAVE with x87, SSE and AVX enabled in XCR0, as Linux runs a process
		cpu.cr4 = (1 << 9) | (1 << 10) | (1 << 18);
		cpu.xsaveState.xcr0 = 7n;
		cpu.cr3 = C16_PD;
		cpu.cr0 = 0x80050033;
		cpu.mmu.flushTlb(true);
		cpu.gdtr = { base: GDT_LINEAR, limit: 0x7F };
		cpu.ldtr = { selector: 0x50, base: LDT_LINEAR, limit: 0x17, access: 0x82, type: 2, present: true, is32: false };
		cpu.cpl = 3;
		if (c.mode === 16) {
			const code = this.seg(SEL_LDT_CODE16, SEG16_BASE, 0xFFFF, 0xFB, false, 0);
			const data = this.seg(SEL_LDT_DATA16, SEG16_BASE, 0xFFFF, 0xF3, false, 0);
			cpu.setSegmentCache(1, code);
			for (const s of [0, 2, 3]) cpu.setSegmentCache(s, { ...data });
		} else {
			cpu.setSegmentCache(1, this.seg(SEL_CODE32, 0, 0xFFFFFFFF, 0xFB, true, 0xC));
			for (const s of [0, 2, 3]) cpu.setSegmentCache(s, this.seg(SEL_DATA, 0, 0xFFFFFFFF, 0xF3, true, 0xC));
		}
		const fsSeg = this.seg(SEL_LDT_FS32, FS32_BASE, 0xFFFF, 0xF3, true, 0x4);
		cpu.setSegmentCache(4, fsSeg);
		cpu.setSegmentCache(5, { ...fsSeg });

		for (let i = 0; i < 8; i++) cpu.regs[i] = Number(BigInt('0x' + (c.g[i] ?? '0')) & 0xFFFFFFFFn) >>> 0;
		cpu.eip = Number(BigInt('0x' + c.rip) & 0xFFFFFFFFn) >>> 0;
		cpu.eflags = Number(BigInt('0x' + c.fl) & 0xFFFFFFFFn) >>> 0;
		cpu.halted = false;
		cpu.terminated = false;
		this.fault = null;

		cpu.simd.xmmBytes.fill(0);
		if (c.x) {
			const xb = hexToBytes(c.x);
			const per = xb.length / 16;
			for (let r = 0; r < 8; r++) cpu.simd.xmmBytes.set(xb.subarray(r * per, r * per + 16), r * 16);
			for (let r = 0; r < 16; r++) {
				if (per === 32) cpu.ymm.data.set(xb.subarray(r * per, r * per + 32), r * 32);
			}
		}
		cpu.simd.mxcsr = c.mx ? parseInt(c.mx, 16) : 0x1F80;
		const x87 = cpu.x87;
		x87.reset();
		if (c.f) {
			x87.cw = c.f.cw;
			x87.setStatusWord(c.f.sw);
			for (let i = 0; i < 8; i++) {
				const phys = (x87.top + i) & 7;
				x87.st[phys] = f64HexToNumber(c.f.st[i]);
			}
			let tw = 0;
			for (let p = 0; p < 8; p++) {
				if ((c.f.tw & (1 << p)) === 0) tw |= 3 << (p * 2);
				else {
					const v = x87.st[p];
					tw |= (v === 0 ? 1 : Number.isFinite(v) ? 0 : 2) << (p * 2);
				}
			}
			x87.tw = tw;
		}
		// MMX registers alias the x87 registers; the reference loads them with TOP=0 and every
		// tag valid, which is the state an MMX instruction leaves anyway
		if (c.mm) x87.mmBytes.set(hexToBytes(c.mm));

		const states: StateOut[] = [];
		if (c.jit) {
			cpu.jit.clearCache();
			cpu.jit.enabled = true;
			cpu.jit.hotThreshold = 1;
			const before = cpu.jit.getStats().jitInstructions;
			try {
				cpu.jit.aotCompileReachable(cpu, { seeds: [cpu.eip >>> 0], maxTimeMs: 200 });
				cpu.run(c.n + 64);
				states.push(this.snapshot(c, mapped));
			} catch (err) {
				const st = this.snapshot(c, mapped);
				st.msg = String((err as Error)?.message ?? err).slice(0, 200);
				states.push(st);
			}
			return { states, jitIns: cpu.jit.getStats().jitInstructions - before };
		}
		cpu.jit.enabled = false;
		for (let k = 0; k < c.n; k++) {
			try {
				stepWhole(() => cpu.step(), () => cpu.eip >>> 0, () => this.fault !== null || cpu.halted);
			} catch (err) {
				const st = this.snapshot(c, mapped);
				st.msg = String((err as Error)?.message ?? err).slice(0, 200);
				states.push(st);
				break;
			}
			const st = this.snapshot(c, mapped);
			states.push(st);
			if (st.e !== undefined) break;
		}
		return { states };
	}

	private snapshot(c: CaseSpec, mapped: Mapped[]): StateOut {
		const cpu = this.cpu;
		const g: string[] = [];
		for (let i = 0; i < 8; i++) g.push((cpu.regs[i] >>> 0).toString(16));
		const st: StateOut = {
			rip: (cpu.eip >>> 0).toString(16),
			fl: (cpu.eflags >>> 0).toString(16),
			g,
			sg: Array.from(cpu.sregs),
			m: diffPages(this.ram, mapped),
		};
		const cmp = c.cmp ?? '';
		if (cmp.includes('v')) {
			const xb = new Uint8Array(8 * 32);
			for (let r = 0; r < 8; r++) {
				xb.set(cpu.simd.xmmBytes.subarray(r * 16, r * 16 + 16), r * 32);
				xb.set(cpu.ymm.data.subarray(r * 32 + 16, r * 32 + 32), r * 32 + 16);
			}
			st.x = bytesToHex(xb);
			st.mx = (cpu.simd.mxcsr >>> 0).toString(16);
		}
		if (cmp.includes('f') || cmp.includes('m')) {
			const x87 = cpu.x87;
			let ftw = 0;
			for (let p = 0; p < 8; p++) if (x87.getTag(p) !== 3) ftw |= 1 << p;
			const sts: string[] = [];
			for (let i = 0; i < 8; i++) sts.push(f80Hex(x87.stBytes80(i)));
			st.f = { cw: x87.cw & 0xFFFF, sw: x87.getStatusWord() & 0xFFFF, tw: ftw, st: sts };
			st.mm = bytesToHex(x87.mmBytes);
		}
		if (this.fault !== null) st.e = this.fault;
		return st;
	}
}

// a REP string instruction single-steps once per iteration on hardware, and the reference
// counts the whole instruction as one step; an emulator that iterates in step() is advanced
// the same way, until the instruction pointer leaves the instruction
function stepWhole(step: () => unknown, ip: () => number | bigint, stop: () => boolean): void {
	const start = ip();
	step();
	for (let guard = 0; guard < 100000 && !stop() && ip() === start; guard++) step();
}

// ---------------------------------------------------------------- x64 (64-bit mode)

const X64_PML4 = 0x1000;
const X64_TABLE_LIMIT = 0x100000;
const X64_FRAME_BASE = 0x100000;

class X64Runner {
	readonly phys: PhysT = new x64mod.SimplePhysMemory(16 * 1024 * 1024);
	readonly cpu: X64T;
	private tableNext = 0x2000;
	private frameNext = X64_FRAME_BASE;

	constructor() {
		this.cpu = new x64mod.X64Engine(this.phys);
		this.cpu.rethrowUnhandledFaults = true;
	}

	private table(entryAddr: number): number {
		const e = this.phys.view.getBigUint64(entryAddr, true);
		if ((e & 1n) !== 0n) return Number(e & 0x000FFFFFFFFFF000n);
		const t = this.tableNext;
		if (t >= X64_TABLE_LIMIT) throw new Error('x64 harness out of page table space');
		this.tableNext += 0x1000;
		this.phys.ram.fill(0, t, t + 0x1000);
		this.phys.view.setBigUint64(entryAddr, BigInt(t) | 0x07n, true);
		return t;
	}

	private mapPage(lin: bigint, frame: number): void {
		const i4 = Number((lin >> 39n) & 0x1FFn);
		const i3 = Number((lin >> 30n) & 0x1FFn);
		const i2 = Number((lin >> 21n) & 0x1FFn);
		const i1 = Number((lin >> 12n) & 0x1FFn);
		const pdpt = this.table(X64_PML4 + i4 * 8);
		const pd = this.table(pdpt + i3 * 8);
		const pt = this.table(pd + i2 * 8);
		this.phys.view.setBigUint64(pt + i1 * 8, BigInt(frame) | 0x07n, true);
	}

	run(c: CaseSpec): { states: StateOut[]; jitIns?: number } {
		const cpu = this.cpu;
		this.phys.ram.fill(0, X64_PML4, X64_PML4 + 0x1000);
		this.tableNext = 0x2000;
		this.frameNext = X64_FRAME_BASE;
		const mapped: Mapped[] = [];
		for (const p of c.p) {
			const lin = BigInt('0x' + p.a);
			const frame = this.frameNext;
			this.frameNext += 0x1000;
			const bytes = pageBytes(p);
			this.phys.ram.set(bytes, frame);
			this.mapPage(lin, frame);
			mapped.push({ lin, phys: frame, prev: bytes });
		}
		cpu.cr3 = BigInt(X64_PML4);
		cpu.syncMmu();
		cpu.mmu.flushTlb(true);
		cpu.jit.flushTlb();
		cpu.jit.clearCache();
		cpu.cpl = 3;
		cpu.cs = SEL_CODE64;
		cpu.ss = SEL_DATA;
		cpu.ds = 0;
		cpu.es = 0;
		cpu.fs = 0;
		cpu.gs = 0;
		cpu.idtr = { base: 0n, limit: 0 };
		cpu.gdtr = { base: 0n, limit: 0 };
		for (let i = 0; i < 16; i++) cpu.regs[i] = BigInt('0x' + (c.g[i] ?? '0'));
		cpu.rip = BigInt('0x' + c.rip);
		cpu.rflags = BigInt('0x' + c.fl);
		cpu.msr.fsBase = BigInt('0x' + (c.fsb ?? '0'));
		cpu.msr.gsBase = BigInt('0x' + (c.gsb ?? '0'));
		cpu.halted = false;
		cpu.xmm.fill(0);
		cpu.ymmHi.fill(0);
		if (c.x) {
			const xb = hexToBytes(c.x);
			const per = xb.length / 16;
			for (let r = 0; r < 16; r++) {
				cpu.xmm.set(xb.subarray(r * per, r * per + 16), r * 16);
				if (per === 32) cpu.ymmHi.set(xb.subarray(r * per + 16, r * per + 32), r * 16);
			}
		}
		// a Linux process runs with CR4.OSXSAVE and CR4.FSGSBASE set and x87, SSE and AVX state
		// enabled in XCR0
		cpu.cr4 |= x64mod.CR4_OSXSAVE | (1n << 16n);
		cpu.xcr0 = 7n;
		cpu.mxcsr = c.mx ? parseInt(c.mx, 16) : 0x1F80;
		loadX87(cpu.x87, c);

		const states: StateOut[] = [];
		let fault: number | null = null;
		if (c.jit) {
			cpu.jit.enabled = true;
			cpu.jit.hotThreshold = 1;
			const before = cpu.jit.getStats().jitInstructions;
			let msg: string | undefined;
			try {
				cpu.run(c.n + 64);
			} catch (err) {
				if (err instanceof x64mod.X64Fault) fault = err.vector;
				else msg = String((err as Error)?.message ?? err).slice(0, 200);
			}
			const st = this.snapshot(c, mapped, fault);
			if (msg) st.msg = msg;
			states.push(st);
			return { states, jitIns: cpu.jit.getStats().jitInstructions - before };
		}
		cpu.jit.enabled = false;
		for (let k = 0; k < c.n; k++) {
			let msg: string | undefined;
			try {
				stepWhole(() => cpu.step(), () => cpu.rip, () => cpu.halted);
			} catch (err) {
				if (err instanceof x64mod.X64Fault) fault = err.vector;
				else msg = String((err as Error)?.message ?? err).slice(0, 200);
			}
			const st = this.snapshot(c, mapped, fault);
			if (msg) st.msg = msg;
			states.push(st);
			if (fault !== null || msg) break;
		}
		return { states };
	}

	private snapshot(c: CaseSpec, mapped: Mapped[], fault: number | null): StateOut {
		const cpu = this.cpu;
		const st: StateOut = {
			rip: cpu.rip.toString(16),
			fl: cpu.rflags.toString(16),
			g: Array.from(cpu.regs, (v) => v.toString(16)),
			sg: [cpu.es, cpu.cs, cpu.ss, cpu.ds, cpu.fs, cpu.gs],
			m: diffPages(this.phys.ram, mapped),
		};
		const cmp = c.cmp ?? '';
		if (cmp.includes('v')) {
			const xb = new Uint8Array(16 * 32);
			for (let r = 0; r < 16; r++) {
				xb.set(cpu.xmm.subarray(r * 16, r * 16 + 16), r * 32);
				xb.set(cpu.ymmHi.subarray(r * 16, r * 16 + 16), r * 32 + 16);
			}
			st.x = bytesToHex(xb);
			st.mx = (cpu.mxcsr >>> 0).toString(16);
		}
		if (cmp.includes('f') || cmp.includes('m')) {
			st.f = snapX87(cpu.x87);
			st.mm = bytesToHex(cpu.x87.mmBytes);
		}
		if (fault !== null) st.e = fault;
		return st;
	}
}

// ---------------------------------------------------------------- main loop

let c16: Cpu16Runner | null = null;
let x64: X64Runner | null = null;
const out: string[] = [];

function flush(): void {
	if (out.length === 0) return;
	process.stdout.write(out.join('\n') + '\n');
	out.length = 0;
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
	if (line.length === 0) return;
	if (line === 'flush') {
		flush();
		return;
	}
	let c: CaseSpec;
	try {
		c = JSON.parse(line) as CaseSpec;
	} catch {
		return;
	}
	let res: { states: StateOut[]; jitIns?: number };
	try {
		if (c.eng === 'x64') {
			x64 ??= new X64Runner();
			res = x64.run(c);
		} else {
			c16 ??= new Cpu16Runner();
			res = c16.run(c);
		}
	} catch (err) {
		out.push(JSON.stringify({ id: c.id, s: [], err: String((err as Error)?.stack ?? err).slice(0, 400) }));
		return;
	}
	out.push(JSON.stringify({ id: c.id, s: res.states, jit: res.jitIns }));
	if (out.length >= 64) flush();
});
rl.on('close', flush);
