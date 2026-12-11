// Guest function HLE: finds known exports in a running Windows guest (ntoskrnl.exe, hal.dll,
// and through the same API any user-mode image) and redirects their entry to a host
// implementation through the DOSBox-style callback trap (0xFE 0x38 <id>, see memory.ts).
//
// A trap overwrites the first three bytes of the guest function. When the CPU executes them,
// Cpu16 invokes the callback with EIP/RIP just past the trap. The host handler reads the
// arguments per calling convention, does the work on guest memory through the guest MMU,
// sets the return value and returns to the caller itself, so no guest code of the original
// function runs. Guest faults raised by a handler (a not-present buffer page) are restartable:
// Cpu16.step and X64Engine.step rewind EIP/RIP to the trap and deliver the fault, and the
// handler runs again after the guest pages the buffer in. Handlers therefore probe every page
// they touch before they change any guest state.
//
// Fail-safe rules: an export is trapped only when its entry bytes match one of the spec's
// signatures, it lies in an executable non-discardable section and its page is present.
// Snapshots never contain traps (saveState runs inside withUnpatched), and disabling the layer
// restores the original bytes.

import type { Cpu16 } from './cpu16';
import {
	GuestAddressSpace,
	IMAGE_SCN_MEM_DISCARDABLE,
	IMAGE_SCN_MEM_EXECUTE,
	discoverKernelModules,
	sectionForRva,
	type GuestModule,
	type GuestPagingState,
	type GuestPhysRam,
} from './guestPe';
import { createHypervisorWasm, type HypervisorWasmAccelerator } from './hypervisorWasm';
import { CpuException, EXC_UD } from './pmode';
import { X64Fault } from './x64';
import { decompressLznt1 } from '../nt/ntdll/rtl';

export const CB_GUEST_HLE = 0xC0;
export const TRAP_BYTES = 3;

const MASK64 = 0xFFFFFFFFFFFFFFFFn;
const VGA_HOLE_START = 0xA0000;
const VGA_HOLE_END = 0x100000;

export const REG_EAX = 0;
export const REG_ECX = 1;
export const REG_EDX = 2;
export const REG_EBX = 3;
export const REG_ESP = 4;
export const REG_EBP = 5;
export const REG_ESI = 6;
export const REG_EDI = 7;
export const REG_R8 = 8;
export const REG_R9 = 9;

// The CPU state a handler sees. Cpu16 legacy mode and the X64Engine both adapt to this, and
// unit tests drive handlers through a plain object. The *32 methods are the allocation-free
// path for 32-bit code; on x64 they see the low 32 bits.
export interface GuestHleCpu {
	readonly is64: boolean;
	readonly cpl: number;
	getReg(i: number): bigint;
	setReg(i: number, v: bigint): void;
	getIp(): bigint;
	setIp(v: bigint): void;
	reg32(i: number): number;
	setReg32(i: number, v: number): void;
	ip32(): number;
	setIp32(v: number): void;
	// Linear to physical. Throws the CPU's own restartable page fault when not present.
	translate(va: bigint, write: boolean): number;
	translate32(va: number, write: boolean): number;
	addCycles(n: number): void;
	fsBase(): bigint;
	raiseInvalidOpcode(): never;
}

// Guest physical memory as handlers write it: RAM plus a slow path for MMIO/VRAM and a hook
// that keeps JIT-compiled guest code coherent.
export interface GuestHleMemory extends GuestPhysRam {
	readonly view: DataView;
	readPhys8(pa: number): number;
	writePhys8(pa: number, v: number): void;
	// Called after a direct RAM write of `len` bytes at `pa` (self-modifying code check).
	noteRamWrite(pa: number, len: number): void;
	readonly bulk: HypervisorWasmAccelerator | null;
}

export type GuestHleConvention = 'stdcall' | 'cdecl' | 'fastcall' | 'ms64';
export type GuestHleResult = 'return' | 'decline';

export interface GuestHleTrapSpec {
	// stats key, for example 'hal.dll!KeStallExecutionProcessor'
	name: string;
	convention: GuestHleConvention;
	// argument count; stdcall/fastcall pop the stack-passed part of it on return
	argCount: number;
	// hex byte patterns with ?? wildcards, matched at the entry; at least one must match
	signatures: string[];
	// extra validation and per-trap data from the entry bytes (64 bytes); null rejects
	prepare?: (entry: Uint8Array, va: bigint) => Record<string, number | bigint> | null;
	handler: (ctx: GuestHleCallContext) => GuestHleResult;
	// the handler may answer 'decline'; then the overwritten prologue must be emulable
	mayDecline?: boolean;
	// accept hits at CPL 3 (user-mode images)
	userMode?: boolean;
}

export interface GuestHleTrapStats {
	calls: number;
	declines: number;
	bytes: number;
	cycles: number;
}

interface PrologueOp {
	kind: 'push' | 'nop' | 'movEbpEsp' | 'loadEspRel';
	reg: number;
	disp: number;
	size: 2 | 4;
}

export interface GuestHleTrap {
	readonly spec: GuestHleTrapSpec;
	readonly va: bigint;
	readonly cr3: bigint;
	readonly is64: boolean;
	readonly original: Uint8Array;
	readonly data: Record<string, number | bigint>;
	readonly stats: GuestHleTrapStats;
	phys: number[];
	active: boolean;
	prologue: { ops: PrologueOp[]; length: number } | null;
}

export function parseSignature(sig: string): (number | null)[] {
	const clean = sig.replace(/\s+/g, '');
	const out: (number | null)[] = [];
	for (let i = 0; i + 1 < clean.length; i += 2) {
		const h = clean.slice(i, i + 2);
		out.push(h === '??' ? null : parseInt(h, 16));
	}
	return out;
}

export function matchSignature(bytes: Uint8Array, sig: string): boolean {
	const pat = parseSignature(sig);
	if (pat.length > bytes.length) return false;
	for (let i = 0; i < pat.length; i++) {
		const b = pat[i];
		if (b !== null && bytes[i] !== b) return false;
	}
	return true;
}

// Decodes the x86-32 prologue instructions the trap overwrites, so a declined call can
// emulate them and continue in the original code. Only plain register pushes, mov edi,edi,
// mov ebp,esp and loads from [esp+disp8] are accepted: none of them touch flags.
export function decodePrologue(bytes: Uint8Array): { ops: PrologueOp[]; length: number } | null {
	const ops: PrologueOp[] = [];
	let p = 0;
	while (p < TRAP_BYTES) {
		const b = bytes[p];
		if (b >= 0x50 && b <= 0x57) {
			ops.push({ kind: 'push', reg: b - 0x50, disp: 0, size: 4 });
			p += 1;
			continue;
		}
		if (b === 0x8B && bytes[p + 1] === 0xFF) {
			ops.push({ kind: 'nop', reg: 0, disp: 0, size: 4 });
			p += 2;
			continue;
		}
		if (b === 0x8B && bytes[p + 1] === 0xEC) {
			ops.push({ kind: 'movEbpEsp', reg: 0, disp: 0, size: 4 });
			p += 2;
			continue;
		}
		const has66 = b === 0x66;
		const q = has66 ? p + 1 : p;
		const modrm = bytes[q + 1];
		if (bytes[q] === 0x8B && (modrm & 0xC7) === 0x44 && bytes[q + 2] === 0x24) {
			ops.push({ kind: 'loadEspRel', reg: (modrm >> 3) & 7, disp: bytes[q + 3], size: has66 ? 2 : 4 });
			p = q + 4;
			continue;
		}
		return null;
	}
	return { ops, length: p };
}

