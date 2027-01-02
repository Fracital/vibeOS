// Guest function HRT: finds known exports in a running Windows guest (ntoskrnl.exe, hal.dll,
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
import { CpuException, EXC_GP, EXC_UD } from './pmode';
import { X64Fault } from './x64';
import { decompressLznt1 } from '../nt/ntdll/rtl';
import { sha1Blocks, sha256Blocks } from './shaBlocks';
import { Win32kHle, win32kBaseFromModuleList, type Win32kHleOptions } from './win32kHle';
import { GuestWinsockHle, type GuestWinsockHleOptions } from './guestWinsockHle';
import { ExplorerHlePatches, type ExplorerHlePatchesOptions } from './explorerHlePatches';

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
	// EFLAGS.IF
	interruptsEnabled(): boolean;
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
	// The I/O port bus as the guest's IN/OUT instructions reach it.
	in8(port: number): number;
	out8(port: number, v: number): void;
}

export type GuestHleConvention = 'stdcall' | 'cdecl' | 'fastcall' | 'ms64';
// 'retry' leaves the CPU at the function entry with no guest state changed, so pending
// interrupts are taken before the trap runs again (a guest routine that would spin with
// interrupts enabled until a timer tick)
export type GuestHleResult = 'return' | 'decline' | 'retry';

export interface GuestHleTrapSpec {
	// stats key, for example 'hal.dll!KeStallExecutionProcessor'
	name: string;
	convention: GuestHleConvention;
	// argument count; stdcall/fastcall pop the stack-passed part of it on return
	argCount: number;
	// hex byte patterns with ?? wildcards, matched at the entry; at least one must match
	signatures: string[];
	// extra validation and per-trap data from the entry bytes (160 bytes); null rejects
	prepare?: (entry: Uint8Array, va: bigint) => Record<string, number | bigint> | null;
	handler: (ctx: GuestHleCallContext) => GuestHleResult;
	// the handler may answer 'decline'; then the overwritten prologue must be emulable
	mayDecline?: boolean;
	// accept hits at CPL 3 (user-mode images)
	userMode?: boolean;
	// the target lies in session space (win32k.sys and display drivers): it is revalidated only
	// through an address space of the session (win32kHle.ts), never through the CR3 it was
	// installed with, whose process may have exited
	sessionSpace?: boolean;
	// the target lies in a user-mode DLL shared by many processes (guestWinsockHle.ts), which
	// revalidates it through a process that maps the DLL, never through the CR3 it was installed with
	processImage?: boolean;
}

export interface GuestHleTrapStats {
	calls: number;
	declines: number;
	retries: number;
	bytes: number;
	cycles: number;
}