function u32le(b: Uint8Array, o: number): number {
	return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}

// A guest linear address: a number for 32-bit code, a bigint for 64-bit code.
export type GuestVa = number | bigint;

interface PageChunk {
	pa: number;
	len: number;
}

// Argument access, guest memory helpers and the return path for one trapped call. One
// instance per trap manager is reused for every call.
export class GuestHleCallContext {
	cpu!: GuestHleCpu;
	trap!: GuestHleTrap;
	private is64Mode = false;
	private readonly chunksA: PageChunk[] = [];
	private readonly chunksB: PageChunk[] = [];

	constructor(
		readonly mem: GuestHleMemory,
		private readonly onCycles: (n: number) => void,
	) {}

	bind(cpu: GuestHleCpu, trap: GuestHleTrap): this {
		this.cpu = cpu;
		this.trap = trap;
		this.is64Mode = cpu.is64;
		return this;
	}

	get is64(): boolean {
		return this.is64Mode;
	}

	private big(va: GuestVa): bigint {
		return (typeof va === 'number' ? BigInt(va) : va) & MASK64;
	}

	private num(va: GuestVa): number {
		return typeof va === 'number' ? va >>> 0 : Number(va & 0xFFFFFFFFn);
	}

	private stackSlot32(slot: number): number {
		return (this.cpu.reg32(REG_ESP) + 4 * (slot + 1)) >>> 0;
	}

	// Argument i (0-based) per convention, zero-extended to 64 bits.
	arg(i: number): bigint {
		if (!this.is64Mode) return BigInt(this.argU32(i));
		if (this.trap.spec.convention === 'ms64') {
			if (i < 4) return this.cpu.getReg(MS64_ARG_REGS[i]);
			return this.readU64((this.cpu.getReg(REG_ESP) + 8n * BigInt(i + 1)) & MASK64);
		}
		return this.readU64((this.cpu.getReg(REG_ESP) + 8n * BigInt(i + 1)) & MASK64);
	}

	argU32(i: number): number {
		if (this.is64Mode) return Number(this.arg(i) & 0xFFFFFFFFn);
		const c = this.trap.spec.convention;
		if (c === 'fastcall') {
			if (i === 0) return this.cpu.reg32(REG_ECX);
			if (i === 1) return this.cpu.reg32(REG_EDX);
			return this.readU32(this.stackSlot32(i - 2));
		}
		return this.readU32(this.stackSlot32(i));
	}

	// Pointer-sized argument as an address (number on 32-bit, bigint on 64-bit).
	argPtr(i: number): GuestVa {
		return this.is64Mode ? this.arg(i) : this.argU32(i);
	}

	// Size-type argument (SIZE_T on x64, ULONG on x86) as a JS number.
	argSize(i: number): number {
		if (!this.is64Mode) return this.argU32(i);
		const v = this.arg(i);
		return Number(v > 0x1FFFFFFFFFFFFFn ? 0x1FFFFFFFFFFFFFn : v);
	}

	isNull(va: GuestVa): boolean {
		return typeof va === 'number' ? va === 0 : va === 0n;
	}

	// Completes the call: return value in EAX/RAX (EDX:EAX with value64OnX86), pops the return
	// address and, for stdcall/fastcall, the stack arguments. Reads before it writes, so a
	// stack fault leaves the CPU untouched.
	ret(value: GuestVa = 0, value64OnX86 = false): void {
		const spec = this.trap.spec;
		if (this.is64Mode) {
			const sp = this.cpu.getReg(REG_ESP);
			const retAddr = this.readU64(sp);
			this.cpu.setReg(REG_EAX, this.big(value));
			this.cpu.setReg(REG_ESP, (sp + 8n) & MASK64);
			this.cpu.setIp(retAddr);
			return;
		}
		let pop = 0;
		if (spec.convention === 'stdcall') pop = spec.argCount * 4;
		else if (spec.convention === 'fastcall') pop = Math.max(0, spec.argCount - 2) * 4;
		const sp = this.cpu.reg32(REG_ESP);
		const retAddr = this.readU32(sp);
		if (typeof value === 'bigint') {
			this.cpu.setReg32(REG_EAX, Number(value & 0xFFFFFFFFn));
			if (value64OnX86) this.cpu.setReg32(REG_EDX, Number((value >> 32n) & 0xFFFFFFFFn));
		} else {
			this.cpu.setReg32(REG_EAX, value >>> 0);
			if (value64OnX86) this.cpu.setReg32(REG_EDX, Math.floor(value / 0x100000000) >>> 0);
		}
		this.cpu.setReg32(REG_ESP, (sp + 4 + pop) >>> 0);
		this.cpu.setIp32(retAddr);
	}

	// Guest time passes without guest instructions running (stall loops).
	advanceTime(cycles: number): void {
		if (cycles <= 0) return;
		this.cpu.addCycles(cycles);
		this.trap.stats.cycles += cycles;
		this.onCycles(cycles);
	}

	// Physical chunks of [va, va+len), one per page, all probed before the caller writes, so a
	// not-present page faults before any guest state changes.
	probe(va: GuestVa, len: number, write: boolean, out: PageChunk[] = []): PageChunk[] {
		out.length = 0;
		if (len <= 0) return out;
		if (!this.is64Mode) {
			let cur = this.num(va);
			let left = len;
			while (left > 0) {
				const n = Math.min(0x1000 - (cur & 0xFFF), left);
				out.push({ pa: this.cpu.translate32(cur, write), len: n });
				cur = (cur + n) >>> 0;
				left -= n;
			}
			return out;
		}
		let cur = this.big(va);
		let left = len;
		while (left > 0) {
			const n = Math.min(0x1000 - Number(cur & 0xFFFn), left);
			out.push({ pa: this.cpu.translate(cur, write), len: n });
			cur = (cur + BigInt(n)) & MASK64;
			left -= n;
		}
		return out;
	}

	private isRam(pa: number, len: number): boolean {
		return pa + len <= this.mem.ramSize && (pa + len <= VGA_HOLE_START || pa >= VGA_HOLE_END);
	}

	private translateOne(va: GuestVa, write: boolean): number {
		return this.is64Mode ? this.cpu.translate(this.big(va), write) : this.cpu.translate32(this.num(va), write);
	}

	private offInPage(va: GuestVa): number {
		return typeof va === 'number' ? va & 0xFFF : Number(va & 0xFFFn);
	}

	readBytes(va: GuestVa, len: number): Uint8Array {
		const out = new Uint8Array(len);
		let o = 0;
		for (const c of this.probe(va, len, false, this.chunksA)) {
			if (this.isRam(c.pa, c.len)) out.set(this.mem.ram.subarray(c.pa, c.pa + c.len), o);
			else for (let k = 0; k < c.len; k++) out[o + k] = this.mem.readPhys8(c.pa + k);
			o += c.len;
		}
		return out;
	}

	readU8(va: GuestVa): number {
		const pa = this.translateOne(va, false);
		return this.isRam(pa, 1) ? this.mem.ram[pa] : this.mem.readPhys8(pa);
	}

	readU16(va: GuestVa): number {
		if (this.offInPage(va) <= 0xFFE) {
			const pa = this.translateOne(va, false);
			if (this.isRam(pa, 2)) return this.mem.view.getUint16(pa, true);
		}
		const b = this.readBytes(va, 2);
		return b[0] | (b[1] << 8);
	}

	readU32(va: GuestVa): number {
		if (this.offInPage(va) <= 0xFFC) {
			const pa = this.translateOne(va, false);
			if (this.isRam(pa, 4)) return this.mem.view.getUint32(pa, true);
		}
		return u32le(this.readBytes(va, 4), 0);
	}

	readU64(va: GuestVa): bigint {
		if (this.offInPage(va) <= 0xFF8) {
			const pa = this.translateOne(va, false);
			if (this.isRam(pa, 8)) return this.mem.view.getBigUint64(pa, true);
		}
		const b = this.readBytes(va, 8);
		return BigInt(u32le(b, 0)) | (BigInt(u32le(b, 4)) << 32n);
	}

	readPtr(va: GuestVa): GuestVa {
		return this.is64Mode ? this.readU64(va) : this.readU32(va);
	}

	// Writes after probing every destination page.
	writeBytes(va: GuestVa, data: Uint8Array): void {
		let o = 0;
		for (const c of this.probe(va, data.length, true, this.chunksA)) {
			if (this.isRam(c.pa, c.len)) {
				this.mem.ram.set(data.subarray(o, o + c.len), c.pa);
				this.mem.noteRamWrite(c.pa, c.len);
			} else {
				for (let k = 0; k < c.len; k++) this.mem.writePhys8(c.pa + k, data[o + k]);
			}
			o += c.len;
		}
	}

	writeU32(va: GuestVa, v: number): void {
		if (this.offInPage(va) <= 0xFFC) {
			const pa = this.translateOne(va, true);
			if (this.isRam(pa, 4)) {
				this.mem.view.setUint32(pa, v >>> 0, true);
				this.mem.noteRamWrite(pa, 4);
				return;
			}
		}
		const b = new Uint8Array(4);
		new DataView(b.buffer).setUint32(0, v >>> 0, true);
		this.writeBytes(va, b);
	}

	fillBytes(va: GuestVa, byte: number, len: number): void {
		if (len <= 0) return;
		if (typeof va === 'number' && !this.is64Mode && (va & 0xFFF) + len <= 0x1000) {
			const pa = this.cpu.translate32(va, true);
			if (this.isRam(pa, len)) {
				this.mem.ram.fill(byte & 0xFF, pa, pa + len);
				this.mem.noteRamWrite(pa, len);
				return;
			}
		}
		for (const c of this.probe(va, len, true, this.chunksA)) {
			if (this.isRam(c.pa, c.len)) {
				if (this.mem.bulk !== null && c.len >= 256) this.mem.bulk.repStosB(c.pa, byte & 0xFF, c.len);
				else this.mem.ram.fill(byte & 0xFF, c.pa, c.pa + c.len);
				this.mem.noteRamWrite(c.pa, c.len);
			} else {
				for (let k = 0; k < c.len; k++) this.mem.writePhys8(c.pa + k, byte);
			}
		}
	}

	// Repeats a little-endian 32-bit pattern over len bytes (len rounded down to dwords).
	fillPattern32(va: GuestVa, pattern: number, len: number): void {
		const n = len - (len & 3);
		if (n <= 0) return;
		const pat = pattern >>> 0;
		let o = 0;
		for (const c of this.probe(va, n, true, this.chunksA)) {
			const ram = this.isRam(c.pa, c.len);
			// rotate the pattern so the chunk starts on the right byte of it
			const rot = (o & 3) * 8;
			const p = rot === 0 ? pat : ((pat >>> rot) | (pat << (32 - rot))) >>> 0;
			if (ram && (c.len & 3) === 0 && this.mem.bulk !== null && c.len >= 64) {
				this.mem.bulk.repStosBulk(c.pa, p, c.len >>> 2);
			} else if (ram && (c.len & 3) === 0) {
				for (let k = 0; k < c.len; k += 4) this.mem.view.setUint32(c.pa + k, p, true);
			} else {
				for (let k = 0; k < c.len; k++) {
					const b = (pat >>> (((o + k) & 3) * 8)) & 0xFF;
					if (ram) this.mem.ram[c.pa + k] = b;
					else this.mem.writePhys8(c.pa + k, b);
				}
			}
			if (ram) this.mem.noteRamWrite(c.pa, c.len);
			o += c.len;
		}
	}

	// memmove semantics: overlapping ranges copy as if through a temporary buffer.
	moveBytes(dst: GuestVa, src: GuestVa, len: number): void {
		if (len <= 0) return;
		if (typeof dst === 'number' && typeof src === 'number' && !this.is64Mode) {
			if ((src & 0xFFF) + len <= 0x1000 && (dst & 0xFFF) + len <= 0x1000) {
				// one page each side: the common small copy, no chunk lists
				const sp = this.cpu.translate32(src, false);
				const dp = this.cpu.translate32(dst, true);
				if (this.isRam(sp, len) && this.isRam(dp, len)) {
					this.mem.ram.copyWithin(dp, sp, sp + len);
					this.mem.noteRamWrite(dp, len);
					return;
				}
			}
		}
		const sp = this.probe(src, len, false, this.chunksA);
		const dp = this.probe(dst, len, true, this.chunksB);
		const d = this.big(dst);
		const s = this.big(src);
		if (d === s) return;
		let allRam = true;
		for (const c of sp) if (!this.isRam(c.pa, c.len)) allRam = false;
		for (const c of dp) if (!this.isRam(c.pa, c.len)) allRam = false;
		const single = sp.length === 1 && dp.length === 1;
		if (!allRam || (!single && d > s && d < s + BigInt(len))) {
			// rare: MMIO/VRAM or a multi-page overlapping move; go through a temporary
			const tmp = this.readBytes(src, len);
			this.writeBytes(dst, tmp);
			return;
		}
		const ram = this.mem.ram;
		if (single) {
			ram.copyWithin(dp[0].pa, sp[0].pa, sp[0].pa + len);
			this.mem.noteRamWrite(dp[0].pa, len);
			return;
		}
		// non-overlapping in linear space: forward span copy across page splits
		let si = 0;
		let di = 0;
		let so = 0;
		let doff = 0;
		while (si < sp.length && di < dp.length) {
			const sc = sp[si];
			const dc = dp[di];
			const n = Math.min(sc.len - so, dc.len - doff);
			if (this.mem.bulk !== null && n >= 256) this.mem.bulk.repMovsBulk(dc.pa + doff, sc.pa + so, n);
			else ram.copyWithin(dc.pa + doff, sc.pa + so, sc.pa + so + n);
			this.mem.noteRamWrite(dc.pa + doff, n);
			so += n;
			doff += n;
			if (so === sc.len) {
				si++;
				so = 0;
			}
			if (doff === dc.len) {
				di++;
				doff = 0;
			}
		}
	}