interface PrologueOp {
	kind: 'push' | 'pushImm' | 'nop' | 'movEbpEsp' | 'movImm32' | 'loadEspRel';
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
// emulate them and continue in the original code. Only plain register/immediate pushes,
// mov edi,edi, mov ebp,esp, mov r32,imm32 and loads from [esp+disp8] are accepted: none of them touch flags.
export function decodePrologue(bytes: Uint8Array): { ops: PrologueOp[]; length: number } | null {
	const ops: PrologueOp[] = [];
	let p = 0;
	while (p < TRAP_BYTES) {
		if (p >= bytes.length) return null;
		const b = bytes[p];
		if (b >= 0x50 && b <= 0x57) {
			ops.push({ kind: 'push', reg: b - 0x50, disp: 0, size: 4 });
			p += 1;
			continue;
		}
		if (b === 0x6A && p + 2 <= bytes.length) {
			// push imm8 (sign-extended to 32-bit)
			const imm = (bytes[p + 1] << 24) >> 24;
			ops.push({ kind: 'pushImm', reg: 0, disp: imm >>> 0, size: 4 });
			p += 2;
			continue;
		}
		if (b === 0x68 && p + 5 <= bytes.length) {
			ops.push({ kind: 'pushImm', reg: 0, disp: u32le(bytes, p + 1), size: 4 });
			p += 5;
			continue;
		}
		if (b >= 0xB8 && b <= 0xBF && p + 5 <= bytes.length) {
			ops.push({ kind: 'movImm32', reg: b - 0xB8, disp: u32le(bytes, p + 1), size: 4 });
			p += 5;
			continue;
		}
		if (b === 0x8B && p + 2 <= bytes.length && bytes[p + 1] === 0xFF) {
			ops.push({ kind: 'nop', reg: 0, disp: 0, size: 4 });
			p += 2;
			continue;
		}
		if (b === 0x8B && p + 2 <= bytes.length && bytes[p + 1] === 0xEC) {
			ops.push({ kind: 'movEbpEsp', reg: 0, disp: 0, size: 4 });
			p += 2;
			continue;
		}
		const has66 = b === 0x66;
		const q = has66 ? p + 1 : p;
		if (q + 4 <= bytes.length) {
			const modrm = bytes[q + 1];
			if (bytes[q] === 0x8B && (modrm & 0xC7) === 0x44 && bytes[q + 2] === 0x24) {
				ops.push({ kind: 'loadEspRel', reg: (modrm >> 3) & 7, disp: bytes[q + 3], size: has66 ? 2 : 4 });
				p = q + 4;
				continue;
			}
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
	private readonly ramSize: number;
	// 32-bit calls: return address and stack arguments read with one translation, because
	// per-argument page walks were a third of the trap's cost
	private readonly frame = new Uint32Array(9);
	private frameLen = 0;

	constructor(
		readonly mem: GuestHleMemory,
		private readonly onCycles: (n: number) => void,
	) {
		this.ramSize = mem.ramSize;
	}

	bind(cpu: GuestHleCpu, trap: GuestHleTrap): this {
		this.cpu = cpu;
		this.trap = trap;
		this.is64Mode = cpu.is64;
		this.frameLen = 0;
		if (!cpu.is64) this.loadFrame32();
		return this;
	}

	private loadFrame32(): void {
		const spec = this.trap.spec;
		const stackArgs = spec.convention === 'fastcall' ? Math.max(0, spec.argCount - 2) : spec.argCount;
		const n = Math.min(stackArgs, this.frame.length - 1) + 1;
		const esp = this.cpu.reg32(REG_ESP);
		if ((esp & 0xFFF) > 0x1000 - 4 * n) return;
		const pa = this.cpu.translate32(esp, false);
		if (!this.isRam(pa, 4 * n)) return;
		const view = this.mem.view;
		for (let k = 0; k < n; k++) this.frame[k] = view.getUint32(pa + 4 * k, true);
		this.frameLen = n;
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
		let slot = i;
		if (this.trap.spec.convention === 'fastcall') {
			if (i === 0) return this.cpu.reg32(REG_ECX);
			if (i === 1) return this.cpu.reg32(REG_EDX);
			slot = i - 2;
		}
		if (slot + 1 < this.frameLen) return this.frame[slot + 1];
		return this.readU32(this.stackSlot32(slot));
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
		const retAddr = this.frameLen > 0 ? this.frame[0] : this.readU32(sp);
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
		return pa + len <= this.ramSize && (pa + len <= VGA_HOLE_START || pa >= VGA_HOLE_END);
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

	// Bytes from va up to the first page that does not translate (at most len).
	readablePrefix(va: GuestVa, len: number): number {
		let done = 0;
		while (done < len) {
			const cur = typeof va === 'number' ? (va + done) >>> 0 : (va + BigInt(done)) & MASK64;
			const n = Math.min(0x1000 - this.offInPage(cur), len - done);
			try {
				this.translateOne(cur, false);
			} catch (err) {
				if (err instanceof CpuException || err instanceof X64Fault) break;
				throw err;
			}
			done += n;
		}
		return done;
	}

	// Rewrites stack argument `slot` of a 32-bit call (the callee owns its argument area).
	setStackArgU32(slot: number, v: number): void {
		this.writeU32(this.stackSlot32(slot), v);
		if (slot + 1 < this.frameLen) this.frame[slot + 1] = v >>> 0;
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

	// Standard C memcmp: probes both ranges before returning unsigned byte difference.
	memcmpBytes(a: GuestVa, b: GuestVa, len: number): number {
		if (len <= 0) return 0;
		const x = this.readBytes(a, len);
		const y = this.readBytes(b, len);
		for (let i = 0; i < len; i++) {
			const diff = x[i] - y[i];
			if (diff !== 0) return diff;
		}
		return 0;
	}

	// Standard C strlen: scans page-by-page (throws restartable page fault on unmapped page).
	cStrLen(va: GuestVa, maxLen = 0x100000): number {
		let count = 0;
		while (count < maxLen) {
			const cur: GuestVa = typeof va === 'number' ? (va + count) >>> 0 : (va + BigInt(count)) & MASK64;
			const pa = this.translateOne(cur, false);
			const n = Math.min(0x1000 - this.offInPage(cur), maxLen - count);
			if (this.isRam(pa, n)) {
				const ram = this.mem.ram;
				for (let k = 0; k < n; k++) {
					if (ram[pa + k] === 0) return count + k;
				}
			} else {
				for (let k = 0; k < n; k++) {
					if (this.mem.readPhys8(pa + k) === 0) return count + k;
				}
			}
			count += n;
		}
		return -1;
	}

	// Standard C wcslen: scans UTF-16LE code units page-by-page (restartable on page fault).
	wStrLen(va: GuestVa, maxChars = 0x80000): number {
		let chars = 0;
		while (chars < maxChars) {
			const byteOff = chars * 2;
			const cur: GuestVa = typeof va === 'number' ? (va + byteOff) >>> 0 : (va + BigInt(byteOff)) & MASK64;
			const inPage = this.offInPage(cur);
			if (inPage + 2 > 0x1000) {
				const loPa = this.translateOne(cur, false);
				const nextVa: GuestVa = typeof cur === 'number' ? (cur + 1) >>> 0 : (cur + 1n) & MASK64;
				const hiPa = this.translateOne(nextVa, false);
				const lo = this.isRam(loPa, 1) ? this.mem.ram[loPa] : this.mem.readPhys8(loPa);
				const hi = this.isRam(hiPa, 1) ? this.mem.ram[hiPa] : this.mem.readPhys8(hiPa);
				if ((lo | (hi << 8)) === 0) return chars;
				chars++;
				continue;
			}
			const pa = this.translateOne(cur, false);
			const availChars = Math.min((0x1000 - inPage) >>> 1, maxChars - chars);
			if (this.isRam(pa, availChars * 2)) {
				const ram = this.mem.ram;
				for (let k = 0; k < availChars; k++) {
					if (ram[pa + k * 2] === 0 && ram[pa + k * 2 + 1] === 0) return chars + k;
				}
			} else {
				for (let k = 0; k < availChars; k++) {
					const lo = this.mem.readPhys8(pa + k * 2);
					const hi = this.mem.readPhys8(pa + k * 2 + 1);
					if ((lo | hi) === 0) return chars + k;
				}
			}
			chars += availChars;
		}
		return -1;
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
		interruptsEnabled: () => (cpu.eflags & 0x200) !== 0,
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
		interruptsEnabled: () => (x.rflags & 0x200n) !== 0n,
		raiseInvalidOpcode: () => {
			throw new X64Fault(EXC_UD);
		},
	};
}

const legacyAdapters = new WeakMap<Cpu16, GuestHleCpu>();
const longAdapters = new WeakMap<Cpu16, GuestHleCpu>();

let lastCpu: Cpu16 | null = null;
let lastLegacy: GuestHleCpu | null = null;

export function hleCpuFor(cpu: Cpu16): GuestHleCpu {
	const lm = cpu.isLongMode64();
	if (!lm && cpu === lastCpu && lastLegacy !== null) return lastLegacy;
	const cache = lm ? longAdapters : legacyAdapters;
	let a = cache.get(cpu);
	if (a === undefined) {
		a = lm ? longModeCpu(cpu) : legacyCpu(cpu);
		cache.set(cpu, a);
	}
	if (!lm) {
		lastCpu = cpu;
		lastLegacy = a;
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

// The KPCR, from the base of GDT descriptor 0x30 (the kernel's FS on x86 Windows NT); 0 if absent.
export function kpcrBase(cpu: Cpu16, space: GuestAddressSpace): bigint {
	if (cpu.isLongMode64()) return 0n;
	const d = space.readBytes(BigInt((cpu.gdtr.base + 0x30) >>> 0), 8);
	if (d === null || (d[5] & 0x80) === 0) return 0n;
	return BigInt((d[2] | (d[3] << 8) | (d[4] << 16) | (d[7] << 24)) >>> 0);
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
	// DosWasmJit dispatches traps with a nonzero entry inside its burst (memory.ts)
	readonly jitInlineCallbacks?: Uint8Array;
	in8?(port: number): number;
	out8?(port: number, value: number): void;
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
		in8: (port) => (memory.in8 ? memory.in8(port) & 0xFF : 0xFF),
		out8: (port, v) => memory.out8?.(port, v),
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
		this.setJitInline(true);
	}

	// A trap reached from JIT-compiled code runs without leaving the JIT burst: about 0.3 us
	// per call instead of 0.6 to 0.9 us through an interpreter step (measured 2026-12-11).
	setJitInline(on: boolean): void {
		if (this.host.jitInlineCallbacks !== undefined) this.host.jitInlineCallbacks[CB_GUEST_HLE] = on ? 1 : 0;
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
		const entry = space.readBytes(va, 160) ?? space.readBytes(va, 64) ?? space.readBytes(va, 16);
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
			stats: { calls: 0, declines: 0, retries: 0, bytes: 0, cycles: 0 },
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
	revalidate(spaceFor: (cr3: bigint, is64: boolean) => GuestAddressSpace | null, only?: (t: GuestHleTrap) => boolean): void {
		for (const trap of this.traps) {
			if (only !== undefined && !only(trap)) continue;
			const space = spaceFor(trap.cr3, trap.is64);
			if (space === null) continue;
			const phys: number[] = [];
			for (let i = 0; i < TRAP_BYTES; i++) phys.push(space.translate(trap.va + BigInt(i)));
			if (phys.some((p) => p < 0)) continue;
			// Never drop an active trap while its trap opcode is still present in the old physical frame
			// (for example when another process or a COW page maps the same VA to a different frame),
			// or callers still mapped to the old frame will execute an orphaned 0xFE 0x38 0xC0 and fault #UD.
			if (trap.active && this.trapBytesPresent(trap)) continue;
			if (trap.active) this.byPhys.delete(trap.phys[0]);
			trap.active = false;
			trap.phys = phys;
			if (this.originalPresent(trap) && !this.byPhys.has(phys[0])) this.arm(trap);
		}
	}

	// Restores the original bytes of every armed trap whose bytes are still ours.
	disarmAll(only?: (t: GuestHleTrap) => boolean): void {
		for (const trap of this.traps) {
			if (only !== undefined && !only(trap)) continue;
			if (trap.active && this.trapBytesPresent(trap)) this.writeTrapBytes(trap, trap.original);
			if (trap.active) this.byPhys.delete(trap.phys[0]);
			trap.active = false;
		}
		if (only === undefined) this.byPhys.clear();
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
		} else if (res === 'retry') {
			trap.stats.retries++;
			cpu.setIp(BigInt(entry));
		}
	}

	private emulatePrologue(cpu: GuestHleCpu, ctx: GuestHleCallContext, trap: GuestHleTrap, entry: number): void {
		const pro = trap.prologue;
		if (pro === null) throw new Error(`guest HRT ${trap.spec.name} declined without an emulable prologue`);
		// probe the pushes first so a fault leaves every register untouched
		let sp = Number(cpu.getReg(REG_ESP) & 0xFFFFFFFFn);
		const pushes = pro.ops.filter((o) => o.kind === 'push' || o.kind === 'pushImm').length;
		if (pushes > 0) {
			const needed = pushes * 4;
			if (sp < needed) throw new Error(`guest HRT ${trap.spec.name} stack underflow on prologue decline (esp=0x${sp.toString(16)})`);
			ctx.probe((sp - needed) >>> 0, needed, true);
		}
		const loads: number[] = [];
		let probeSp = sp;
		for (const op of pro.ops) {
			if (op.kind === 'push' || op.kind === 'pushImm') probeSp = (probeSp - 4) >>> 0;
			if (op.kind === 'loadEspRel') loads.push(op.size === 2 ? ctx.readU16((probeSp + op.disp) >>> 0) : ctx.readU32((probeSp + op.disp) >>> 0));
		}
		let li = 0;
		for (const op of pro.ops) {
			if (op.kind === 'push') {
				sp = (sp - 4) >>> 0;
				ctx.writeU32(sp, Number(cpu.getReg(op.reg) & 0xFFFFFFFFn));
				cpu.setReg(REG_ESP, BigInt(sp));
			} else if (op.kind === 'pushImm') {
				sp = (sp - 4) >>> 0;
				ctx.writeU32(sp, op.disp >>> 0);
				cpu.setReg(REG_ESP, BigInt(sp));
			} else if (op.kind === 'movEbpEsp') {
				cpu.setReg(REG_EBP, BigInt(sp));
			} else if (op.kind === 'movImm32') {
				cpu.setReg(op.reg, BigInt(op.disp >>> 0));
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
	module: string;
	// export name, or the routine's symbol name for a scanned target
	export: string;
	spec: GuestHleTrapSpec;
	// trapped unless the VM asks for a target list
	byDefault: boolean;
	// not exported: found by spec.signatures[0] in the module's executable non-discardable
	// sections; it must match exactly once and pass verify
	scan?: { verify?: (space: GuestAddressSpace, va: bigint) => boolean };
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

function memmoveSpec(name: string, userMode = false): GuestHleTrapSpec {
	return {
		name,
		convention: 'cdecl',
		argCount: 3,
		userMode,
		processImage: userMode,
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

function makeUserBulkSpec(base: GuestHleTrapSpec, name = base.name): GuestHleTrapSpec {
	return { ...base, name, userMode: true, processImage: true };
}

const memcmpSpec: GuestHleTrapSpec = {
	name: 'memcmp',
	convention: 'cdecl',
	argCount: 3,
	userMode: true,
	processImage: true,
	signatures: [
		'8b44240c85c074??53568b74240c8b542410',
		'558bec8b4d1085c974??56578b75088b7d0c',
	],
	handler: (ctx) => {
		const a = ctx.argPtr(0);
		const b = ctx.argPtr(1);
		const len = ctx.argSize(2);
		const diff = ctx.memcmpBytes(a, b, len);
		ctx.trap.stats.bytes += len;
		ctx.ret(diff | 0);
		return 'return';
	},
};

const strlenSpec: GuestHleTrapSpec = {
	name: 'strlen',
	convention: 'cdecl',
	argCount: 1,
	userMode: true,
	processImage: true,
	mayDecline: true,
	signatures: [
		'8b4c2404f7c10300000074',
		'558bec8b45088bd08a084084c975',
	],
	handler: (ctx) => {
		const s = ctx.argPtr(0);
		const len = ctx.cStrLen(s);
		if (len < 0) return 'decline';
		ctx.trap.stats.bytes += len + 1;
		ctx.ret(len >>> 0);
		return 'return';
	},
};

const wcslenSpec: GuestHleTrapSpec = {
	name: 'wcslen',
	convention: 'cdecl',
	argCount: 1,
	userMode: true,
	processImage: true,
	mayDecline: true,
	signatures: [
		'8b442404668b0883c0026685c975',
		'558bec8b45088bd0668b0883c0026685c975',
	],
	handler: (ctx) => {
		const s = ctx.argPtr(0);
		const len = ctx.wStrLen(s);
		if (len < 0) return 'decline';
		ctx.trap.stats.bytes += (len + 1) * 2;
		ctx.ret(len >>> 0);
		return 'return';
	},
};

export const USER_BULK_SPECS_X86 = {
	RtlZeroMemory: makeUserBulkSpec(zeroSpec, 'RtlZeroMemory'),
	RtlFillMemory: makeUserBulkSpec(fillSpec, 'RtlFillMemory'),
	RtlMoveMemory: makeUserBulkSpec(moveSpec, 'RtlMoveMemory'),
	RtlCopyMemory: makeUserBulkSpec(moveSpec, 'RtlCopyMemory'),
	memset: makeUserBulkSpec(memsetSpec, 'memset'),
	memcpy: memmoveSpec('memcpy', true),
	memmove: memmoveSpec('memmove', true),
	memcmp: memcmpSpec,
	strlen: strlenSpec,
	wcslen: wcslenSpec,
} as const;

export const USER_BULK_TARGETS_X86: KernelTarget[] = [
	{ module: 'ntdll.dll', export: 'RtlZeroMemory', spec: USER_BULK_SPECS_X86.RtlZeroMemory, byDefault: true },
	{ module: 'ntdll.dll', export: 'RtlFillMemory', spec: USER_BULK_SPECS_X86.RtlFillMemory, byDefault: true },
	{ module: 'ntdll.dll', export: 'RtlMoveMemory', spec: USER_BULK_SPECS_X86.RtlMoveMemory, byDefault: true },
	{ module: 'ntdll.dll', export: 'RtlCopyMemory', spec: USER_BULK_SPECS_X86.RtlCopyMemory, byDefault: true },
	{ module: 'ntdll.dll', export: 'memset', spec: USER_BULK_SPECS_X86.memset, byDefault: true },
	{ module: 'ntdll.dll', export: 'memcpy', spec: USER_BULK_SPECS_X86.memcpy, byDefault: true },
	{ module: 'ntdll.dll', export: 'memmove', spec: USER_BULK_SPECS_X86.memmove, byDefault: true },
	{ module: 'ntdll.dll', export: 'memcmp', spec: USER_BULK_SPECS_X86.memcmp, byDefault: true },
	{ module: 'ntdll.dll', export: 'strlen', spec: USER_BULK_SPECS_X86.strlen, byDefault: true },
	{ module: 'ntdll.dll', export: 'wcslen', spec: USER_BULK_SPECS_X86.wcslen, byDefault: true },
	{ module: 'msvcrt.dll', export: 'memset', spec: USER_BULK_SPECS_X86.memset, byDefault: true },
	{ module: 'msvcrt.dll', export: 'memcpy', spec: USER_BULK_SPECS_X86.memcpy, byDefault: true },
	{ module: 'msvcrt.dll', export: 'memmove', spec: USER_BULK_SPECS_X86.memmove, byDefault: true },
	{ module: 'msvcrt.dll', export: 'memcmp', spec: USER_BULK_SPECS_X86.memcmp, byDefault: true },
	{ module: 'msvcrt.dll', export: 'strlen', spec: USER_BULK_SPECS_X86.strlen, byDefault: true },
	{ module: 'msvcrt.dll', export: 'wcslen', spec: USER_BULK_SPECS_X86.wcslen, byDefault: true },
	{ module: 'kernel32.dll', export: 'RtlZeroMemory', spec: USER_BULK_SPECS_X86.RtlZeroMemory, byDefault: true },
	{ module: 'kernel32.dll', export: 'RtlFillMemory', spec: USER_BULK_SPECS_X86.RtlFillMemory, byDefault: true },
	{ module: 'kernel32.dll', export: 'RtlMoveMemory', spec: USER_BULK_SPECS_X86.RtlMoveMemory, byDefault: true },
	{ module: 'kernel32.dll', export: 'RtlCopyMemory', spec: USER_BULK_SPECS_X86.RtlCopyMemory, byDefault: true },
];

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

// KeQueryPerformanceCounter(PLARGE_INTEGER Frequency) of the NT 4.0 and XP standard PC HAL
// (halx86): the 8254 count since the last clock tick, latched through ports 0x43/0x40, added
// to the tick-accumulated counter, clamped against the last value returned, at 1193182 Hz.
// The handler runs the same computation on the same state (the latch goes through the port
// bus, so the emulated PIT sees the identical access), and saves the three port exits and
// about 50 instructions per call. Only the entry bytes, with relocated addresses wildcarded,
// are trusted; the guest variables come from the matched code.
const qpcPitSpec: GuestHleTrapSpec = {
	name: 'KeQueryPerformanceCounter',
	convention: 'stdcall',
	argCount: 1,
	signatures: [
		'833d????????000f848400000053569cfa8b1d????????8b35????????b000e643eb00e440eb000fb6c8e440' +
			'8ae89d90eb009cfaa1????????8b15????????3bc375ce3bd675caf7d9030d????????734d03c183d200' +
			'3b15????????725975083b05????????724fa3????????8915????????9d837c240c0074118b4c240c' +
			'c701????????c74104000000005e5bc20400',
	],
	prepare: (b): Record<string, number | bigint> | null => {
		const rollover = u32le(b, 2);
		const low = u32le(b, 19);
		const high = u32le(b, 25);
		const lastHi = u32le(b, 88);
		const lastLo = u32le(b, 98);
		const consistent =
			u32le(b, 75) === rollover &&
			u32le(b, 53) === low &&
			u32le(b, 59) === high &&
			high === low + 4 &&
			u32le(b, 105) === lastLo &&
			u32le(b, 111) === lastHi &&
			lastHi === lastLo + 4;
		if (!consistent) return null;
		return { rollover, low, high, lastLo, lastHi, freq: u32le(b, 129) };
	},
	handler: (ctx) => {
		const d = ctx.trap.data as Record<string, number>;
		const rollover = ctx.readU32(d.rollover);
		if (rollover === 0) {
			// timer not initialized: EDX:EAX = 0, Frequency untouched
			ctx.ret(0, true);
			return 'return';
		}
		const freqPtr = ctx.argPtr(0);
		if (!ctx.isNull(freqPtr)) ctx.probe(freqPtr, 8, true);
		const ie = ctx.cpu.interruptsEnabled();
		for (let pass = 0; pass < 4; pass++) {
			const baseLo = ctx.readU32(d.low);
			const baseHi = ctx.readU32(d.high);
			ctx.mem.out8(0x43, 0x00);
			const count = ctx.mem.in8(0x40) | (ctx.mem.in8(0x40) << 8);
			let elapsed = (rollover - count) >>> 0;
			if (count === 0 || count > rollover) {
				// the counter reloaded before its interrupt was taken: with interrupts on the
				// HAL lets the tick in and reads again, otherwise it counts one full period
				if (ie) return 'retry';
				elapsed = rollover;
			}
			let lo = baseLo + elapsed;
			let hi = (baseHi + (lo > 0xFFFFFFFF ? 1 : 0)) >>> 0;
			lo >>>= 0;
			const lastLo = ctx.readU32(d.lastLo);
			const lastHi = ctx.readU32(d.lastHi);
			if ((hi < lastHi || (hi === lastHi && lo < lastLo)) && (lastLo | lastHi) !== 0) {
				const dLoRaw = lastLo - lo;
				const dLo = dLoRaw >>> 0;
				const dHi = (lastHi - hi - (dLoRaw < 0 ? 1 : 0)) >>> 0;
				if (dHi !== 0 || (dLo | 0) > (rollover | 0)) {
					// more than one period backwards: forget the last value and read again
					ctx.writeU32(d.lastLo, 0);
					ctx.writeU32(d.lastHi, 0);
					continue;
				}
				const nLo = lo - dLo;
				hi = (hi - dHi - (nLo < 0 ? 1 : 0)) >>> 0;
				lo = nLo >>> 0;
				if (ie) return 'retry';
			}
			ctx.writeU32(d.lastLo, lo);
			ctx.writeU32(d.lastHi, hi);
			if (!ctx.isNull(freqPtr)) {
				ctx.writeU32(freqPtr, d.freq);
				ctx.writeU32(typeof freqPtr === 'number' ? freqPtr + 4 : freqPtr + 4n, 0);
			}
			ctx.ret((BigInt(hi) << 32n) | BigInt(lo), true);
			return 'return';
		}
		return 'retry';
	},
};

// SymCrypt block hashing, statically linked into ci.dll (Windows 8 and later), which hashes
// every driver image and page it validates. The x86 builds take
// (fastcall) pChain, pbData, SIZE_T cbData, SIZE_T *pcbRemaining: all whole 64-byte blocks of
// pbData are compressed into the chaining state (native-order UINT32 H[]) and cbData mod 64 is
// stored to *pcbRemaining. A not-present data page faults after the blocks before it are
// committed: the chaining state, EDX and the stack cbData move past them (the callee owns its
// argument area), so the restarted call continues where this one stopped.
function symCryptBlocksHandler(words: number, compress: (h: Uint32Array, data: Uint8Array, off: number, blocks: number) => void): GuestHleTrapSpec['handler'] {
	const h = new Uint32Array(words);
	return (ctx) => {
		const chain = ctx.argPtr(0);
		const data = ctx.argU32(1);
		const cb = ctx.argU32(2);
		const remPtr = ctx.argPtr(3);
		ctx.probe(chain, words * 4, true);
		ctx.probe(remPtr, 4, true);
		const total = cb - (cb % 64);
		let avail = total;
		let faulted = false;
		if (total > 0) {
			try {
				ctx.probe(data, total, false);
			} catch (err) {
				avail = ctx.readablePrefix(data, total);
				avail -= avail % 64;
				if (avail === 0) throw err;
				faulted = true;
			}
		}
		if (avail > 0) {
			const st = ctx.readBytes(chain, words * 4);
			for (let i = 0; i < words; i++) h[i] = st[i * 4] | (st[i * 4 + 1] << 8) | (st[i * 4 + 2] << 16) | (st[i * 4 + 3] << 24);
			compress(h, ctx.readBytes(data, avail), 0, avail / 64);
			if (faulted) ctx.setStackArgU32(0, cb - avail);
			for (let i = 0; i < words; i++) ctx.writeU32(typeof chain === 'number' ? chain + i * 4 : chain + BigInt(i * 4), h[i]);
			ctx.trap.stats.bytes += avail;
		}
		if (faulted) {
			ctx.cpu.setReg32(REG_EDX, (data + avail) >>> 0);
			// raises the fault of the first page that stopped this call; should the page have
			// appeared meanwhile, the call simply restarts with the remaining blocks
			ctx.probe((data + avail) >>> 0, 64, false);
			return 'retry';
		}
		ctx.writeU32(remPtr, cb % 64);
		ctx.ret(0);
		return 'return';
	};
}

// The callees of a SymCrypt dispatcher are its CPU-feature variants; at least one must carry
// the algorithm's first round constant as an immediate within its first 0x200 bytes.
function calleeHasImm32(space: GuestAddressSpace, entry: bigint, imm: number): boolean {
	const head = space.readBytes(entry, 64);
	if (head === null) return false;
	for (let i = 0; i + 5 <= head.length; i++) {
		if (head[i] !== 0xE8) continue;
		const rel = u32le(head, i + 1) | 0;
		const target = (entry + BigInt(i + 5) + BigInt(rel)) & 0xFFFFFFFFn;
		const body = space.readBytes(target, 0x200);
		if (body !== null && bodyHasImm32(body, imm)) return true;
	}
	return false;
}

function bodyHasImm32(body: Uint8Array, imm: number): boolean {
	for (let i = 0; i + 4 <= body.length; i++) if (u32le(body, i) === imm >>> 0) return true;
	return false;
}

// SymCryptSha256AppendBlocks: the dispatcher between the SHA-NI and the C implementation.
const sha256BlocksSpec: GuestHleTrapSpec = {
	name: 'SymCryptSha256AppendBlocks',
	convention: 'fastcall',
	argCount: 4,
	signatures: ['8bff558bec83e4f8f605????????62ff750cff750875??e8????????eb??e8????????8be55dc20800'],
	handler: symCryptBlocksHandler(8, sha256Blocks),
};

// SymCryptSha1AppendBlocks: the C implementation, called directly.
const sha1BlocksSpec: GuestHleTrapSpec = {
	name: 'SymCryptSha1AppendBlocks',
	convention: 'fastcall',
	argCount: 4,
	signatures: ['8bff558bec83e4f881ecc0000000a1????????33c4898424bc0000008bc18b4d0c56894c2464578b088b78088b7004'],
	handler: symCryptBlocksHandler(5, sha1Blocks),
};

// KiXMMIZeroPageNoSave(fastcall PVOID Page), the XP SSE page zeroing routine behind both the
// zero page thread (KeZeroPageFromIdleThread) and demand-zero faults (KiXMMIZeroPage): 64
// iterations of four movntps stores. Its exit is reproduced exactly: ECX past the page, and
// "xchg eax,[esp-4]" with EAX = 0.
const zeroPageXmmiSpec: GuestHleTrapSpec = {
	name: 'KiXMMIZeroPageNoSave',
	convention: 'fastcall',
	argCount: 1,
	signatures: ['0f57c0b8400000000f2b41000f2b41100f2b41200f2b413083c1404875ea0faef8874424fcc3'],
	handler: (ctx) => {
		const page = ctx.cpu.reg32(REG_ECX);
		// movntps faults on a misaligned operand, before any store
		if ((page & 0xF) !== 0) throw new CpuException(EXC_GP, 0);
		const below = (ctx.cpu.reg32(REG_ESP) - 4) >>> 0;
		ctx.probe(below, 4, true);
		ctx.fillBytes(page, 0, 0x1000);
		const old = ctx.readU32(below);
		ctx.writeU32(below, 0);
		ctx.cpu.setReg32(REG_ECX, (page + 0x1000) >>> 0);
		ctx.trap.stats.bytes += 0x1000;
		ctx.ret(old);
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
	{ module: 'hal.dll', export: 'KeQueryPerformanceCounter', spec: qpcPitSpec, byDefault: true },
	{ module: 'ntoskrnl.exe', export: 'KiXMMIZeroPageNoSave', spec: zeroPageXmmiSpec, byDefault: true, scan: {} },
	{
		module: 'ci.dll',
		export: 'SymCryptSha256AppendBlocks',
		spec: sha256BlocksSpec,
		byDefault: true,
		scan: { verify: (space, va) => calleeHasImm32(space, va, 0x428A2F98) },
	},
	{
		module: 'ci.dll',
		export: 'SymCryptSha1AppendBlocks',
		spec: sha1BlocksSpec,
		byDefault: true,
		scan: { verify: (space, va) => bodyHasImm32(space.readBytes(va, 0x200) ?? new Uint8Array(0), 0x5A827999) },
	},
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
	// win32k.sys cursor and GDI traps (win32kHle.ts)
	win32k?: Win32kHleOptions & { enabled?: boolean };
	// Winsock without a guest network stack (guestWinsockHle.ts)
	winsock?: GuestWinsockHleOptions;
	// Live explorer.exe balloon killer and UI fast-path patches (explorerHlePatches.ts)
	explorer?: ExplorerHlePatchesOptions;
}

// guest instructions between win32k polls: discovery and pending traps, then revalidation
const WIN32K_POLL_PENDING = 2_000_000;
const WIN32K_POLL_ARMED = 20_000_000;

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

// Entries of `sig` inside the executable, non-discardable sections of `mod`, searched in the
// present pages only (at most `limit` hits).
export function scanModuleForSignature(space: GuestAddressSpace, mod: GuestModule, sig: string, limit = 2): bigint[] {
	const pat = parseSignature(sig);
	// anchor on the longest literal run so most positions are rejected by one compare
	let anchor = 0;
	let anchorLen = 0;
	for (let i = 0; i < pat.length; ) {
		if (pat[i] === null) {
			i++;
			continue;
		}
		let j = i;
		while (j < pat.length && pat[j] !== null) j++;
		if (j - i > anchorLen) {
			anchor = i;
			anchorLen = j - i;
		}
		i = j;
	}
	if (anchorLen === 0) return [];
	const first = pat[anchor] as number;
	const hits: bigint[] = [];
	for (const sec of mod.image.sections) {
		if ((sec.characteristics & IMAGE_SCN_MEM_EXECUTE) === 0 || (sec.characteristics & IMAGE_SCN_MEM_DISCARDABLE) !== 0) continue;
		const len = sec.size;
		const buf = new Uint8Array(len);
		// not-present pages stay zero and are skipped; indexed by page of the image, since
		// section starts need not be page aligned (XP .text is at rva 0x600)
		const present = new Uint8Array(((sec.rva + len) >>> 12) + 1);
		for (let o = 0; o < len; ) {
			const n = Math.min(0x1000 - ((sec.rva + o) & 0xFFF), len - o);
			const b = space.readBytes(mod.base + BigInt(sec.rva + o), n);
			if (b !== null) {
				buf.set(b, o);
				present[(sec.rva + o) >>> 12] = 1;
			}
			o += n;
		}
		for (let p = anchor; p + pat.length - anchor <= len; p++) {
			if (buf[p] !== first || present[(sec.rva + p) >>> 12] === 0) continue;
			const start = p - anchor;
			let ok = true;
			for (let k = 0; k < pat.length; k++) {
				const v = pat[k];
				if (v !== null && buf[start + k] !== v) {
					ok = false;
					break;
				}
			}
			if (!ok) continue;
			hits.push(mod.base + BigInt(sec.rva + start));
			if (hits.length >= limit) return hits;
		}
	}
	return hits;
}

// Traps routines that are not exported, found by signature (KernelTarget.scan). A signature
// that matches more than once is ambiguous and traps nothing.
export function installScannedTraps(
	traps: GuestTrapManager,
	space: GuestAddressSpace,
	mod: GuestModule,
	targets: { export: string; spec: GuestHleTrapSpec; scan?: KernelTarget['scan'] }[],
): GuestHleTrap[] {
	const installed: GuestHleTrap[] = [];
	for (const t of targets) {
		const hits = scanModuleForSignature(space, mod, t.spec.signatures[0]);
		if (hits.length !== 1) continue;
		if (t.scan?.verify && !t.scan.verify(space, hits[0])) continue;
		const trap = traps.installTrap(space, hits[0], { ...t.spec, name: `${mod.name}!${t.export}` });
		if (trap !== null) installed.push(trap);
	}
	return installed;
}

// Per-VM kernel HRT driver: polls for ntoskrnl/hal after they load, traps the targets and
// keeps the traps valid. vibeDos.stepFrame calls poll() and folds takeTimeCycles() into
// guest time.
export class GuestKernelHle {
	readonly traps: GuestTrapManager;
	readonly win32k: Win32kHle;
	readonly winsock: GuestWinsockHle;
	readonly explorer: ExplorerHlePatches;
	private win32kEnabled: boolean;
	private sinceWin32kPoll = 0;
	// user-mode CR3 values seen at polls: their processes map session space
	private readonly sessionCr3s: bigint[] = [];

	private noteSessionCr3(cr3: bigint): void {
		if (this.sessionCr3s.includes(cr3)) return;
		this.sessionCr3s.unshift(cr3);
		if (this.sessionCr3s.length > 4) this.sessionCr3s.pop();
	}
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
		this.win32kEnabled = options?.win32k?.enabled ?? true;
		this.win32k = new Win32kHle(this.traps, { log: this.log ?? undefined, ...options?.win32k });
		this.winsock = new GuestWinsockHle(this.traps, memory, { log: this.log ?? undefined, ...options?.winsock });
		this.explorer = new ExplorerHlePatches(this.traps, memory, { log: this.log ?? undefined, ...options?.explorer });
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
		this.win32k.reset();
		this.sessionCr3s.length = 0;
		this.winsock.reset();
		this.explorer.reset();
		this.sinceWin32kPoll = WIN32K_POLL_PENDING;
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
	// `userAllowed` keeps the user-mode Winsock traps while AP workers exist that never started
	// (a uniprocessor kernel such as NT 4.0's leaves the second CPU waiting for its SIPI).
	poll(cpu: Cpu16, executed: number, allowed = true, userAllowed = allowed): void {
		// independent of the kernel targets, which stay off by default
		this.winsock.poll(cpu, executed, userAllowed);
		this.explorer.poll(cpu, executed, userAllowed);
		if (!allowed) {
			const keep = (t: GuestHleTrap): boolean => userAllowed && t.spec.processImage === true;
			if (this.traps.installed.some((t) => t.active && !keep(t))) this.traps.disarmAll((t) => !keep(t));
			if (!userAllowed) {
				this.winsock.dropTraps();
				this.explorer.dropTraps();
			}
			return;
		}
		if (!this.enabled) return;
		this.sincePoll += executed;
		this.sinceWin32kPoll += executed;
		if (this.win32kEnabled && this.sinceWin32kPoll >= (this.win32k.allArmed() ? WIN32K_POLL_ARMED : WIN32K_POLL_PENDING)) {
			// through the current address space or, when it maps no session space (an idle CPU runs
			// in the System process), through a user-mode CR3 seen at an earlier poll
			if (((cpu.mmu.cr0 & 0x80000001) >>> 0) === 0x80000001 && !cpu.isLongMode64()) {
				const pollDelta = this.sinceWin32kPoll;
				// Reset before scanning so non-NT paged guests (Win95/98/Me) do not rescan on every frame.
				this.sinceWin32kPoll = 0;
				const cur = this.spaceFor(cpu);
				if (cpu.cpl === 3) this.noteSessionCr3(cur.paging.cr3);
				const spaces = [cur, ...this.sessionCr3s.filter((c) => c !== cur.paging.cr3).map((c) => this.spaceFor(cpu, c))];
				for (const space of spaces) {
					if (this.win32k.poll(space, pollDelta, () => win32kBaseFromModuleList(space, idtBaseFor(cpu), kpcrBase(cpu, space)))) {
						break;
					}
				}
			}
		}
		const interval = this.discoveryDone ? this.pollInterval * 10 : this.pollInterval;
		if (this.sincePoll < interval) return;
		this.sincePoll = 0;
		if (((cpu.mmu.cr0 & 0x80000001) >>> 0) !== 0x80000001 && !cpu.isLongMode64()) return;
		this.polls++;
		const space = this.spaceFor(cpu);
		if (this.traps.installed.length > 0) {
			this.traps.revalidate(
				(cr3, is64) => (!is64 || space.paging.longMode ? this.spaceFor(cpu, cr3, is64 ? 8 : 4) : null),
				(t) => t.spec.sessionSpace !== true && t.spec.processImage !== true,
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
			const res = installExportTraps(this.traps, space, mod, targets.filter((t) => t.scan === undefined));
			// scanned routines are searched once per module load
			const scanned = installScannedTraps(this.traps, space, mod, targets.filter((t) => t.scan !== undefined));
			for (const t of targets) {
				if (!res.pending.includes(t.export)) this.pendingExports.delete(`${t.module}!${t.export}`);
			}
			for (const trap of [...res.installed, ...scanned]) this.log?.(`guest HRT: trapped ${trap.spec.name} at 0x${trap.va.toString(16)}`);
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
					`${x.spec.name}: calls=${x.stats.calls} declines=${x.stats.declines} retries=${x.stats.retries} bytes=${x.stats.bytes} cycles=${x.stats.cycles}${x.active ? '' : ' (inactive)'}`,
			)
			.join('\n');
	}
}