	// Number of leading bytes that are equal (RtlCompareMemory).
	compareBytes(a: GuestVa, b: GuestVa, len: number): number {
		if (len <= 0) return 0;
		const x = this.readBytes(a, len);
		const y = this.readBytes(b, len);
		let i = 0;
		while (i < len && x[i] === y[i]) i++;
		return i;
	}
}

const MS64_ARG_REGS = [REG_ECX, REG_EDX, REG_R8, REG_R9];

// Cpu16 in 16/32-bit protected mode.
function legacyCpu(cpu: Cpu16): GuestHleCpu {
	const regs = cpu.regs;
	const mmu = cpu.mmu;
	return {
		is64: false,
		get cpl() {
			return cpu.cpl;
		},
		getReg: (i) => BigInt(regs[i & 7] >>> 0),
		setReg: (i, v) => {
			regs[i & 7] = Number(v & 0xFFFFFFFFn);
		},
		getIp: () => BigInt(cpu.eip >>> 0),
		setIp: (v) => {
			cpu.eip = Number(v & 0xFFFFFFFFn);
		},
		reg32: (i) => regs[i & 7] >>> 0,
		ip32: () => cpu.eip >>> 0,
		setReg32: (i, v) => {
			regs[i & 7] = v >>> 0;
		},
		setIp32: (v) => {
			cpu.eip = v >>> 0;
		},
		translate: (va, write) => mmu.translateLinear(Number(va & 0xFFFFFFFFn), write, cpu.cpl === 3),
		translate32: (va, write) => mmu.translateLinear(va >>> 0, write, cpu.cpl === 3),
		addCycles: (n) => {
			cpu.cycles += n;
		},
		fsBase: () => BigInt(cpu.segCache[4].base >>> 0),
		raiseInvalidOpcode: () => {
			throw new CpuException(EXC_UD);
		},
	};
}

// Cpu16's X64Engine in 64-bit mode. Used once x64.ts dispatches the 0xFE 0x38 trap.
function longModeCpu(cpu: Cpu16): GuestHleCpu {
	const x = cpu.x64;
	return {
		is64: true,
		get cpl() {
			return x.cpl;
		},
		getReg: (i) => x.regs[i & 15],
		setReg: (i, v) => {
			x.regs[i & 15] = v & MASK64;
		},
		getIp: () => x.rip,
		setIp: (v) => {
			x.rip = v & MASK64;
		},
		reg32: (i) => Number(x.regs[i & 15] & 0xFFFFFFFFn),
		ip32: () => Number(x.rip & 0xFFFFFFFFn),
		setReg32: (i, v) => {
			// 32-bit destination writes zero-extend in 64-bit mode
			x.regs[i & 15] = BigInt(v >>> 0);
		},
		setIp32: (v) => {
			x.rip = BigInt(v >>> 0);
		},
		translate: (va, write) => Number(x.mmu.translate(va & MASK64, write ? 'write' : 'read', x.cpl)),
		translate32: (va, write) => Number(x.mmu.translate(BigInt(va >>> 0), write ? 'write' : 'read', x.cpl)),
		addCycles: (n) => {
			cpu.cycles += n;
			x.tsc = BigInt(cpu.cycles);
		},
		fsBase: () => x.msr.fsBase,
		raiseInvalidOpcode: () => {
			throw new X64Fault(EXC_UD);
		},
	};
}

const legacyAdapters = new WeakMap<Cpu16, GuestHleCpu>();
const longAdapters = new WeakMap<Cpu16, GuestHleCpu>();

export function hleCpuFor(cpu: Cpu16): GuestHleCpu {
	const lm = cpu.isLongMode64();
	const cache = lm ? longAdapters : legacyAdapters;
	let a = cache.get(cpu);
	if (a === undefined) {
		a = lm ? longModeCpu(cpu) : legacyCpu(cpu);
		cache.set(cpu, a);
	}
	return a;
}

export function pagingStateFor(cpu: Cpu16): GuestPagingState {
	if (cpu.isLongMode64()) {
		return {
			cr0: Number(cpu.x64.cr0 & 0xFFFFFFFFn),
			cr3: cpu.x64.cr3,
			cr4: Number(cpu.x64.cr4 & 0xFFFFFFFFn),
			longMode: true,
		};
	}
	// compatibility-mode code runs in Cpu16's legacy path over 4-level page tables
	return { cr0: cpu.mmu.cr0, cr3: BigInt(cpu.mmu.cr3 >>> 0), cr4: cpu.mmu.cr4, longMode: cpu.mmu.eferLma };
}

export function idtBaseFor(cpu: Cpu16): bigint {
	return cpu.isLongMode64() ? cpu.x64.idtr.base : BigInt(cpu.idtr.base >>> 0);
}

// The minimal DosMemory surface the trap manager needs.
export interface GuestHleHostMemory {
	readonly ram: Uint8Array;
	readonly ramSize: number;
	readonly wasmMemory: WebAssembly.Memory | null;
	readonly isShared: boolean;
	hasJitPages: boolean;
	readonly jitCodePages: Uint8Array;
	smcVersion: number;
	onSmcWrite: ((physAddr: number, width: number) => void) | null;
	readPhysFast8(addr: number): number;
	writePhysFast8(addr: number, value: number): void;
	registerCallback<TCpu>(id: number, handler: (cpu: TCpu) => void, returnOp?: 'iret' | 'retf'): unknown;
}

export function wrapHostMemory(memory: GuestHleHostMemory): GuestHleMemory {
	let bulk: HypervisorWasmAccelerator | null = null;
	if (memory.wasmMemory !== null && !memory.isShared) {
		bulk = createHypervisorWasm({ memory: memory.wasmMemory });
	}
	const view = new DataView(memory.ram.buffer, memory.ram.byteOffset, memory.ramSize);
	return {
		get ram() {
			return memory.ram;
		},
		view,
		get ramSize() {
			return memory.ramSize;
		},
		bulk,
		readPhys8: (pa) => memory.readPhysFast8(pa),
		writePhys8: (pa, v) => memory.writePhysFast8(pa, v),
		noteRamWrite: (pa, len) => {
			if (!memory.hasJitPages) return;
			for (let p = pa >>> 12, end = (pa + len - 1) >>> 12; p <= end; p++) {
				if (memory.jitCodePages[p] !== 0) {
					if (memory.onSmcWrite !== null) memory.onSmcWrite(pa, len);
					else memory.smcVersion++;
					return;
				}
			}
		},
	};
}

// Installs, dispatches and removes traps. One instance per VM; reusable for user-mode images
// by passing the process's own address space (its CR3) to installTrap.
export class GuestTrapManager {
	readonly mem: GuestHleMemory;
	private readonly traps: GuestHleTrap[] = [];
	private readonly byPhys = new Map<number, GuestHleTrap>();
	private pendingCycles = 0;
	private readonly ctx: GuestHleCallContext;

	constructor(private readonly host: GuestHleHostMemory) {
		this.mem = wrapHostMemory(host);
		this.ctx = new GuestHleCallContext(this.mem, (n) => {
			this.pendingCycles += n;
		});
		host.registerCallback<Cpu16>(CB_GUEST_HLE, (cpu) => this.dispatch(hleCpuFor(cpu)), 'retf');
	}

	get installed(): readonly GuestHleTrap[] {
		return this.traps;
	}

	// Cycles that handlers advanced guest time by since the last call; the machine folds them
	// into PIT/HPET/ACPI/APIC time.
	takeCycles(): number {
		const n = this.pendingCycles;
		this.pendingCycles = 0;
		return n;
	}

	// Patches `va` in `space` when the entry matches the spec. Answers null (and leaves the
	// guest untouched) on any mismatch.
	installTrap(space: GuestAddressSpace, va: bigint, spec: GuestHleTrapSpec): GuestHleTrap | null {
		const entry = space.readBytes(va, 64) ?? space.readBytes(va, 16);
		if (entry === null) return null;
		if (entry[0] === 0xFE && entry[1] === 0x38) return null;
		if (!spec.signatures.some((s) => matchSignature(entry, s))) return null;
		const data = spec.prepare ? spec.prepare(entry, va) : {};
		if (data === null) return null;
		const prologue = space.is64 ? null : decodePrologue(entry);
		if (spec.mayDecline && prologue === null) return null;
		const phys: number[] = [];
		for (let i = 0; i < TRAP_BYTES; i++) {
			const pa = space.translate(va + BigInt(i));
			if (pa < 0) return null;
			phys.push(pa);
		}
		if (this.byPhys.has(phys[0])) return null;
		const trap: GuestHleTrap = {
			spec,
			va,
			cr3: space.paging.cr3,
			is64: space.is64,
			original: entry.slice(0, TRAP_BYTES),
			data,
			stats: { calls: 0, declines: 0, bytes: 0, cycles: 0 },
			phys,
			active: false,
			prologue,
		};
		this.traps.push(trap);
		this.arm(trap);
		return trap;
	}

	private writeTrapBytes(trap: GuestHleTrap, bytes: ArrayLike<number>): void {
		for (let i = 0; i < TRAP_BYTES; i++) this.host.writePhysFast8(trap.phys[i], bytes[i]);
	}

	private trapBytesPresent(trap: GuestHleTrap): boolean {
		const r = this.host.ram;
		return r[trap.phys[0]] === 0xFE && r[trap.phys[1]] === 0x38 && r[trap.phys[2]] === CB_GUEST_HLE;
	}

	private originalPresent(trap: GuestHleTrap): boolean {
		for (let i = 0; i < TRAP_BYTES; i++) if (this.host.ram[trap.phys[i]] !== trap.original[i]) return false;
		return true;
	}

	private arm(trap: GuestHleTrap): void {
		this.writeTrapBytes(trap, [0xFE, 0x38, CB_GUEST_HLE]);
		trap.active = true;
		this.byPhys.set(trap.phys[0], trap);
	}

	// Re-checks every trap against the current page tables of its address space: a pageable
	// code page that was discarded and read back from the image loses its trap, and the trap
	// is armed again once the original bytes are back.
	revalidate(spaceFor: (cr3: bigint, is64: boolean) => GuestAddressSpace | null): void {
		for (const trap of this.traps) {
			const space = spaceFor(trap.cr3, trap.is64);
			if (space === null) continue;
			const phys: number[] = [];
			for (let i = 0; i < TRAP_BYTES; i++) phys.push(space.translate(trap.va + BigInt(i)));
			if (phys.some((p) => p < 0)) continue;
			if (trap.active && phys[0] === trap.phys[0] && this.trapBytesPresent(trap)) continue;
			if (trap.active) this.byPhys.delete(trap.phys[0]);
			trap.active = false;
			trap.phys = phys;
			if (this.originalPresent(trap) && !this.byPhys.has(phys[0])) this.arm(trap);
		}
	}

	// Restores the original bytes of every armed trap whose bytes are still ours.
	disarmAll(): void {
		for (const trap of this.traps) {
			if (trap.active && this.trapBytesPresent(trap)) this.writeTrapBytes(trap, trap.original);
			trap.active = false;
		}
		this.byPhys.clear();
	}

	rearmAll(): void {
		for (const trap of this.traps) {
			if (!trap.active && this.originalPresent(trap) && !this.byPhys.has(trap.phys[0])) this.arm(trap);
		}
	}

	// Forgets every trap without touching RAM (after a snapshot restore replaced it).
	forgetAll(): void {
		this.traps.length = 0;
		this.byPhys.clear();
		this.pendingCycles = 0;
	}

	removeTraps(pred: (t: GuestHleTrap) => boolean): void {
		for (let i = this.traps.length - 1; i >= 0; i--) {
			const t = this.traps[i];
			if (!pred(t)) continue;
			if (t.active && this.trapBytesPresent(t)) this.writeTrapBytes(t, t.original);
			if (t.active) this.byPhys.delete(t.phys[0]);
			this.traps.splice(i, 1);
		}
	}

	withDisarmed<T>(fn: () => T): T {
		const any = this.traps.some((t) => t.active);
		if (!any) return fn();
		this.disarmAll();
		try {
			return fn();
		} finally {
			this.rearmAll();
		}
	}

	findByPhys(pa: number): GuestHleTrap | null {
		return this.byPhys.get(pa) ?? null;
	}

	dispatch(cpu: GuestHleCpu): void {
		let pa: number;
		let entry: GuestVa;
		if (cpu.is64) {
			entry = (cpu.getIp() - BigInt(TRAP_BYTES)) & MASK64;
			pa = cpu.translate(entry, false);
		} else {
			entry = (cpu.ip32() - TRAP_BYTES) >>> 0;
			pa = cpu.translate32(entry, false);
		}
		const trap = this.byPhys.get(pa);
		if (trap === undefined || !trap.active || (cpu.cpl !== 0 && !trap.spec.userMode)) {
			// a stale or foreign trap byte sequence: 0xFE /7 is an invalid opcode on hardware
			cpu.setIp(BigInt(entry));
			cpu.raiseInvalidOpcode();
		}
		const ctx = this.ctx.bind(cpu, trap);
		const res = trap.spec.handler(ctx);
		trap.stats.calls++;
		if (res === 'decline') {
			trap.stats.declines++;
			this.emulatePrologue(cpu, ctx, trap, Number(entry));
		}
	}

	private emulatePrologue(cpu: GuestHleCpu, ctx: GuestHleCallContext, trap: GuestHleTrap, entry: number): void {
		const pro = trap.prologue;
		if (pro === null) throw new Error(`guest HLE ${trap.spec.name} declined without an emulable prologue`);
		// probe the pushes first so a fault leaves every register untouched
		let sp = Number(cpu.getReg(REG_ESP) & 0xFFFFFFFFn);
		const pushes = pro.ops.filter((o) => o.kind === 'push').length;
		if (pushes > 0) ctx.probe((sp - pushes * 4) >>> 0, pushes * 4, true);
		const loads: number[] = [];
		let probeSp = sp;
		for (const op of pro.ops) {
			if (op.kind === 'push') probeSp = (probeSp - 4) >>> 0;
			if (op.kind === 'loadEspRel') loads.push(op.size === 2 ? ctx.readU16((probeSp + op.disp) >>> 0) : ctx.readU32((probeSp + op.disp) >>> 0));
		}
		let li = 0;
		for (const op of pro.ops) {
			if (op.kind === 'push') {
				sp = (sp - 4) >>> 0;
				ctx.writeU32(sp, Number(cpu.getReg(op.reg) & 0xFFFFFFFFn));
				cpu.setReg(REG_ESP, BigInt(sp));
			} else if (op.kind === 'movEbpEsp') {
				cpu.setReg(REG_EBP, BigInt(sp));
			} else if (op.kind === 'loadEspRel') {
				const v = loads[li++];
				if (op.size === 2) {
					const old = cpu.getReg(op.reg) & 0xFFFF0000n;
					cpu.setReg(op.reg, old | BigInt(v & 0xFFFF));
				} else {
					cpu.setReg(op.reg, BigInt(v >>> 0));
				}
			}
		}
		cpu.setIp32((entry + pro.length) >>> 0);
	}
}

// ---------------------------------------------------------------------------
// Kernel targets
// ---------------------------------------------------------------------------

// vibeDOS guest time model: one instruction is one TSC cycle is 10 ns (vibeDos.ts stepFrame).
export const GUEST_CYCLES_PER_US = 100;
const MAX_STALL_US = 1_000_000;

const STATUS_SUCCESS = 0;
const COMPRESSION_FORMAT_LZNT1 = 2;

export interface KernelTarget {
	module: 'ntoskrnl.exe' | 'hal.dll';
	export: string;
	spec: GuestHleTrapSpec;
	// trapped unless the VM asks for a target list; the memory routines are not: each trap
	// round trip costs 0.6-0.9 us on Cpu16 against 0.1-0.6 us for the JIT-compiled guest code
	// up to 4 KiB (measured 2026-12-11), so they are opt-in for large-buffer workloads
	byDefault: boolean;
}

// KeStallExecutionProcessor(ULONG MicroSeconds). The NT 4.0 and XP HALs spin
// StallScaleFactor * us iterations of "sub eax,1; jnz"; the trap advances guest time by
// exactly what that loop would have taken. Other HALs (timer polling on Vista and later)
// advance by the nominal 100 cycles per microsecond.
const stallSpec: GuestHleTrapSpec = {
	name: 'KeStallExecutionProcessor',
	convention: 'stdcall',
	argCount: 1,
	signatures: [
		// NT 4.0 / XP UP and ACPI HALs: [push ebx; xor eax,eax; cpuid; pop ebx;] mov ecx,[esp+4]; jecxz
		'8b4c2404e3??a1????????f7e1',
		'5333c00fa25b8b4c2404e3??a1????????f7e1',
		// hot-patchable prologue (Server 2003, Vista and later)
		'8bff558bec',
	],
	prepare: (b): Record<string, number | bigint> => {
		const at = matchSignature(b, '5333c00fa25b') ? 6 : 0;
		if (b[at] === 0x8B && b[at + 1] === 0x4C && b[at + 4] === 0xE3 && b[at + 6] === 0xA1) {
			return { scaleVa: BigInt(u32le(b, at + 7)) };
		}
		return {};
	},
	handler: (ctx) => {
		const us = Math.min(ctx.argU32(0), MAX_STALL_US);
		let cycles = us * GUEST_CYCLES_PER_US;
		const scaleVa = ctx.trap.data.scaleVa;
		if (typeof scaleVa === 'bigint' && us > 0) {
			const scale = ctx.readU32(scaleVa);
			// mul ecx keeps the low 32 bits in eax; two instructions per iteration
			const iterations = Number((BigInt(scale) * BigInt(us)) & 0xFFFFFFFFn);
			cycles = iterations * 2 + 8;
		}
		ctx.advanceTime(cycles);
		ctx.ret(0);
		return 'return';
	},
};

// The hand-written i386 Rtl memory routines are byte-identical from NT 4.0 to Windows 10.
const zeroSpec: GuestHleTrapSpec = {
	name: 'RtlZeroMemory',
	convention: 'stdcall',
	argCount: 2,
	signatures: ['578b7c24088b4c240c33c0fc8bd183e203c1e902f3ab'],
	handler: (ctx) => {
		const dst = ctx.argPtr(0);
		const len = ctx.argSize(1);
		ctx.fillBytes(dst, 0, len);
		ctx.trap.stats.bytes += len;
		ctx.ret(0);
		return 'return';
	},
};

const fillSpec: GuestHleTrapSpec = {
	name: 'RtlFillMemory',
	convention: 'stdcall',
	argCount: 3,
	signatures: ['578b7c24088b4c240c8a4424108ae0c1e0108a4424108ae0fc8bd183e203c1e902f3ab'],
	handler: (ctx) => {
		const dst = ctx.argPtr(0);
		const len = ctx.argSize(1);
		const fill = ctx.argU32(2) & 0xFF;
		ctx.fillBytes(dst, fill, len);
		ctx.trap.stats.bytes += len;
		ctx.ret((fill * 0x01010101) >>> 0);
		return 'return';
	},
};

const fillUlongSpec: GuestHleTrapSpec = {
	name: 'RtlFillMemoryUlong',
	convention: 'stdcall',
	argCount: 3,
	signatures: ['578b7c24088b4c240c8b442410c1e902f3ab5fc20c00'],
	handler: (ctx) => {
		const dst = ctx.argPtr(0);
		const len = ctx.argSize(1);
		const pattern = ctx.argU32(2);
		ctx.fillPattern32(dst, pattern, len);
		ctx.trap.stats.bytes += len & ~3;
		ctx.ret(pattern);
		return 'return';
	},
};

const moveSpec: GuestHleTrapSpec = {
	name: 'RtlMoveMemory',
	convention: 'stdcall',
	argCount: 3,
	signatures: ['56578b7424108b7c240c8b4c2414fc3bf7761a'],
	handler: (ctx) => {
		const dst = ctx.argPtr(0);
		const src = ctx.argPtr(1);
		const len = ctx.argSize(2);
		ctx.moveBytes(dst, src, len);
		ctx.trap.stats.bytes += len;
		ctx.ret(0);
		return 'return';
	},
};

const compareSpec: GuestHleTrapSpec = {
	name: 'RtlCompareMemory',
	convention: 'stdcall',
	argCount: 3,
	signatures: ['5657fc8b74240c8b7c24108b4c2414c1e9027404f3a77516'],
	handler: (ctx) => {
		const a = ctx.argPtr(0);
		const b = ctx.argPtr(1);
		const len = ctx.argSize(2);
		const eq = ctx.compareBytes(a, b, len);
		ctx.trap.stats.bytes += len;
		ctx.ret(eq);
		return 'return';
	},
};

// CRT memset/memcpy/memmove exported by ntoskrnl (cdecl, return the destination). The
// kernel's memcpy is the overlap-safe memmove body.
const memsetSpec: GuestHleTrapSpec = {
	name: 'memset',
	convention: 'cdecl',
	argCount: 3,
	signatures: ['8b54240c8b4c240485d274??33c08a442408578bf983fa0472'],
	handler: (ctx) => {
		const dst = ctx.argPtr(0);
		const fill = ctx.argU32(1) & 0xFF;
		const len = ctx.argSize(2);
		ctx.fillBytes(dst, fill, len);
		ctx.trap.stats.bytes += len;
		ctx.ret(dst);
		return 'return';
	},
};

function memmoveSpec(name: string): GuestHleTrapSpec {
	return {
		name,
		convention: 'cdecl',
		argCount: 3,
		signatures: [
			// XP, Windows 7, Windows 10
			'558bec57568b750c8b4d108b7d088bc18bd103c63bfe76083bf80f82',
			// NT 4.0
			'558bec57568b750c8b7d088b4d103bfe760c8bc603c13bf80f82',
		],
		handler: (ctx) => {
			const dst = ctx.argPtr(0);
			const src = ctx.argPtr(1);
			const len = ctx.argSize(2);
			ctx.moveBytes(dst, src, len);
			ctx.trap.stats.bytes += len;
			ctx.ret(dst);
			return 'return';
		},
	};
}

// LZNT1 chunks decompress independently. Every non-final chunk stands for 4096 output bytes;
// Windows versions differ on how they pad a short one, so such buffers decline to the guest.
export function decompressLznt1Exact(src: Uint8Array, outLimit: number): Uint8Array | null {
	const parts: Uint8Array[] = [];
	let total = 0;
	let pos = 0;
	while (pos + 2 <= src.length) {
		const header = src[pos] | (src[pos + 1] << 8);
		if (header === 0) break;
		const chunkLen = (header & 0x0FFF) + 3;
		if (pos + chunkLen > src.length) return null;
		const res = decompressLznt1(src.subarray(pos, pos + chunkLen), 0x1000);
		if (res.status !== STATUS_SUCCESS) return null;
		pos += chunkLen;
		const last = pos + 2 > src.length || (src[pos] | (src[pos + 1] << 8)) === 0;
		if (!last && res.data.length !== 0x1000) return null;
		total += res.data.length;
		if (total > outLimit) return null;
		parts.push(res.data);
	}
	if (pos + 2 > src.length && pos !== src.length) return null;
	const out = new Uint8Array(total);
	let o = 0;
	for (const p of parts) {
		out.set(p, o);
		o += p.length;
	}
	return out;
}

const MAX_DECOMPRESS_BYTES = 16 * 1024 * 1024;

// RtlDecompressBuffer(USHORT Format, PUCHAR Out, ULONG OutSize, PUCHAR In, ULONG InSize,
// PULONG FinalSize). LZNT1 runs on the host; every other format, error and edge case
// declines to the original guest code.
const decompressSpec: GuestHleTrapSpec = {
	name: 'RtlDecompressBuffer',
	convention: 'stdcall',
	argCount: 6,
	mayDecline: true,
	signatures: [
		// XP and later: mov edi,edi; push ebp; mov ebp,esp
		'8bff558bec',
		// NT 4.0: push ebp; mov cx,[esp+8]
		'55668b4c2408',
	],
	handler: (ctx) => {
		const format = ctx.argU32(0) & 0xFF;
		if (format !== COMPRESSION_FORMAT_LZNT1) return 'decline';
		const out = ctx.argPtr(1);
		const outSize = ctx.argU32(2);
		const inp = ctx.argPtr(3);
		const inSize = ctx.argU32(4);
		const finalPtr = ctx.argPtr(5);
		if (ctx.isNull(out) || ctx.isNull(inp) || ctx.isNull(finalPtr) || inSize > MAX_DECOMPRESS_BYTES) return 'decline';
		const src = ctx.readBytes(inp, inSize);
		const data = decompressLznt1Exact(src, outSize);
		if (data === null || data.length === 0) return 'decline';
		ctx.probe(out, data.length, true);
		ctx.probe(finalPtr, 4, true);
		ctx.writeBytes(out, data);
		ctx.writeU32(finalPtr, data.length);
		ctx.trap.stats.bytes += data.length;
		ctx.ret(STATUS_SUCCESS);
		return 'return';
	},
};

export const KERNEL_TARGETS_X86: KernelTarget[] = [
	{ module: 'hal.dll', export: 'KeStallExecutionProcessor', spec: stallSpec, byDefault: true },
	{ module: 'ntoskrnl.exe', export: 'KeStallExecutionProcessor', spec: stallSpec, byDefault: true },
	{ module: 'ntoskrnl.exe', export: 'RtlDecompressBuffer', spec: decompressSpec, byDefault: true },
	{ module: 'ntoskrnl.exe', export: 'RtlZeroMemory', spec: zeroSpec, byDefault: false },
	{ module: 'ntoskrnl.exe', export: 'RtlFillMemory', spec: fillSpec, byDefault: false },
	{ module: 'ntoskrnl.exe', export: 'RtlFillMemoryUlong', spec: fillUlongSpec, byDefault: false },
	{ module: 'ntoskrnl.exe', export: 'RtlMoveMemory', spec: moveSpec, byDefault: false },
	{ module: 'ntoskrnl.exe', export: 'RtlCompareMemory', spec: compareSpec, byDefault: false },
	{ module: 'ntoskrnl.exe', export: 'memset', spec: memsetSpec, byDefault: false },
	{ module: 'ntoskrnl.exe', export: 'memcpy', spec: memmoveSpec('memcpy'), byDefault: false },
	{ module: 'ntoskrnl.exe', export: 'memmove', spec: memmoveSpec('memmove'), byDefault: false },
];

export interface GuestKernelHleOptions {
	enabled?: boolean;
	// export names to trap; default: every target with byDefault
	targets?: string[];
	// export names to leave alone, for example ['memcpy']
	exclude?: string[];
	// guest instructions between discovery polls while ntoskrnl/hal are not trapped yet
	pollInterval?: number;
	log?: (msg: string) => void;
}

// Exports trapped in one module, so a module is processed once per load address.
export function installExportTraps(
	traps: GuestTrapManager,
	space: GuestAddressSpace,
	mod: GuestModule,
	targets: { export: string; spec: GuestHleTrapSpec }[],
	allowDiscardable = false,
): { installed: GuestHleTrap[]; pending: string[] } {
	const installed: GuestHleTrap[] = [];
	const pending: string[] = [];
	for (const t of targets) {
		const exp = mod.image.exports.get(t.export);
		if (exp === undefined || exp.forwarder) continue;
		const sec = sectionForRva(mod.image, exp.rva);
		if (sec === null || (sec.characteristics & IMAGE_SCN_MEM_EXECUTE) === 0) continue;
		if (!allowDiscardable && (sec.characteristics & IMAGE_SCN_MEM_DISCARDABLE) !== 0) continue;
		const va = mod.base + BigInt(exp.rva);
		if (space.translate(va) < 0 || space.translate(va + BigInt(TRAP_BYTES - 1)) < 0) {
			pending.push(t.export);
			continue;
		}
		const spec = { ...t.spec, name: `${mod.name}!${t.export}` };
		const trap = traps.installTrap(space, va, spec);
		if (trap !== null) installed.push(trap);
	}
	return { installed, pending };
}

// Per-VM kernel HLE driver: polls for ntoskrnl/hal after they load, traps the targets and
// keeps the traps valid. vibeDos.stepFrame calls poll() and folds takeTimeCycles() into
// guest time.
export class GuestKernelHle {
	readonly traps: GuestTrapManager;
	private enabled: boolean;
	private readonly exclude: Set<string>;
	private readonly only: Set<string> | null;
	private readonly pollInterval: number;
	private readonly log: ((msg: string) => void) | null;
	private sincePoll = 0;
	private polls = 0;
	private kernelBase = -1n;
	private kernelIs64 = false;
	private pendingExports = new Set<string>();
	private discoveryDone = false;

	constructor(
		private readonly memory: GuestHleHostMemory,
		options?: GuestKernelHleOptions,
	) {
		this.traps = new GuestTrapManager(memory);
		this.enabled = options?.enabled ?? true;
		this.exclude = new Set(options?.exclude ?? []);
		this.only = options?.targets ? new Set(options.targets) : null;
		this.pollInterval = options?.pollInterval ?? 20_000_000;
		this.log = options?.log ?? null;
	}

	selectedTargets(): KernelTarget[] {
		return KERNEL_TARGETS_X86.filter(
			(t) => !this.exclude.has(t.export) && (this.only === null ? t.byDefault : this.only.has(t.export)),
		);
	}

	isEnabled(): boolean {
		return this.enabled;
	}

	setEnabled(on: boolean): void {
		if (on === this.enabled) return;
		this.enabled = on;
		if (on) {
			this.traps.rearmAll();
		} else {
			this.traps.disarmAll();
		}
	}

	takeTimeCycles(): number {
		return this.traps.takeCycles();
	}

	withUnpatched<T>(fn: () => T): T {
		return this.traps.withDisarmed(fn);
	}

	// RAM was replaced by a snapshot: forget traps and rediscover.
	onRestore(): void {
		this.traps.forgetAll();
		this.kernelBase = -1n;
		this.pendingExports.clear();
		this.discoveryDone = false;
		this.sincePoll = this.pollInterval;
	}

	onReset(): void {
		this.onRestore();
	}

	private spaceFor(cpu: Cpu16, cr3?: bigint, pointerSize?: 4 | 8): GuestAddressSpace {
		const paging = pagingStateFor(cpu);
		return new GuestAddressSpace(this.memory, cr3 === undefined ? paging : { ...paging, cr3 }, pointerSize);
	}

	// `allowed` is false while the machine runs APs in external workers: their DosMemory has
	// no callback table, so every trap is removed.
	poll(cpu: Cpu16, executed: number, allowed = true): void {
		if (!allowed) {
			if (this.traps.installed.some((t) => t.active)) this.traps.disarmAll();
			return;
		}
		if (!this.enabled) return;
		this.sincePoll += executed;
		const interval = this.discoveryDone ? this.pollInterval * 10 : this.pollInterval;
		if (this.sincePoll < interval) return;
		this.sincePoll = 0;
		if (((cpu.mmu.cr0 & 0x80000001) >>> 0) !== 0x80000001 && !cpu.isLongMode64()) return;
		this.polls++;
		const space = this.spaceFor(cpu);
		if (this.traps.installed.length > 0) {
			this.traps.revalidate((cr3, is64) =>
				!is64 || space.paging.longMode ? this.spaceFor(cpu, cr3, is64 ? 8 : 4) : null,
			);
		}
		if (this.discoveryDone) return;
		// kernel targets exist for i386 only until x64.ts dispatches the trap opcode
		if (space.paging.longMode) return;
		const mods = discoverKernelModules(space, idtBaseFor(cpu));
		const nt = mods.find((m) => m.name === 'ntoskrnl.exe');
		if (nt === undefined) return;
		if (nt.base !== this.kernelBase || space.is64 !== this.kernelIs64) {
			this.kernelBase = nt.base;
			this.kernelIs64 = space.is64;
			this.pendingExports = new Set(this.selectedTargets().map((t) => `${t.module}!${t.export}`));
		}
		for (const mod of mods) {
			const targets = this.selectedTargets().filter(
				(t) => t.module === mod.name && this.pendingExports.has(`${t.module}!${t.export}`),
			);
			if (targets.length === 0) continue;
			const res = installExportTraps(this.traps, space, mod, targets);
			for (const t of targets) {
				if (!res.pending.includes(t.export)) this.pendingExports.delete(`${t.module}!${t.export}`);
			}
			for (const trap of res.installed) this.log?.(`guest HLE: trapped ${trap.spec.name} at 0x${trap.va.toString(16)}`);
		}
		// drop targets whose module never appears (ntoskrnl-exported stall on older kernels)
		if (mods.some((m) => m.name === 'hal.dll')) {
			for (const key of [...this.pendingExports]) {
				const modName = key.slice(0, key.indexOf('!'));
				if (!mods.some((m) => m.name === modName)) this.pendingExports.delete(key);
			}
			if (this.pendingExports.size === 0) this.discoveryDone = true;
		}
	}

	summary(verbose = false): string {
		const t = this.traps.installed;
		if (!verbose) {
			const calls = t.reduce((a, x) => a + x.stats.calls, 0);
			return `hle traps=${t.filter((x) => x.active).length} calls=${calls}`;
		}
		return t
			.map(
				(x) =>
					`${x.spec.name}: calls=${x.stats.calls} declines=${x.stats.declines} bytes=${x.stats.bytes} cycles=${x.stats.cycles}${x.active ? '' : ' (inactive)'}`,
			)
			.join('\n');
	}
}
