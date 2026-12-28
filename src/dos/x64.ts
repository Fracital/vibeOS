// x86-64 (IA-32e / 64-bit Long Mode) CPU, MSR, 4-level paging MMU, and 64-bit IDT/TSS module.
// Self-contained module designed so Cpu16 / VibeDos can delegate 64-bit execution, CPUID,
// RDMSR/WRMSR, and PAE/4-level paging cleanly.

import { X64WasmJit, type CompiledX64Block } from './x64WasmJit.ts';
import { vexExecute, legacyExecute, legacyClaims, type VexHost } from './vexExec.ts';
import { X87MmxUnit, type X87MemAccess } from './x87Mmx.ts';
import type { GuestCpu64, GuestKernelHle64, Reg64Id } from './guestKernelHle64.ts';

export const MASK64 = 0xFFFFFFFFFFFFFFFFn;
export const SIGN64 = 0x8000000000000000n;
export const MASK48 = 0x0000FFFFFFFFFFFFn;
export const PHYS_ADDR_MASK = 0x000FFFFFFFFFF000n;

// CR0 bits
export const CR0_PE = 1n << 0n;
export const CR0_MP = 1n << 1n;
export const CR0_EM = 1n << 2n;
export const CR0_TS = 1n << 3n;
export const CR0_NE = 1n << 5n;
export const CR0_WP = 1n << 16n;
export const CR0_PG = 1n << 31n;

// CR4 bits
export const CR4_PSE = 1n << 4n;
export const CR4_PAE = 1n << 5n;
export const CR4_PGE = 1n << 7n;
export const CR4_OSFXSR = 1n << 9n;
export const CR4_OSXMMEXCPT = 1n << 10n;
export const CR4_FSGSBASE = 1n << 16n;
export const CR4_OSXSAVE = 1n << 18n;

// IA32_EFER bits
export const EFER_SCE = 1n << 0n;
export const EFER_LME = 1n << 8n;
export const EFER_LMA = 1n << 10n;
export const EFER_NXE = 1n << 11n;

// RFLAGS bits
export const FLAG_CF = 1n << 0n;
export const FLAG_PF = 1n << 2n;
export const FLAG_AF = 1n << 4n;
export const FLAG_ZF = 1n << 6n;
export const FLAG_SF = 1n << 7n;
export const FLAG_TF = 1n << 8n;
export const FLAG_IF = 1n << 9n;
export const FLAG_DF = 1n << 10n;
export const FLAG_OF = 1n << 11n;
export const FLAG_NT = 1n << 14n;
export const FLAG_RF = 1n << 16n;
export const FLAG_AC = 1n << 18n;
export const FLAG_ID = 1n << 21n;

// Page table entry bits
export const PTE_P = 1n << 0n;
export const PTE_RW = 1n << 1n;
export const PTE_US = 1n << 2n;
export const PTE_PWT = 1n << 3n;
export const PTE_PCD = 1n << 4n;
export const PTE_A = 1n << 5n;
export const PTE_D = 1n << 6n;
export const PTE_PS = 1n << 7n;
export const PTE_G = 1n << 8n;
export const PTE_NX = 1n << 63n;

// MSR addresses
export const MSR_IA32_APIC_BASE = 0x0000001B;
export const MSR_IA32_MISC_ENABLE = 0x000001A0;
export const MSR_IA32_PAT = 0x00000277;
export const MSR_IA32_EFER = 0xC0000080;
export const MSR_IA32_STAR = 0xC0000081;
export const MSR_IA32_LSTAR = 0xC0000082;
export const MSR_IA32_CSTAR = 0xC0000083;
export const MSR_IA32_FMASK = 0xC0000084;
export const MSR_IA32_FS_BASE = 0xC0000100;
export const MSR_IA32_GS_BASE = 0xC0000101;
export const MSR_IA32_KERNEL_GS_BASE = 0xC0000102;
export const MSR_IA32_TSC_AUX = 0xC0000103;

// Exception vectors
export const VEC_DE = 0;
export const VEC_DB = 1;
export const VEC_BP = 3;
export const VEC_OF = 4;
export const VEC_UD = 6;
export const VEC_NM = 7;
export const VEC_DF = 8;
export const VEC_TS = 10;
export const VEC_NP = 11;
export const VEC_SS = 12;
export const VEC_GP = 13;
export const VEC_PF = 14;
export const VEC_AC = 17;

// GPR indices
export const REG_RAX = 0;
export const REG_RCX = 1;
export const REG_RDX = 2;
export const REG_RBX = 3;
export const REG_RSP = 4;
export const REG_RBP = 5;
export const REG_RSI = 6;
export const REG_RDI = 7;
export const REG_R8 = 8;
export const REG_R9 = 9;
export const REG_R10 = 10;
export const REG_R11 = 11;
export const REG_R12 = 12;
export const REG_R13 = 13;
export const REG_R14 = 14;
export const REG_R15 = 15;

export type MemAccessType = 'read' | 'write' | 'exec';

const PREFIX_TABLE = new Uint8Array(256);
for (let i = 0x40; i <= 0x4F; i++) PREFIX_TABLE[i] = 1;
for (const b of [0x26, 0x2E, 0x36, 0x3E, 0x64, 0x65, 0x66, 0x67, 0xF0, 0xF2, 0xF3]) PREFIX_TABLE[b] = 1;

const COLD_UNSAFE_PRIMARY = new Uint8Array(256);
for (const b of [0x0F, 0x9A, 0xCA, 0xCB, 0xCC, 0xCD, 0xCF, 0xEA, 0xF1, 0xF4, 0xFB, 0xFE, 0xFF]) {
	COLD_UNSAFE_PRIMARY[b] = 1;
}
const COLD_UNSAFE_0F = new Uint8Array(256);
for (const b of [0x01, 0x05, 0x07, 0x0B, 0x22, 0x30]) {
	COLD_UNSAFE_0F[b] = 1;
}

export interface X64PhysMemory {
	readU8(paddr: bigint): number;
	readU16(paddr: bigint): number;
	readU32(paddr: bigint): number;
	readU64(paddr: bigint): bigint;
	writeU8(paddr: bigint, val: number): void;
	writeU16(paddr: bigint, val: number): void;
	writeU32(paddr: bigint, val: number): void;
	writeU64(paddr: bigint, val: bigint): void;
	readPort8(port: number): number;
	readPort16(port: number): number;
	readPort32(port: number): number;
	writePort8(port: number, val: number): void;
	writePort16(port: number, val: number): void;
	writePort32(port: number, val: number): void;
}

export class X64Fault extends Error {
	vector: number;
	errorCode: number | undefined;
	cr2: bigint | undefined;

	constructor(vector: number, errorCode?: number, cr2?: bigint, message?: string) {
		super(message ?? `x64 fault #${vector} (err=${errorCode ?? 'none'})`);
		this.name = 'X64Fault';
		this.vector = vector;
		this.errorCode = errorCode;
		this.cr2 = cr2;
	}
}

export class SimplePhysMemory implements X64PhysMemory {
	ram: Uint8Array;
	view: DataView;
	size: number;
	wasmMemory: WebAssembly.Memory | undefined;
	ramSize: number;
	metaBase: number;
	ports: Map<number, number>;
	onPortRead: ((port: number, width: number) => number | undefined) | null;
	onPortWrite: ((port: number, val: number, width: number) => void) | null;

	constructor(sizeBytes = 16 * 1024 * 1024) {
		this.size = sizeBytes;
		this.ramSize = sizeBytes;
		const ramPages = Math.max(1, Math.ceil(sizeBytes / 65536));
		this.metaBase = ramPages * 65536;
		try {
			const mem = new WebAssembly.Memory({ initial: ramPages + 1 });
			this.wasmMemory = mem;
			this.ram = new Uint8Array(mem.buffer, 0, sizeBytes);
		} catch {
			this.wasmMemory = undefined;
			this.ram = new Uint8Array(sizeBytes);
		}
		this.view = new DataView(this.ram.buffer, this.ram.byteOffset, this.ram.byteLength);
		this.ports = new Map();
		this.onPortRead = null;
		this.onPortWrite = null;
	}

	loadBytes(paddr: bigint, bytes: Uint8Array | number[]): void {
		const base = Number(paddr);
		for (let i = 0; i < bytes.length; i++) {
			const idx = base + i;
			if (idx >= 0 && idx < this.size) {
				this.ram[idx] = bytes[i] & 0xFF;
			}
		}
	}

	readU8(paddr: bigint): number {
		const addr = Number(paddr);
		if (addr < 0 || addr >= this.size) return 0xFF;
		return this.ram[addr];
	}

	readU16(paddr: bigint): number {
		const addr = Number(paddr);
		if (addr < 0 || addr + 2 > this.size) return 0xFFFF;
		return this.view.getUint16(addr, true);
	}

	readU32(paddr: bigint): number {
		const addr = Number(paddr);
		if (addr < 0 || addr + 4 > this.size) return 0xFFFFFFFF;
		return this.view.getUint32(addr, true);
	}

	readU64(paddr: bigint): bigint {
		const addr = Number(paddr);
		if (addr < 0 || addr + 8 > this.size) return MASK64;
		return this.view.getBigUint64(addr, true);
	}

	writeU8(paddr: bigint, val: number): void {
		const addr = Number(paddr);
		if (addr < 0 || addr >= this.size) return;
		this.ram[addr] = val & 0xFF;
	}

	writeU16(paddr: bigint, val: number): void {
		const addr = Number(paddr);
		if (addr < 0 || addr + 2 > this.size) return;
		this.view.setUint16(addr, val & 0xFFFF, true);
	}

	writeU32(paddr: bigint, val: number): void {
		const addr = Number(paddr);
		if (addr < 0 || addr + 4 > this.size) return;
		this.view.setUint32(addr, val >>> 0, true);
	}

	writeU64(paddr: bigint, val: bigint): void {
		const addr = Number(paddr);
		if (addr < 0 || addr + 8 > this.size) return;
		this.view.setBigUint64(addr, val & MASK64, true);
	}

	readPort8(port: number): number {
		const p = port & 0xFFFF;
		if (this.onPortRead) {
			const res = this.onPortRead(p, 1);
			if (res !== undefined) return res & 0xFF;
		}
		return (this.ports.get(p) ?? 0xFF) & 0xFF;
	}

	readPort16(port: number): number {
		const p = port & 0xFFFF;
		if (this.onPortRead) {
			const res = this.onPortRead(p, 2);
			if (res !== undefined) return res & 0xFFFF;
		}
		return (this.ports.get(p) ?? 0xFFFF) & 0xFFFF;
	}

	readPort32(port: number): number {
		const p = port & 0xFFFF;
		if (this.onPortRead) {
			const res = this.onPortRead(p, 4);
			if (res !== undefined) return res >>> 0;
		}
		return (this.ports.get(p) ?? 0xFFFFFFFF) >>> 0;
	}

	writePort8(port: number, val: number): void {
		const p = port & 0xFFFF;
		const v = val & 0xFF;
		this.ports.set(p, v);
		if (this.onPortWrite) this.onPortWrite(p, v, 1);
	}

	writePort16(port: number, val: number): void {
		const p = port & 0xFFFF;
		const v = val & 0xFFFF;
		this.ports.set(p, v);
		if (this.onPortWrite) this.onPortWrite(p, v, 2);
	}

	writePort32(port: number, val: number): void {
		const p = port & 0xFFFF;
		const v = val >>> 0;
		this.ports.set(p, v);
		if (this.onPortWrite) this.onPortWrite(p, v, 4);
	}
}

export class MsrBank {
	readonly eferU64 = new BigUint64Array(1);
	readonly eferU32 = new Uint32Array(this.eferU64.buffer);
	get efer(): bigint { return this.eferU64[0]; }
	set efer(v: bigint) { this.eferU64[0] = v; }
	star: bigint;
	lstar: bigint;
	cstar: bigint;
	fmask: bigint;
	readonly fsBaseU64 = new BigUint64Array(1);
	readonly fsBaseU32 = new Uint32Array(this.fsBaseU64.buffer);
	readonly gsBaseU64 = new BigUint64Array(1);
	readonly gsBaseU32 = new Uint32Array(this.gsBaseU64.buffer);
	readonly kernelGsBaseU64 = new BigUint64Array(1);
	readonly kernelGsBaseU32 = new Uint32Array(this.kernelGsBaseU64.buffer);
	apicBase: bigint;
	pat: bigint;
	readonly tscAuxU64 = new BigUint64Array(1);
	readonly tscAuxU32 = new Uint32Array(this.tscAuxU64.buffer);
	miscEnable: bigint;
	extra: Map<number, bigint>;

	get fsBase(): bigint { return this.fsBaseU64[0]; }
	set fsBase(v: bigint) { this.fsBaseU64[0] = v; }
	get gsBase(): bigint { return this.gsBaseU64[0]; }
	set gsBase(v: bigint) { this.gsBaseU64[0] = v; }
	get kernelGsBase(): bigint { return this.kernelGsBaseU64[0]; }
	set kernelGsBase(v: bigint) { this.kernelGsBaseU64[0] = v; }
	get tscAux(): bigint { return this.tscAuxU64[0]; }
	set tscAux(v: bigint) { this.tscAuxU64[0] = v; }

	constructor() {
		this.efer = 0n;
		this.star = 0n;
		this.lstar = 0n;
		this.cstar = 0n;
		this.fmask = 0n;
		this.fsBaseU64[0] = 0n;
		this.gsBaseU64[0] = 0n;
		this.kernelGsBase = 0n;
		this.apicBase = 0xFEE00900n;
		this.pat = 0x0007040600070406n;
		this.tscAux = 0n;
		this.miscEnable = 0x00000001n;
		this.extra = new Map();
	}

	reset(): void {
		this.efer = 0n;
		this.star = 0n;
		this.lstar = 0n;
		this.cstar = 0n;
		this.fmask = 0n;
		this.fsBaseU64[0] = 0n;
		this.gsBaseU64[0] = 0n;
		this.kernelGsBase = 0n;
		this.apicBase = 0xFEE00900n;
		this.pat = 0x0007040600070406n;
		this.tscAux = 0n;
		this.miscEnable = 0x00000001n;
		this.extra.clear();
	}

	read(msr: number): bigint {
		const id = msr >>> 0;
		switch (id) {
			case MSR_IA32_EFER: return this.efer;
			case MSR_IA32_STAR: return this.star;
			case MSR_IA32_LSTAR: return this.lstar;
			case MSR_IA32_CSTAR: return this.cstar;
			case MSR_IA32_FMASK: return this.fmask;
			case MSR_IA32_FS_BASE: return this.fsBase;
			case MSR_IA32_GS_BASE: return this.gsBase;
			case MSR_IA32_KERNEL_GS_BASE: return this.kernelGsBase;
			case MSR_IA32_APIC_BASE: return this.apicBase;
			case MSR_IA32_PAT: return this.pat;
			case MSR_IA32_TSC_AUX: return this.tscAux;
			case MSR_IA32_MISC_ENABLE: return this.miscEnable;
			default: return this.extra.get(id) ?? 0n;
		}
	}

	write(msr: number, val: bigint): void {
		const id = msr >>> 0;
		const v = val & MASK64;
		switch (id) {
			case MSR_IA32_EFER: {
				// LMA (bit 10) is read-only to software and tracks CR0.PG && EFER.LME.
				const oldLma = this.efer & EFER_LMA;
				this.efer = (v & (EFER_SCE | EFER_LME | EFER_NXE)) | oldLma;
				return;
			}
			case MSR_IA32_STAR: this.star = v; return;
			case MSR_IA32_LSTAR: this.lstar = v; return;
			case MSR_IA32_CSTAR: this.cstar = v; return;
			case MSR_IA32_FMASK: this.fmask = v; return;
			case MSR_IA32_FS_BASE: this.fsBase = v; return;
			case MSR_IA32_GS_BASE: this.gsBase = v; return;
			case MSR_IA32_KERNEL_GS_BASE: this.kernelGsBase = v; return;
			case MSR_IA32_APIC_BASE: this.apicBase = v; return;
			case MSR_IA32_PAT: this.pat = v; return;
			case MSR_IA32_TSC_AUX: this.tscAux = v; return;
			case MSR_IA32_MISC_ENABLE: this.miscEnable = v; return;
			default: this.extra.set(id, v); return;
		}
	}

	updateLma(pgEnabled: boolean): void {
		if (pgEnabled && (this.efer & EFER_LME) !== 0n) {
			this.efer |= EFER_LMA;
		} else {
			this.efer &= ~EFER_LMA;
		}
	}

	swapGs(): void {
		const t0 = this.gsBaseU32[0];
		const t1 = this.gsBaseU32[1];
		this.gsBaseU32[0] = this.kernelGsBaseU32[0];
		this.gsBaseU32[1] = this.kernelGsBaseU32[1];
		this.kernelGsBaseU32[0] = t0;
		this.kernelGsBaseU32[1] = t1;
	}
}

export interface CpuidResult {
	eax: number;
	ebx: number;
	ecx: number;
	edx: number;
}

const BRAND_STRING = 'vibeDOS x86-64 Virtual CPU';

function brandWord(byteOffset: number): number {
	let w = 0;
	for (let i = 0; i < 4; i++) {
		const idx = byteOffset + i;
		const ch = idx < BRAND_STRING.length ? BRAND_STRING.charCodeAt(idx) & 0xFF : 0;
		w |= ch << (i * 8);
	}
	return w >>> 0;
}

export function execCpuid(leaf: number, subleaf = 0): CpuidResult {
	const l = leaf >>> 0;
	switch (l) {
		case 0x00000000:
			// Max basic leaf = 7, Vendor = "GenuineIntel"
			return {
				eax: 0x00000007,
				ebx: 0x756E6547,
				edx: 0x49656E69,
				ecx: 0x6C65746E,
			};
		case 0x00000001: {
			// Feature flags:
			// ECX: SSE3(0), PCLMULQDQ(1), SSSE3(9), CX16(13), SSE4.1(19), SSE4.2(20), MOVBE(22),
			// POPCNT(23), AES(25), XSAVE(26), RDRAND(30); AVX, FMA and F16C need OSXSAVE, which this
			// table does not report
			const ecx =
				(1 << 0) |
				(1 << 1) |
				(1 << 9) |
				(1 << 13) |
				(1 << 19) |
				(1 << 20) |
				(1 << 22) |
				(1 << 23) |
				(1 << 25) |
				(1 << 26) |
				(1 << 30);
			// EDX: FPU(0), VME(1), DE(2), PSE(3), TSC(4), MSR(5), PAE(6), MCE(7),
			// CX8(8), APIC(9), SEP(11), MTRR(12), PGE(13), MCA(14), CMOV(15),
			// PAT(16), PSE36(17), CLFSH(19), MMX(23), FXSR(24), SSE(25), SSE2(26)
			const edx =
				(1 << 0) |
				(1 << 1) |
				(1 << 2) |
				(1 << 3) |
				(1 << 4) |
				(1 << 5) |
				(1 << 6) |
				(1 << 7) |
				(1 << 8) |
				(1 << 9) |
				(1 << 11) |
				(1 << 12) |
				(1 << 13) |
				(1 << 14) |
				(1 << 15) |
				(1 << 16) |
				(1 << 17) |
				(1 << 19) |
				(1 << 23) |
				(1 << 24) |
				(1 << 25) |
				(1 << 26);
			return {
				eax: 0x000306A9,
				ebx: 0x00010800,
				ecx: ecx >>> 0,
				edx: edx >>> 0,
			};
		}
		case 0x00000002:
		case 0x00000003:
		case 0x00000004:
		case 0x00000005:
		case 0x00000006:
			return { eax: 0, ebx: 0, ecx: 0, edx: 0 };
		case 0x00000007:
			if (subleaf === 0) {
				// EBX: FSGSBASE(0), BMI1(3), BMI2(8), ERMS(9), INVPCID(10), RDSEED(18), ADX(19),
				// CLFLUSHOPT(23), SHA(29)
				const ebx = (1 << 0) | (1 << 3) | (1 << 8) | (1 << 9) | (1 << 10) | (1 << 18) | (1 << 19) | (1 << 23) | (1 << 29);
				return { eax: 0, ebx: ebx >>> 0, ecx: 0, edx: 0 };
			}
			return { eax: 0, ebx: 0, ecx: 0, edx: 0 };
		case 0x80000000:
			return { eax: 0x80000008, ebx: 0, ecx: 0, edx: 0 };
		case 0x80000001: {
			// ECX: LAHF/SAHF(0), ABM/LZCNT(5), PREFETCHW(8)
			const ecx = (1 << 0) | (1 << 5) | (1 << 8);
			// EDX: SYSCALL/SYSRET(11), NX(20), Page1GB(26), RDTSCP(27), LM(29)
			const edx =
				(1 << 11) |
				(1 << 20) |
				(1 << 26) |
				(1 << 27) |
				(1 << 29);
			return { eax: 0, ebx: 0, ecx: ecx >>> 0, edx: edx >>> 0 };
		}
		case 0x80000002:
			return {
				eax: brandWord(0),
				ebx: brandWord(4),
				ecx: brandWord(8),
				edx: brandWord(12),
			};
		case 0x80000003:
			return {
				eax: brandWord(16),
				ebx: brandWord(20),
				ecx: brandWord(24),
				edx: brandWord(28),
			};
		case 0x80000004:
			return {
				eax: brandWord(32),
				ebx: brandWord(36),
				ecx: brandWord(40),
				edx: brandWord(44),
			};
		case 0x80000005:
		case 0x80000006:
			return { eax: 0, ebx: 0, ecx: 0, edx: 0 };
		case 0x80000007:
			// Invariant TSC (EDX bit 8)
			return { eax: 0, ebx: 0, ecx: 0, edx: 1 << 8 };
		case 0x80000008:
			// Bits 7:0 = physical address bits (40), Bits 15:8 = virtual address bits (48)
			return { eax: (48 << 8) | 40, ebx: 0, ecx: 0, edx: 0 };
		default:
			return { eax: 0, ebx: 0, ecx: 0, edx: 0 };
	}
}

export function isCanonicalAddress(vaddr: bigint): boolean {
	const v = vaddr & MASK64;
	const bit47 = (v >> 47n) & 1n;
	const upper = (v >> 48n) & 0xFFFFn;
	return bit47 === 0n ? upper === 0n : upper === 0xFFFFn;
}

const TLB_SETS = 4096;
const TLB_SET_MASK = TLB_SETS - 1;
const TLB_SLOTS = TLB_SETS * 2;
const TLB_FLAG_RW = 1 << 1;
const TLB_FLAG_US = 1 << 2;
const TLB_FLAG_NX = 1 << 3;
const TLB_FLAG_G = 1 << 4;
const TLB_FLAG_D = 1 << 5;
const TLB_FLAG_LARGE = 1 << 6;

export class X64PagingMmu {
	phys: X64PhysMemory;
	cr0: bigint;
	cr3: bigint;
	cr4: bigint;
	efer: bigint;
	cr0Lo = 0;
	cr0Hi = 0;
	cr3Lo = 0;
	cr3Hi = 0;
	cr4Lo = 0;
	cr4Hi = 0;
	eferLo = 0;
	eferHi = 0;

	private ramView: DataView | null = null;
	private ramSize = 0;

	private cr0Pg = false;
	private cr0Wp = false;
	private cr3Base = 0;
	private cr4Pae = false;
	private cr4Pse = false;
	private cr4Pge = false;
	private eferLma = false;
	private eferNxe = false;
	private fastPerms = false;
	lastTranslateWritable = false;

	refreshRamViews(mem: WebAssembly.Memory, ramSize: number): void {
		this.ramView = new DataView(mem.buffer, 0, ramSize);
		this.ramSize = ramSize;
	}

	private tlbTagLo: Int32Array;
	private tlbTagHi: Int32Array;
	private tlbPhys: Float64Array;
	private tlbFlags: Uint16Array;
	private tlbGen: Uint32Array;
	private tlbRepl: Uint8Array;
	private nonGlobalGen = 1;
	private globalGen = 0x80000001;
	private hasLargeTlb = false;

	constructor(phys: X64PhysMemory) {
		this.phys = phys;
		const host = phys as unknown as { wasmMemory?: WebAssembly.Memory; ramSize?: number };
		if (host.wasmMemory instanceof WebAssembly.Memory && typeof host.ramSize === 'number') {
			this.ramView = new DataView(host.wasmMemory.buffer, 0, host.ramSize);
			this.ramSize = host.ramSize;
		}
		this.cr0 = 0n;
		this.cr3 = 0n;
		this.cr4 = 0n;
		this.efer = 0n;
		this.tlbTagLo = new Int32Array(TLB_SLOTS);
		this.tlbTagHi = new Int32Array(TLB_SLOTS);
		this.tlbPhys = new Float64Array(TLB_SLOTS);
		this.tlbFlags = new Uint16Array(TLB_SLOTS);
		this.tlbGen = new Uint32Array(TLB_SLOTS);
		this.tlbRepl = new Uint8Array(TLB_SETS);
		this.tlbVersion = 0;
	}

	tlbVersion: number;

	syncControlRegs(cr0: bigint, cr3: bigint, cr4: bigint, efer: bigint): void {
		this.cr0 = cr0;
		this.cr3 = cr3;
		this.cr4 = cr4;
		this.efer = efer;
		this.cr0Lo = Number(BigInt.asUintN(32, cr0));
		this.cr0Hi = Number(BigInt.asUintN(32, cr0 >> 32n));
		this.cr3Lo = Number(BigInt.asUintN(32, cr3));
		this.cr3Hi = Number(BigInt.asUintN(32, cr3 >> 32n));
		this.cr4Lo = Number(BigInt.asUintN(32, cr4));
		this.cr4Hi = Number(BigInt.asUintN(32, cr4 >> 32n));
		this.eferLo = Number(BigInt.asUintN(32, efer));
		this.eferHi = Number(BigInt.asUintN(32, efer >> 32n));
		this.cr0Pg = (this.cr0Lo & 0x80000000) !== 0;
		this.cr0Wp = (this.cr0Lo & 0x10000) !== 0;
		this.cr3Base = Number(cr3 & PHYS_ADDR_MASK);
		this.cr4Pae = (this.cr4Lo & 0x20) !== 0;
		this.cr4Pse = (this.cr4Lo & 0x10) !== 0;
		this.cr4Pge = (this.cr4Lo & 0x80) !== 0;
		this.eferLma = (this.eferLo & 0x400) !== 0;
		this.eferNxe = (this.eferLo & 0x800) !== 0;
		this.fastPerms = this.cr0Wp && this.eferNxe;
	}

	flushTlb(includeGlobal = false): void {
		this.tlbVersion++;
		if (includeGlobal || !this.cr4Pge) {
			this.nonGlobalGen++;
			this.globalGen++;
			if (this.nonGlobalGen >= 0x7FFFFFFF || this.globalGen >= 0xFFFFFFFF) {
				this.tlbGen.fill(0);
				this.nonGlobalGen = 1;
				this.globalGen = 0x80000001;
			}
			this.hasLargeTlb = false;
			return;
		}
		this.nonGlobalGen++;
		if (this.nonGlobalGen >= 0x7FFFFFFF) {
			for (let i = 0; i < TLB_SLOTS; i++) {
				if (this.tlbGen[i] < 0x80000000) this.tlbGen[i] = 0;
			}
			this.nonGlobalGen = 1;
		}
	}

	invlpg(vaddr: bigint): void {
		this.tlbVersion++;
		const lo = Number(BigInt.asUintN(32, vaddr));
		const hi = Number(BigInt.asUintN(32, vaddr >> 32n)) | 0;
		const tagLo = lo & ~0xFFF;
		const setIdx = (lo >>> 12) & TLB_SET_MASK;
		if (this.tlbTagLo[setIdx] === tagLo && this.tlbTagHi[setIdx] === hi) {
			this.tlbGen[setIdx] = 0;
		}
		const s1 = setIdx + TLB_SETS;
		if (this.tlbTagLo[s1] === tagLo && this.tlbTagHi[s1] === hi) {
			this.tlbGen[s1] = 0;
		}
		// Large pages (2 MiB / 1 GiB) are cached per 4 KiB VPN slot; an INVLPG targeting
		// any address in a large page must invalidate all cached sub-pages of that large page.
		if (this.hasLargeTlb) {
			for (let i = 0; i < TLB_SLOTS; i++) {
				if ((this.tlbFlags[i] & TLB_FLAG_LARGE) !== 0) {
					this.tlbGen[i] = 0;
				}
			}
			this.hasLargeTlb = false;
		}
	}

	private makePfError(present: boolean, access: MemAccessType, cpl: number): number {
		let err = 0;
		if (present) err |= 1;
		if (access === 'write') err |= 2;
		if (cpl === 3) err |= 4;
		if (access === 'exec') err |= 16;
		return err;
	}

	private makePfErrorNum(present: boolean, accessCode: number, cpl: number): number {
		let err = present ? 1 : 0;
		if (accessCode === 1) err |= 2;
		if (cpl === 3) err |= 4;
		if (accessCode === 2) err |= 16;
		return err;
	}

	private checkPerms(
		vaddr: bigint,
		access: MemAccessType,
		cpl: number,
		rw: boolean,
		us: boolean,
		nx: boolean
	): void {
		const isUser = cpl === 3;
		if (isUser && !us) {
			throw new X64Fault(VEC_PF, this.makePfError(true, access, cpl), vaddr);
		}
		if (access === 'write' && !rw) {
			if (isUser || this.cr0Wp) {
				throw new X64Fault(VEC_PF, this.makePfError(true, access, cpl), vaddr);
			}
		}
		if (access === 'exec' && nx && this.eferNxe) {
			throw new X64Fault(VEC_PF, this.makePfError(true, access, cpl), vaddr);
		}
	}

	private checkPermsNum(
		lo: number,
		hi: number,
		accessCode: number,
		cpl: number,
		rw: boolean,
		us: boolean,
		nx: boolean
	): void {
		const isUser = cpl === 3;
		if (isUser && !us) {
			throw new X64Fault(VEC_PF, this.makePfErrorNum(true, accessCode, cpl), (BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0));
		}
		if (accessCode === 1 && !rw && (isUser || this.cr0Wp)) {
			throw new X64Fault(VEC_PF, this.makePfErrorNum(true, accessCode, cpl), (BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0));
		}
		if (accessCode === 2 && nx && this.eferNxe) {
			throw new X64Fault(VEC_PF, this.makePfErrorNum(true, accessCode, cpl), (BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0));
		}
	}

	private insertTlbNum(
		tagLo: number,
		tagHi: number,
		pfnNum: number,
		rw: boolean,
		us: boolean,
		nx: boolean,
		global: boolean,
		dirty: boolean,
		large = false
	): void {
		const setIdx = (tagLo >>> 12) & TLB_SET_MASK;
		let slot: number;
		const g0 = this.tlbGen[setIdx];
		if ((this.tlbTagLo[setIdx] === tagLo && this.tlbTagHi[setIdx] === tagHi) || (g0 !== this.nonGlobalGen && g0 !== this.globalGen)) {
			slot = setIdx;
		} else {
			const s1 = setIdx + TLB_SETS;
			const g1 = this.tlbGen[s1];
			if ((this.tlbTagLo[s1] === tagLo && this.tlbTagHi[s1] === tagHi) || (g1 !== this.nonGlobalGen && g1 !== this.globalGen)) {
				slot = s1;
			} else {
				const way = this.tlbRepl[setIdx];
				this.tlbRepl[setIdx] = way ^ 1;
				slot = way === 0 ? setIdx : s1;
			}
		}
		this.tlbTagLo[slot] = tagLo;
		this.tlbTagHi[slot] = tagHi;
		this.tlbPhys[slot] = pfnNum;
		let flags = 0;
		if (rw) flags |= TLB_FLAG_RW;
		if (us) flags |= TLB_FLAG_US;
		if (nx) flags |= TLB_FLAG_NX;
		if (global) flags |= TLB_FLAG_G;
		if (dirty) flags |= TLB_FLAG_D;
		if (large) {
			flags |= TLB_FLAG_LARGE;
			this.hasLargeTlb = true;
		}
		// Precomputed fast permission bits (bits 8..13) for CR0.WP=1 && EFER.NXE=1:
		// bit 8: kRead, 9: kWrite(dirty), 10: kExec, 11: uRead, 12: uWrite(dirty), 13: uExec
		flags |= 1 << 8;
		if (rw && dirty) flags |= 1 << 9;
		if (!nx) flags |= 1 << 10;
		if (us) {
			flags |= 1 << 11;
			if (rw && dirty) flags |= 1 << 12;
			if (!nx) flags |= 1 << 13;
		}
		this.tlbFlags[slot] = flags;
		this.tlbGen[slot] = (global && this.cr4Pge) ? this.globalGen : this.nonGlobalGen;
	}

	private insertTlb(
		vpn: bigint,
		pfn: bigint,
		rw: boolean,
		us: boolean,
		nx: boolean,
		global: boolean,
		dirty: boolean,
		large = false
	): void {
		const tagLo = Number(BigInt.asUintN(20, vpn)) << 12;
		const tagHi = Number(BigInt.asUintN(32, vpn >> 20n)) | 0;
		this.insertTlbNum(tagLo, tagHi, Number(pfn), rw, us, nx, global, dirty, large);
	}

	/**
	 * BigInt-free translation path for Long Mode and unpaged modes.
	 * accessCode: 0 = read, 1 = write, 2 = exec.
	 */
	translateNum(lo: number, hi: number, accessCode: number, cpl: number, isStack = false): number {
		const uLo = lo >>> 0;
		const uHi = hi >>> 0;
		if (!this.cr0Pg) {
			this.lastTranslateWritable = true;
			return this.eferLma ? (uHi * 0x100000000 + uLo) : uLo;
		}
		if (this.eferLma) {
			const top = uHi >>> 15;
			if (top !== 0 && top !== 0x1FFFF) {
				throw new X64Fault(isStack ? VEC_SS : VEC_GP, 0, undefined, 'Non-canonical address');
			}
			return this.translateLongModeNum(uLo, uHi, accessCode, cpl);
		}
		this.lastTranslateWritable = accessCode === 1;
		const access: MemAccessType = accessCode === 1 ? 'write' : (accessCode === 2 ? 'exec' : 'read');
		const vaddr = BigInt(uLo);
		if (this.cr4Pae) {
			return Number(this.translatePae32(vaddr, access, cpl));
		}
		return Number(this.translateLegacy32(vaddr, access, cpl));
	}

	translate(vaddr: bigint, access: MemAccessType, cpl: number, isStack = false): bigint {
		const rawVaddr = vaddr & MASK64;
		if (!this.cr0Pg) {
			return this.eferLma ? rawVaddr : rawVaddr & 0xFFFFFFFFn;
		}

		if (this.eferLma) {
			if (!isCanonicalAddress(rawVaddr)) {
				throw new X64Fault(isStack ? VEC_SS : VEC_GP, 0, undefined, 'Non-canonical address');
			}
			const lo = Number(BigInt.asUintN(32, rawVaddr));
			const hi = Number(BigInt.asUintN(32, rawVaddr >> 32n));
			const accessCode = access === 'write' ? 1 : (access === 'exec' ? 2 : 0);
			return BigInt(this.translateLongModeNum(lo, hi, accessCode, cpl));
		}

		if (this.cr4Pae) {
			return this.translatePae32(rawVaddr & 0xFFFFFFFFn, access, cpl);
		}

		// Legacy 32-bit 2-level paging fallback
		return this.translateLegacy32(rawVaddr & 0xFFFFFFFFn, access, cpl);
	}

	private translateLongModeNum(lo: number, hi: number, accessCode: number, cpl: number): number {
		const tagLo = lo & ~0xFFF;
		const tagHi = hi | 0;
		const setIdx = (lo >>> 12) & TLB_SET_MASK;
		const ngGen = this.nonGlobalGen;
		const gGen = this.globalGen;

		let hitSlot = -1;
		const g0 = this.tlbGen[setIdx];
		if ((g0 === ngGen || g0 === gGen) && this.tlbTagLo[setIdx] === tagLo && this.tlbTagHi[setIdx] === tagHi) {
			hitSlot = setIdx;
		} else {
			const s1 = setIdx + TLB_SETS;
			const g1 = this.tlbGen[s1];
			if ((g1 === ngGen || g1 === gGen) && this.tlbTagLo[s1] === tagLo && this.tlbTagHi[s1] === tagHi) {
				hitSlot = s1;
			}
		}

		if (hitSlot >= 0) {
			const flags = this.tlbFlags[hitSlot];
			if (this.fastPerms && (flags & (1 << (8 + accessCode + (cpl === 3 ? 3 : 0)))) !== 0) {
				this.lastTranslateWritable = (flags & (1 << (9 + (cpl === 3 ? 3 : 0)))) !== 0;
				return this.tlbPhys[hitSlot] + (lo & 0xFFF);
			}
			const rw = (flags & TLB_FLAG_RW) !== 0;
			const us = (flags & TLB_FLAG_US) !== 0;
			const nx = (flags & TLB_FLAG_NX) !== 0;
			// Intel SDM Vol. 3A 4.10.4.3: OSes (including Windows MmAccessFault) may relax
			// RO->RW / NX->X / S->U permissions without INVLPG. On a cached permission failure,
			// invalidate the stale TLB slot and re-walk page tables before raising #PF.
			const permOk =
				(cpl !== 3 || us) &&
				(accessCode !== 1 || rw || (cpl !== 3 && !this.cr0Wp)) &&
				(accessCode !== 2 || !nx || !this.eferNxe);
			if (permOk) {
				// If writing to a clean cached page, fall through to set the Dirty bit in memory.
				if (accessCode !== 1 || (flags & TLB_FLAG_D) !== 0) {
					this.lastTranslateWritable = (flags & TLB_FLAG_D) !== 0 && (rw || (cpl !== 3 && !this.cr0Wp)) && (cpl !== 3 || us);
					return this.tlbPhys[hitSlot] + (lo & 0xFFF);
				}
			} else {
				this.tlbGen[hitSlot] = 0;
			}
		}

		const rv = this.ramView;
		const rSize = this.ramSize;

		const pml4Addr = this.cr3Base + (((hi >>> 7) & 0x1FF) * 8);
		let pml4Lo: number;
		let pml4Hi: number;
		if (rv !== null && pml4Addr >= 0x100000 && pml4Addr + 8 <= rSize) {
			pml4Lo = rv.getUint32(pml4Addr, true);
			pml4Hi = rv.getUint32(pml4Addr + 4, true);
		} else {
			const pml4e = this.phys.readU64(BigInt(pml4Addr));
			pml4Lo = Number(BigInt.asUintN(32, pml4e));
			pml4Hi = Number(BigInt.asUintN(32, pml4e >> 32n));
		}
		if ((pml4Lo & 1) === 0) {
			throw new X64Fault(VEC_PF, this.makePfErrorNum(false, accessCode, cpl), (BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0));
		}
		if ((pml4Lo & 0x20) === 0) {
			pml4Lo = (pml4Lo | 0x20) >>> 0;
			if (rv !== null && pml4Addr >= 0x100000 && pml4Addr + 8 <= rSize) {
				rv.setUint32(pml4Addr, pml4Lo, true);
			} else {
				this.phys.writeU32(BigInt(pml4Addr), pml4Lo);
			}
		}
		let effRw = (pml4Lo & 2) !== 0;
		let effUs = (pml4Lo & 4) !== 0;
		let effNx = (pml4Hi & 0x80000000) !== 0;

		const pdptBase = (pml4Hi & 0xFFFFF) * 0x100000000 + ((pml4Lo & 0xFFFFF000) >>> 0);
		const pdptIdx = ((hi & 0x7F) << 2) | (lo >>> 30);
		const pdptAddr = pdptBase + pdptIdx * 8;
		let pdptLo: number;
		let pdptHi: number;
		if (rv !== null && pdptAddr >= 0x100000 && pdptAddr + 8 <= rSize) {
			pdptLo = rv.getUint32(pdptAddr, true);
			pdptHi = rv.getUint32(pdptAddr + 4, true);
		} else {
			const pdpte = this.phys.readU64(BigInt(pdptAddr));
			pdptLo = Number(BigInt.asUintN(32, pdpte));
			pdptHi = Number(BigInt.asUintN(32, pdpte >> 32n));
		}
		if ((pdptLo & 1) === 0) {
			throw new X64Fault(VEC_PF, this.makePfErrorNum(false, accessCode, cpl), (BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0));
		}
		effRw = effRw && (pdptLo & 2) !== 0;
		effUs = effUs && (pdptLo & 4) !== 0;
		effNx = effNx || (pdptHi & 0x80000000) !== 0;

		if ((pdptLo & 0x80) !== 0) {
			// 1 GiB page
			this.checkPermsNum(lo, hi, accessCode, cpl, effRw, effUs, effNx);
			let updatedLo = (pdptLo | 0x20) >>> 0;
			if (accessCode === 1) updatedLo = (updatedLo | 0x40) >>> 0;
			if (updatedLo !== (pdptLo >>> 0)) {
				if (rv !== null && pdptAddr >= 0x100000 && pdptAddr + 8 <= rSize) {
					rv.setUint32(pdptAddr, updatedLo, true);
				} else {
					this.phys.writeU32(BigInt(pdptAddr), updatedLo);
				}
			}
			const pfn = (pdptHi & 0xFFFFF) * 0x100000000 + ((pdptLo & 0xC0000000) >>> 0) + (lo & 0x3FFFF000);
			const isGlobal = (pdptLo & 0x100) !== 0;
			const isDirty = (updatedLo & 0x40) !== 0;
			this.insertTlbNum(tagLo, tagHi, pfn, effRw, effUs, effNx, isGlobal, isDirty, true);
			this.lastTranslateWritable = isDirty && (effRw || (cpl !== 3 && !this.cr0Wp)) && (cpl !== 3 || effUs);
			return pfn + (lo & 0xFFF);
		}
		if ((pdptLo & 0x20) === 0) {
			pdptLo = (pdptLo | 0x20) >>> 0;
			if (rv !== null && pdptAddr >= 0x100000 && pdptAddr + 8 <= rSize) {
				rv.setUint32(pdptAddr, pdptLo, true);
			} else {
				this.phys.writeU32(BigInt(pdptAddr), pdptLo);
			}
		}

		const pdBase = (pdptHi & 0xFFFFF) * 0x100000000 + ((pdptLo & 0xFFFFF000) >>> 0);
		const pdIdx = (lo >>> 21) & 0x1FF;
		const pdAddr = pdBase + pdIdx * 8;
		let pdLo: number;
		let pdHi: number;
		if (rv !== null && pdAddr >= 0x100000 && pdAddr + 8 <= rSize) {
			pdLo = rv.getUint32(pdAddr, true);
			pdHi = rv.getUint32(pdAddr + 4, true);
		} else {
			const pde = this.phys.readU64(BigInt(pdAddr));
			pdLo = Number(BigInt.asUintN(32, pde));
			pdHi = Number(BigInt.asUintN(32, pde >> 32n));
		}
		if ((pdLo & 1) === 0) {
			throw new X64Fault(VEC_PF, this.makePfErrorNum(false, accessCode, cpl), (BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0));
		}
		effRw = effRw && (pdLo & 2) !== 0;
		effUs = effUs && (pdLo & 4) !== 0;
		effNx = effNx || (pdHi & 0x80000000) !== 0;

		if ((pdLo & 0x80) !== 0) {
			// 2 MiB page
			this.checkPermsNum(lo, hi, accessCode, cpl, effRw, effUs, effNx);
			let updatedLo = (pdLo | 0x20) >>> 0;
			if (accessCode === 1) updatedLo = (updatedLo | 0x40) >>> 0;
			if (updatedLo !== (pdLo >>> 0)) {
				if (rv !== null && pdAddr >= 0x100000 && pdAddr + 8 <= rSize) {
					rv.setUint32(pdAddr, updatedLo, true);
				} else {
					this.phys.writeU32(BigInt(pdAddr), updatedLo);
				}
			}
			const pfn = (pdHi & 0xFFFFF) * 0x100000000 + ((pdLo & 0xFFE00000) >>> 0) + (lo & 0x1FF000);
			const isGlobal = (pdLo & 0x100) !== 0;
			const isDirty = (updatedLo & 0x40) !== 0;
			this.insertTlbNum(tagLo, tagHi, pfn, effRw, effUs, effNx, isGlobal, isDirty, true);
			this.lastTranslateWritable = isDirty && (effRw || (cpl !== 3 && !this.cr0Wp)) && (cpl !== 3 || effUs);
			return pfn + (lo & 0xFFF);
		}
		if ((pdLo & 0x20) === 0) {
			pdLo = (pdLo | 0x20) >>> 0;
			if (rv !== null && pdAddr >= 0x100000 && pdAddr + 8 <= rSize) {
				rv.setUint32(pdAddr, pdLo, true);
			} else {
				this.phys.writeU32(BigInt(pdAddr), pdLo);
			}
		}

		const ptBase = (pdHi & 0xFFFFF) * 0x100000000 + ((pdLo & 0xFFFFF000) >>> 0);
		const ptIdx = (lo >>> 12) & 0x1FF;
		const ptAddr = ptBase + ptIdx * 8;
		let ptLo: number;
		let ptHi: number;
		if (rv !== null && ptAddr >= 0x100000 && ptAddr + 8 <= rSize) {
			ptLo = rv.getUint32(ptAddr, true);
			ptHi = rv.getUint32(ptAddr + 4, true);
		} else {
			const pte = this.phys.readU64(BigInt(ptAddr));
			ptLo = Number(BigInt.asUintN(32, pte));
			ptHi = Number(BigInt.asUintN(32, pte >> 32n));
		}
		if ((ptLo & 1) === 0) {
			throw new X64Fault(VEC_PF, this.makePfErrorNum(false, accessCode, cpl), (BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0));
		}
		effRw = effRw && (ptLo & 2) !== 0;
		effUs = effUs && (ptLo & 4) !== 0;
		effNx = effNx || (ptHi & 0x80000000) !== 0;

		this.checkPermsNum(lo, hi, accessCode, cpl, effRw, effUs, effNx);
		let updatedLo = (ptLo | 0x20) >>> 0;
		if (accessCode === 1) updatedLo = (updatedLo | 0x40) >>> 0;
		if (updatedLo !== (ptLo >>> 0)) {
			if (rv !== null && ptAddr >= 0x100000 && ptAddr + 8 <= rSize) {
				rv.setUint32(ptAddr, updatedLo, true);
			} else {
				this.phys.writeU32(BigInt(ptAddr), updatedLo);
			}
		}
		const pfn = (ptHi & 0xFFFFF) * 0x100000000 + ((ptLo & 0xFFFFF000) >>> 0);
		const isGlobal = (ptLo & 0x100) !== 0;
		const isDirty = (updatedLo & 0x40) !== 0;
		this.insertTlbNum(tagLo, tagHi, pfn, effRw, effUs, effNx, isGlobal, isDirty);
		this.lastTranslateWritable = isDirty && (effRw || (cpl !== 3 && !this.cr0Wp)) && (cpl !== 3 || effUs);
		return pfn + (lo & 0xFFF);
	}

	private translatePae32(vaddr: bigint, access: MemAccessType, cpl: number): bigint {
		const vpn = vaddr >> 12n;
		const lo = Number(BigInt.asUintN(32, vaddr));
		const tagLo = lo & ~0xFFF;
		const setIdx = (lo >>> 12) & TLB_SET_MASK;
		const ngGen = this.nonGlobalGen;
		const gGen = this.globalGen;
		const accessCode = access === 'write' ? 1 : (access === 'exec' ? 2 : 0);

		let hitSlot = -1;
		const g0 = this.tlbGen[setIdx];
		if ((g0 === ngGen || g0 === gGen) && this.tlbTagLo[setIdx] === tagLo && this.tlbTagHi[setIdx] === 0) {
			hitSlot = setIdx;
		} else {
			const s1 = setIdx + TLB_SETS;
			const g1 = this.tlbGen[s1];
			if ((g1 === ngGen || g1 === gGen) && this.tlbTagLo[s1] === tagLo && this.tlbTagHi[s1] === 0) {
				hitSlot = s1;
			}
		}
		if (hitSlot >= 0) {
			const flags = this.tlbFlags[hitSlot];
			if (this.fastPerms && (flags & (1 << (8 + accessCode + (cpl === 3 ? 3 : 0)))) !== 0) {
				return BigInt(this.tlbPhys[hitSlot] + (lo & 0xFFF));
			}
			const rw = (flags & TLB_FLAG_RW) !== 0;
			const us = (flags & TLB_FLAG_US) !== 0;
			const nx = (flags & TLB_FLAG_NX) !== 0;
			const permOk =
				(cpl !== 3 || us) &&
				(accessCode !== 1 || rw || (cpl !== 3 && !this.cr0Wp)) &&
				(accessCode !== 2 || !nx || !this.eferNxe);
			if (permOk) {
				if (accessCode !== 1 || (flags & TLB_FLAG_D) !== 0) {
					return BigInt(this.tlbPhys[hitSlot] + (lo & 0xFFF));
				}
			} else {
				this.tlbGen[hitSlot] = 0;
			}
		}

		const pdptBase = this.cr3 & 0xFFFFFFE0n;
		const pdptIdx = (vaddr >> 30n) & 3n;
		const pdpte = this.phys.readU64(pdptBase + pdptIdx * 8n);
		if ((pdpte & PTE_P) === 0n) {
			throw new X64Fault(VEC_PF, this.makePfError(false, access, cpl), vaddr);
		}

		const pdBase = pdpte & PHYS_ADDR_MASK;
		const pdIdx = (vaddr >> 21n) & 0x1FFn;
		const pdAddr = pdBase + pdIdx * 8n;
		let pde = this.phys.readU64(pdAddr);
		if ((pde & PTE_P) === 0n) {
			throw new X64Fault(VEC_PF, this.makePfError(false, access, cpl), vaddr);
		}
		let effRw = (pde & PTE_RW) !== 0n;
		let effUs = (pde & PTE_US) !== 0n;
		let effNx = (pde & PTE_NX) !== 0n;

		if ((pde & PTE_PS) !== 0n) {
			this.checkPerms(vaddr, access, cpl, effRw, effUs, effNx);
			let updated = pde | PTE_A;
			if (access === 'write') updated |= PTE_D;
			if (updated !== pde) this.phys.writeU64(pdAddr, updated);
			const paddr = (pde & 0x000FFFFFFFE00000n) | (vaddr & 0x1FFFFFn);
			const isGlobal = (pde & PTE_G) !== 0n;
			this.insertTlb(vpn, paddr & ~0xFFFn, effRw, effUs, effNx, isGlobal, (updated & PTE_D) !== 0n, true);
			return paddr;
		}
		if ((pde & PTE_A) === 0n) {
			pde |= PTE_A;
			this.phys.writeU64(pdAddr, pde);
		}

		const ptBase = pde & PHYS_ADDR_MASK;
		const ptIdx = (vaddr >> 12n) & 0x1FFn;
		const ptAddr = ptBase + ptIdx * 8n;
		const pte = this.phys.readU64(ptAddr);
		if ((pte & PTE_P) === 0n) {
			throw new X64Fault(VEC_PF, this.makePfError(false, access, cpl), vaddr);
		}
		effRw = effRw && (pte & PTE_RW) !== 0n;
		effUs = effUs && (pte & PTE_US) !== 0n;
		effNx = effNx || (pte & PTE_NX) !== 0n;

		this.checkPerms(vaddr, access, cpl, effRw, effUs, effNx);
		let updated = pte | PTE_A;
		if (access === 'write') updated |= PTE_D;
		if (updated !== pte) this.phys.writeU64(ptAddr, updated);
		const pfn = pte & PHYS_ADDR_MASK;
		const isGlobal = (pte & PTE_G) !== 0n;
		this.insertTlb(vpn, pfn, effRw, effUs, effNx, isGlobal, (updated & PTE_D) !== 0n);
		return pfn | (vaddr & 0xFFFn);
	}

	private translateLegacy32(vaddr: bigint, access: MemAccessType, cpl: number): bigint {
		const pdBase = this.cr3 & 0xFFFFF000n;
		const pdIdx = (vaddr >> 22n) & 0x3FFn;
		const pdAddr = pdBase + pdIdx * 4n;
		const pde = BigInt(this.phys.readU32(pdAddr));
		if ((pde & PTE_P) === 0n) {
			throw new X64Fault(VEC_PF, this.makePfError(false, access, cpl), vaddr);
		}
		let effRw = (pde & PTE_RW) !== 0n;
		let effUs = (pde & PTE_US) !== 0n;
		if ((this.cr4 & CR4_PSE) !== 0n && (pde & PTE_PS) !== 0n) {
			this.checkPerms(vaddr, access, cpl, effRw, effUs, false);
			return (pde & 0xFFC00000n) | (vaddr & 0x3FFFFFn);
		}
		const ptBase = pde & 0xFFFFF000n;
		const ptIdx = (vaddr >> 12n) & 0x3FFn;
		const ptAddr = ptBase + ptIdx * 4n;
		const pte = BigInt(this.phys.readU32(ptAddr));
		if ((pte & PTE_P) === 0n) {
			throw new X64Fault(VEC_PF, this.makePfError(false, access, cpl), vaddr);
		}
		effRw = effRw && (pte & PTE_RW) !== 0n;
		effUs = effUs && (pte & PTE_US) !== 0n;
		this.checkPerms(vaddr, access, cpl, effRw, effUs, false);
		return (pte & 0xFFFFF000n) | (vaddr & 0xFFFn);
	}
}

export interface DescriptorTableReg {
	base: bigint;
	limit: number;
}

export interface SystemSegmentReg {
	selector: number;
	base: bigint;
	limit: number;
}

interface DecodedPrefixes {
	hasRex: boolean;
	rexW: boolean;
	rexR: number;
	rexX: number;
	rexB: number;
	p66: boolean;
	p67: boolean;
	rep: number; // 0, 0xF2, 0xF3
	lock: boolean;
	seg: 'none' | 'fs' | 'gs';
}

interface DecodedModRm {
	mod: number;
	reg: number;
	rm: number;
	isMem: boolean;
	isRipRel: boolean;
	ripDispNum: number;
	ripDisp: bigint;
	addrLo: number;
	addrHi: number;
	addr: bigint;
	isStack: boolean;
}

const PARITY_TABLE = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
	let v = i;
	v ^= v >> 4;
	v ^= v >> 2;
	v ^= v >> 1;
	PARITY_TABLE[i] = (~v) & 1;
}

function sizeMask(bytes: number): bigint {
	if (bytes === 1) return 0xFFn;
	if (bytes === 2) return 0xFFFFn;
	if (bytes === 4) return 0xFFFFFFFFn;
	return MASK64;
}

function sizeSignBit(bytes: number): bigint {
	if (bytes === 1) return 0x80n;
	if (bytes === 2) return 0x8000n;
	if (bytes === 4) return 0x80000000n;
	return SIGN64;
}

function signExtend(val: bigint, fromBytes: number): bigint {
	const mask = sizeMask(fromBytes);
	const sign = sizeSignBit(fromBytes);
	const v = val & mask;
	return (v & sign) !== 0n ? v - (mask + 1n) : v;
}

function toSigned64(val: bigint): bigint {
	const v = val & MASK64;
	return (v & SIGN64) !== 0n ? v - 0x10000000000000000n : v;
}

export class X64Engine {
	phys: X64PhysMemory;
	msr: MsrBank;
	mmu: X64PagingMmu;
	readonly jit: X64WasmJit;
	jitCodeBits: Uint32Array;

	readonly regs: BigUint64Array;
	readonly regsU32: Uint32Array;
	readonly regsI32: Int32Array;
	readonly ripU64 = new BigUint64Array(1);
	readonly ripU32 = new Uint32Array(this.ripU64.buffer);
	readonly rflagsU64 = new BigUint64Array(1);
	readonly rflagsU32 = new Uint32Array(this.rflagsU64.buffer);
	get rip(): bigint { return this.ripU64[0]; }
	set rip(v: bigint) { this.ripU64[0] = v; }
	get rflags(): bigint { return this.rflagsU64[0]; }
	set rflags(v: bigint) { this.rflagsU64[0] = v; }
	// Direct host HLE callback invoked on 0xFE 0x38 0xC0 (CB_GUEST_HLE).
	// Returns 0 when handled (updating rip/regs/rflags), or non-zero on fault/unhandled.
	hleCallback: ((nextRip: bigint) => number) | null = null;
	// General host callback trap invoked on 0xFE 0x38 0xC1/0xC2 (display resize hooks).
	onHostCallback: ((cbId: number) => boolean) | null = null;

	readonly cr0U64 = new BigUint64Array(1);
	readonly cr0U32 = new Uint32Array(this.cr0U64.buffer);
	get cr0(): bigint { return this.cr0U64[0]; }
	set cr0(v: bigint) { this.cr0U64[0] = v; }
	readonly cr2U64 = new BigUint64Array(1);
	readonly cr2U32 = new Uint32Array(this.cr2U64.buffer);
	get cr2(): bigint { return this.cr2U64[0]; }
	set cr2(v: bigint) { this.cr2U64[0] = v; }
	readonly cr3U64 = new BigUint64Array(1);
	readonly cr3U32 = new Uint32Array(this.cr3U64.buffer);
	get cr3(): bigint { return this.cr3U64[0]; }
	set cr3(v: bigint) { this.cr3U64[0] = v; }
	readonly cr4U64 = new BigUint64Array(1);
	readonly cr4U32 = new Uint32Array(this.cr4U64.buffer);
	get cr4(): bigint { return this.cr4U64[0]; }
	set cr4(v: bigint) { this.cr4U64[0] = v; }
	readonly cr8U64 = new BigUint64Array(1);
	readonly cr8U32 = new Uint32Array(this.cr8U64.buffer);
	get cr8(): bigint { return this.cr8U64[0]; }
	set cr8(v: bigint) { this.cr8U64[0] = v; }
	dr: BigUint64Array;

	gdtr: DescriptorTableReg;
	idtr: DescriptorTableReg;
	ldtr: SystemSegmentReg;
	tr: SystemSegmentReg;

	cs: number;
	ss: number;
	ds: number;
	es: number;
	fs: number;
	gs: number;
	cpl: number;

	xmm: Uint8Array;
	xmmView: DataView;
	private readonly sseScratchView = new DataView(new ArrayBuffer(8));
	private readonly vexPfxBuf: DecodedPrefixes = {
		hasRex: false,
		rexW: false,
		rexR: 0,
		rexX: 0,
		rexB: 0,
		p66: false,
		p67: false,
		rep: 0,
		lock: false,
		seg: 'none',
	};
	// ymm upper halves: register r at ymmHiBase + r * ymmHiStride (cpu16 points these at its own bank)
	ymmHi: Uint8Array;
	ymmHiBase: number;
	ymmHiStride: number;
	private vexHost: VexHost | null = null;
	mxcsr: number;
	// the x87 unit, shared with Cpu16 when it hosts this engine; the word fields below are
	// views of it for FXSAVE, XSAVE and app snapshots
	readonly x87: X87MmxUnit;
	get fpuControlWord(): number {
		return this.x87.cw;
	}
	set fpuControlWord(v: number) {
		this.x87.cw = v & 0xFFFF;
	}
	get fpuStatusWord(): number {
		return this.x87.getStatusWord();
	}
	set fpuStatusWord(v: number) {
		this.x87.setStatusWord(v);
	}
	get fpuTagWord(): number {
		return this.x87.tw;
	}
	set fpuTagWord(v: number) {
		this.x87.tw = v & 0xFFFF;
	}

	readonly tscU64 = new BigUint64Array(1);
	readonly tscU32 = new Uint32Array(this.tscU64.buffer);
	get tsc(): bigint { return this.tscU64[0]; }
	set tsc(v: bigint) { this.tscU64[0] = v; }
	readonly xcr0U64 = new BigUint64Array(1);
	readonly xcr0U32 = new Uint32Array(this.xcr0U64.buffer);
	get xcr0(): bigint { return this.xcr0U64[0]; }
	set xcr0(v: bigint) { this.xcr0U64[0] = v; }
	halted: boolean;
	readonly insnCountU64 = new BigUint64Array(1);
	readonly insnCountU32 = new Uint32Array(this.insnCountU64.buffer);
	get instructionCount(): bigint { return this.insnCountU64[0]; }
	set instructionCount(v: bigint) { this.insnCountU64[0] = v; }
	addInsnCount(n: number): void {
		const prev = this.insnCountU32[0];
		const next = (prev + (n >>> 0)) >>> 0;
		this.insnCountU32[0] = next;
		if (next < prev) this.insnCountU32[1] = (this.insnCountU32[1] + 1) >>> 0;
	}
	ramU8: Uint8Array | null;
	ramView: DataView | null;
	ramSize: number;
	private ramWasmMem: WebAssembly.Memory | null = null;

	refreshRamViews(mem: WebAssembly.Memory, ramSize: number): void {
		this.ramWasmMem = mem;
		this.ramU8 = new Uint8Array(mem.buffer, 0, ramSize);
		this.ramView = new DataView(mem.buffer, 0, ramSize);
		this.ramSize = ramSize;
		this.mmu.refreshRamViews(mem, ramSize);
		this.fcPhysBase = -1;
		this.fetchPtr = -1;
		this.fetchEndPtr = -1;
	}
	rethrowUnhandledFaults: boolean;
	onCpuid: ((leaf: number, subleaf: number) => CpuidResult) | null;
	onMsrRead: ((msrId: number) => bigint | null) | null;
	onMsrWrite: ((msrId: number, value: bigint) => boolean) | null;
	hle64: GuestKernelHle64 | null;
	private currentInsnLo = 0;
	private currentInsnHi = 0;
	private mmuEferLma = false;
	coldBurstNextBlock: CompiledX64Block | null = null;
	private tmpLo = 0;
	private tmpHi = 0;
	private eaLo = 0;
	private eaHi = 0;
	private aluResLo = 0;
	private aluResHi = 0;
	private aluWrite = false;
	private readonly curPfx: DecodedPrefixes = {
		hasRex: false,
		rexW: false,
		rexR: 0,
		rexX: 0,
		rexB: 0,
		p66: false,
		p67: false,
		rep: 0,
		lock: false,
		seg: 'none',
	};
	private readonly curModRm: DecodedModRm = {
		mod: 0,
		reg: 0,
		rm: 0,
		isMem: false,
		isRipRel: false,
		ripDispNum: 0,
		ripDisp: 0n,
		addrLo: 0,
		addrHi: 0,
		addr: 0n,
		isStack: false,
	};
	private readonly hle64Cpu: GuestCpu64;

	// xmm: optional shared xmm register file, so a host engine that runs the 32-bit modes sees the
	// same registers (it must exist before the JIT captures it)
	constructor(phys?: X64PhysMemory, xmm?: Uint8Array, x87?: X87MmxUnit) {
		this.x87 = x87 ?? new X87MmxUnit();
		this.phys = phys ?? new SimplePhysMemory();
		const host = this.phys as unknown as { wasmMemory?: WebAssembly.Memory; ramSize?: number };
		if (host.wasmMemory instanceof WebAssembly.Memory && typeof host.ramSize === 'number') {
			this.ramWasmMem = host.wasmMemory;
			this.ramU8 = new Uint8Array(host.wasmMemory.buffer, 0, host.ramSize);
			this.ramView = new DataView(host.wasmMemory.buffer, 0, host.ramSize);
			this.ramSize = host.ramSize;
		} else {
			this.ramWasmMem = null;
			this.ramU8 = null;
			this.ramView = null;
			this.ramSize = 0;
		}
		this.msr = new MsrBank();
		this.mmu = new X64PagingMmu(this.phys);

		this.regs = new BigUint64Array(16);
		this.regsU32 = new Uint32Array(this.regs.buffer, this.regs.byteOffset, 32);
		this.regsI32 = new Int32Array(this.regs.buffer, this.regs.byteOffset, 32);
		this.ripU64[0] = 0n;
		this.rflagsU64[0] = 0x2n;

		this.cr0 = CR0_PE | CR0_PG | CR0_NE | CR0_MP;
		this.cr2 = 0n;
		this.cr3 = 0n;
		this.cr4 = CR4_PAE | CR4_PSE | CR4_OSFXSR | CR4_OSXMMEXCPT;
		this.cr8 = 0n;
		this.dr = new BigUint64Array(8);

		this.gdtr = { base: 0n, limit: 0 };
		this.idtr = { base: 0n, limit: 0 };
		this.ldtr = { selector: 0, base: 0n, limit: 0 };
		this.tr = { selector: 0, base: 0n, limit: 0 };

		this.cs = 0x08;
		this.ss = 0x10;
		this.ds = 0x10;
		this.es = 0x10;
		this.fs = 0;
		this.gs = 0;
		this.cpl = 0;

		this.xmm = xmm ?? new Uint8Array(256);
		this.ymmHi = new Uint8Array(256);
		this.ymmHiBase = 0;
		this.ymmHiStride = 16;
		this.xmmView = new DataView(this.xmm.buffer, this.xmm.byteOffset, this.xmm.byteLength);
		this.mxcsr = 0x1F80;
		if (!x87) this.x87.reset();

		this.tscU64[0] = 0n;
		this.xcr0 = 1n;
		this.halted = false;
		this.insnCountU64[0] = 0n;
		this.rethrowUnhandledFaults = true;
		this.onCpuid = null;
		this.onMsrRead = null;
		this.onMsrWrite = null;
		this.hle64 = null;
		this.hle64Cpu = {
			getReg: (id: Reg64Id) => this.regs[id],
			setReg: (id: Reg64Id, value: bigint) => {
				this.regs[id] = value & MASK64;
			},
			getRip: () => this.rip,
			setRip: (value: bigint) => {
				this.rip = value & MASK64;
			},
			getCr3: () => this.cr3,
			getCpl: () => this.cpl,
		};

		// Default to Long Mode active when constructed standalone; callers can configure CR0/EFER.
		this.msr.efer = EFER_LME | EFER_LMA | EFER_SCE | EFER_NXE;
		this.syncMmu();
		this.jit = new X64WasmJit(this);
		this.jitCodeBits = this.jit.getCodePageBits();
	}

	syncMmu(): void {
		this.mmu.syncControlRegs(this.cr0, this.cr3, this.cr4, this.msr.efer);
		this.mmuEferLma = (this.msr.efer & EFER_LMA) !== 0n;
		this.fcVer = -1;
	}

	isLongMode(): boolean {
		return (this.msr.efer & EFER_LMA) !== 0n;
	}

	// Register accessors (backed by regsU32 to avoid BigInt allocations on 8/16/32-bit ops)
	getReg64(idx: number): bigint {
		return this.regs[idx & 15];
	}

	setReg64(idx: number, val: bigint): void {
		this.regs[idx & 15] = val & MASK64;
	}

	getReg32(idx: number): number {
		return this.regsU32[(idx & 15) * 2];
	}

	setReg32(idx: number, val: number): void {
		// Writing a 32-bit GPR zero-extends to 64 bits in x86-64.
		const o = (idx & 15) * 2;
		this.regsU32[o] = val >>> 0;
		this.regsU32[o + 1] = 0;
	}

	getReg16(idx: number): number {
		return this.regsU32[(idx & 15) * 2] & 0xFFFF;
	}

	setReg16(idx: number, val: number): void {
		const o = (idx & 15) * 2;
		this.regsU32[o] = (this.regsU32[o] & ~0xFFFF) | (val & 0xFFFF);
	}

	getReg8(idx: number, hasRex: boolean): number {
		const i = idx & 15;
		if (!hasRex && i >= 4 && i <= 7) {
			return (this.regsU32[(i - 4) * 2] >>> 8) & 0xFF;
		}
		return this.regsU32[i * 2] & 0xFF;
	}

	setReg8(idx: number, val: number, hasRex: boolean): void {
		const i = idx & 15;
		const v = val & 0xFF;
		if (!hasRex && i >= 4 && i <= 7) {
			const o = (i - 4) * 2;
			this.regsU32[o] = (this.regsU32[o] & ~0xFF00) | (v << 8);
			return;
		}
		const o = i * 2;
		this.regsU32[o] = (this.regsU32[o] & ~0xFF) | v;
	}

	private getRegNum(idx: number, size: number, hasRex: boolean): number {
		if (size === 1) return this.getReg8(idx, hasRex);
		if (size === 2) return this.getReg16(idx);
		return this.regsU32[(idx & 15) * 2];
	}

	private setRegNum(idx: number, size: number, val: number, hasRex: boolean): void {
		if (size === 1) this.setReg8(idx, val, hasRex);
		else if (size === 2) this.setReg16(idx, val);
		else this.setReg32(idx, val);
	}

	getReg(idx: number, size: number, hasRex: boolean): bigint {
		if (size === 1) return BigInt(this.getReg8(idx, hasRex));
		if (size === 2) return BigInt(this.getReg16(idx));
		if (size === 4) return BigInt(this.getReg32(idx));
		return this.getReg64(idx);
	}

	setReg(idx: number, size: number, val: bigint, hasRex: boolean): void {
		if (size === 1) {
			this.setReg8(idx, Number(val & 0xFFn), hasRex);
		} else if (size === 2) {
			this.setReg16(idx, Number(val & 0xFFFFn));
		} else if (size === 4) {
			this.setReg32(idx, Number(val & 0xFFFFFFFFn));
		} else {
			this.setReg64(idx, val);
		}
	}

	// XMM register accessors
	getXmmU64(idx: number, lane: 0 | 1): bigint {
		return this.xmmView.getBigUint64((idx & 15) * 16 + lane * 8, true);
	}

	setXmmU64(idx: number, lane: 0 | 1, val: bigint): void {
		this.xmmView.setBigUint64((idx & 15) * 16 + lane * 8, val & MASK64, true);
	}

	getXmmF64(idx: number, lane: 0 | 1): number {
		return this.xmmView.getFloat64((idx & 15) * 16 + lane * 8, true);
	}

	setXmmF64(idx: number, lane: 0 | 1, val: number): void {
		this.xmmView.setFloat64((idx & 15) * 16 + lane * 8, val, true);
	}

	getXmmF32(idx: number, lane: 0 | 1 | 2 | 3): number {
		return this.xmmView.getFloat32((idx & 15) * 16 + lane * 4, true);
	}

	setXmmF32(idx: number, lane: 0 | 1 | 2 | 3, val: number): void {
		this.xmmView.setFloat32((idx & 15) * 16 + lane * 4, val, true);
	}

	// Virtual memory helpers (with cross-page splitting and direct-RAM fast paths)
	private readPhys32Fast(p: number): number {
		if (this.ramView !== null && p >= 0x100000 && p + 4 <= this.ramSize) {
			return this.ramView.getUint32(p, true);
		}
		return this.phys.readU32(BigInt(p));
	}

	private writePhys32Fast(p: number, val: number): void {
		if (this.jit.hasCompiledCode) {
			this.jit.invalidateCodePageNum(p <= 0xFFFFFFFF ? (p >>> 12) : Math.floor(p / 4096));
		}
		if (this.ramView !== null && p >= 0x100000 && p + 4 <= this.ramSize) {
			this.ramView.setUint32(p, val >>> 0, true);
			return;
		}
		this.phys.writeU32(BigInt(p), val >>> 0);
	}

	private readV8Num(lo: number, hi: number, isStack: boolean): number {
		const p = this.mmu.translateNum(lo, hi, 0, this.cpl, isStack);
		if (this.ramU8 !== null && p >= 0x100000 && p < this.ramSize) {
			return this.ramU8[p];
		}
		return this.phys.readU8(BigInt(p));
	}

	private writeV8Num(lo: number, hi: number, val: number, isStack: boolean): void {
		const p = this.mmu.translateNum(lo, hi, 1, this.cpl, isStack);
		if (this.jit.hasCompiledCode) {
			this.jit.invalidateCodePageNum(p <= 0xFFFFFFFF ? (p >>> 12) : Math.floor(p / 4096));
		}
		if (this.ramU8 !== null && p >= 0x100000 && p < this.ramSize) {
			this.ramU8[p] = val & 0xFF;
			return;
		}
		this.phys.writeU8(BigInt(p), val);
	}

	private readV16Num(lo: number, hi: number, isStack: boolean): number {
		if ((lo & 0xFFF) <= 0xFFE) {
			const p = this.mmu.translateNum(lo, hi, 0, this.cpl, isStack);
			if (this.ramView !== null && p >= 0x100000 && p + 2 <= this.ramSize) {
				return this.ramView.getUint16(p, true);
			}
			return this.phys.readU16(BigInt(p));
		}
		const b0 = this.readV8Num(lo, hi, isStack);
		const nLo = (lo + 1) >>> 0;
		const nHi = nLo === 0 ? ((hi + 1) >>> 0) : hi;
		const b1 = this.readV8Num(nLo, nHi, isStack);
		return b0 | (b1 << 8);
	}

	private writeV16Num(lo: number, hi: number, val: number, isStack: boolean): void {
		if ((lo & 0xFFF) <= 0xFFE) {
			const p = this.mmu.translateNum(lo, hi, 1, this.cpl, isStack);
			if (this.jit.hasCompiledCode) {
				this.jit.invalidateCodePageNum(p <= 0xFFFFFFFF ? (p >>> 12) : Math.floor(p / 4096));
			}
			if (this.ramView !== null && p >= 0x100000 && p + 2 <= this.ramSize) {
				this.ramView.setUint16(p, val & 0xFFFF, true);
				return;
			}
			this.phys.writeU16(BigInt(p), val);
			return;
		}
		this.writeV8Num(lo, hi, val & 0xFF, isStack);
		const nLo = (lo + 1) >>> 0;
		const nHi = nLo === 0 ? ((hi + 1) >>> 0) : hi;
		this.writeV8Num(nLo, nHi, (val >>> 8) & 0xFF, isStack);
	}

	private readV32Num(lo: number, hi: number, isStack: boolean): number {
		if ((lo & 0xFFF) <= 0xFFC) {
			const p = this.mmu.translateNum(lo, hi, 0, this.cpl, isStack);
			return this.readPhys32Fast(p);
		}
		let res = 0;
		let cLo = lo >>> 0;
		let cHi = hi >>> 0;
		for (let i = 0; i < 4; i++) {
			res |= this.readV8Num(cLo, cHi, isStack) << (i * 8);
			cLo = (cLo + 1) >>> 0;
			if (cLo === 0) cHi = (cHi + 1) >>> 0;
		}
		return res >>> 0;
	}

	private writeV32Num(lo: number, hi: number, val: number, isStack: boolean): void {
		if ((lo & 0xFFF) <= 0xFFC) {
			const p = this.mmu.translateNum(lo, hi, 1, this.cpl, isStack);
			this.writePhys32Fast(p, val);
			return;
		}
		let cLo = lo >>> 0;
		let cHi = hi >>> 0;
		for (let i = 0; i < 4; i++) {
			this.writeV8Num(cLo, cHi, (val >>> (i * 8)) & 0xFF, isStack);
			cLo = (cLo + 1) >>> 0;
			if (cLo === 0) cHi = (cHi + 1) >>> 0;
		}
	}

	private readV64Pair(lo: number, hi: number, isStack: boolean, cpl = this.cpl): void {
		if ((lo & 0xFFF) <= 0xFF8) {
			const p = this.mmu.translateNum(lo, hi, 0, cpl, isStack);
			if (this.ramView !== null && p >= 0x100000 && p + 8 <= this.ramSize) {
				this.tmpLo = this.ramView.getUint32(p, true);
				this.tmpHi = this.ramView.getUint32(p + 4, true);
				return;
			}
			const v = this.phys.readU64(BigInt(p));
			this.tmpLo = Number(BigInt.asUintN(32, v));
			this.tmpHi = Number(BigInt.asUintN(32, v >> 32n));
			return;
		}
		const savedCpl = this.cpl;
		this.cpl = cpl;
		try {
			const vLo = this.readV32Num(lo, hi, isStack);
			const nLo = (lo + 4) >>> 0;
			const nHi = nLo < 4 ? ((hi + 1) >>> 0) : hi;
			const vHi = this.readV32Num(nLo, nHi, isStack);
			this.tmpLo = vLo;
			this.tmpHi = vHi;
		} finally {
			this.cpl = savedCpl;
		}
	}

	private writeV64Pair(lo: number, hi: number, valLo: number, valHi: number, isStack: boolean, cpl = this.cpl): void {
		if ((lo & 0xFFF) <= 0xFF8) {
			const p = this.mmu.translateNum(lo, hi, 1, cpl, isStack);
			if (this.jit.hasCompiledCode) {
				this.jit.invalidateCodePageNum(p <= 0xFFFFFFFF ? (p >>> 12) : Math.floor(p / 4096));
			}
			if (this.ramView !== null && p >= 0x100000 && p + 8 <= this.ramSize) {
				this.ramView.setUint32(p, valLo >>> 0, true);
				this.ramView.setUint32(p + 4, valHi >>> 0, true);
				return;
			}
			this.phys.writeU64(BigInt(p), (BigInt(valHi >>> 0) << 32n) | BigInt(valLo >>> 0));
			return;
		}
		const savedCpl = this.cpl;
		this.cpl = cpl;
		try {
			this.writeV32Num(lo, hi, valLo >>> 0, isStack);
			const nLo = (lo + 4) >>> 0;
			const nHi = nLo < 4 ? ((hi + 1) >>> 0) : hi;
			this.writeV32Num(nLo, nHi, valHi >>> 0, isStack);
		} finally {
			this.cpl = savedCpl;
		}
	}

	readV8(vaddr: bigint, access: MemAccessType = 'read', cpl = this.cpl, isStack = false): number {
		const paddr = this.mmu.translate(vaddr, access, cpl, isStack);
		const pn = Number(paddr);
		if (this.ramU8 !== null && pn >= 0x100000 && pn < this.ramSize) {
			return this.ramU8[pn];
		}
		return this.phys.readU8(paddr);
	}

	writeV8(vaddr: bigint, val: number, cpl = this.cpl, isStack = false): void {
		const paddr = this.mmu.translate(vaddr, 'write', cpl, isStack);
		if (this.jit.hasCompiledCode) this.jit.invalidateCodePage(paddr);
		const pn = Number(paddr);
		if (this.ramU8 !== null && pn >= 0x100000 && pn < this.ramSize) {
			this.ramU8[pn] = val & 0xFF;
			return;
		}
		this.phys.writeU8(paddr, val);
	}

	readV16(vaddr: bigint, access: MemAccessType = 'read', cpl = this.cpl, isStack = false): number {
		const v = vaddr & MASK64;
		if ((v & 0xFFFn) <= 0xFFEn) {
			const paddr = this.mmu.translate(v, access, cpl, isStack);
			const pn = Number(paddr);
			if (this.ramView !== null && pn >= 0x100000 && pn + 2 <= this.ramSize) {
				return this.ramView.getUint16(pn, true);
			}
			return this.phys.readU16(paddr);
		}
		const lo = this.readV8(v, access, cpl, isStack);
		const hi = this.readV8((v + 1n) & MASK64, access, cpl, isStack);
		return lo | (hi << 8);
	}

	writeV16(vaddr: bigint, val: number, cpl = this.cpl, isStack = false): void {
		const v = vaddr & MASK64;
		if ((v & 0xFFFn) <= 0xFFEn) {
			const paddr = this.mmu.translate(v, 'write', cpl, isStack);
			if (this.jit.hasCompiledCode) this.jit.invalidateCodePage(paddr);
			const pn = Number(paddr);
			if (this.ramView !== null && pn >= 0x100000 && pn + 2 <= this.ramSize) {
				this.ramView.setUint16(pn, val & 0xFFFF, true);
				return;
			}
			this.phys.writeU16(paddr, val);
			return;
		}
		this.writeV8(v, val & 0xFF, cpl, isStack);
		this.writeV8((v + 1n) & MASK64, (val >> 8) & 0xFF, cpl, isStack);
	}

	readV32(vaddr: bigint, access: MemAccessType = 'read', cpl = this.cpl, isStack = false): number {
		const v = vaddr & MASK64;
		if ((v & 0xFFFn) <= 0xFFCn) {
			const paddr = this.mmu.translate(v, access, cpl, isStack);
			const pn = Number(paddr);
			if (this.ramView !== null && pn >= 0x100000 && pn + 4 <= this.ramSize) {
				return this.ramView.getUint32(pn, true);
			}
			return this.phys.readU32(paddr);
		}
		let res = 0;
		for (let i = 0; i < 4; i++) {
			res |= this.readV8((v + BigInt(i)) & MASK64, access, cpl, isStack) << (i * 8);
		}
		return res >>> 0;
	}

	writeV32(vaddr: bigint, val: number, cpl = this.cpl, isStack = false): void {
		const v = vaddr & MASK64;
		if ((v & 0xFFFn) <= 0xFFCn) {
			const paddr = this.mmu.translate(v, 'write', cpl, isStack);
			if (this.jit.hasCompiledCode) this.jit.invalidateCodePage(paddr);
			const pn = Number(paddr);
			if (this.ramView !== null && pn >= 0x100000 && pn + 4 <= this.ramSize) {
				this.ramView.setUint32(pn, val >>> 0, true);
				return;
			}
			this.phys.writeU32(paddr, val);
			return;
		}
		for (let i = 0; i < 4; i++) {
			this.writeV8((v + BigInt(i)) & MASK64, (val >>> (i * 8)) & 0xFF, cpl, isStack);
		}
	}

	readV64(vaddr: bigint, access: MemAccessType = 'read', cpl = this.cpl, isStack = false): bigint {
		const v = vaddr & MASK64;
		if ((v & 0xFFFn) <= 0xFF8n) {
			const paddr = this.mmu.translate(v, access, cpl, isStack);
			const pn = Number(paddr);
			if (this.ramView !== null && pn >= 0x100000 && pn + 8 <= this.ramSize) {
				return this.ramView.getBigUint64(pn, true);
			}
			return this.phys.readU64(paddr);
		}
		const lo = BigInt(this.readV32(v, access, cpl, isStack));
		const hi = BigInt(this.readV32((v + 4n) & MASK64, access, cpl, isStack));
		return lo | (hi << 32n);
	}

	writeV64(vaddr: bigint, val: bigint, cpl = this.cpl, isStack = false): void {
		const v = vaddr & MASK64;
		if ((v & 0xFFFn) <= 0xFF8n) {
			const paddr = this.mmu.translate(v, 'write', cpl, isStack);
			if (this.jit.hasCompiledCode) this.jit.invalidateCodePage(paddr);
			const pn = Number(paddr);
			if (this.ramView !== null && pn >= 0x100000 && pn + 8 <= this.ramSize) {
				this.ramView.setBigUint64(pn, val & MASK64, true);
				return;
			}
			this.phys.writeU64(paddr, val);
			return;
		}
		this.writeV32(v, Number(val & 0xFFFFFFFFn), cpl, isStack);
		this.writeV32((v + 4n) & MASK64, Number((val >> 32n) & 0xFFFFFFFFn), cpl, isStack);
	}

	readV(vaddr: bigint, size: number, isStack = false): bigint {
		if (size === 1) return BigInt(this.readV8(vaddr, 'read', this.cpl, isStack));
		if (size === 2) return BigInt(this.readV16(vaddr, 'read', this.cpl, isStack));
		if (size === 4) return BigInt(this.readV32(vaddr, 'read', this.cpl, isStack));
		return this.readV64(vaddr, 'read', this.cpl, isStack);
	}

	writeV(vaddr: bigint, size: number, val: bigint, isStack = false): void {
		if (size === 1) this.writeV8(vaddr, Number(val & 0xFFn), this.cpl, isStack);
		else if (size === 2) this.writeV16(vaddr, Number(val & 0xFFFFn), this.cpl, isStack);
		else if (size === 4) this.writeV32(vaddr, Number(val & 0xFFFFFFFFn), this.cpl, isStack);
		else this.writeV64(vaddr, val, this.cpl, isStack);
	}

	// One-entry instruction-fetch translation cache + step-local direct RAM cursor.
	private fcPhysBase = -1;
	private fcTagLo = 0;
	private fcTagHi = 0;
	private fcVer = -1;
	private fcCpl = -1;
	private fetchPtr = -1;
	private fetchStartPtr = 0;
	private fetchEndPtr = -1;
	private fetchBaseLo = 0;
	private fetchBaseHi = 0;
	private pfxDirty = false;

	private syncRipFromFetch(): void {
		if (this.fetchPtr >= 0) {
			const delta = this.fetchPtr - this.fetchStartPtr;
			const nextLo = (this.fetchBaseLo + delta) >>> 0;
			this.ripU32[0] = nextLo;
			this.ripU32[1] = nextLo < delta ? ((this.fetchBaseHi + 1) >>> 0) : this.fetchBaseHi;
			this.fetchPtr = -1;
			this.fetchEndPtr = -1;
		}
	}

	private addRipSigned32(rel: number): void {
		this.syncRipFromFetch();
		const lo = this.ripU32[0];
		const hi = this.ripU32[1];
		const relLo = rel >>> 0;
		const relHi = rel < 0 ? 0xFFFFFFFF : 0;
		const sumLo = lo + relLo;
		this.ripU32[0] = sumLo >>> 0;
		this.ripU32[1] = (hi + relHi + (sumLo >= 0x100000000 ? 1 : 0)) >>> 0;
	}

	private fetchU8Slow(): number {
		if (this.fetchPtr >= 0) {
			this.syncRipFromFetch();
		}
		const rLo = this.ripU32[0];
		const rHi = this.ripU32[1];
		const mmu = this.mmu;
		let paddrNum: number;
		const tagLo = rLo & ~0xFFF;
		const tagHi = rHi | 0;
		if (
			this.fcPhysBase >= 0 &&
			this.fcTagLo === tagLo &&
			this.fcTagHi === tagHi &&
			this.fcVer === mmu.tlbVersion &&
			this.fcCpl === this.cpl
		) {
			paddrNum = this.fcPhysBase + (rLo & 0xFFF);
		} else {
			paddrNum = mmu.translateNum(rLo, rHi, 2, this.cpl, false);
			const pageBase = paddrNum - (rLo & 0xFFF);
			if (pageBase >= 0x100000 && pageBase + 0x1000 <= this.ramSize) {
				this.fcPhysBase = pageBase;
				this.fcTagLo = tagLo;
				this.fcTagHi = tagHi;
				this.fcVer = mmu.tlbVersion;
				this.fcCpl = this.cpl;
			} else {
				this.fcPhysBase = -1;
			}
		}
		if (this.ramWasmMem !== null && this.ramU8 !== null && this.ramU8.buffer !== this.ramWasmMem.buffer) {
			this.refreshRamViews(this.ramWasmMem, this.ramSize);
		}
		const b = (this.ramU8 !== null && paddrNum >= 0x100000 && paddrNum < this.ramSize)
			? this.ramU8[paddrNum]
			: this.phys.readU8(BigInt(paddrNum));
		const nextLo = (rLo + 1) >>> 0;
		this.ripU32[0] = nextLo;
		if (nextLo === 0) this.ripU32[1] = (rHi + 1) >>> 0;
		return b;
	}

	private fetchU8(): number {
		if (this.fetchPtr < this.fetchEndPtr) {
			return this.ramU8![this.fetchPtr++];
		}
		return this.fetchU8Slow();
	}

	private fetchU16(): number {
		if (this.fetchPtr + 1 < this.fetchEndPtr) {
			const p = this.fetchPtr;
			this.fetchPtr = p + 2;
			const r = this.ramU8!;
			return r[p] | (r[p + 1] << 8);
		}
		const lo = this.fetchU8();
		const hi = this.fetchU8();
		return lo | (hi << 8);
	}

	private fetchU32(): number {
		if (this.fetchPtr + 3 < this.fetchEndPtr) {
			const p = this.fetchPtr;
			this.fetchPtr = p + 4;
			const r = this.ramU8!;
			return (r[p] | (r[p + 1] << 8) | (r[p + 2] << 16) | (r[p + 3] << 24)) >>> 0;
		}
		const b0 = this.fetchU8();
		const b1 = this.fetchU8();
		const b2 = this.fetchU8();
		const b3 = this.fetchU8();
		return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
	}

	private fetchS8Num(): number {
		const b = this.fetchU8();
		return b >= 0x80 ? b - 256 : b;
	}

	private fetchS32Num(): number {
		return this.fetchU32() | 0;
	}

	private fetchS8(): bigint {
		return BigInt(this.fetchS8Num());
	}

	private fetchS32(): bigint {
		return BigInt(this.fetchS32Num());
	}

	private fetchU64(): bigint {
		const lo = BigInt(this.fetchU32());
		const hi = BigInt(this.fetchU32());
		return lo | (hi << 32n);
	}

	private fetchImmNum(size: number): number {
		if (size === 1) return this.fetchU8();
		if (size === 2) return this.fetchU16();
		return this.fetchU32();
	}

	private fetchImm(size: number): bigint {
		if (size === 1) return BigInt(this.fetchU8());
		if (size === 2) return BigInt(this.fetchU16());
		if (size === 4) return BigInt(this.fetchU32());
		// Most 64-bit immediates are sign-extended 32-bit; MOV r64, imm64 uses fetchU64 directly.
		return this.fetchS32() & MASK64;
	}

	private push64Pair(valLo: number, valHi: number, cpl = this.cpl): void {
		const spLo = this.regsU32[REG_RSP * 2];
		const spHi = this.regsU32[REG_RSP * 2 + 1];
		const nLo = (spLo - 8) >>> 0;
		const nHi = spLo < 8 ? ((spHi - 1) >>> 0) : spHi;
		this.writeV64Pair(nLo, nHi, valLo, valHi, true, cpl);
		this.regsU32[REG_RSP * 2] = nLo;
		this.regsU32[REG_RSP * 2 + 1] = nHi;
	}

	private pop64Pair(cpl = this.cpl): void {
		const spLo = this.regsU32[REG_RSP * 2];
		const spHi = this.regsU32[REG_RSP * 2 + 1];
		this.readV64Pair(spLo, spHi, true, cpl);
		const nLo = (spLo + 8) >>> 0;
		this.regsU32[REG_RSP * 2] = nLo;
		if (nLo < 8) this.regsU32[REG_RSP * 2 + 1] = (spHi + 1) >>> 0;
	}

	push64(val: bigint, cpl = this.cpl): void {
		this.push64Pair(Number(BigInt.asUintN(32, val)), Number(BigInt.asUintN(32, val >> 32n)), cpl);
	}

	pop64(cpl = this.cpl): bigint {
		this.pop64Pair(cpl);
		return (BigInt(this.tmpHi >>> 0) << 32n) | BigInt(this.tmpLo >>> 0);
	}

	private pushSized(size: number, val: bigint): void {
		if (size === 8) {
			this.push64(val);
			return;
		}
		if (size === 2) {
			this.push16(Number(val & 0xFFFFn));
			return;
		}
		const nextRsp = (this.regs[REG_RSP] - 4n) & MASK64;
		this.writeV32(nextRsp, Number(val & 0xFFFFFFFFn), this.cpl, true);
		this.regs[REG_RSP] = nextRsp;
	}

	private popSized(size: number): bigint {
		if (size === 8) return this.pop64();
		if (size === 2) return BigInt(this.pop16());
		const val = BigInt(this.readV32(this.regs[REG_RSP], 'read', this.cpl, true) >>> 0);
		this.regs[REG_RSP] = (this.regs[REG_RSP] + 4n) & MASK64;
		return val;
	}

	private push16(val: number): void {
		const nextRsp = (this.regs[REG_RSP] - 2n) & MASK64;
		this.writeV16(nextRsp, val, this.cpl, true);
		this.regs[REG_RSP] = nextRsp;
	}

	private pop16(): number {
		const val = this.readV16(this.regs[REG_RSP], 'read', this.cpl, true);
		this.regs[REG_RSP] = (this.regs[REG_RSP] + 2n) & MASK64;
		return val;
	}

	// Flag helpers (backed by rflagsU32[0] for zero-BigInt flag updates)
	private setFlag(bit: bigint, cond: boolean): void {
		const m = Number(BigInt.asUintN(32, bit));
		if (cond) this.rflagsU32[0] |= m;
		else this.rflagsU32[0] &= ~m;
	}

	private getFlag(bit: bigint): boolean {
		return (this.rflagsU32[0] & Number(BigInt.asUintN(32, bit))) !== 0;
	}

	// rflags bits a popf or iret at this cpl may load: IF needs cpl <= iopl, IOPL needs cpl 0,
	// and iret at cpl 0 also loads VIF and VIP. VM never loads in 64-bit mode.
	private writableFlagsMask(cpl: number, isIret: boolean): bigint {
		let mask = FLAG_CF | FLAG_PF | FLAG_AF | FLAG_ZF | FLAG_SF | FLAG_TF | FLAG_DF | FLAG_OF |
			FLAG_NT | FLAG_AC | FLAG_ID;
		if (isIret) mask |= FLAG_RF;
		const iopl = (this.rflagsU32[0] >>> 12) & 3;
		if (cpl <= iopl) mask |= FLAG_IF;
		if (cpl === 0) {
			mask |= 0x3000n;
			if (isIret) mask |= 0x180000n;
		}
		return mask;
	}

	private setZspNum(val: number, size: number): void {
		const mask = size === 1 ? 0xFF : (size === 2 ? 0xFFFF : 0xFFFFFFFF);
		const sign = size === 1 ? 0x80 : (size === 2 ? 0x8000 : 0x80000000);
		const v = (val & mask) >>> 0;
		let rf = this.rflagsU32[0] & ~0xC4;
		if (v === 0) rf |= 0x40;
		if ((v & sign) !== 0) rf |= 0x80;
		if (PARITY_TABLE[v & 0xFF] === 1) rf |= 0x04;
		this.rflagsU32[0] = rf;
	}

	private setZspPair64(lo: number, hi: number): void {
		const uLo = lo >>> 0;
		const uHi = hi >>> 0;
		let rf = this.rflagsU32[0] & ~0xC4;
		if (uLo === 0 && uHi === 0) rf |= 0x40;
		if ((uHi & 0x80000000) !== 0) rf |= 0x80;
		if (PARITY_TABLE[uLo & 0xFF] === 1) rf |= 0x04;
		this.rflagsU32[0] = rf;
	}

	private setZsp(val: bigint, size: number): void {
		const mask = sizeMask(size);
		const sign = sizeSignBit(size);
		const v = val & mask;
		let rf = this.rflagsU32[0] & ~0xC4;
		if (v === 0n) rf |= 0x40;
		if ((v & sign) !== 0n) rf |= 0x80;
		if (PARITY_TABLE[Number(v & 0xFFn)] === 1) rf |= 0x04;
		this.rflagsU32[0] = rf;
	}

	private evalCond(cc: number): boolean {
		const rf = this.rflagsU32[0];
		switch (cc & 0xF) {
			case 0x0: return (rf & 0x800) !== 0; // O
			case 0x1: return (rf & 0x800) === 0; // NO
			case 0x2: return (rf & 0x001) !== 0; // B/C
			case 0x3: return (rf & 0x001) === 0; // AE/NC
			case 0x4: return (rf & 0x040) !== 0; // E/Z
			case 0x5: return (rf & 0x040) === 0; // NE/NZ
			case 0x6: return (rf & 0x041) !== 0; // BE
			case 0x7: return (rf & 0x041) === 0; // A
			case 0x8: return (rf & 0x080) !== 0; // S
			case 0x9: return (rf & 0x080) === 0; // NS
			case 0xA: return (rf & 0x004) !== 0; // P
			case 0xB: return (rf & 0x004) === 0; // NP
			case 0xC: return ((rf & 0x080) !== 0) !== ((rf & 0x800) !== 0); // L
			case 0xD: return ((rf & 0x080) !== 0) === ((rf & 0x800) !== 0); // GE
			case 0xE: return (rf & 0x040) !== 0 || (((rf & 0x080) !== 0) !== ((rf & 0x800) !== 0)); // LE
			case 0xF: return (rf & 0x040) === 0 && (((rf & 0x080) !== 0) === ((rf & 0x800) !== 0)); // G
			default: return false;
		}
	}

	// Fast 8/16/32-bit and 64-bit pair ALU helpers (zero BigInt)
	private doAddNum(a: number, b: number, carryIn: number, size: number): number {
		const mask = size === 1 ? 0xFF : (size === 2 ? 0xFFFF : 0xFFFFFFFF);
		const sign = size === 1 ? 0x80 : (size === 2 ? 0x8000 : 0x80000000);
		const ua = (a & mask) >>> 0;
		const ub = (b & mask) >>> 0;
		const sum = ua + ub + carryIn;
		const res = (sum & mask) >>> 0;
		let rf = this.rflagsU32[0] & ~0x8D5;
		if (sum > (mask >>> 0)) rf |= 0x001;
		if ((((ua ^ res) & (ub ^ res)) & sign) !== 0) rf |= 0x800;
		if (((ua ^ ub ^ res) & 0x10) !== 0) rf |= 0x010;
		if (res === 0) rf |= 0x040;
		if ((res & sign) !== 0) rf |= 0x080;
		if (PARITY_TABLE[res & 0xFF] === 1) rf |= 0x004;
		this.rflagsU32[0] = rf;
		return res;
	}

	private doSubNum(a: number, b: number, borrowIn: number, size: number): number {
		const mask = size === 1 ? 0xFF : (size === 2 ? 0xFFFF : 0xFFFFFFFF);
		const sign = size === 1 ? 0x80 : (size === 2 ? 0x8000 : 0x80000000);
		const ua = (a & mask) >>> 0;
		const ub = (b & mask) >>> 0;
		const diff = ua - ub - borrowIn;
		const res = (diff & mask) >>> 0;
		let rf = this.rflagsU32[0] & ~0x8D5;
		if (diff < 0) rf |= 0x001;
		if ((((ua ^ ub) & (ua ^ res)) & sign) !== 0) rf |= 0x800;
		if (((ua ^ ub ^ res) & 0x10) !== 0) rf |= 0x010;
		if (res === 0) rf |= 0x040;
		if ((res & sign) !== 0) rf |= 0x080;
		if (PARITY_TABLE[res & 0xFF] === 1) rf |= 0x004;
		this.rflagsU32[0] = rf;
		return res;
	}

	private doLogicNum(res: number, size: number): number {
		const mask = size === 1 ? 0xFF : (size === 2 ? 0xFFFF : 0xFFFFFFFF);
		const sign = size === 1 ? 0x80 : (size === 2 ? 0x8000 : 0x80000000);
		const v = (res & mask) >>> 0;
		let rf = this.rflagsU32[0] & ~0x8D5;
		if (v === 0) rf |= 0x040;
		if ((v & sign) !== 0) rf |= 0x080;
		if (PARITY_TABLE[v & 0xFF] === 1) rf |= 0x004;
		this.rflagsU32[0] = rf;
		return v;
	}

	private doAluNum(op: number, dst: number, src: number, size: number): number {
		this.aluWrite = true;
		switch (op & 7) {
			case 0: return this.doAddNum(dst, src, 0, size);
			case 1: return this.doLogicNum(dst | src, size);
			case 2: return this.doAddNum(dst, src, this.rflagsU32[0] & 1, size);
			case 3: return this.doSubNum(dst, src, this.rflagsU32[0] & 1, size);
			case 4: return this.doLogicNum(dst & src, size);
			case 5: return this.doSubNum(dst, src, 0, size);
			case 6: return this.doLogicNum(dst ^ src, size);
			case 7: this.aluWrite = false; return this.doSubNum(dst, src, 0, size);
			default: this.aluWrite = false; return dst;
		}
	}

	private doAddPair64(aLo: number, aHi: number, bLo: number, bHi: number, carryIn: number): void {
		const uALo = aLo >>> 0;
		const uBLo = bLo >>> 0;
		const uAHi = aHi >>> 0;
		const uBHi = bHi >>> 0;
		const sLo = uALo + uBLo + carryIn;
		const rLo = sLo >>> 0;
		const sHi = uAHi + uBHi + (sLo >= 0x100000000 ? 1 : 0);
		const rHi = sHi >>> 0;
		let rf = this.rflagsU32[0] & ~0x8D5;
		if (sHi >= 0x100000000) rf |= 0x001;
		if ((((uAHi ^ rHi) & (uBHi ^ rHi)) & 0x80000000) !== 0) rf |= 0x800;
		if (((uALo ^ uBLo ^ rLo) & 0x10) !== 0) rf |= 0x010;
		if (rLo === 0 && rHi === 0) rf |= 0x040;
		if ((rHi & 0x80000000) !== 0) rf |= 0x080;
		if (PARITY_TABLE[rLo & 0xFF] === 1) rf |= 0x004;
		this.rflagsU32[0] = rf;
		this.aluResLo = rLo;
		this.aluResHi = rHi;
	}

	private doSubPair64(aLo: number, aHi: number, bLo: number, bHi: number, borrowIn: number): void {
		const uALo = aLo >>> 0;
		const uBLo = bLo >>> 0;
		const uAHi = aHi >>> 0;
		const uBHi = bHi >>> 0;
		const dLo = uALo - uBLo - borrowIn;
		const rLo = dLo >>> 0;
		const dHi = uAHi - uBHi - (dLo < 0 ? 1 : 0);
		const rHi = dHi >>> 0;
		let rf = this.rflagsU32[0] & ~0x8D5;
		if (dHi < 0) rf |= 0x001;
		if ((((uAHi ^ uBHi) & (uAHi ^ rHi)) & 0x80000000) !== 0) rf |= 0x800;
		if (((uALo ^ uBLo ^ rLo) & 0x10) !== 0) rf |= 0x010;
		if (rLo === 0 && rHi === 0) rf |= 0x040;
		if ((rHi & 0x80000000) !== 0) rf |= 0x080;
		if (PARITY_TABLE[rLo & 0xFF] === 1) rf |= 0x004;
		this.rflagsU32[0] = rf;
		this.aluResLo = rLo;
		this.aluResHi = rHi;
	}

	private doLogicPair64(rLo: number, rHi: number): void {
		const uLo = rLo >>> 0;
		const uHi = rHi >>> 0;
		let rf = this.rflagsU32[0] & ~0x8D5;
		if (uLo === 0 && uHi === 0) rf |= 0x040;
		if ((uHi & 0x80000000) !== 0) rf |= 0x080;
		if (PARITY_TABLE[uLo & 0xFF] === 1) rf |= 0x004;
		this.rflagsU32[0] = rf;
		this.aluResLo = uLo;
		this.aluResHi = uHi;
	}

	private doAluPair64(op: number, aLo: number, aHi: number, bLo: number, bHi: number): void {
		this.aluWrite = true;
		switch (op & 7) {
			case 0: this.doAddPair64(aLo, aHi, bLo, bHi, 0); return;
			case 1: this.doLogicPair64(aLo | bLo, aHi | bHi); return;
			case 2: this.doAddPair64(aLo, aHi, bLo, bHi, this.rflagsU32[0] & 1); return;
			case 3: this.doSubPair64(aLo, aHi, bLo, bHi, this.rflagsU32[0] & 1); return;
			case 4: this.doLogicPair64(aLo & bLo, aHi & bHi); return;
			case 5: this.doSubPair64(aLo, aHi, bLo, bHi, 0); return;
			case 6: this.doLogicPair64(aLo ^ bLo, aHi ^ bHi); return;
			case 7: this.aluWrite = false; this.doSubPair64(aLo, aHi, bLo, bHi, 0); return;
			default: this.aluWrite = false; return;
		}
	}

	// ALU operations (BigInt fallback for rare instructions)
	private doAdd(a: bigint, b: bigint, carryIn: bigint, size: number): bigint {
		const mask = sizeMask(size);
		const sign = sizeSignBit(size);
		const ua = a & mask;
		const ub = b & mask;
		const sum = ua + ub + carryIn;
		const res = sum & mask;
		this.setFlag(FLAG_CF, sum > mask);
		this.setFlag(FLAG_OF, (((ua ^ res) & (ub ^ res)) & sign) !== 0n);
		this.setFlag(FLAG_AF, (((ua ^ ub ^ res) & 0x10n) !== 0n));
		this.setZsp(res, size);
		return res;
	}

	private doSub(a: bigint, b: bigint, borrowIn: bigint, size: number): bigint {
		const mask = sizeMask(size);
		const sign = sizeSignBit(size);
		const ua = a & mask;
		const ub = b & mask;
		const diff = ua - ub - borrowIn;
		const res = diff & mask;
		this.setFlag(FLAG_CF, diff < 0n);
		this.setFlag(FLAG_OF, (((ua ^ ub) & (ua ^ res)) & sign) !== 0n);
		this.setFlag(FLAG_AF, (((ua ^ ub ^ res) & 0x10n) !== 0n));
		this.setZsp(res, size);
		return res;
	}

	private doLogic(res: bigint, size: number): bigint {
		const v = res & sizeMask(size);
		this.setFlag(FLAG_CF, false);
		this.setFlag(FLAG_OF, false);
		this.setFlag(FLAG_AF, false);
		this.setZsp(v, size);
		return v;
	}

	private doAlu(op: number, dst: bigint, src: bigint, size: number): { result: bigint; write: boolean } {
		switch (op & 7) {
			case 0: return { result: this.doAdd(dst, src, 0n, size), write: true };
			case 1: return { result: this.doLogic(dst | src, size), write: true };
			case 2: return { result: this.doAdd(dst, src, this.getFlag(FLAG_CF) ? 1n : 0n, size), write: true };
			case 3: return { result: this.doSub(dst, src, this.getFlag(FLAG_CF) ? 1n : 0n, size), write: true };
			case 4: return { result: this.doLogic(dst & src, size), write: true };
			case 5: return { result: this.doSub(dst, src, 0n, size), write: true };
			case 6: return { result: this.doLogic(dst ^ src, size), write: true };
			case 7: return { result: this.doSub(dst, src, 0n, size), write: false };
			default: return { result: dst, write: false };
		}
	}

	// Prefix and ModRM decoding (reuses curPfx and curModRm to avoid per-insn allocations)
	private decodePrefixesFast(): number {
		const p = this.curPfx;
		if (this.pfxDirty) {
			p.hasRex = false;
			p.rexW = false;
			p.rexR = 0;
			p.rexX = 0;
			p.rexB = 0;
			p.p66 = false;
			p.p67 = false;
			p.rep = 0;
			p.lock = false;
			p.seg = 'none';
			this.pfxDirty = false;
		}

		let b = this.fetchU8();
		// Fast path: 0 or 1 REX prefix followed directly by opcode (most 64-bit instructions).
		if ((b & 0xF0) === 0x40) {
			p.hasRex = true;
			p.rexW = (b & 8) !== 0;
			p.rexR = (b & 4) !== 0 ? 8 : 0;
			p.rexX = (b & 2) !== 0 ? 8 : 0;
			p.rexB = (b & 1) !== 0 ? 8 : 0;
			this.pfxDirty = true;
			b = this.fetchU8();
			if (PREFIX_TABLE[b] === 0) {
				return b;
			}
			p.hasRex = false;
			p.rexW = false;
			p.rexR = 0;
			p.rexX = 0;
			p.rexB = 0;
		} else if (PREFIX_TABLE[b] === 0) {
			return b;
		}
		this.pfxDirty = true;

		for (let i = 0; i < 15; i++) {
			if (b === 0x66) { p.p66 = true; p.hasRex = false; }
			else if (b === 0x67) { p.p67 = true; p.hasRex = false; }
			else if (b === 0xF0) { p.lock = true; p.hasRex = false; }
			else if (b === 0xF2) { p.rep = 0xF2; p.hasRex = false; }
			else if (b === 0xF3) { p.rep = 0xF3; p.hasRex = false; }
			else if (b === 0x64) { p.seg = 'fs'; p.hasRex = false; }
			else if (b === 0x65) { p.seg = 'gs'; p.hasRex = false; }
			else if (b === 0x26 || b === 0x2E || b === 0x36 || b === 0x3E) { p.hasRex = false; }
			else if (b >= 0x40 && b <= 0x4F) {
				p.hasRex = true;
				p.rexW = (b & 8) !== 0;
				p.rexR = (b & 4) !== 0 ? 8 : 0;
				p.rexX = (b & 2) !== 0 ? 8 : 0;
				p.rexB = (b & 1) !== 0 ? 8 : 0;
			} else {
				break;
			}
			b = this.fetchU8();
		}
		if (!p.hasRex) {
			p.rexW = false;
			p.rexR = 0;
			p.rexX = 0;
			p.rexB = 0;
		}
		return b;
	}

	private opSize(p: DecodedPrefixes, default64 = false): number {
		if (default64) return p.p66 ? 2 : 8;
		if (p.rexW) return 8;
		if (p.p66) return 2;
		return 4;
	}

	private decodeModRm(p: DecodedPrefixes): DecodedModRm {
		const modrm = this.fetchU8();
		const mod = (modrm >> 6) & 3;
		const reg = ((modrm >> 3) & 7) | p.rexR;
		const rmLow = modrm & 7;
		const rm = rmLow | p.rexB;
		const m = this.curModRm;
		m.mod = mod;
		m.reg = reg;
		m.rm = rm;

		if (mod === 3) {
			m.isMem = false;
			m.isRipRel = false;
			m.isStack = false;
			return m;
		}

		let eaLo = 0;
		let eaHi = 0;
		let isRipRel = false;
		let ripDispNum = 0;
		let isStack = false;
		const r32 = this.regsU32;

		if (rmLow === 4) {
			const sib = this.fetchU8();
			const shift = (sib >> 6) & 3;
			const index = ((sib >> 3) & 7) | p.rexX;
			const baseLow = sib & 7;
			const base = baseLow | p.rexB;

			if (index !== 4) {
				const iLo = r32[index * 2];
				const iHi = r32[index * 2 + 1];
				if (shift === 0) {
					eaLo = iLo;
					eaHi = iHi;
				} else {
					eaLo = (iLo << shift) >>> 0;
					eaHi = ((iHi << shift) | (iLo >>> (32 - shift))) >>> 0;
				}
			}
			if (mod === 0 && baseLow === 5) {
				const disp = this.fetchS32Num();
				const dLo = disp >>> 0;
				const dHi = disp < 0 ? 0xFFFFFFFF : 0;
				const s = eaLo + dLo;
				eaLo = s >>> 0;
				eaHi = (eaHi + dHi + (s >= 0x100000000 ? 1 : 0)) >>> 0;
			} else {
				const bLo = r32[base * 2];
				const bHi = r32[base * 2 + 1];
				const s = eaLo + bLo;
				eaLo = s >>> 0;
				eaHi = (eaHi + bHi + (s >= 0x100000000 ? 1 : 0)) >>> 0;
				if (base === REG_RSP || base === REG_RBP) isStack = true;
				if (mod === 1) {
					const disp = this.fetchS8Num();
					const dLo = disp >>> 0;
					const dHi = disp < 0 ? 0xFFFFFFFF : 0;
					const s2 = eaLo + dLo;
					eaLo = s2 >>> 0;
					eaHi = (eaHi + dHi + (s2 >= 0x100000000 ? 1 : 0)) >>> 0;
				} else if (mod === 2) {
					const disp = this.fetchS32Num();
					const dLo = disp >>> 0;
					const dHi = disp < 0 ? 0xFFFFFFFF : 0;
					const s2 = eaLo + dLo;
					eaLo = s2 >>> 0;
					eaHi = (eaHi + dHi + (s2 >= 0x100000000 ? 1 : 0)) >>> 0;
				}
			}
		} else if (mod === 0 && rmLow === 5) {
			isRipRel = true;
			ripDispNum = this.fetchS32Num();
		} else {
			eaLo = r32[rm * 2];
			eaHi = r32[rm * 2 + 1];
			if (rm === REG_RSP || rm === REG_RBP) isStack = true;
			if (mod === 1) {
				const disp = this.fetchS8Num();
				const dLo = disp >>> 0;
				const dHi = disp < 0 ? 0xFFFFFFFF : 0;
				const s2 = eaLo + dLo;
				eaLo = s2 >>> 0;
				eaHi = (eaHi + dHi + (s2 >= 0x100000000 ? 1 : 0)) >>> 0;
			} else if (mod === 2) {
				const disp = this.fetchS32Num();
				const dLo = disp >>> 0;
				const dHi = disp < 0 ? 0xFFFFFFFF : 0;
				const s2 = eaLo + dLo;
				eaLo = s2 >>> 0;
				eaHi = (eaHi + dHi + (s2 >= 0x100000000 ? 1 : 0)) >>> 0;
			}
		}

		if (p.seg !== 'none') isStack = false;

		m.isMem = true;
		m.isRipRel = isRipRel;
		m.ripDispNum = ripDispNum;
		m.addrLo = eaLo;
		m.addrHi = eaHi;
		m.isStack = isStack;
		return m;
	}

	// Resolve effective address into (eaLo, eaHi) after any trailing immediate bytes have been fetched.
	private resolveAddrPair(m: DecodedModRm, p: DecodedPrefixes): void {
		let lo: number;
		let hi: number;
		if (m.isRipRel) {
			if (this.fetchPtr >= 0) {
				const delta = this.fetchPtr - this.fetchStartPtr;
				const rLo = (this.fetchBaseLo + delta) >>> 0;
				const rHi = rLo < delta ? ((this.fetchBaseHi + 1) >>> 0) : this.fetchBaseHi;
				const disp = m.ripDispNum;
				const dLo = disp >>> 0;
				const dHi = disp < 0 ? 0xFFFFFFFF : 0;
				const s = rLo + dLo;
				lo = s >>> 0;
				hi = (rHi + dHi + (s >= 0x100000000 ? 1 : 0)) >>> 0;
			} else {
				const rLo = this.ripU32[0];
				const rHi = this.ripU32[1];
				const disp = m.ripDispNum;
				const dLo = disp >>> 0;
				const dHi = disp < 0 ? 0xFFFFFFFF : 0;
				const s = rLo + dLo;
				lo = s >>> 0;
				hi = (rHi + dHi + (s >= 0x100000000 ? 1 : 0)) >>> 0;
			}
		} else {
			lo = m.addrLo;
			hi = m.addrHi;
		}
		if (p.p67) hi = 0;
		if (p.seg === 'fs') {
			const s = lo + this.msr.fsBaseU32[0];
			lo = s >>> 0;
			hi = (hi + this.msr.fsBaseU32[1] + (s >= 0x100000000 ? 1 : 0)) >>> 0;
		} else if (p.seg === 'gs') {
			const s = lo + this.msr.gsBaseU32[0];
			lo = s >>> 0;
			hi = (hi + this.msr.gsBaseU32[1] + (s >= 0x100000000 ? 1 : 0)) >>> 0;
		}
		this.eaLo = lo;
		this.eaHi = hi;
	}

	private resolveAddr(m: DecodedModRm, p: DecodedPrefixes): bigint {
		this.resolveAddrPair(m, p);
		return (BigInt(this.eaHi >>> 0) << 32n) | BigInt(this.eaLo >>> 0);
	}

	private readRmNum(m: DecodedModRm, size: number, p: DecodedPrefixes): number {
		if (!m.isMem) return this.getRegNum(m.rm, size, p.hasRex);
		this.resolveAddrPair(m, p);
		if (size === 1) return this.readV8Num(this.eaLo, this.eaHi, m.isStack);
		if (size === 2) return this.readV16Num(this.eaLo, this.eaHi, m.isStack);
		return this.readV32Num(this.eaLo, this.eaHi, m.isStack);
	}

	private writeRmNum(m: DecodedModRm, size: number, val: number, p: DecodedPrefixes): void {
		if (!m.isMem) {
			this.setRegNum(m.rm, size, val, p.hasRex);
			return;
		}
		this.resolveAddrPair(m, p);
		if (size === 1) this.writeV8Num(this.eaLo, this.eaHi, val, m.isStack);
		else if (size === 2) this.writeV16Num(this.eaLo, this.eaHi, val, m.isStack);
		else this.writeV32Num(this.eaLo, this.eaHi, val, m.isStack);
	}

	private readRm64Pair(m: DecodedModRm): void {
		if (!m.isMem) {
			const o = (m.rm & 15) * 2;
			this.tmpLo = this.regsU32[o];
			this.tmpHi = this.regsU32[o + 1];
			return;
		}
		this.resolveAddrPair(m, this.curPfx);
		this.readV64Pair(this.eaLo, this.eaHi, m.isStack);
	}

	private writeRm64Pair(m: DecodedModRm, valLo: number, valHi: number): void {
		if (!m.isMem) {
			const o = (m.rm & 15) * 2;
			this.regsU32[o] = valLo >>> 0;
			this.regsU32[o + 1] = valHi >>> 0;
			return;
		}
		this.resolveAddrPair(m, this.curPfx);
		this.writeV64Pair(this.eaLo, this.eaHi, valLo, valHi, m.isStack);
	}

	private readRm(m: DecodedModRm, size: number, p: DecodedPrefixes): bigint {
		if (size < 8) return BigInt(this.readRmNum(m, size, p));
		this.readRm64Pair(m);
		return (BigInt(this.tmpHi >>> 0) << 32n) | BigInt(this.tmpLo >>> 0);
	}

	private writeRm(m: DecodedModRm, size: number, val: bigint, p: DecodedPrefixes): void {
		if (size < 8) {
			this.writeRmNum(m, size, Number(BigInt.asUintN(32, val)), p);
			return;
		}
		this.writeRm64Pair(m, Number(BigInt.asUintN(32, val)), Number(BigInt.asUintN(32, val >> 32n)));
	}

	// 64-bit IDT / TSS / IST interrupt and exception delivery
	deliverInterrupt(vector: number, errorCode?: number, isSoftwareInt = false): void {
		this.syncRipFromFetch();
		const vec = vector & 0xFF;
		if (vec * 16 + 15 > this.idtr.limit) {
			throw new X64Fault(VEC_GP, vec * 8 + 2, undefined, `IDT limit exceeded for vector ${vec}`);
		}
		const gateAddr = (this.idtr.base + BigInt(vec * 16)) & MASK64;
		const low = this.readV64(gateAddr, 'read', 0, false);
		const high = this.readV64((gateAddr + 8n) & MASK64, 'read', 0, false);

		const offsetLow = low & 0xFFFFn;
		const selector = Number((low >> 16n) & 0xFFFFn);
		const ist = Number((low >> 32n) & 7n);
		const typeAttr = Number((low >> 40n) & 0xFFn);
		const present = (typeAttr & 0x80) !== 0;
		const dpl = (typeAttr >> 5) & 3;
		const gateType = typeAttr & 0xF;
		const offsetMid = (low >> 48n) & 0xFFFFn;
		const offsetHigh = high & 0xFFFFFFFFn;
		const targetRip = offsetLow | (offsetMid << 16n) | (offsetHigh << 32n);

		if (!present) {
			throw new X64Fault(VEC_NP, vec * 8 + 2, undefined, `IDT gate ${vec} not present`);
		}
		if (isSoftwareInt && this.cpl > dpl) {
			throw new X64Fault(VEC_GP, vec * 8 + 2, undefined, `Software INT ${vec} DPL violation`);
		}
		if (!isCanonicalAddress(targetRip)) {
			throw new X64Fault(VEC_GP, 0, undefined, 'Non-canonical IDT handler address');
		}

		// Determine target privilege level from GDT descriptor if present, else selector RPL.
		let targetCpl = selector & 3;
		const gdtOff = selector & 0xFFF8;
		if (this.gdtr.limit >= gdtOff + 7 && gdtOff > 0) {
			const desc = this.readV64((this.gdtr.base + BigInt(gdtOff)) & MASK64, 'read', 0, false);
			targetCpl = Number((desc >> 45n) & 3n);
		}

		const oldSs = this.ss;
		const oldRsp = this.regs[REG_RSP];
		const oldRflags = this.rflags;
		const oldCs = this.cs;
		const oldRip = this.rip;

		let newRsp = oldRsp;
		if (ist >= 1 && ist <= 7) {
			// Load 64-bit IST pointer from TSS at tr.base + 0x24 + (ist - 1) * 8
			const istAddr = (this.tr.base + BigInt(0x24 + (ist - 1) * 8)) & MASK64;
			newRsp = this.readV64(istAddr, 'read', 0, false);
		} else if (targetCpl < this.cpl) {
			// Privilege level change: load RSP0/RSP1/RSP2 from TSS at tr.base + 0x04 + targetCpl * 8
			const rspAddr = (this.tr.base + BigInt(0x04 + targetCpl * 8)) & MASK64;
			newRsp = this.readV64(rspAddr, 'read', 0, false);
		}

		// IA-32e aligns the interrupt stack frame down to a 16-byte boundary.
		newRsp &= ~0xFn;

		this.cpl = targetCpl;
		this.cs = (selector & 0xFFFC) | targetCpl;
		if (targetCpl < (oldCs & 3) || ist > 0) {
			this.ss = targetCpl === 0 ? 0 : this.ss;
		}
		this.regs[REG_RSP] = newRsp;

		this.push64(BigInt(oldSs), targetCpl);
		this.push64(oldRsp, targetCpl);
		this.push64(oldRflags, targetCpl);
		this.push64(BigInt(oldCs), targetCpl);
		this.push64(oldRip, targetCpl);
		if (errorCode !== undefined) {
			this.push64(BigInt(errorCode >>> 0), targetCpl);
		}

		if (gateType === 0xE) {
			this.rflags &= ~FLAG_IF;
		}
		this.rflags &= ~(FLAG_TF | FLAG_NT | FLAG_RF);
		this.rip = targetRip;
		this.halted = false;
	}

	private tryDispatchHle64Trap(): boolean {
		const hle = this.hle64;
		if (hle === null || !hle.isActive()) return false;
		this.syncRipFromFetch();
		const postLo = this.ripU32[0];
		const postHi = this.ripU32[1];
		this.ripU32[0] = this.currentInsnLo;
		this.ripU32[1] = this.currentInsnHi;
		if (hle.handleTrap(this.hle64Cpu)) {
			return true;
		}
		this.ripU32[0] = postLo;
		this.ripU32[1] = postHi;
		return false;
	}

	stepColdBurst(maxSteps: number, isUser: boolean): number {
		this.coldBurstNextBlock = null;
		const mmu = this.mmu;
		if (
			mmu.cr3Lo !== this.cr3U32[0] ||
			mmu.cr3Hi !== this.cr3U32[1] ||
			mmu.cr0Lo !== this.cr0U32[0] ||
			mmu.cr0Hi !== this.cr0U32[1] ||
			mmu.cr4Lo !== this.cr4U32[0] ||
			mmu.cr4Hi !== this.cr4U32[1] ||
			mmu.eferLo !== this.msr.eferU32[0] ||
			mmu.eferHi !== this.msr.eferU32[1]
		) {
			this.syncMmu();
		}
		if (this.ramWasmMem !== null && this.ramU8 !== null && this.ramU8.buffer !== this.ramWasmMem.buffer) {
			this.refreshRamViews(this.ramWasmMem, this.ramSize);
		}
		const ram = this.ramU8;
		if (!this.mmuEferLma || ram === null) return 0;

		const rip32 = this.ripU32;
		const jit = this.jit;
		const cpl = this.cpl;
		let tlbVer = mmu.tlbVersion;
		let tagLo = this.fcTagLo;
		let tagHi = this.fcTagHi;
		let physBase = (this.fcVer === tlbVer && this.fcCpl === cpl) ? this.fcPhysBase : -1;
		let executed = 0;
		let tscFlushed = 0;
		let curLo = rip32[0];
		let curHi = rip32[1];
		let startLo = curLo;
		let startHi = curHi;

		try {
			while (executed < maxSteps) {
				startLo = curLo;
				startHi = curHi;
				const pageOff = startLo & 0xFFF;
				if (pageOff > 0xFF0) {
					this.fetchPtr = -1;
					this.fetchEndPtr = -1;
				} else if (this.fetchPtr >= 0 && tlbVer === mmu.tlbVersion && tagLo === (startLo & ~0xFFF) && tagHi === (startHi | 0)) {
					this.fetchBaseLo = startLo;
					this.fetchBaseHi = startHi;
					this.fetchStartPtr = this.fetchPtr;
				} else {
					const pTagLo = startLo & ~0xFFF;
					const pTagHi = startHi | 0;
					if (physBase < 0 || tagLo !== pTagLo || tagHi !== pTagHi || tlbVer !== mmu.tlbVersion) {
						tlbVer = mmu.tlbVersion;
						const p = mmu.translateNum(startLo, startHi, 2, cpl, false) - pageOff;
						if (p < 0x100000 || p + 0x1000 > this.ramSize) {
							physBase = -1;
							break;
						}
						physBase = p;
						tagLo = pTagLo;
						tagHi = pTagHi;
						this.fcPhysBase = p;
						this.fcTagLo = pTagLo;
						this.fcTagHi = pTagHi;
						this.fcVer = tlbVer;
						this.fcCpl = cpl;
					}
					this.fetchBaseLo = startLo;
					this.fetchBaseHi = startHi;
					this.fetchStartPtr = physBase + pageOff;
					this.fetchPtr = this.fetchStartPtr;
					this.fetchEndPtr = physBase + 0x1000;
				}

				const opcode = this.decodePrefixesFast();
				if (COLD_UNSAFE_PRIMARY[opcode] !== 0) {
					let abort = true;
					if (opcode === 0x0F && this.fetchPtr >= 0 && this.fetchPtr < this.fetchEndPtr) {
						const op2 = ram[this.fetchPtr];
						abort = COLD_UNSAFE_0F[op2] !== 0;
						// MOV CR8, r64 (REX.R + 0F 22 /0) and SWAPGS/RDTSCP (0F 01 F8/F9) do not alter MMU or CPL.
						if (abort && op2 === 0x22 && this.curPfx.rexR !== 0 && this.fetchPtr + 1 < this.fetchEndPtr && (ram[this.fetchPtr + 1] & 0x38) === 0) {
							abort = false;
						} else if (abort && op2 === 0x01 && this.fetchPtr + 1 < this.fetchEndPtr) {
							const modrm = ram[this.fetchPtr + 1];
							if (modrm === 0xF8 || modrm === 0xF9) abort = false;
						}
					} else if (opcode === 0xFE && this.fetchPtr >= 0 && this.fetchPtr + 1 < this.fetchEndPtr) {
						const cb = ram[this.fetchPtr + 1];
						abort = !this.curPfx.hasRex && !this.curPfx.p66 && !this.curPfx.p67 && !this.curPfx.lock && this.curPfx.rep === 0 &&
							ram[this.fetchPtr] === 0x38 && (cb === 0xC0 || cb === 0xC1 || cb === 0xC2);
					} else if (opcode === 0xFF && this.fetchPtr >= 0 && this.fetchPtr < this.fetchEndPtr) {
						const reg = (ram[this.fetchPtr] >> 3) & 7;
						abort = reg === 3 || reg === 5;
					}
					if (abort) {
						this.fetchPtr = -1;
						this.fetchEndPtr = -1;
						rip32[0] = startLo;
						rip32[1] = startHi;
						break;
					}
				}
				if (opcode === 0x0F && this.fetchPtr >= 0 && this.fetchPtr < this.fetchEndPtr) {
					const op2 = ram[this.fetchPtr];
					if (op2 === 0x31 || op2 === 0x01) {
						const pending = executed - tscFlushed;
						if (pending > 0) {
							const tPrev = this.tscU32[0];
							const tNext = (tPrev + (pending >>> 0)) >>> 0;
							this.tscU32[0] = tNext;
							if (tNext < tPrev) this.tscU32[1] = (this.tscU32[1] + 1) >>> 0;
							this.addInsnCount(pending);
							tscFlushed = executed;
						}
					}
				}
				this.execPrimary(opcode, this.curPfx);
				if (this.fetchPtr >= 0) {
					const delta = this.fetchPtr - this.fetchStartPtr;
					curLo = (startLo + delta) >>> 0;
					curHi = curLo < delta ? ((startHi + 1) >>> 0) : startHi;
					rip32[0] = curLo;
					rip32[1] = curHi;
				} else {
					curLo = rip32[0];
					curHi = rip32[1];
				}
				executed++;
				if (this.halted || (this.rflagsU32[0] & 0x100) !== 0) break;
				if (opcode === 0x9D && (this.rflagsU32[0] & 0x200) !== 0) break;
				const d = curHi === startHi
					? (curLo - startLo)
					: (curHi === ((startHi + 1) >>> 0) ? (curLo + 0x100000000 - startLo) : -1);
				if (d <= 0 || d > 15 || (executed & 15) === 0) {
					const blk = jit.lookupOrCompileCold(curLo, curHi, isUser);
					if (blk !== null) {
						this.coldBurstNextBlock = blk;
						break;
					}
				}
			}
		} catch (err) {
			this.fetchPtr = -1;
			this.fetchEndPtr = -1;
			if (err instanceof X64Fault) {
				rip32[0] = startLo;
				rip32[1] = startHi;
			} else {
				const rem = executed - tscFlushed;
				if (rem > 0) {
					const tPrev = this.tscU32[0];
					const tNext = (tPrev + (rem >>> 0)) >>> 0;
					this.tscU32[0] = tNext;
					if (tNext < tPrev) this.tscU32[1] = (this.tscU32[1] + 1) >>> 0;
					this.addInsnCount(rem);
				}
				throw err;
			}
		}
		this.fetchPtr = -1;
		this.fetchEndPtr = -1;
		const rem = executed - tscFlushed;
		if (rem > 0) {
			const tPrev = this.tscU32[0];
			const tNext = (tPrev + (rem >>> 0)) >>> 0;
			this.tscU32[0] = tNext;
			if (tNext < tPrev) this.tscU32[1] = (this.tscU32[1] + 1) >>> 0;
			this.addInsnCount(rem);
		}
		return executed;
	}

	step(): void {
		if (this.halted) return;
		if (this.ramWasmMem !== null && this.ramU8 !== null && this.ramU8.buffer !== this.ramWasmMem.buffer) {
			this.refreshRamViews(this.ramWasmMem, this.ramSize);
		}
		const mmu = this.mmu;
		if (
			mmu.cr3Lo !== this.cr3U32[0] ||
			mmu.cr3Hi !== this.cr3U32[1] ||
			mmu.cr0Lo !== this.cr0U32[0] ||
			mmu.cr0Hi !== this.cr0U32[1] ||
			mmu.cr4Lo !== this.cr4U32[0] ||
			mmu.cr4Hi !== this.cr4U32[1] ||
			mmu.eferLo !== this.msr.eferU32[0] ||
			mmu.eferHi !== this.msr.eferU32[1]
		) {
			this.syncMmu();
		}
		const startLo = this.ripU32[0];
		const startHi = this.ripU32[1];
		this.currentInsnLo = startLo;
		this.currentInsnHi = startHi;
		const tfBefore = (this.rflagsU32[0] & 0x100) !== 0;
		try {
			const pageOff = startLo & 0xFFF;
			if (this.mmuEferLma && this.ramU8 !== null && pageOff <= 0xFF0) {
				const tagLo = startLo & ~0xFFF;
				const tagHi = startHi | 0;
				let physBase = this.fcPhysBase;
				if (
					physBase < 0 ||
					this.fcTagLo !== tagLo ||
					this.fcTagHi !== tagHi ||
					this.fcVer !== mmu.tlbVersion ||
					this.fcCpl !== this.cpl
				) {
					const p = mmu.translateNum(startLo, startHi, 2, this.cpl, false) - pageOff;
					if (p >= 0x100000 && p + 0x1000 <= this.ramSize) {
						physBase = p;
						this.fcPhysBase = p;
						this.fcTagLo = tagLo;
						this.fcTagHi = tagHi;
						this.fcVer = mmu.tlbVersion;
						this.fcCpl = this.cpl;
					} else {
						physBase = -1;
						this.fcPhysBase = -1;
					}
				}
				if (physBase >= 0) {
					this.fetchBaseLo = startLo;
					this.fetchBaseHi = startHi;
					this.fetchStartPtr = physBase + pageOff;
					this.fetchPtr = this.fetchStartPtr;
					this.fetchEndPtr = physBase + 0x1000;
				} else {
					this.fetchPtr = -1;
					this.fetchEndPtr = -1;
				}
			} else {
				this.fetchPtr = -1;
				this.fetchEndPtr = -1;
			}
			const opcode = this.decodePrefixesFast();
			this.execPrimary(opcode, this.curPfx);
			if (this.fetchPtr >= 0) {
				const delta = this.fetchPtr - this.fetchStartPtr;
				const nextLo = (startLo + delta) >>> 0;
				this.ripU32[0] = nextLo;
				if (nextLo < delta) this.ripU32[1] = (startHi + 1) >>> 0;
				this.fetchPtr = -1;
				this.fetchEndPtr = -1;
			}
			const t = (this.tscU32[0] + 1) >>> 0;
			this.tscU32[0] = t;
			if (t === 0) this.tscU32[1] = (this.tscU32[1] + 1) >>> 0;
			const ic = (this.insnCountU32[0] + 1) >>> 0;
			this.insnCountU32[0] = ic;
			if (ic === 0) this.insnCountU32[1] = (this.insnCountU32[1] + 1) >>> 0;
			// Deliver single-step #DB trap when TF was set before the instruction and remains set
			// after it (e.g. normal instructions and SYSCALL when IA32_FMASK does not clear TF;
			// POPFQ setting TF has tfBefore=false, and SYSCALL with TF in FMASK clears TF).
			if (tfBefore && (this.rflagsU32[0] & 0x100) !== 0 && this.idtr.limit >= VEC_DB * 16 + 15) {
				this.dr[6] = (this.dr[6] | 0x4000n) & MASK64;
				this.deliverInterrupt(VEC_DB, undefined, false);
			}
		} catch (err) {
			if (err instanceof X64Fault) {
				if (err.vector !== VEC_BP && err.vector !== VEC_OF) {
					this.fetchPtr = -1;
					this.fetchEndPtr = -1;
					this.ripU32[0] = startLo;
					this.ripU32[1] = startHi;
				} else {
					this.syncRipFromFetch();
				}
				if (err.vector === VEC_PF && err.cr2 !== undefined) {
					this.cr2 = err.cr2;
				}
				if (this.idtr.limit >= err.vector * 16 + 15) {
					this.deliverInterrupt(err.vector, err.errorCode, false);
					return;
				}
				if (this.rethrowUnhandledFaults) {
					throw err;
				}
				return;
			}
			this.fetchPtr = -1;
			this.fetchEndPtr = -1;
			throw err;
		}
	}

	run(maxSteps = 100000): number {
		let executed = 0;
		const jit = this.jit;
		let jitSkip = 0;
		let lastRipLo = 0;
		let lastRipHi = 0;
		while (!this.halted && executed < maxSteps) {
			if (jit.enabled) {
				if (jitSkip > 0) {
					// Re-check JIT immediately on a control-flow change (branch/call/ret), otherwise
					// avoid paying tryExecuteBurst lookup overhead on every sequential cold/uncompilable insn.
					const curLo = this.ripU32[0];
					const curHi = this.ripU32[1];
					const delta = curLo - lastRipLo;
					if (curHi !== lastRipHi || delta < 0 || delta > 15) {
						jitSkip = 0;
					} else {
						jitSkip--;
					}
				}
				if (jitSkip === 0) {
					const ran = jit.tryExecuteBurst(maxSteps - executed);
					if (ran > 0) {
						executed += ran;
						continue;
					}
					jitSkip = 7;
				}
			}
			lastRipLo = this.ripU32[0];
			lastRipHi = this.ripU32[1];
			this.step();
			executed++;
		}
		return executed;
	}

	private execPrimary(op: number, p: DecodedPrefixes): void {
		// ALU block 0x00..0x3F
		if (op < 0x40 && (op & 7) < 6) {
			const aluOp = (op >> 3) & 7;
			const sub = op & 7;
			if (sub === 0) {
				const m = this.decodeModRm(p);
				const dst = this.readRmNum(m, 1, p);
				const src = this.getReg8(m.reg, p.hasRex);
				const res = this.doAluNum(aluOp, dst, src, 1);
				if (this.aluWrite) this.writeRmNum(m, 1, res, p);
				return;
			}
			if (sub === 1) {
				const sz = this.opSize(p);
				const m = this.decodeModRm(p);
				if (sz === 8) {
					this.readRm64Pair(m);
					const o = (m.reg & 15) * 2;
					this.doAluPair64(aluOp, this.tmpLo, this.tmpHi, this.regsU32[o], this.regsU32[o + 1]);
					if (this.aluWrite) this.writeRm64Pair(m, this.aluResLo, this.aluResHi);
				} else {
					const dst = this.readRmNum(m, sz, p);
					const src = this.getRegNum(m.reg, sz, p.hasRex);
					const res = this.doAluNum(aluOp, dst, src, sz);
					if (this.aluWrite) this.writeRmNum(m, sz, res, p);
				}
				return;
			}
			if (sub === 2) {
				const m = this.decodeModRm(p);
				const dst = this.getReg8(m.reg, p.hasRex);
				const src = this.readRmNum(m, 1, p);
				const res = this.doAluNum(aluOp, dst, src, 1);
				if (this.aluWrite) this.setReg8(m.reg, res, p.hasRex);
				return;
			}
			if (sub === 3) {
				const sz = this.opSize(p);
				const m = this.decodeModRm(p);
				if (sz === 8) {
					this.readRm64Pair(m);
					const o = (m.reg & 15) * 2;
					this.doAluPair64(aluOp, this.regsU32[o], this.regsU32[o + 1], this.tmpLo, this.tmpHi);
					if (this.aluWrite) {
						this.regsU32[o] = this.aluResLo;
						this.regsU32[o + 1] = this.aluResHi;
					}
				} else {
					const dst = this.getRegNum(m.reg, sz, p.hasRex);
					const src = this.readRmNum(m, sz, p);
					const res = this.doAluNum(aluOp, dst, src, sz);
					if (this.aluWrite) this.setRegNum(m.reg, sz, res, p.hasRex);
				}
				return;
			}
			if (sub === 4) {
				const imm = this.fetchU8();
				const dst = this.getReg8(REG_RAX, p.hasRex);
				const res = this.doAluNum(aluOp, dst, imm, 1);
				if (this.aluWrite) this.setReg8(REG_RAX, res, p.hasRex);
				return;
			}
			if (sub === 5) {
				const sz = this.opSize(p);
				if (sz === 8) {
					const imm = this.fetchS32Num();
					this.doAluPair64(aluOp, this.regsU32[0], this.regsU32[1], imm >>> 0, imm < 0 ? 0xFFFFFFFF : 0);
					if (this.aluWrite) {
						this.regsU32[0] = this.aluResLo;
						this.regsU32[1] = this.aluResHi;
					}
				} else {
					const imm = this.fetchImmNum(sz);
					const dst = this.getRegNum(REG_RAX, sz, p.hasRex);
					const res = this.doAluNum(aluOp, dst, imm, sz);
					if (this.aluWrite) this.setRegNum(REG_RAX, sz, res, p.hasRex);
				}
				return;
			}
		}

		// Two-byte opcode escape
		if (op === 0x0F) {
			const op2 = this.fetchU8();
			this.execTwoByte(op2, p);
			return;
		}

		// PUSH r64 (0x50..0x57)
		if (op >= 0x50 && op <= 0x57) {
			const reg = (op & 7) | p.rexB;
			if (p.p66 && !p.rexW) {
				this.push16(this.getReg16(reg));
			} else {
				const o = reg * 2;
				this.push64Pair(this.regsU32[o], this.regsU32[o + 1]);
			}
			return;
		}

		// POP r64 (0x58..0x5F)
		if (op >= 0x58 && op <= 0x5F) {
			const reg = (op & 7) | p.rexB;
			if (p.p66 && !p.rexW) {
				this.setReg16(reg, this.pop16());
			} else {
				this.pop64Pair();
				const o = reg * 2;
				this.regsU32[o] = this.tmpLo;
				this.regsU32[o + 1] = this.tmpHi;
			}
			return;
		}

		// Jcc rel8 (0x70..0x7F)
		if (op >= 0x70 && op <= 0x7F) {
			const rel = this.fetchS8Num();
			if (this.evalCond(op & 0xF)) {
				this.addRipSigned32(rel);
			}
			return;
		}

		// MOV r8, imm8 (0xB0..0xB7)
		if (op >= 0xB0 && op <= 0xB7) {
			const reg = (op & 7) | p.rexB;
			const imm = this.fetchU8();
			this.setReg8(reg, imm, p.hasRex);
			return;
		}

		// MOV r16/32/64, imm16/32/64 (0xB8..0xBF)
		if (op >= 0xB8 && op <= 0xBF) {
			const reg = (op & 7) | p.rexB;
			if (p.rexW) {
				const lo = this.fetchU32();
				const hi = this.fetchU32();
				const o = reg * 2;
				this.regsU32[o] = lo;
				this.regsU32[o + 1] = hi;
			} else if (p.p66) {
				this.setReg16(reg, this.fetchU16());
			} else {
				this.setReg32(reg, this.fetchU32());
			}
			return;
		}

		// XCHG rAX, r (0x90..0x97)
		if (op >= 0x90 && op <= 0x97) {
			const reg = (op & 7) | p.rexB;
			if (reg === 0) return; // NOP / PAUSE
			const sz = this.opSize(p);
			if (sz === 8) {
				const o = reg * 2;
				const aLo = this.regsU32[0], aHi = this.regsU32[1];
				this.regsU32[0] = this.regsU32[o];
				this.regsU32[1] = this.regsU32[o + 1];
				this.regsU32[o] = aLo;
				this.regsU32[o + 1] = aHi;
			} else {
				const a = this.getRegNum(REG_RAX, sz, p.hasRex);
				const b = this.getRegNum(reg, sz, p.hasRex);
				this.setRegNum(REG_RAX, sz, b, p.hasRex);
				this.setRegNum(reg, sz, a, p.hasRex);
			}
			return;
		}

		switch (op) {
			case 0x63: {
				// MOVSXD r64/r32/r16, r/m32
				const sz = this.opSize(p);
				const m = this.decodeModRm(p);
				if (sz === 8) {
					const src = this.readRmNum(m, 4, p) | 0;
					const o = (m.reg & 15) * 2;
					this.regsU32[o] = src >>> 0;
					this.regsU32[o + 1] = src < 0 ? 0xFFFFFFFF : 0;
				} else {
					const src = this.readRmNum(m, sz, p);
					this.setRegNum(m.reg, sz, src, p.hasRex);
				}
				return;
			}
			case 0x68: {
				// PUSH imm32 (sign-extended to 64) / imm16
				if (p.p66 && !p.rexW) this.push16(this.fetchU16());
				else {
					const v = this.fetchS32Num();
					this.push64Pair(v >>> 0, v < 0 ? 0xFFFFFFFF : 0);
				}
				return;
			}
			case 0x6A: {
				// PUSH imm8 (sign-extended)
				const v = this.fetchS8Num();
				if (p.p66 && !p.rexW) this.push16(v & 0xFFFF);
				else this.push64Pair(v >>> 0, v < 0 ? 0xFFFFFFFF : 0);
				return;
			}
			case 0x69:
			case 0x6B: {
				// IMUL r, r/m, imm32 / imm8
				const sz = this.opSize(p);
				const m = this.decodeModRm(p);
				if (sz === 4) {
					const imm = op === 0x6B ? this.fetchS8Num() : this.fetchS32Num();
					const src = this.readRmNum(m, 4, p) | 0;
					const trunc = Math.imul(src, imm);
					this.setReg32(m.reg, trunc >>> 0);
					if (trunc !== (src * imm)) this.rflagsU32[0] |= 0x801;
					else this.rflagsU32[0] &= ~0x801;
					return;
				}
				if (sz === 2) {
					const imm = op === 0x6B ? this.fetchS8Num() : ((this.fetchU16() << 16) >> 16);
					const src = (this.readRmNum(m, 2, p) << 16) >> 16;
					const prod = src * imm;
					const trunc = (prod << 16) >> 16;
					this.setReg16(m.reg, prod & 0xFFFF);
					if (trunc !== prod) this.rflagsU32[0] |= 0x801;
					else this.rflagsU32[0] &= ~0x801;
					return;
				}
				const imm = op === 0x6B ? this.fetchS8() : this.fetchS32();
				const src = signExtend(this.readRm(m, 8, p), 8);
				const prod = src * imm;
				const trunc = signExtend(prod & MASK64, 8);
				this.setReg(m.reg, 8, prod & MASK64, p.hasRex);
				const ovf = trunc !== prod;
				this.setFlag(FLAG_CF, ovf);
				this.setFlag(FLAG_OF, ovf);
				return;
			}
			case 0x80:
			case 0x81:
			case 0x83: {
				// Group 1 ALU r/m, imm
				const sz = op === 0x80 ? 1 : this.opSize(p);
				const m = this.decodeModRm(p);
				if (sz === 8) {
					const imm = op === 0x83 ? this.fetchS8Num() : this.fetchS32Num();
					this.readRm64Pair(m);
					this.doAluPair64(m.reg & 7, this.tmpLo, this.tmpHi, imm >>> 0, imm < 0 ? 0xFFFFFFFF : 0);
					if (this.aluWrite) this.writeRm64Pair(m, this.aluResLo, this.aluResHi);
				} else {
					let imm: number;
					if (op === 0x80) imm = this.fetchU8();
					else if (op === 0x83) imm = this.fetchS8Num();
					else imm = this.fetchImmNum(sz);
					const dst = this.readRmNum(m, sz, p);
					const res = this.doAluNum(m.reg & 7, dst, imm, sz);
					if (this.aluWrite) this.writeRmNum(m, sz, res, p);
				}
				return;
			}
			case 0x84:
			case 0x85: {
				// TEST r/m, r
				const sz = op === 0x84 ? 1 : this.opSize(p);
				const m = this.decodeModRm(p);
				if (sz === 8) {
					this.readRm64Pair(m);
					const o = (m.reg & 15) * 2;
					this.doLogicPair64(this.tmpLo & this.regsU32[o], this.tmpHi & this.regsU32[o + 1]);
				} else {
					const a = this.readRmNum(m, sz, p);
					const b = this.getRegNum(m.reg, sz, p.hasRex);
					this.doLogicNum(a & b, sz);
				}
				return;
			}
			case 0x86:
			case 0x87: {
				// XCHG r/m, r
				const sz = op === 0x86 ? 1 : this.opSize(p);
				const m = this.decodeModRm(p);
				if (sz === 8) {
					this.readRm64Pair(m);
					const aLo = this.tmpLo;
					const aHi = this.tmpHi;
					const o = (m.reg & 15) * 2;
					const bLo = this.regsU32[o];
					const bHi = this.regsU32[o + 1];
					this.writeRm64Pair(m, bLo, bHi);
					this.regsU32[o] = aLo;
					this.regsU32[o + 1] = aHi;
				} else {
					const a = this.readRmNum(m, sz, p);
					const b = this.getRegNum(m.reg, sz, p.hasRex);
					this.writeRmNum(m, sz, b, p);
					this.setRegNum(m.reg, sz, a, p.hasRex);
				}
				return;
			}
			case 0x88:
			case 0x89: {
				// MOV r/m, r
				const sz = op === 0x88 ? 1 : this.opSize(p);
				const m = this.decodeModRm(p);
				if (sz === 8) {
					const o = (m.reg & 15) * 2;
					this.writeRm64Pair(m, this.regsU32[o], this.regsU32[o + 1]);
				} else {
					this.writeRmNum(m, sz, this.getRegNum(m.reg, sz, p.hasRex), p);
				}
				return;
			}
			case 0x8A:
			case 0x8B: {
				// MOV r, r/m
				const sz = op === 0x8A ? 1 : this.opSize(p);
				const m = this.decodeModRm(p);
				if (sz === 8) {
					this.readRm64Pair(m);
					const o = (m.reg & 15) * 2;
					this.regsU32[o] = this.tmpLo;
					this.regsU32[o + 1] = this.tmpHi;
				} else {
					this.setRegNum(m.reg, sz, this.readRmNum(m, sz, p), p.hasRex);
				}
				return;
			}
			case 0x8C: {
				// MOV r/m, Sreg
				const m = this.decodeModRm(p);
				const val = BigInt(this.getSreg(m.reg & 7));
				this.writeRm(m, m.isMem ? 2 : this.opSize(p), val, p);
				return;
			}
			case 0x8D: {
				// LEA r, m
				const sz = this.opSize(p);
				const m = this.decodeModRm(p);
				if (!m.isMem) throw new X64Fault(VEC_UD);
				let lo: number;
				let hi: number;
				if (m.isRipRel) {
					if (this.fetchPtr >= 0) {
						const delta = this.fetchPtr - this.fetchStartPtr;
						const rLo = (this.fetchBaseLo + delta) >>> 0;
						const rHi = rLo < delta ? ((this.fetchBaseHi + 1) >>> 0) : this.fetchBaseHi;
						const disp = m.ripDispNum;
						const dLo = disp >>> 0;
						const dHi = disp < 0 ? 0xFFFFFFFF : 0;
						const s = rLo + dLo;
						lo = s >>> 0;
						hi = (rHi + dHi + (s >= 0x100000000 ? 1 : 0)) >>> 0;
					} else {
						const rLo = this.ripU32[0];
						const rHi = this.ripU32[1];
						const disp = m.ripDispNum;
						const dLo = disp >>> 0;
						const dHi = disp < 0 ? 0xFFFFFFFF : 0;
						const s = rLo + dLo;
						lo = s >>> 0;
						hi = (rHi + dHi + (s >= 0x100000000 ? 1 : 0)) >>> 0;
					}
				} else {
					lo = m.addrLo;
					hi = m.addrHi;
				}
				if (p.p67) hi = 0;
				if (sz === 8) {
					const o = (m.reg & 15) * 2;
					this.regsU32[o] = lo;
					this.regsU32[o + 1] = hi;
				} else {
					this.setRegNum(m.reg, sz, lo, p.hasRex);
				}
				return;
			}
			case 0x8E: {
				// MOV Sreg, r/m16
				const m = this.decodeModRm(p);
				if ((m.reg & 7) === 1 || (m.reg & 7) > 5) throw new X64Fault(VEC_UD);
				const val = Number(this.readRm(m, 2, p) & 0xFFFFn);
				this.loadDataSreg(m.reg & 7, val);
				return;
			}
			case 0x8F: {
				// POP r/m64
				const m = this.decodeModRm(p);
				if ((m.reg & 7) !== 0) throw new X64Fault(VEC_UD);
				if (p.p66 && !p.rexW) {
					this.writeRmNum(m, 2, this.pop16(), p);
				} else {
					this.pop64Pair();
					this.writeRm64Pair(m, this.tmpLo, this.tmpHi);
				}
				return;
			}
			case 0x98: {
				// CBW / CWDE / CDQE
				const sz = this.opSize(p);
				if (sz === 2) {
					const al = (this.regsU32[0] << 24) >> 24;
					this.setReg16(REG_RAX, al & 0xFFFF);
				} else if (sz === 4) {
					const ax = (this.regsU32[0] << 16) >> 16;
					this.setReg32(REG_RAX, ax >>> 0);
				} else {
					const eax = this.regsU32[0] | 0;
					this.regsU32[1] = eax < 0 ? 0xFFFFFFFF : 0;
				}
				return;
			}
			case 0x99: {
				// CWD / CDQ / CQO
				const sz = this.opSize(p);
				if (sz === 2) {
					this.setReg16(REG_RDX, (this.regsU32[0] & 0x8000) !== 0 ? 0xFFFF : 0);
				} else if (sz === 4) {
					this.setReg32(REG_RDX, (this.regsU32[0] & 0x80000000) !== 0 ? 0xFFFFFFFF : 0);
				} else {
					const s = (this.regsU32[1] & 0x80000000) !== 0 ? 0xFFFFFFFF : 0;
					this.regsU32[REG_RDX * 2] = s;
					this.regsU32[REG_RDX * 2 + 1] = s;
				}
				return;
			}
			case 0x9C: {
				// PUSHFQ / PUSHFW
				if (p.p66 && !p.rexW) this.push16(this.rflagsU32[0] & 0xFFFF);
				else this.push64Pair(this.rflagsU32[0] & ~0x10000, this.rflagsU32[1]);
				return;
			}
			case 0x9D: {
				// POPFQ / POPFW
				if (p.p66 && !p.rexW) {
					const v = BigInt(this.pop16());
					const mask = this.writableFlagsMask(this.cpl, false) & 0xFFFFn;
					this.rflags = (this.rflags & ~mask) | (v & mask) | 0x2n;
				} else {
					const v = this.pop64();
					const mask = this.writableFlagsMask(this.cpl, false);
					this.rflags = ((this.rflags & ~mask) | (v & mask) | 0x2n) & ~FLAG_RF;
				}
				return;
			}
			case 0x9E: {
				// SAHF
				const ah = (this.regsU32[0] >>> 8) & 0xD5;
				this.rflagsU32[0] = (this.rflagsU32[0] & ~0xD5) | ah | 0x2;
				return;
			}
			case 0x9F: {
				// LAHF
				this.setReg8(4, (this.rflagsU32[0] & 0xD5) | 0x2, false);
				return;
			}
			case 0xA0:
			case 0xA1:
			case 0xA2:
			case 0xA3: {
				// MOV AL/RAX, moffs64 and MOV moffs64, AL/RAX
				let addr = p.p67 ? BigInt(this.fetchU32()) : this.fetchU64();
				if (p.seg === 'fs') addr = (addr + this.msr.fsBase) & MASK64;
				else if (p.seg === 'gs') addr = (addr + this.msr.gsBase) & MASK64;
				const sz = (op & 1) === 0 ? 1 : this.opSize(p);
				if (op === 0xA0 || op === 0xA1) {
					this.setReg(REG_RAX, sz, this.readV(addr, sz), p.hasRex);
				} else {
					this.writeV(addr, sz, this.getReg(REG_RAX, sz, p.hasRex));
				}
				return;
			}
			case 0x6C:
			case 0x6D:
			case 0x6E:
			case 0x6F: {
				this.execStringIoOp(op, p);
				return;
			}
			case 0xA4:
			case 0xA5:
			case 0xA6:
			case 0xA7:
			case 0xAA:
			case 0xAB:
			case 0xAC:
			case 0xAD:
			case 0xAE:
			case 0xAF: {
				this.execStringOp(op, p);
				return;
			}
			case 0xA8:
			case 0xA9: {
				// TEST AL/RAX, imm
				const sz = op === 0xA8 ? 1 : this.opSize(p);
				if (sz === 8) {
					const imm = this.fetchS32Num();
					this.doLogicPair64(this.regsU32[0] & (imm >>> 0), this.regsU32[1] & (imm < 0 ? 0xFFFFFFFF : 0));
				} else {
					const imm = this.fetchImmNum(sz);
					this.doLogicNum(this.getRegNum(REG_RAX, sz, p.hasRex) & imm, sz);
				}
				return;
			}
			case 0xC0:
			case 0xC1:
			case 0xD0:
			case 0xD1:
			case 0xD2:
			case 0xD3: {
				const sz = (op & 1) === 0 ? 1 : this.opSize(p);
				const m = this.decodeModRm(p);
				let cnt: number;
				if (op === 0xC0 || op === 0xC1) cnt = this.fetchU8();
				else if (op === 0xD0 || op === 0xD1) cnt = 1;
				else cnt = this.getReg8(REG_RCX, false);
				this.execShift(m.reg & 7, m, sz, cnt, p);
				return;
			}
			case 0xC2: {
				// RET imm16
				const imm = this.fetchU16();
				this.fetchPtr = -1;
				this.fetchEndPtr = -1;
				this.pop64Pair();
				this.ripU32[0] = this.tmpLo;
				this.ripU32[1] = this.tmpHi;
				const spLo = this.regsU32[REG_RSP * 2] + imm;
				this.regsU32[REG_RSP * 2] = spLo >>> 0;
				if (spLo >= 0x100000000) this.regsU32[REG_RSP * 2 + 1] = (this.regsU32[REG_RSP * 2 + 1] + 1) >>> 0;
				return;
			}
			case 0xC3: {
				// RET
				this.fetchPtr = -1;
				this.fetchEndPtr = -1;
				this.pop64Pair();
				this.ripU32[0] = this.tmpLo;
				this.ripU32[1] = this.tmpHi;
				return;
			}
			case 0xC6:
			case 0xC7: {
				// MOV r/m, imm
				const sz = op === 0xC6 ? 1 : this.opSize(p);
				const m = this.decodeModRm(p);
				if ((m.reg & 7) !== 0) throw new X64Fault(VEC_UD);
				if (sz === 8) {
					const imm = this.fetchS32Num();
					this.writeRm64Pair(m, imm >>> 0, imm < 0 ? 0xFFFFFFFF : 0);
				} else {
					const imm = this.fetchImmNum(sz);
					this.writeRmNum(m, sz, imm, p);
				}
				return;
			}
			case 0xC8: {
				// ENTER imm16, imm8
				// a 0x66 prefix gives 16-bit pushes and a 16-bit BP update in 64-bit mode too
				const frameSize = BigInt(this.fetchU16());
				const nesting = this.fetchU8() & 31;
				const osz = p.p66 ? 2 : 8;
				const rsp0 = this.regs[REG_RSP];
				const rbp0 = this.regs[REG_RBP];
				try {
					this.pushSized(osz, rbp0);
					const frameTemp = this.regs[REG_RSP];
					if (nesting > 0) {
						let tbp = rbp0;
						for (let i = 1; i < nesting; i++) {
							tbp = (tbp - BigInt(osz)) & MASK64;
							this.pushSized(osz, this.readV(tbp, osz, true));
						}
						this.pushSized(osz, frameTemp);
					}
					const sp = (this.regs[REG_RSP] - frameSize) & MASK64;
					// ENTER ends with a write check of the new top of stack, so a frame that runs
					// into an unmapped page faults here with the pushes stored and RSP, RBP intact
					this.mmu.translate(sp, 'write', this.cpl, true);
					this.regs[REG_RBP] = osz === 2 ? (rbp0 & ~0xFFFFn) | (frameTemp & 0xFFFFn) : frameTemp;
					this.regs[REG_RSP] = sp;
				} catch (err) {
					this.regs[REG_RSP] = rsp0;
					this.regs[REG_RBP] = rbp0;
					throw err;
				}
				return;
			}
			case 0xC9: {
				// LEAVE; with 0x66 it pops only BP
				const rsp0Lo = this.regsU32[REG_RSP * 2];
				const rsp0Hi = this.regsU32[REG_RSP * 2 + 1];
				this.regsU32[REG_RSP * 2] = this.regsU32[REG_RBP * 2];
				this.regsU32[REG_RSP * 2 + 1] = this.regsU32[REG_RBP * 2 + 1];
				try {
					if (p.p66) {
						const bp = this.pop16();
						this.setReg16(REG_RBP, bp);
					} else {
						this.pop64Pair();
						this.regsU32[REG_RBP * 2] = this.tmpLo;
						this.regsU32[REG_RBP * 2 + 1] = this.tmpHi;
					}
				} catch (err) {
					this.regsU32[REG_RSP * 2] = rsp0Lo;
					this.regsU32[REG_RSP * 2 + 1] = rsp0Hi;
					throw err;
				}
				return;
			}
			case 0xCA:
			case 0xCB: {
				// RETF [imm16]
				const imm = op === 0xCA ? BigInt(this.fetchU16()) : 0n;
				this.fetchPtr = -1;
				this.fetchEndPtr = -1;

				// far ret defaults to 32-bit operands in 64-bit mode: wow64 code reached by a
				// compatibility mode call far 0x33 returns with a plain retf popping 4 + 4 bytes
				const sz = p.rexW ? 8 : p.p66 ? 2 : 4;
				const newRip = this.popSized(sz);
				const newCs = Number(this.popSized(sz) & 0xFFFFn);
				this.rip = newRip;
				this.cs = newCs;
				this.cpl = newCs & 3;
				this.regs[REG_RSP] = (this.regs[REG_RSP] + imm) & MASK64;
				return;
			}
			case 0xCC: {
				// INT3
				this.syncRipFromFetch();
				if (this.tryDispatchHle64Trap()) return;
				this.deliverInterrupt(VEC_BP, undefined, true);
				return;
			}
			case 0xCD: {
				// INT imm8
				const vec = this.fetchU8();
				this.syncRipFromFetch();
				this.deliverInterrupt(vec, undefined, true);
				return;
			}
			case 0xCF: {
				// IRETQ / IRETD / IRETW
				// the flags image only reaches IF when cpl <= iopl and IOPL, VIF and VIP at cpl 0, so a
				// user mode iretq (wow64cpu enters 32-bit code this way) cannot turn interrupts off
				this.fetchPtr = -1;
				this.fetchEndPtr = -1;
				const iretMask = this.writableFlagsMask(this.cpl, true);
				if (p.rexW) {
					const newRip = this.pop64();
					const newCs = Number(this.pop64() & 0xFFFFn);
					const newRflags = this.pop64();
					const newRsp = this.pop64();
					const newSs = Number(this.pop64() & 0xFFFFn);
					if (!isCanonicalAddress(newRip)) throw new X64Fault(VEC_GP, 0);
					this.rip = newRip;
					this.cs = newCs;
					this.cpl = newCs & 3;
					this.rflags = (this.rflags & ~iretMask) | (newRflags & iretMask) | 0x2n;
					this.regs[REG_RSP] = newRsp;
					this.ss = newSs;
				} else {
					// iretd/iretw in 64-bit mode still pop ss:esp, which wow64 uses to return
					// to a compatibility mode frame built with 32-bit slots
					const sz = p.p66 ? 2 : 4;
					const newRip = this.popSized(sz);
					const newCs = Number(this.popSized(sz) & 0xFFFFn);
					const newRflags = this.popSized(sz);
					const newRsp = this.popSized(sz);
					const newSs = Number(this.popSized(sz) & 0xFFFFn);
					this.rip = newRip;
					this.cs = newCs;
					this.cpl = newCs & 3;
					const m = sz === 2 ? iretMask & 0xFFFFn : iretMask;
					this.rflags = (this.rflags & ~m) | (newRflags & m) | 0x2n;
					this.regs[REG_RSP] = newRsp;
					this.ss = newSs;
				}
				return;
			}
			case 0xE0:
			case 0xE1:
			case 0xE2: {
				// LOOPNE / LOOPE / LOOP
				const rel = this.fetchS8Num();
				const cnt = p.p67
					? BigInt((this.getReg32(REG_RCX) - 1) >>> 0)
					: (this.regs[REG_RCX] - 1n) & MASK64;
				if (p.p67) this.setReg32(REG_RCX, Number(cnt));
				else this.regs[REG_RCX] = cnt;
				let take = cnt !== 0n;
				if (op === 0xE0) take = take && (this.rflagsU32[0] & 0x40) === 0;
				else if (op === 0xE1) take = take && (this.rflagsU32[0] & 0x40) !== 0;
				if (take) this.addRipSigned32(rel);
				return;
			}
			case 0xE3: {
				// JRCXZ / JECXZ
				const rel = this.fetchS8Num();
				const zero = p.p67 ? this.getReg32(REG_RCX) === 0 : (this.regsU32[REG_RCX * 2] === 0 && this.regsU32[REG_RCX * 2 + 1] === 0);
				if (zero) this.addRipSigned32(rel);
				return;
			}
			case 0xE4:
			case 0xE5:
			case 0xEC:
			case 0xED: {
				// IN AL/AX/EAX, imm8/DX
				const port = (op === 0xE4 || op === 0xE5) ? this.fetchU8() : this.getReg16(REG_RDX);
				this.checkIoPort(port, op === 0xE4 || op === 0xEC ? 1 : p.p66 ? 2 : 4);
				if (op === 0xE4 || op === 0xEC) {
					this.setReg8(REG_RAX, this.phys.readPort8(port), false);
				} else if (p.p66) {
					this.setReg16(REG_RAX, this.phys.readPort16(port));
				} else {
					this.setReg32(REG_RAX, this.phys.readPort32(port));
				}
				return;
			}
			case 0xE6:
			case 0xE7:
			case 0xEE:
			case 0xEF: {
				// OUT imm8/DX, AL/AX/EAX
				const port = (op === 0xE6 || op === 0xE7) ? this.fetchU8() : this.getReg16(REG_RDX);
				this.checkIoPort(port, op === 0xE6 || op === 0xEE ? 1 : p.p66 ? 2 : 4);
				if (op === 0xE6 || op === 0xEE) {
					this.phys.writePort8(port, this.getReg8(REG_RAX, false));
				} else if (p.p66) {
					this.phys.writePort16(port, this.getReg16(REG_RAX));
				} else {
					this.phys.writePort32(port, this.getReg32(REG_RAX));
				}
				return;
			}
			case 0xE8: {
				// CALL rel32
				const rel = this.fetchS32Num();
				this.syncRipFromFetch();
				this.push64Pair(this.ripU32[0], this.ripU32[1]);
				this.addRipSigned32(rel);
				return;
			}
			case 0xE9: {
				// JMP rel32
				const rel = this.fetchS32Num();
				this.addRipSigned32(rel);
				return;
			}
			case 0xEB: {
				// JMP rel8
				const rel = this.fetchS8Num();
				this.addRipSigned32(rel);
				return;
			}
			case 0x9B: {
				// FWAIT / WAIT
				return;
			}
			case 0xD8:
			case 0xD9:
			case 0xDA:
			case 0xDB:
			case 0xDC:
			case 0xDD:
			case 0xDE:
			case 0xDF: {
				if ((this.cr0 & (CR0_EM | CR0_TS)) !== 0n) throw new X64Fault(VEC_NM);
				const m = this.decodeModRm(p);
				const modrm = ((m.isMem ? 0 : 3) << 6) | ((m.reg & 7) << 3) | (m.rm & 7);
				let mem: X87MemAccess | undefined;
				let dp: bigint | undefined;
				if (m.isMem) {
					const addr = this.resolveAddr(m, p);
					dp = addr;
					mem = {
						readBytes: (offset: number, length: number): Uint8Array => {
							const out = new Uint8Array(length);
							for (let i = 0; i < length; i++) out[i] = this.readV8((addr + BigInt(offset + i)) & MASK64, 'read', this.cpl, m.isStack);
							return out;
						},
						writeBytes: (offset: number, data: Uint8Array): void => {
							// probe both ends first so a page fault leaves memory untouched
							const end = (addr + BigInt(offset + data.length - 1)) & MASK64;
							this.mmu.translate(end, 'write', this.cpl, m.isStack);
							for (let i = 0; i < data.length; i++) this.writeV8((addr + BigInt(offset + i)) & MASK64, data[i], this.cpl, m.isStack);
						},
					};
				}
				const res = this.x87.execX87(op, modrm, {
					mem,
					eflags: Number(this.rflags & 0xFFFFFFFFn),
					is32Bit: !p.p66,
					isProtected: true,
					dp,
					setFlags: (f) => {
						this.setFlag(FLAG_ZF, f.zf);
						this.setFlag(FLAG_PF, f.pf);
						this.setFlag(FLAG_CF, f.cf);
						this.setFlag(FLAG_OF, false);
						this.setFlag(FLAG_SF, false);
						this.setFlag(FLAG_AF, false);
					},
					setAx: (ax) => this.setReg(REG_RAX, 2, BigInt(ax), false),
				});
				if (res.ud) throw new X64Fault(VEC_UD);
				return;
			}
			case 0xF4: {
				// HLT
				if (this.cpl !== 0) throw new X64Fault(VEC_GP, 0);
				this.halted = true;
				return;
			}
			case 0xF5: this.setFlag(FLAG_CF, !this.getFlag(FLAG_CF)); return;
			case 0xF8: this.setFlag(FLAG_CF, false); return;
			case 0xF9: this.setFlag(FLAG_CF, true); return;
			case 0xFA:
			case 0xFB:
				// CLI and STI need cpl <= IOPL; at cpl 3 with CR4.PVI they move VIF instead
				if (this.cpl > Number((this.rflags >> 12n) & 3n)) {
					const vif = 1n << 19n;
					const vip = 1n << 20n;
					if (this.cpl !== 3 || (this.cr4 & 2n) === 0n || (op === 0xFB && (this.rflags & vip) !== 0n)) {
						throw new X64Fault(VEC_GP, 0);
					}
					this.rflags = op === 0xFB ? this.rflags | vif : this.rflags & ~vif;
					return;
				}
				this.setFlag(FLAG_IF, op === 0xFB);
				return;
			case 0xFC: this.setFlag(FLAG_DF, false); return;
			case 0xFD: this.setFlag(FLAG_DF, true); return;
			case 0xF6:
			case 0xF7: {
				this.execGroup3(op === 0xF6 ? 1 : this.opSize(p), p);
				return;
			}
			case 0xFE: {
				if (!p.hasRex && !p.p66 && !p.p67 && !p.lock && p.rep === 0) {
					this.syncRipFromFetch();
					const savedRip = this.rip;
					const b1 = this.readV(savedRip, 1);
					const b2 = b1 === 0x38n ? this.readV((savedRip + 1n) & MASK64, 1) : 0n;
					if (b1 === 0x38n && b2 === 0xC0n) {
						const nextRip = (savedRip + 2n) & MASK64;
						this.rip = nextRip;
						if (this.hleCallback !== null) {
							const rc = this.hleCallback(nextRip);
							if (rc === 0) return;
						}
						this.rip = (savedRip - 1n) & MASK64;
						throw new X64Fault(VEC_UD);
					}
					if (b1 === 0x38n && (b2 === 0xC1n || b2 === 0xC2n)) {
						const nextRip = (savedRip + 2n) & MASK64;
						this.rip = nextRip;
						if (this.onHostCallback !== null && this.onHostCallback(Number(b2))) {
							this.fetchPtr = -1;
							this.fetchEndPtr = -1;
							return;
						}
						this.rip = (savedRip - 1n) & MASK64;
						throw new X64Fault(VEC_UD);
					}
				}
				const m = this.decodeModRm(p);
				const sub = m.reg & 7;
				if (sub > 1) throw new X64Fault(VEC_UD);
				const v = this.readRmNum(m, 1, p);
				const oldCf = this.rflagsU32[0] & 1;
				const res = sub === 0 ? this.doAddNum(v, 1, 0, 1) : this.doSubNum(v, 1, 0, 1);
				this.rflagsU32[0] = (this.rflagsU32[0] & ~1) | oldCf;
				this.writeRmNum(m, 1, res, p);
				return;
			}
			case 0xFF: {
				this.execGroup5(p);
				return;
			}
			case 0xD7: {
				// XLAT: AL = [rBX + AL] (EBX with 67); only an FS or GS override has a base
				let addr = (this.regs[REG_RBX] + BigInt(this.getReg8(REG_RAX, false))) & MASK64;
				if (p.p67) addr &= 0xFFFFFFFFn;
				if (p.seg === 'fs') addr = (addr + this.msr.fsBase) & MASK64;
				else if (p.seg === 'gs') addr = (addr + this.msr.gsBase) & MASK64;
				this.setReg(REG_RAX, 1, this.readV(addr, 1), false);
				return;
			}
			case 0xC4:
			case 0xC5:
				this.execVex(op, p);
				return;
			default:
				throw new X64Fault(VEC_UD, undefined, undefined, `Unsupported opcode 0x${op.toString(16)}`);
		}
	}

	// VEX prefix: a preceding 66, F2, F3, LOCK or REX prefix makes it #UD
	private execVex(op: number, p: DecodedPrefixes): void {
		if (p.p66 || p.rep !== 0 || p.lock || p.hasRex) throw new X64Fault(VEC_UD);
		this.syncRipFromFetch();
		this.vexPrefixes = { ...p };
		vexExecute(this.vexHost ??= this.makeVexHost(), op, this.fetchU8());
	}

	private vexPrefixes: DecodedPrefixes | null = null;
	private vexModRm: DecodedModRm | null = null;

	private makeVexHost(): VexHost {
		// eslint-disable-next-line @typescript-eslint/no-this-alias
		const e = this;
		const addr = (off: number): bigint => (e.resolveAddr(e.vexModRm!, e.vexPrefixes!) + BigInt(off)) & MASK64;
		return {
			get vlo() { return e.xmm; },
			get vhi() { return e.ymmHi; },
			get vhiBase() { return e.ymmHiBase; },
			get vhiStride() { return e.ymmHiStride; },
			mode64: true,
			avxUsable: () => (e.cr4U32[0] & 0x40000) !== 0 && (e.xcr0 & 6n) === 6n,
			cr0Ts: () => (e.cr0U32[0] & 8) !== 0,
			getMxcsr: () => e.mxcsr,
			setMxcsr: (v: number) => { e.mxcsr = v >>> 0; },
			gpr32: (r: number) => e.regsU32[(r & 15) * 2],
			setGpr32: (r: number, v: number) => { e.setReg32(r, v); },
			gpr64: (r: number) => e.regs[r],
			setGpr64: (r: number, v: bigint) => { e.regs[r] = v & MASK64; },
			getFlags: () => e.rflagsU32[0] & 0xFFF,
			setFlags: (v: number) => { e.rflagsU32[0] = (e.rflagsU32[0] & ~0x8D5) | (v & 0x8D5); },
			fetch8: () => e.fetchU8(),
			decodeMem: (modrm: number, x: number, b: number) => {
				const srcP = e.vexPrefixes!;
				const p = e.vexPfxBuf;
				p.hasRex = srcP.hasRex;
				p.rexW = srcP.rexW;
				p.rexR = 0;
				p.rexX = x << 3;
				p.rexB = b << 3;
				p.p66 = srcP.p66;
				p.p67 = srcP.p67;
				p.rep = srcP.rep;
				p.lock = srcP.lock;
				p.seg = srcP.seg;
				e.vexPrefixes = p;
				e.addRipSigned32(-1);
				e.vexModRm = e.decodeModRm(p);
				void modrm;
			},
			decodeVsib: (modrm: number, b: number): number => {
				const sib = e.fetchU8();
				const mod = modrm >>> 6;
				const baseLow = sib & 7;
				const base = baseLow | (b << 3);
				let ea = 0n;
				let isStack = false;
				if (mod === 0 && baseLow === 5) {
					ea = e.fetchS32() & MASK64;
				} else {
					ea = e.regs[base];
					isStack = base === REG_RSP || base === REG_RBP;
					if (mod === 1) ea = (ea + e.fetchS8()) & MASK64;
					else if (mod === 2) ea = (ea + e.fetchS32()) & MASK64;
				}
				if (e.vexPrefixes!.seg !== 'none') isStack = false;
				e.vexModRm = {
					mod, reg: 0, rm: 4, isMem: true, isRipRel: false, ripDispNum: 0, ripDisp: 0n,
					addrLo: Number(BigInt.asUintN(32, ea)),
					addrHi: Number(BigInt.asUintN(32, ea >> 32n)),
					addr: ea, isStack,
				};
				return sib;
			},
			useRdi: () => {
				const p = e.vexPrefixes!;
				const di = p.p67 ? e.regs[REG_RDI] & 0xFFFFFFFFn : e.regs[REG_RDI];
				e.vexModRm = {
					mod: 0, reg: 0, rm: 7, isMem: true, isRipRel: false, ripDispNum: 0, ripDisp: 0n,
					addrLo: Number(BigInt.asUintN(32, di)),
					addrHi: Number(BigInt.asUintN(32, di >> 32n)),
					addr: di, isStack: false,
				};
			},
			memRead: (off: number, dst: Uint8Array, dOff: number, len: number) => {
				e.resolveAddrPair(e.vexModRm!, e.vexPrefixes!);
				const aLo = (e.eaLo + (off >>> 0)) >>> 0;
				const aHi = (e.eaHi + (aLo < e.eaLo ? 1 : 0)) >>> 0;
				const st = e.vexModRm!.isStack;
				if (len > 0 && (aLo & 0xFFF) + len <= 0x1000) {
					const p = e.mmu.translateNum(aLo, aHi, 0, e.cpl, st);
					if (e.ramU8 !== null && p >= 0x100000 && p + len <= e.ramSize) {
						dst.set(e.ramU8.subarray(p, p + len), dOff);
						return;
					}
				}
				let i = 0;
				let cLo = aLo;
				let cHi = aHi;
				for (; i + 4 <= len; i += 4) {
					const v = e.readV32Num(cLo, cHi, st);
					dst[dOff + i] = v & 0xFF;
					dst[dOff + i + 1] = (v >>> 8) & 0xFF;
					dst[dOff + i + 2] = (v >>> 16) & 0xFF;
					dst[dOff + i + 3] = v >>> 24;
					const nextLo = (cLo + 4) >>> 0;
					if (nextLo < 4) cHi = (cHi + 1) >>> 0;
					cLo = nextLo;
				}
				for (; i < len; i++) {
					dst[dOff + i] = e.readV8Num(cLo, cHi, st);
					const nextLo = (cLo + 1) >>> 0;
					if (nextLo === 0) cHi = (cHi + 1) >>> 0;
					cLo = nextLo;
				}
			},
			memWrite: (off: number, src: Uint8Array, sOff: number, len: number) => {
				e.resolveAddrPair(e.vexModRm!, e.vexPrefixes!);
				const aLo = (e.eaLo + (off >>> 0)) >>> 0;
				const aHi = (e.eaHi + (aLo < e.eaLo ? 1 : 0)) >>> 0;
				const st = e.vexModRm!.isStack;
				if (len > 0 && (aLo & 0xFFF) + len <= 0x1000) {
					const p = e.mmu.translateNum(aLo, aHi, 1, e.cpl, st);
					if (e.jit.hasCompiledCode) {
						e.jit.invalidateCodePageNum(p <= 0xFFFFFFFF ? (p >>> 12) : Math.floor(p / 4096));
					}
					if (e.ramU8 !== null && p >= 0x100000 && p + len <= e.ramSize) {
						e.ramU8.set(src.subarray(sOff, sOff + len), p);
						return;
					}
				}
				let i = 0;
				let cLo = aLo;
				let cHi = aHi;
				for (; i + 4 <= len; i += 4) {
					const v = (src[sOff + i] | (src[sOff + i + 1] << 8) | (src[sOff + i + 2] << 16) | (src[sOff + i + 3] << 24)) >>> 0;
					e.writeV32Num(cLo, cHi, v, st);
					const nextLo = (cLo + 4) >>> 0;
					if (nextLo < 4) cHi = (cHi + 1) >>> 0;
					cLo = nextLo;
				}
				for (; i < len; i++) {
					e.writeV8Num(cLo, cHi, src[sOff + i], st);
					const nextLo = (cLo + 1) >>> 0;
					if (nextLo === 0) cHi = (cHi + 1) >>> 0;
					cLo = nextLo;
				}
			},
			memLinear: () => {
				e.resolveAddrPair(e.vexModRm!, e.vexPrefixes!);
				return e.eaLo;
			},
			fault: (v: number): never => { throw new X64Fault(v, v === VEC_GP ? 0 : undefined); },
			simdFault: (): never => { throw new X64Fault((e.cr4U32[0] & 0x400) !== 0 ? 19 : VEC_UD); },
			legacyUsable: (mmx: boolean) => (e.cr0U32[0] & 4) === 0 && (mmx || (e.cr4U32[0] & 0x200) !== 0),
			mm: e.x87.mmBytes,
			// setMm64 makes the x87 to MMX switch (TOP 0, every tag valid); the value is unchanged
			mmxEnter: () => { e.x87.setMm64(0, e.x87.getMm64(0)); },
		};
	}

	private execGroup3(sz: number, p: DecodedPrefixes): void {
		const m = this.decodeModRm(p);
		const sub = m.reg & 7;
		if (sub === 0 || sub === 1) {
			if (sz === 8) {
				const imm = this.fetchS32Num();
				this.readRm64Pair(m);
				this.doLogicPair64(this.tmpLo & (imm >>> 0), this.tmpHi & (imm < 0 ? 0xFFFFFFFF : 0));
			} else {
				const imm = this.fetchImmNum(sz);
				this.doLogicNum(this.readRmNum(m, sz, p) & imm, sz);
			}
			return;
		}
		if (sub === 2) {
			// NOT
			if (sz === 8) {
				this.readRm64Pair(m);
				this.writeRm64Pair(m, (~this.tmpLo) >>> 0, (~this.tmpHi) >>> 0);
			} else {
				const v = this.readRmNum(m, sz, p);
				this.writeRmNum(m, sz, ~v, p);
			}
			return;
		}
		if (sub === 3) {
			// NEG
			if (sz === 8) {
				this.readRm64Pair(m);
				const lo = this.tmpLo;
				const hi = this.tmpHi;
				this.doSubPair64(0, 0, lo, hi, 0);
				if (lo !== 0 || hi !== 0) this.rflagsU32[0] |= 1;
				else this.rflagsU32[0] &= ~1;
				this.writeRm64Pair(m, this.aluResLo, this.aluResHi);
			} else {
				const v = this.readRmNum(m, sz, p);
				const res = this.doSubNum(0, v, 0, sz);
				if (v !== 0) this.rflagsU32[0] |= 1;
				else this.rflagsU32[0] &= ~1;
				this.writeRmNum(m, sz, res, p);
			}
			return;
		}
		const val = this.readRm(m, sz, p);
		const mask = sizeMask(sz);
		if (sub === 4) {
			// MUL
			if (sz === 1) {
				const prod = BigInt(this.getReg8(REG_RAX, false)) * (val & 0xFFn);
				this.setReg16(REG_RAX, Number(prod & 0xFFFFn));
				const hi = (prod >> 8n) !== 0n;
				this.setFlag(FLAG_CF, hi);
				this.setFlag(FLAG_OF, hi);
			} else {
				const bits = BigInt(sz * 8);
				const a = this.getReg(REG_RAX, sz, p.hasRex);
				const prod = a * (val & mask);
				const lo = prod & mask;
				const hi = (prod >> bits) & mask;
				this.setReg(REG_RAX, sz, lo, p.hasRex);
				this.setReg(REG_RDX, sz, hi, p.hasRex);
				const ovf = hi !== 0n;
				this.setFlag(FLAG_CF, ovf);
				this.setFlag(FLAG_OF, ovf);
			}
			return;
		}
		if (sub === 5) {
			// IMUL
			if (sz === 1) {
				const a = signExtend(BigInt(this.getReg8(REG_RAX, false)), 1);
				const b = signExtend(val, 1);
				const prod = a * b;
				this.setReg16(REG_RAX, Number(prod & 0xFFFFn));
				const ovf = signExtend(prod & 0xFFn, 1) !== prod;
				this.setFlag(FLAG_CF, ovf);
				this.setFlag(FLAG_OF, ovf);
			} else {
				const bits = BigInt(sz * 8);
				const a = signExtend(this.getReg(REG_RAX, sz, p.hasRex), sz);
				const b = signExtend(val, sz);
				const prod = a * b;
				const lo = prod & mask;
				const hi = (prod >> bits) & mask;
				this.setReg(REG_RAX, sz, lo, p.hasRex);
				this.setReg(REG_RDX, sz, hi, p.hasRex);
				const ovf = signExtend(lo, sz) !== prod;
				this.setFlag(FLAG_CF, ovf);
				this.setFlag(FLAG_OF, ovf);
			}
			return;
		}
		if (sub === 6) {
			// DIV (unsigned)
			const divisor = val & mask;
			if (divisor === 0n) throw new X64Fault(VEC_DE);
			if (sz === 1) {
				const dividend = BigInt(this.getReg16(REG_RAX));
				const q = dividend / divisor;
				const r = dividend % divisor;
				if (q > 0xFFn) throw new X64Fault(VEC_DE);
				this.setReg8(REG_RAX, Number(q), false);
				this.setReg8(4, Number(r), false);
			} else {
				const bits = BigInt(sz * 8);
				const dividend = (this.getReg(REG_RDX, sz, p.hasRex) << bits) | this.getReg(REG_RAX, sz, p.hasRex);
				const q = dividend / divisor;
				const r = dividend % divisor;
				if (q > mask) throw new X64Fault(VEC_DE);
				this.setReg(REG_RAX, sz, q, p.hasRex);
				this.setReg(REG_RDX, sz, r, p.hasRex);
			}
			return;
		}
		if (sub === 7) {
			// IDIV (signed)
			const divisor = signExtend(val, sz);
			if (divisor === 0n) throw new X64Fault(VEC_DE);
			if (sz === 1) {
				const dividend = signExtend(BigInt(this.getReg16(REG_RAX)), 2);
				const q = dividend / divisor;
				const r = dividend % divisor;
				if (q < -128n || q > 127n) throw new X64Fault(VEC_DE);
				this.setReg8(REG_RAX, Number(q & 0xFFn), false);
				this.setReg8(4, Number(r & 0xFFn), false);
			} else {
				const bits = BigInt(sz * 8);
				const raw = (this.getReg(REG_RDX, sz, p.hasRex) << bits) | this.getReg(REG_RAX, sz, p.hasRex);
				const dblSign = 1n << (bits * 2n - 1n);
				const dividend = (raw & dblSign) !== 0n ? raw - (1n << (bits * 2n)) : raw;
				const q = dividend / divisor;
				const r = dividend % divisor;
				const minQ = -(1n << (bits - 1n));
				const maxQ = (1n << (bits - 1n)) - 1n;
				if (q < minQ || q > maxQ) throw new X64Fault(VEC_DE);
				this.setReg(REG_RAX, sz, q & mask, p.hasRex);
				this.setReg(REG_RDX, sz, r & mask, p.hasRex);
			}
			return;
		}
	}

	private execGroup5(p: DecodedPrefixes): void {
		const m = this.decodeModRm(p);
		const sub = m.reg & 7;
		if (sub === 0 || sub === 1) {
			const sz = this.opSize(p);
			const oldCf = this.rflagsU32[0] & 1;
			if (sz === 8) {
				this.readRm64Pair(m);
				if (sub === 0) this.doAddPair64(this.tmpLo, this.tmpHi, 1, 0, 0);
				else this.doSubPair64(this.tmpLo, this.tmpHi, 1, 0, 0);
				this.rflagsU32[0] = (this.rflagsU32[0] & ~1) | oldCf;
				this.writeRm64Pair(m, this.aluResLo, this.aluResHi);
			} else {
				const v = this.readRmNum(m, sz, p);
				const res = sub === 0 ? this.doAddNum(v, 1, 0, sz) : this.doSubNum(v, 1, 0, sz);
				this.rflagsU32[0] = (this.rflagsU32[0] & ~1) | oldCf;
				this.writeRmNum(m, sz, res, p);
			}
			return;
		}
		if (sub === 2) {
			// CALL r/m64
			this.readRm64Pair(m);
			const targetLo = this.tmpLo;
			const targetHi = this.tmpHi;
			this.syncRipFromFetch();
			this.push64Pair(this.ripU32[0], this.ripU32[1]);
			this.ripU32[0] = targetLo;
			this.ripU32[1] = targetHi;
			return;
		}
		if (sub === 3) {
			// CALL far m16:64/32
			if (!m.isMem) throw new X64Fault(VEC_UD);
			this.syncRipFromFetch();
			const addr = this.resolveAddr(m, p);
			const sz = p.rexW ? 8 : 4;
			const targetRip = this.readV(addr, sz, m.isStack);
			const targetCs = this.checkFarCodeTarget(this.readV16((addr + BigInt(sz)) & MASK64, 'read', this.cpl, m.isStack));

			// the return frame uses the operand size, so a 32-bit far call pairs with a 32-bit retf
			const rsp0 = this.regs[REG_RSP];
			try {
				this.pushSized(sz, BigInt(this.cs));
				this.pushSized(sz, this.rip);
			} catch (err) {
				this.regs[REG_RSP] = rsp0;
				throw err;
			}
			this.cs = targetCs;
			this.rip = targetRip;
			return;
		}
		if (sub === 4) {
			// JMP r/m64
			this.readRm64Pair(m);
			this.fetchPtr = -1;
			this.fetchEndPtr = -1;
			this.ripU32[0] = this.tmpLo;
			this.ripU32[1] = this.tmpHi;
			return;
		}
		if (sub === 5) {
			// JMP far m16:64/32
			if (!m.isMem) throw new X64Fault(VEC_UD);
			this.fetchPtr = -1;
			this.fetchEndPtr = -1;
			const addr = this.resolveAddr(m, p);
			const sz = p.rexW ? 8 : 4;
			const targetRip = this.readV(addr, sz, m.isStack);
			this.cs = this.checkFarCodeTarget(this.readV16((addr + BigInt(sz)) & MASK64, 'read', this.cpl, m.isStack));
			this.rip = targetRip;
			return;
		}
		if (sub === 6) {
			// PUSH r/m64
			if (p.p66 && !p.rexW) {
				this.push16(this.readRmNum(m, 2, p));
			} else {
				this.readRm64Pair(m);
				this.push64Pair(this.tmpLo, this.tmpHi);
			}
			return;
		}
		throw new X64Fault(VEC_UD);
	}

	private execShift(sub: number, m: DecodedModRm, sz: number, rawCnt: number, p: DecodedPrefixes): void {
		const cnt = rawCnt & (sz === 8 ? 0x3F : 0x1F);
		if (cnt === 0) {
			// a 32-bit register destination is still written, which clears bits 63:32
			if (sz === 4 && !m.isMem) {
				const o = (m.rm & 15) * 2;
				this.regsU32[o + 1] = 0;
			}
			return;
		}

		if (sz < 8) {
			const bits = sz * 8;
			const mask = sz === 1 ? 0xFF : (sz === 2 ? 0xFFFF : 0xFFFFFFFF);
			const sign = sz === 1 ? 0x80 : (sz === 2 ? 0x8000 : 0x80000000);
			let val = (this.readRmNum(m, sz, p) & mask) >>> 0;
			switch (sub) {
				case 0: {
					const r = cnt % bits;
					if (r !== 0) val = (((val << r) | (val >>> (bits - r))) & mask) >>> 0;
					const cf = (val & 1) !== 0;
					if (cf) this.rflagsU32[0] |= 1; else this.rflagsU32[0] &= ~1;
					if (cnt === 1) {
						if (((val & sign) !== 0) !== cf) this.rflagsU32[0] |= 0x800; else this.rflagsU32[0] &= ~0x800;
					}
					break;
				}
				case 1: {
					const r = cnt % bits;
					if (r !== 0) val = (((val >>> r) | (val << (bits - r))) & mask) >>> 0;
					const msb = (val & sign) !== 0;
					if (msb) this.rflagsU32[0] |= 1; else this.rflagsU32[0] &= ~1;
					if (cnt === 1) {
						const msb2 = ((val << 1) & sign) !== 0;
						if (msb !== msb2) this.rflagsU32[0] |= 0x800; else this.rflagsU32[0] &= ~0x800;
					}
					break;
				}
				case 2: {
					const r = cnt % (bits + 1);
					let cf = this.rflagsU32[0] & 1;
					for (let i = 0; i < r; i++) {
						const nextCf = (val & sign) !== 0 ? 1 : 0;
						val = (((val << 1) | cf) & mask) >>> 0;
						cf = nextCf;
					}
					if (cf !== 0) this.rflagsU32[0] |= 1; else this.rflagsU32[0] &= ~1;
					if (cnt === 1) {
						if (((val & sign) !== 0) !== (cf !== 0)) this.rflagsU32[0] |= 0x800; else this.rflagsU32[0] &= ~0x800;
					}
					break;
				}
				case 3: {
					const r = cnt % (bits + 1);
					let cf = this.rflagsU32[0] & 1;
					if (cnt === 1) {
						if (((val & sign) !== 0) !== (cf !== 0)) this.rflagsU32[0] |= 0x800; else this.rflagsU32[0] &= ~0x800;
					}
					for (let i = 0; i < r; i++) {
						const nextCf = val & 1;
						val = (((val >>> 1) | (cf << (bits - 1))) & mask) >>> 0;
						cf = nextCf;
					}
					if (cf !== 0) this.rflagsU32[0] |= 1; else this.rflagsU32[0] &= ~1;
					break;
				}
				case 4:
				case 6: {
					const cf = cnt <= bits ? (((val >>> (bits - cnt)) & 1) !== 0) : false;
					val = cnt < bits ? ((val << cnt) & mask) >>> 0 : 0;
					if (cf) this.rflagsU32[0] |= 1; else this.rflagsU32[0] &= ~1;
					if (cnt === 1) {
						if (((val & sign) !== 0) !== cf) this.rflagsU32[0] |= 0x800; else this.rflagsU32[0] &= ~0x800;
					}
					this.setZspNum(val, sz);
					break;
				}
				case 5: {
					const oldMsb = (val & sign) !== 0;
					const cf = cnt <= bits ? (((val >>> (cnt - 1)) & 1) !== 0) : false;
					val = cnt < bits ? ((val >>> cnt) & mask) >>> 0 : 0;
					if (cf) this.rflagsU32[0] |= 1; else this.rflagsU32[0] &= ~1;
					if (cnt === 1) {
						if (oldMsb) this.rflagsU32[0] |= 0x800; else this.rflagsU32[0] &= ~0x800;
					}
					this.setZspNum(val, sz);
					break;
				}
				case 7: {
					const sval = sz === 1 ? ((val << 24) >> 24) : (sz === 2 ? ((val << 16) >> 16) : (val | 0));
					const cf = cnt <= bits ? (((sval >> (cnt - 1)) & 1) !== 0) : (sval < 0);
					val = ((sval >> (cnt < bits ? cnt : bits - 1)) & mask) >>> 0;
					if (cf) this.rflagsU32[0] |= 1; else this.rflagsU32[0] &= ~1;
					if (cnt === 1) this.rflagsU32[0] &= ~0x800;
					this.setZspNum(val, sz);
					break;
				}
			}
			this.writeRmNum(m, sz, val, p);
			return;
		}

		if (sub === 4 || sub === 6 || sub === 5 || sub === 7) {
			this.readRm64Pair(m);
			let lo = this.tmpLo >>> 0;
			let hi = this.tmpHi >>> 0;
			let cf = false;
			if (sub === 4 || sub === 6) {
				if (cnt < 32) {
					cf = ((hi >>> (32 - cnt)) & 1) !== 0;
					hi = ((hi << cnt) | (lo >>> (32 - cnt))) >>> 0;
					lo = (lo << cnt) >>> 0;
				} else if (cnt === 32) {
					cf = (hi & 1) !== 0;
					hi = lo;
					lo = 0;
				} else {
					const s = cnt - 32;
					cf = ((lo >>> (32 - s)) & 1) !== 0;
					hi = (lo << s) >>> 0;
					lo = 0;
				}
				if (cf) this.rflagsU32[0] |= 1; else this.rflagsU32[0] &= ~1;
				if (cnt === 1) {
					if (((hi & 0x80000000) !== 0) !== cf) this.rflagsU32[0] |= 0x800; else this.rflagsU32[0] &= ~0x800;
				}
			} else if (sub === 5) {
				const oldMsb = (hi & 0x80000000) !== 0;
				if (cnt < 32) {
					cf = ((lo >>> (cnt - 1)) & 1) !== 0;
					lo = ((lo >>> cnt) | (hi << (32 - cnt))) >>> 0;
					hi = (hi >>> cnt) >>> 0;
				} else if (cnt === 32) {
					cf = (lo & 0x80000000) !== 0;
					lo = hi;
					hi = 0;
				} else {
					const s = cnt - 32;
					cf = ((hi >>> (s - 1)) & 1) !== 0;
					lo = (hi >>> s) >>> 0;
					hi = 0;
				}
				if (cf) this.rflagsU32[0] |= 1; else this.rflagsU32[0] &= ~1;
				if (cnt === 1) {
					if (oldMsb) this.rflagsU32[0] |= 0x800; else this.rflagsU32[0] &= ~0x800;
				}
			} else {
				const sHi = hi | 0;
				if (cnt < 32) {
					cf = ((lo >>> (cnt - 1)) & 1) !== 0;
					lo = ((lo >>> cnt) | (hi << (32 - cnt))) >>> 0;
					hi = (sHi >> cnt) >>> 0;
				} else if (cnt === 32) {
					cf = (lo & 0x80000000) !== 0;
					lo = hi;
					hi = sHi < 0 ? 0xFFFFFFFF : 0;
				} else {
					const s = cnt - 32;
					cf = ((sHi >> (s - 1)) & 1) !== 0;
					lo = (sHi >> s) >>> 0;
					hi = sHi < 0 ? 0xFFFFFFFF : 0;
				}
				if (cf) this.rflagsU32[0] |= 1; else this.rflagsU32[0] &= ~1;
				if (cnt === 1) this.rflagsU32[0] &= ~0x800;
			}
			this.setZspPair64(lo, hi);
			this.writeRm64Pair(m, lo, hi);
			return;
		}

		const mask = sizeMask(8);
		const sign = sizeSignBit(8);
		const bits = 64n;
		let val = this.readRm(m, 8, p) & mask;
		const c = BigInt(cnt);

		switch (sub) {
			case 0: {
				// ROL
				const r = c % bits;
				if (r !== 0n) {
					val = ((val << r) | (val >> (bits - r))) & mask;
				}
				this.setFlag(FLAG_CF, (val & 1n) !== 0n);
				if (cnt === 1) {
					this.setFlag(FLAG_OF, (((val & sign) !== 0n) !== this.getFlag(FLAG_CF)));
				}
				break;
			}
			case 1: {
				// ROR
				const r = c % bits;
				if (r !== 0n) {
					val = ((val >> r) | (val << (bits - r))) & mask;
				}
				const msb = (val & sign) !== 0n;
				this.setFlag(FLAG_CF, msb);
				if (cnt === 1) {
					const msb2 = ((val << 1n) & sign) !== 0n;
					this.setFlag(FLAG_OF, msb !== msb2);
				}
				break;
			}
			case 2: {
				// RCL
				const r = Number(c % (bits + 1n));
				let cf = this.getFlag(FLAG_CF) ? 1n : 0n;
				for (let i = 0; i < r; i++) {
					const nextCf = (val & sign) !== 0n ? 1n : 0n;
					val = ((val << 1n) | cf) & mask;
					cf = nextCf;
				}
				this.setFlag(FLAG_CF, cf !== 0n);
				if (cnt === 1) {
					this.setFlag(FLAG_OF, (((val & sign) !== 0n) !== (cf !== 0n)));
				}
				break;
			}
			case 3: {
				// RCR
				const r = Number(c % (bits + 1n));
				let cf = this.getFlag(FLAG_CF) ? 1n : 0n;
				if (cnt === 1) {
					this.setFlag(FLAG_OF, (((val & sign) !== 0n) !== (cf !== 0n)));
				}
				for (let i = 0; i < r; i++) {
					const nextCf = val & 1n;
					val = (val >> 1n) | (cf << (bits - 1n));
					cf = nextCf;
				}
				this.setFlag(FLAG_CF, cf !== 0n);
				break;
			}
		}
		this.writeRm(m, 8, val, p);
	}

	// IN, OUT, INS and OUTS at cpl > IOPL consult the I/O permission bitmap of the 64-bit TSS;
	// a port the bitmap does not cover (or a TSS without one) raises #GP(0) before any access
	private checkIoPort(port: number, size: number): void {
		if (port === 0x051C && size === 1) return;
		if (this.cpl <= Number((this.rflags >> 12n) & 3n)) return;
		const tr = this.tr;
		if (tr.limit < 0x67) throw new X64Fault(VEC_GP, 0);
		const mapBase = this.readV16((tr.base + 0x66n) & MASK64, 'read', 0);
		const off = mapBase + (port >>> 3);
		if (off + 1 > tr.limit) throw new X64Fault(VEC_GP, 0);
		const bits = this.readV16((tr.base + BigInt(off)) & MASK64, 'read', 0);
		if (((bits >>> (port & 7)) & ((1 << size) - 1)) !== 0) throw new X64Fault(VEC_GP, 0);
	}

	private execStringIoOp(op: number, p: DecodedPrefixes): void {
		// INSB (0x6C), INSW/INSD (0x6D), OUTSB (0x6E), OUTSW/OUTSD (0x6F).
		// Operand size is 1 for byte variants, or 2 (0x66) / 4 (default); REX.W does not promote to 64-bit.
		const sz = (op & 1) === 0 ? 1 : (p.p66 ? 2 : 4);
		const step = this.getFlag(FLAG_DF) ? -BigInt(sz) : BigInt(sz);
		const hasRep = p.rep === 0xF3 || p.rep === 0xF2;
		const port = this.getReg16(REG_RDX);
		this.checkIoPort(port, sz);
		const segBase = p.seg === 'fs' ? this.msr.fsBase : (p.seg === 'gs' ? this.msr.gsBase : 0n);

		let count = 1n;
		if (hasRep) {
			count = p.p67 ? BigInt(this.getReg32(REG_RCX)) : this.regs[REG_RCX];
			if (count === 0n) return;
		}

		const isIn = op === 0x6C || op === 0x6D;
		while (count > 0n) {
			if (isIn) {
				const rdi = p.p67 ? BigInt(this.getReg32(REG_RDI)) : this.regs[REG_RDI];
				const val = sz === 1
					? BigInt(this.phys.readPort8(port))
					: (sz === 2 ? BigInt(this.phys.readPort16(port)) : BigInt(this.phys.readPort32(port)));
				this.writeV(rdi, sz, val);
				this.advancePtr(REG_RDI, step, p.p67);
			} else {
				const rsi = p.p67 ? BigInt(this.getReg32(REG_RSI)) : this.regs[REG_RSI];
				const srcAddr = (rsi + segBase) & MASK64;
				const val = Number(this.readV(srcAddr, sz));
				if (sz === 1) this.phys.writePort8(port, val & 0xFF);
				else if (sz === 2) this.phys.writePort16(port, val & 0xFFFF);
				else this.phys.writePort32(port, val >>> 0);
				this.advancePtr(REG_RSI, step, p.p67);
			}

			count--;
			if (hasRep) {
				if (p.p67) this.setReg32(REG_RCX, Number(count & 0xFFFFFFFFn));
				else this.regs[REG_RCX] = count;
			}
		}
	}

	private advancePtrNum(reg: number, delta: number, addr32: boolean): void {
		const o = reg * 2;
		if (addr32) {
			this.regsU32[o] = (this.regsU32[o] + delta) >>> 0;
			this.regsU32[o + 1] = 0;
		} else {
			const lo = this.regsU32[o];
			const hi = this.regsU32[o + 1];
			if (delta >= 0) {
				const nLo = (lo + delta) >>> 0;
				this.regsU32[o] = nLo;
				if (nLo < lo) this.regsU32[o + 1] = (hi + 1) >>> 0;
			} else {
				const d = -delta;
				const nLo = (lo - d) >>> 0;
				this.regsU32[o] = nLo;
				if (lo < d) this.regsU32[o + 1] = (hi - 1) >>> 0;
			}
		}
	}

	private readVNum(lo: number, hi: number, size: number, isStack: boolean): number {
		if (size === 1) return this.readV8Num(lo, hi, isStack);
		if (size === 2) return this.readV16Num(lo, hi, isStack);
		return this.readV32Num(lo, hi, isStack);
	}

	private writeVNum(lo: number, hi: number, size: number, val: number, isStack: boolean): void {
		if (size === 1) this.writeV8Num(lo, hi, val, isStack);
		else if (size === 2) this.writeV16Num(lo, hi, val, isStack);
		else this.writeV32Num(lo, hi, val, isStack);
	}

	private execStringOp(op: number, p: DecodedPrefixes): void {
		const sz = (op & 1) === 0 ? 1 : this.opSize(p);
		const df = (this.rflagsU32[0] & 0x400) !== 0;
		const stepNum = df ? -sz : sz;
		const hasRep = p.rep === 0xF3 || p.rep === 0xF2;
		const isCmp = op === 0xA6 || op === 0xA7 || op === 0xAE || op === 0xAF;

		if (!hasRep || p.p67 || this.regsU32[REG_RCX * 2 + 1] === 0) {
			let count = hasRep ? this.regsU32[REG_RCX * 2] : 1;
			if (count === 0) return;
			const segFs = p.seg === 'fs';
			const segGs = p.seg === 'gs';
			const segLo = segFs ? this.msr.fsBaseU32[0] : (segGs ? this.msr.gsBaseU32[0] : 0);
			const segHi = segFs ? this.msr.fsBaseU32[1] : (segGs ? this.msr.gsBaseU32[1] : 0);
			const hasSeg = segFs || segGs;
			while (count > 0) {
				const rsiLo = this.regsU32[REG_RSI * 2];
				const rsiHi = p.p67 ? 0 : this.regsU32[REG_RSI * 2 + 1];
				const rdiLo = this.regsU32[REG_RDI * 2];
				const rdiHi = p.p67 ? 0 : this.regsU32[REG_RDI * 2 + 1];
				let srcLo = rsiLo;
				let srcHi = rsiHi;
				if (hasSeg) {
					const s = (rsiLo >>> 0) + (segLo >>> 0);
					srcLo = s >>> 0;
					srcHi = (rsiHi + segHi + (s >= 0x100000000 ? 1 : 0)) >>> 0;
				}
				if (op === 0xA4 || op === 0xA5) {
					if (sz === 8) {
						this.readV64Pair(srcLo, srcHi, false);
						this.writeV64Pair(rdiLo, rdiHi, this.tmpLo, this.tmpHi, false);
					} else {
						const v = this.readVNum(srcLo, srcHi, sz, false);
						this.writeVNum(rdiLo, rdiHi, sz, v, false);
					}
					this.advancePtrNum(REG_RSI, stepNum, p.p67);
					this.advancePtrNum(REG_RDI, stepNum, p.p67);
				} else if (op === 0xAA || op === 0xAB) {
					if (sz === 8) {
						this.writeV64Pair(rdiLo, rdiHi, this.regsU32[0], this.regsU32[1], false);
					} else {
						this.writeVNum(rdiLo, rdiHi, sz, this.getRegNum(REG_RAX, sz, p.hasRex), false);
					}
					this.advancePtrNum(REG_RDI, stepNum, p.p67);
				} else if (op === 0xAC || op === 0xAD) {
					if (sz === 8) {
						this.readV64Pair(srcLo, srcHi, false);
						this.regsU32[0] = this.tmpLo;
						this.regsU32[1] = this.tmpHi;
					} else {
						this.setRegNum(REG_RAX, sz, this.readVNum(srcLo, srcHi, sz, false), p.hasRex);
					}
					this.advancePtrNum(REG_RSI, stepNum, p.p67);
				} else if (op === 0xA6 || op === 0xA7) {
					if (sz === 8) {
						this.readV64Pair(srcLo, srcHi, false);
						const aLo = this.tmpLo;
						const aHi = this.tmpHi;
						this.readV64Pair(rdiLo, rdiHi, false);
						this.doSubPair64(aLo, aHi, this.tmpLo, this.tmpHi, 0);
					} else {
						const a = this.readVNum(srcLo, srcHi, sz, false);
						const b = this.readVNum(rdiLo, rdiHi, sz, false);
						this.doSubNum(a, b, 0, sz);
					}
					this.advancePtrNum(REG_RSI, stepNum, p.p67);
					this.advancePtrNum(REG_RDI, stepNum, p.p67);
				} else if (op === 0xAE || op === 0xAF) {
					if (sz === 8) {
						this.readV64Pair(rdiLo, rdiHi, false);
						this.doSubPair64(this.regsU32[0], this.regsU32[1], this.tmpLo, this.tmpHi, 0);
					} else {
						const a = this.getRegNum(REG_RAX, sz, p.hasRex);
						const b = this.readVNum(rdiLo, rdiHi, sz, false);
						this.doSubNum(a, b, 0, sz);
					}
					this.advancePtrNum(REG_RDI, stepNum, p.p67);
				}
				count = (count - 1) >>> 0;
				if (hasRep) {
					this.regsU32[REG_RCX * 2] = count;
					if (p.p67) this.regsU32[REG_RCX * 2 + 1] = 0;
					if (isCmp) {
						const zf = (this.rflagsU32[0] & 0x40) !== 0;
						if (p.rep === 0xF3 && !zf) break;
						if (p.rep === 0xF2 && zf) break;
					}
				}
			}
			return;
		}

		const step = df ? -BigInt(sz) : BigInt(sz);
		const segBase = p.seg === 'fs' ? this.msr.fsBase : (p.seg === 'gs' ? this.msr.gsBase : 0n);

		let count = this.regs[REG_RCX];
		if (count === 0n) return;

		while (count > 0n) {
			const rsi = p.p67 ? BigInt(this.getReg32(REG_RSI)) : this.regs[REG_RSI];
			const rdi = p.p67 ? BigInt(this.getReg32(REG_RDI)) : this.regs[REG_RDI];
			const srcAddr = (rsi + segBase) & MASK64;

			if (op === 0xA4 || op === 0xA5) {
				// MOVS
				const v = this.readV(srcAddr, sz);
				this.writeV(rdi, sz, v);
				this.advancePtr(REG_RSI, step, p.p67);
				this.advancePtr(REG_RDI, step, p.p67);
			} else if (op === 0xAA || op === 0xAB) {
				// STOS
				this.writeV(rdi, sz, this.getReg(REG_RAX, sz, p.hasRex));
				this.advancePtr(REG_RDI, step, p.p67);
			} else if (op === 0xAC || op === 0xAD) {
				// LODS
				this.setReg(REG_RAX, sz, this.readV(srcAddr, sz), p.hasRex);
				this.advancePtr(REG_RSI, step, p.p67);
			} else if (op === 0xA6 || op === 0xA7) {
				// CMPS
				const a = this.readV(srcAddr, sz);
				const b = this.readV(rdi, sz);
				this.doSub(a, b, 0n, sz);
				this.advancePtr(REG_RSI, step, p.p67);
				this.advancePtr(REG_RDI, step, p.p67);
			} else if (op === 0xAE || op === 0xAF) {
				// SCAS
				const a = this.getReg(REG_RAX, sz, p.hasRex);
				const b = this.readV(rdi, sz);
				this.doSub(a, b, 0n, sz);
				this.advancePtr(REG_RDI, step, p.p67);
			}

			count--;
			if (hasRep) {
				if (p.p67) this.setReg32(REG_RCX, Number(count & 0xFFFFFFFFn));
				else this.regs[REG_RCX] = count;
				if (isCmp) {
					if (p.rep === 0xF3 && !this.getFlag(FLAG_ZF)) break;
					if (p.rep === 0xF2 && this.getFlag(FLAG_ZF)) break;
				}
			}
		}
	}

	private advancePtr(reg: number, delta: bigint, addr32: boolean): void {
		if (addr32) {
			this.setReg32(reg, Number((BigInt(this.getReg32(reg)) + delta) & 0xFFFFFFFFn));
		} else {
			this.regs[reg] = (this.regs[reg] + delta) & MASK64;
		}
	}

	private execTwoByte(op: number, p: DecodedPrefixes): void {
		// Jcc rel32 (0F 80..0F 8F)
		if (op >= 0x80 && op <= 0x8F) {
			const rel = this.fetchS32Num();
			if (this.evalCond(op & 0xF)) {
				this.addRipSigned32(rel);
			}
			return;
		}

		// CMOVcc (0F 40..0F 4F)
		if (op >= 0x40 && op <= 0x4F) {
			const sz = this.opSize(p);
			const m = this.decodeModRm(p);
			if (sz === 8) {
				this.readRm64Pair(m);
				if (this.evalCond(op & 0xF)) {
					const o = (m.reg & 15) * 2;
					this.regsU32[o] = this.tmpLo;
					this.regsU32[o + 1] = this.tmpHi;
				}
			} else {
				const src = this.readRmNum(m, sz, p);
				if (this.evalCond(op & 0xF)) {
					this.setRegNum(m.reg, sz, src, p.hasRex);
				} else if (sz === 4) {
					// 32-bit CMOVcc zero-extends the destination even when condition is false.
					this.setReg32(m.reg, this.getReg32(m.reg));
				}
			}
			return;
		}

		// SETcc (0F 90..0F 9F)
		if (op >= 0x90 && op <= 0x9F) {
			const m = this.decodeModRm(p);
			this.writeRmNum(m, 1, this.evalCond(op & 0xF) ? 1 : 0, p);
			return;
		}

		if (op === 0xAE && p.rep === 0xF3) {
			this.execFsGsBase(p);
			return;
		}

		// BSWAP r32/r64 (0F C8..0F CF)
		if (op >= 0xC8 && op <= 0xCF) {
			const reg = (op & 7) | p.rexB;
			if (p.rexW) {
				const o = reg * 2;
				const v0 = this.regsU32[o];
				const v1 = this.regsU32[o + 1];
				this.regsU32[o] = (((v1 & 0xFF) << 24) | ((v1 & 0xFF00) << 8) | ((v1 >>> 8) & 0xFF00) | ((v1 >>> 24) & 0xFF)) >>> 0;
				this.regsU32[o + 1] = (((v0 & 0xFF) << 24) | ((v0 & 0xFF00) << 8) | ((v0 >>> 8) & 0xFF00) | ((v0 >>> 24) & 0xFF)) >>> 0;
			} else {
				const v = this.getReg32(reg);
				const out =
					((v & 0xFF) << 24) |
					((v & 0xFF00) << 8) |
					((v >>> 8) & 0xFF00) |
					((v >>> 24) & 0xFF);
				this.setReg32(reg, out >>> 0);
			}
			return;
		}

		switch (op) {
			case 0x00: {
				// Group 6: SLDT / STR / LLDT / LTR / VERR / VERW
				const m = this.decodeModRm(p);
				const sub = m.reg & 7;
				if (sub === 0) {
					this.writeRm(m, m.isMem ? 2 : this.opSize(p), BigInt(this.ldtr.selector), p);
				} else if (sub === 1) {
					this.writeRm(m, m.isMem ? 2 : this.opSize(p), BigInt(this.tr.selector), p);
				} else if (sub === 2) {
					if (this.cpl !== 0) throw new X64Fault(VEC_GP, 0);
					const sel = Number(this.readRm(m, 2, p) & 0xFFFFn);
					this.loadSystemSegment(sel, this.ldtr);
				} else if (sub === 3) {
					if (this.cpl !== 0) throw new X64Fault(VEC_GP, 0);
					const sel = Number(this.readRm(m, 2, p) & 0xFFFFn);
					this.loadSystemSegment(sel, this.tr);
				} else if (sub === 4 || sub === 5) {
					// VERR / VERW: ZF says whether the segment is readable (writable) from this CPL and RPL
					const sel = Number(this.readRm(m, 2, p) & 0xFFFFn);
					let ok = false;
					const d = (sel & 0xFFFC) !== 0 ? this.readDescriptor(sel) : null;
					if (d !== null && ((d >> 44n) & 1n) !== 0n) {
						const type = Number((d >> 40n) & 0xFn);
						const dpl = Number((d >> 45n) & 3n);
						const code = (type & 8) !== 0;
						if ((code && (type & 4) !== 0) || (dpl >= this.cpl && dpl >= (sel & 3))) {
							ok = sub === 4 ? !code || (type & 2) !== 0 : !code && (type & 2) !== 0;
						}
					}
					this.setFlag(FLAG_ZF, ok);
				} else {
					throw new X64Fault(VEC_UD);
				}
				return;
			}
			case 0x01: {
				this.execGroup7(p);
				return;
			}
			case 0x02:
			case 0x03: {
				// LAR r, r/m16 (0F 02) and LSL r, r/m16 (0F 03)
				const m = this.decodeModRm(p);
				const sel = Number(this.readRm(m, 2, p) & 0xFFFFn);
				const off = sel & 0xFFF8;
				const ti = (sel >> 2) & 1;
				const tableBase = ti === 0 ? this.gdtr.base : this.ldtr.base;
				const tableLimit = ti === 0 ? this.gdtr.limit : this.ldtr.limit;
				if ((sel & 0xFFFC) === 0 || off + 7 > tableLimit) {
					this.setFlag(FLAG_ZF, false);
					return;
				}
				const desc = this.readV64((tableBase + BigInt(off)) & MASK64, 'read', 0, false);
				const sBit = Number((desc >> 44n) & 1n);
				const segType = Number((desc >> 40n) & 0xFn);
				const dpl = Number((desc >> 45n) & 3n);
				const rpl = sel & 3;
				const isConformingCode = sBit === 1 && (segType & 0xC) === 0xC;
				if (!isConformingCode && (dpl < this.cpl || dpl < rpl)) {
					this.setFlag(FLAG_ZF, false);
					return;
				}
				if (sBit === 0) {
					// System descriptor: LSL only accepts LDT (2) and TSS (1, 3, 9, 11).
					const validSys = op === 0x03
						? (segType === 1 || segType === 2 || segType === 3 || segType === 9 || segType === 11)
						: (segType >= 1 && segType <= 15 && segType !== 8 && segType !== 10 && segType !== 13);
					if (!validSys) {
						this.setFlag(FLAG_ZF, false);
						return;
					}
				}
				let res: number;
				if (op === 0x03) {
					let limit = Number(desc & 0xFFFFn) | (Number((desc >> 48n) & 0xFn) << 16);
					if (((desc >> 55n) & 1n) !== 0n) {
						limit = ((limit << 12) | 0xFFF) >>> 0;
					}
					res = limit >>> 0;
				} else {
					res = Number((desc >> 32n) & 0x00FFFF00n) >>> 0;
				}
				this.setReg(m.reg, this.opSize(p), BigInt(res), p.hasRex);
				this.setFlag(FLAG_ZF, true);
				return;
			}
			case 0x05: {
				// SYSCALL
				this.syncRipFromFetch();
				if (this.tryDispatchHle64Trap()) return;
				if ((this.msr.efer & EFER_SCE) === 0n) throw new X64Fault(VEC_UD);
				this.regs[REG_RCX] = this.rip;
				this.regs[REG_R11] = this.rflags;
				this.rip = this.msr.lstar;
				this.rflags = (this.rflags & ~this.msr.fmask) | 0x2n;
				const kcs = Number((this.msr.star >> 32n) & 0xFFFCn);
				this.cs = kcs;
				this.ss = (kcs + 8) & 0xFFFF;
				this.cpl = 0;
				return;
			}
			case 0x07: {
				// SYSRET / SYSRETQ
				this.fetchPtr = -1;
				this.fetchEndPtr = -1;
				if ((this.msr.efer & EFER_SCE) === 0n) throw new X64Fault(VEC_UD);
				if (this.cpl !== 0) throw new X64Fault(VEC_GP, 0);
				const targetRip = this.regs[REG_RCX];
				if (p.rexW && !isCanonicalAddress(targetRip)) {
					throw new X64Fault(VEC_GP, 0, undefined, 'Non-canonical SYSRETQ RIP');
				}
				// sysretl returns to compatibility mode, where only ecx is the return eip
				this.rip = p.rexW ? targetRip : targetRip & 0xFFFFFFFFn;
				this.rflags = (this.regs[REG_R11] & 0x3C7FD7n) | 0x2n;
				const base = Number((this.msr.star >> 48n) & 0xFFFFn);
				if (p.rexW) {
					this.cs = ((base + 16) & 0xFFFF) | 3;
					this.ss = ((base + 8) & 0xFFFF) | 3;
				} else {
					this.cs = (base & 0xFFFF) | 3;
					this.ss = ((base + 8) & 0xFFFF) | 3;
				}
				this.cpl = 3;
				return;
			}
			case 0x06: {
				// CLTS (clear CR0.TS)
				if (this.cpl !== 0) throw new X64Fault(VEC_GP, 0);
				this.cr0 &= ~8n;
				return;
			}
			case 0x08: // INVD
			case 0x09: {
				// WBINVD
				if (this.cpl !== 0) throw new X64Fault(VEC_GP, 0);
				return;
			}
			case 0x0B: {
				// UD2
				this.syncRipFromFetch();
				if (this.tryDispatchHle64Trap()) return;
				throw new X64Fault(VEC_UD);
			}
			case 0x0D: // PREFETCHW / NOP
			case 0x18: // PREFETCHNTA / PREFETCHT0 / PREFETCHT1 / PREFETCHT2
			case 0x19:
			case 0x1A:
			case 0x1B:
			case 0x1C:
			case 0x1D:
			case 0x1E: // HINT_NOP / ENDBR64 / ENDBR32
			case 0x1F: {
				// Multi-byte NOP / Prefetch hint
				this.decodeModRm(p);
				return;
			}
			case 0x20:
			case 0x22: {
				// MOV r64, CRx / MOV CRx, r64
				if (this.cpl !== 0) throw new X64Fault(VEC_GP, 0);
				const m = this.decodeModRm(p);
				const cr = m.reg & 15;
				if (cr === 8) {
					const o = (m.rm & 15) * 2;
					if (op === 0x20) {
						this.regsU32[o] = this.cr8U32[0];
						this.regsU32[o + 1] = 0;
					} else {
						this.cr8U32[0] = this.regsU32[o] & 0xF;
						this.cr8U32[1] = 0;
					}
					return;
				}
				if (op === 0x20) {
					this.setReg64(m.rm, this.readCr(cr));
				} else {
					this.writeCr(cr, this.getReg64(m.rm));
				}
				return;
			}
			case 0x21:
			case 0x23: {
				// MOV r64, DRx / MOV DRx, r64
				if (this.cpl !== 0) throw new X64Fault(VEC_GP, 0);
				const m = this.decodeModRm(p);
				const drIdx = m.reg & 7;
				if (op === 0x21) this.setReg64(m.rm, this.dr[drIdx]);
				else this.dr[drIdx] = this.getReg64(m.rm);
				return;
			}
			case 0x30: {
				// WRMSR
				if (this.cpl !== 0) throw new X64Fault(VEC_GP, 0);
				const msrId = this.getReg32(REG_RCX);
				const val = (BigInt(this.getReg32(REG_RDX)) << 32n) | BigInt(this.getReg32(REG_RAX));
				this.msr.write(msrId, val);
				if (msrId === MSR_IA32_EFER) {
					this.msr.updateLma((this.cr0 & CR0_PG) !== 0n);
					this.syncMmu();
					this.mmu.flushTlb(true);
					this.onMsrWrite?.(msrId, this.msr.efer);
					return;
				}
				this.onMsrWrite?.(msrId, val);
				return;
			}
			case 0x31: {
				// RDTSC
				this.regsU32[0] = this.tscU32[0];
				this.regsU32[1] = 0;
				this.regsU32[REG_RDX * 2] = this.tscU32[1];
				this.regsU32[REG_RDX * 2 + 1] = 0;
				return;
			}
			case 0x32: {
				// RDMSR
				if (this.cpl !== 0) throw new X64Fault(VEC_GP, 0);
				const msrId = this.getReg32(REG_RCX);
				let val: bigint;
				if (
					msrId === MSR_IA32_EFER ||
					msrId === MSR_IA32_STAR ||
					msrId === MSR_IA32_LSTAR ||
					msrId === MSR_IA32_CSTAR ||
					msrId === MSR_IA32_FMASK ||
					msrId === MSR_IA32_FS_BASE ||
					msrId === MSR_IA32_GS_BASE ||
					msrId === MSR_IA32_KERNEL_GS_BASE ||
					msrId === MSR_IA32_TSC_AUX
				) {
					val = this.msr.read(msrId);
				} else {
					const delegated = this.onMsrRead ? this.onMsrRead(msrId) : null;
					val = delegated !== null ? (delegated & MASK64) : this.msr.read(msrId);
				}
				this.setReg32(REG_RAX, Number(val & 0xFFFFFFFFn));
				this.setReg32(REG_RDX, Number((val >> 32n) & 0xFFFFFFFFn));
				return;
			}
			case 0xA0:
			case 0xA8: {
				// PUSH FS / PUSH GS: 64-bit (16-bit with 66) zero-extended selector
				this.pushSized(p.p66 ? 2 : 8, BigInt(op === 0xA0 ? this.fs : this.gs));
				return;
			}
			case 0xA1:
			case 0xA9: {
				// POP FS / POP GS: RSP moves only once the selector has loaded
				const sz = p.p66 ? 2 : 8;
				const rsp = this.regs[REG_RSP];
				const sel = this.readV16(rsp, 'read', this.cpl, true);
				if (sz === 8) this.readV64(rsp, 'read', this.cpl, true);
				this.loadDataSreg(op === 0xA1 ? 4 : 5, sel);
				this.regs[REG_RSP] = (rsp + BigInt(sz)) & MASK64;
				return;
			}
			case 0x33: {
				// RDPMC: CPL 0, or any CPL with CR4.PCE; the counters read as zero
				if (this.cpl !== 0 && (this.cr4 & (1n << 8n)) === 0n) throw new X64Fault(VEC_GP, 0);
				if (this.getReg32(REG_RCX) > 5) throw new X64Fault(VEC_GP, 0);
				this.setReg32(REG_RAX, 0);
				this.setReg32(REG_RDX, 0);
				return;
			}
			case 0xA2: {
				// CPUID
				const leaf = this.getReg32(REG_RAX);
				const subleaf = this.getReg32(REG_RCX);
				const res = this.onCpuid ? this.onCpuid(leaf, subleaf) : execCpuid(leaf, subleaf);
				this.setReg32(REG_RAX, res.eax);
				this.setReg32(REG_RBX, res.ebx);
				this.setReg32(REG_RCX, res.ecx);
				this.setReg32(REG_RDX, res.edx);
				return;
			}
			case 0xA3:
			case 0xAB:
			case 0xB3:
			case 0xBB: {
				// BT / BTS / BTR / BTC r/m, r
				const sz = this.opSize(p);
				const m = this.decodeModRm(p);
				const bitIdx = signExtend(this.getReg(m.reg, sz, p.hasRex), sz);
				this.execBitTest(op, m, sz, bitIdx, p);
				return;
			}
			case 0xBA: {
				// Group 8: BT/BTS/BTR/BTC r/m, imm8
				const sz = this.opSize(p);
				const m = this.decodeModRm(p);
				const imm = BigInt(this.fetchU8());
				const sub = m.reg & 7;
				const mapOp = sub === 4 ? 0xA3 : sub === 5 ? 0xAB : sub === 6 ? 0xB3 : sub === 7 ? 0xBB : -1;
				if (mapOp < 0) throw new X64Fault(VEC_UD);
				this.execBitTest(mapOp, m, sz, imm & BigInt(sz * 8 - 1), p);
				return;
			}
			case 0xA4:
			case 0xA5:
			case 0xAC:
			case 0xAD: {
				// SHLD / SHRD
				const sz = this.opSize(p);
				const m = this.decodeModRm(p);
				const rawCnt = (op === 0xA4 || op === 0xAC) ? this.fetchU8() : this.getReg8(REG_RCX, false);
				const cnt = rawCnt & (sz === 8 ? 0x3F : 0x1F);
				if (cnt === 0) return;
				const bits = BigInt(sz * 8);
				const mask = sizeMask(sz);
				const c = BigInt(cnt);
				const dst = this.readRm(m, sz, p) & mask;
				const src = this.getReg(m.reg, sz, p.hasRex) & mask;
				let res: bigint;
				let cf: boolean;
				if (op === 0xA4 || op === 0xA5) {
					cf = ((dst >> (bits - c)) & 1n) !== 0n;
					res = ((dst << c) | (src >> (bits - c))) & mask;
				} else {
					cf = ((dst >> (c - 1n)) & 1n) !== 0n;
					res = ((dst >> c) | (src << (bits - c))) & mask;
				}
				this.setFlag(FLAG_CF, cf);
				this.setZsp(res, sz);
				this.writeRm(m, sz, res, p);
				return;
			}
			case 0xAE: {
				// Fences, FXSAVE/FXRSTOR, LDMXCSR/STMXCSR, XSAVE/XRSTOR/XSAVEOPT, CLFLUSH/CLFLUSHOPT/CLWB
				const m = this.decodeModRm(p);
				if (!m.isMem) return; // LFENCE / MFENCE / SFENCE
				const sub = m.reg & 7;
				if (p.rep !== 0) throw new X64Fault(VEC_UD);
				const addr = this.resolveAddr(m, p);
				if (p.p66) {
					// 66 0F AE /6 = CLWB, 66 0F AE /7 = CLFLUSHOPT
					if (sub === 6 || sub === 7) {
						this.readV8(addr, 'read', this.cpl, m.isStack);
						return;
					}
					throw new X64Fault(VEC_UD);
				}
				// FXSAVE and FXRSTOR need a 16-byte aligned area, the XSAVE forms a 64-byte one
				if ((sub === 0 || sub === 1) && (addr & 15n) !== 0n) throw new X64Fault(VEC_GP, 0);
				if ((sub === 4 || sub === 5 || sub === 6) && (addr & 63n) !== 0n) throw new X64Fault(VEC_GP, 0);
				if (sub === 0) {
					// FXSAVE m512byte
					this.writeV16(addr, this.fpuControlWord, this.cpl, m.isStack);
					this.writeV16(addr + 2n, this.fpuStatusWord, this.cpl, m.isStack);
					this.writeV32(addr + 24n, this.mxcsr, this.cpl, m.isStack);
					this.writeV32(addr + 28n, 0xFFFF, this.cpl, m.isStack);
					for (let i = 0; i < 16; i++) {
						const off = BigInt(160 + i * 16);
						this.writeV64(addr + off, this.xmmView.getBigUint64(i * 16, true), this.cpl, m.isStack);
						this.writeV64(addr + off + 8n, this.xmmView.getBigUint64(i * 16 + 8, true), this.cpl, m.isStack);
					}
				} else if (sub === 1) {
					// FXRSTOR m512byte; an MXCSR image with bits outside MXCSR_MASK raises #GP(0)
					if ((this.readV32(addr + 24n, 'read', this.cpl, m.isStack) & 0xFFFF0000) !== 0) throw new X64Fault(VEC_GP, 0);
					this.fpuControlWord = this.readV16(addr, 'read', this.cpl, m.isStack);
					this.fpuStatusWord = this.readV16(addr + 2n, 'read', this.cpl, m.isStack);
					this.mxcsr = this.readV32(addr + 24n, 'read', this.cpl, m.isStack);
					for (let i = 0; i < 16; i++) {
						const off = BigInt(160 + i * 16);
						this.xmmView.setBigUint64(i * 16, this.readV64(addr + off, 'read', this.cpl, m.isStack), true);
						this.xmmView.setBigUint64(i * 16 + 8, this.readV64(addr + off + 8n, 'read', this.cpl, m.isStack), true);
					}
				} else if (sub === 2) {
					// bits outside MXCSR_MASK (0xFFFF, the value FXSAVE reports) raise #GP(0)
					const v = this.readV32(addr, 'read', this.cpl, m.isStack);
					if ((v & 0xFFFF0000) !== 0) throw new X64Fault(VEC_GP, 0);
					this.mxcsr = v;
				} else if (sub === 3) {
					this.writeV32(addr, this.mxcsr, this.cpl, m.isStack);
				} else if (sub === 4 || sub === 6) {
					// XSAVE / XSAVEOPT
					this.execXsave(addr, m.isStack, false);
				} else if (sub === 5) {
					// XRSTOR
					this.execXrstor(addr, m.isStack);
				}
				return;
			}
			case 0xAF: {
				// IMUL r, r/m
				const sz = this.opSize(p);
				const m = this.decodeModRm(p);
				if (sz === 4) {
					const a = this.regsI32[(m.reg & 15) * 2];
					const b = this.readRmNum(m, 4, p) | 0;
					const trunc = Math.imul(a, b);
					this.setReg32(m.reg, trunc >>> 0);
					if (trunc !== (a * b)) this.rflagsU32[0] |= 0x801;
					else this.rflagsU32[0] &= ~0x801;
					return;
				}
				if (sz === 2) {
					const a = (this.getReg16(m.reg) << 16) >> 16;
					const b = (this.readRmNum(m, 2, p) << 16) >> 16;
					const prod = a * b;
					const trunc = (prod << 16) >> 16;
					this.setReg16(m.reg, prod & 0xFFFF);
					if (trunc !== prod) this.rflagsU32[0] |= 0x801;
					else this.rflagsU32[0] &= ~0x801;
					return;
				}
				const a = signExtend(this.getReg(m.reg, 8, p.hasRex), 8);
				const b = signExtend(this.readRm(m, 8, p), 8);
				const prod = a * b;
				const trunc = signExtend(prod & MASK64, 8);
				this.setReg(m.reg, 8, prod & MASK64, p.hasRex);
				const ovf = trunc !== prod;
				this.setFlag(FLAG_CF, ovf);
				this.setFlag(FLAG_OF, ovf);
				return;
			}
			case 0xB0:
			case 0xB1: {
				// CMPXCHG r/m, r
				const sz = op === 0xB0 ? 1 : this.opSize(p);
				const m = this.decodeModRm(p);
				if (sz === 8) {
					this.readRm64Pair(m);
					const dstLo = this.tmpLo;
					const dstHi = this.tmpHi;
					const accLo = this.regsU32[0];
					const accHi = this.regsU32[1];
					this.doSubPair64(accLo, accHi, dstLo, dstHi, 0);
					if (accLo === dstLo && accHi === dstHi) {
						const o = (m.reg & 15) * 2;
						this.writeRm64Pair(m, this.regsU32[o], this.regsU32[o + 1]);
					} else {
						this.regsU32[0] = dstLo;
						this.regsU32[1] = dstHi;
					}
				} else {
					const acc = this.getRegNum(REG_RAX, sz, p.hasRex);
					const dst = this.readRmNum(m, sz, p);
					this.doSubNum(acc, dst, 0, sz);
					if (acc === dst) {
						this.writeRmNum(m, sz, this.getRegNum(m.reg, sz, p.hasRex), p);
					} else {
						this.setRegNum(REG_RAX, sz, dst, p.hasRex);
					}
				}
				return;
			}
			case 0xB2:
			case 0xB4:
			case 0xB5: {
				// LSS (0F B2) / LFS (0F B4) / LGS (0F B5) r, m16:16/32/64
				const sz = this.opSize(p);
				const m = this.decodeModRm(p);
				if (!m.isMem) throw new X64Fault(VEC_UD);
				const addr = this.resolveAddr(m, p);
				const off = this.readV(addr, sz, m.isStack);
				const sel = this.readV16((addr + BigInt(sz)) & MASK64, 'read', this.cpl, m.isStack);
				const sregIdx = op === 0xB2 ? 2 : op === 0xB4 ? 4 : 5;
				this.loadDataSreg(sregIdx, sel);
				this.setReg(m.reg, sz, off, p.hasRex);
				return;
			}
			case 0xB6:
			case 0xB7: {
				// MOVZX r, r/m8 or r/m16
				const dstSz = this.opSize(p);
				const srcSz = op === 0xB6 ? 1 : 2;
				const m = this.decodeModRm(p);
				const v = this.readRmNum(m, srcSz, p);
				if (dstSz === 8) {
					const o = (m.reg & 15) * 2;
					this.regsU32[o] = v >>> 0;
					this.regsU32[o + 1] = 0;
				} else {
					this.setRegNum(m.reg, dstSz, v, p.hasRex);
				}
				return;
			}
			case 0xB8: {
				// POPCNT (F3 0F B8)
				if (p.rep !== 0xF3) throw new X64Fault(VEC_UD);
				const sz = this.opSize(p);
				const m = this.decodeModRm(p);
				const pop32 = (n: number): number => {
					let x = n >>> 0;
					x = x - ((x >>> 1) & 0x55555555);
					x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
					return (((x + (x >>> 4)) & 0x0F0F0F0F) * 0x01010101) >>> 24;
				};
				let cnt: number;
				if (sz === 8) {
					this.readRm64Pair(m);
					cnt = pop32(this.tmpLo) + pop32(this.tmpHi);
					const o = (m.reg & 15) * 2;
					this.regsU32[o] = cnt;
					this.regsU32[o + 1] = 0;
				} else {
					const mask = sz === 2 ? 0xFFFF : 0xFFFFFFFF;
					cnt = pop32(this.readRmNum(m, sz, p) & mask);
					this.setRegNum(m.reg, sz, cnt, p.hasRex);
				}
				let rf = this.rflagsU32[0] & ~0x8C5;
				if (cnt === 0) rf |= 0x40;
				this.rflagsU32[0] = rf;
				return;
			}
			case 0xBC: {
				// BSF / TZCNT (F3 0F BC)
				const sz = this.opSize(p);
				const bits = sz * 8;
				const m = this.decodeModRm(p);
				let lo: number;
				let hi = 0;
				if (sz === 8) {
					this.readRm64Pair(m);
					lo = this.tmpLo >>> 0;
					hi = this.tmpHi >>> 0;
				} else {
					lo = (this.readRmNum(m, sz, p) & (sz === 2 ? 0xFFFF : 0xFFFFFFFF)) >>> 0;
				}
				const isZero = lo === 0 && hi === 0;
				if (p.rep === 0xF3) {
					if (isZero) {
						if (sz === 8) {
							const o = (m.reg & 15) * 2;
							this.regsU32[o] = bits;
							this.regsU32[o + 1] = 0;
						} else {
							this.setRegNum(m.reg, sz, bits, p.hasRex);
						}
						this.rflagsU32[0] = (this.rflagsU32[0] | 1) & ~0x40;
					} else {
						const idx = lo !== 0 ? (31 - Math.clz32(lo & -lo)) : (32 + 31 - Math.clz32(hi & -hi));
						if (sz === 8) {
							const o = (m.reg & 15) * 2;
							this.regsU32[o] = idx;
							this.regsU32[o + 1] = 0;
						} else {
							this.setRegNum(m.reg, sz, idx, p.hasRex);
						}
						let rf = this.rflagsU32[0] & ~0x41;
						if (idx === 0) rf |= 0x40;
						this.rflagsU32[0] = rf;
					}
				} else {
					if (isZero) {
						this.rflagsU32[0] |= 0x40;
					} else {
						const idx = lo !== 0 ? (31 - Math.clz32(lo & -lo)) : (32 + 31 - Math.clz32(hi & -hi));
						if (sz === 8) {
							const o = (m.reg & 15) * 2;
							this.regsU32[o] = idx;
							this.regsU32[o + 1] = 0;
						} else {
							this.setRegNum(m.reg, sz, idx, p.hasRex);
						}
						this.rflagsU32[0] &= ~0x40;
					}
				}
				return;
			}
			case 0xBD: {
				// BSR / LZCNT (F3 0F BD)
				const sz = this.opSize(p);
				const bits = sz * 8;
				const m = this.decodeModRm(p);
				let lo: number;
				let hi = 0;
				if (sz === 8) {
					this.readRm64Pair(m);
					lo = this.tmpLo >>> 0;
					hi = this.tmpHi >>> 0;
				} else {
					lo = (this.readRmNum(m, sz, p) & (sz === 2 ? 0xFFFF : 0xFFFFFFFF)) >>> 0;
				}
				const isZero = lo === 0 && hi === 0;
				if (p.rep === 0xF3) {
					if (isZero) {
						if (sz === 8) {
							const o = (m.reg & 15) * 2;
							this.regsU32[o] = bits;
							this.regsU32[o + 1] = 0;
						} else {
							this.setRegNum(m.reg, sz, bits, p.hasRex);
						}
						this.rflagsU32[0] = (this.rflagsU32[0] | 1) & ~0x40;
					} else {
						const idx = hi !== 0 ? (63 - Math.clz32(hi)) : (31 - Math.clz32(lo));
						const lz = bits - 1 - idx;
						if (sz === 8) {
							const o = (m.reg & 15) * 2;
							this.regsU32[o] = lz;
							this.regsU32[o + 1] = 0;
						} else {
							this.setRegNum(m.reg, sz, lz, p.hasRex);
						}
						let rf = this.rflagsU32[0] & ~0x41;
						if (lz === 0) rf |= 0x40;
						this.rflagsU32[0] = rf;
					}
				} else {
					if (isZero) {
						this.rflagsU32[0] |= 0x40;
					} else {
						const idx = hi !== 0 ? (63 - Math.clz32(hi)) : (31 - Math.clz32(lo));
						if (sz === 8) {
							const o = (m.reg & 15) * 2;
							this.regsU32[o] = idx;
							this.regsU32[o + 1] = 0;
						} else {
							this.setRegNum(m.reg, sz, idx, p.hasRex);
						}
						this.rflagsU32[0] &= ~0x40;
					}
				}
				return;
			}
			case 0xBE:
			case 0xBF: {
				// MOVSX r, r/m8 or r/m16
				const dstSz = this.opSize(p);
				const srcSz = op === 0xBE ? 1 : 2;
				const m = this.decodeModRm(p);
				const raw = this.readRmNum(m, srcSz, p);
				const sv = srcSz === 1 ? ((raw << 24) >> 24) : ((raw << 16) >> 16);
				if (dstSz === 8) {
					const o = (m.reg & 15) * 2;
					this.regsU32[o] = sv >>> 0;
					this.regsU32[o + 1] = sv < 0 ? 0xFFFFFFFF : 0;
				} else {
					this.setRegNum(m.reg, dstSz, sv, p.hasRex);
				}
				return;
			}
			case 0xC0:
			case 0xC1: {
				// XADD r/m, r
				const sz = op === 0xC0 ? 1 : this.opSize(p);
				const m = this.decodeModRm(p);
				if (sz === 8) {
					this.readRm64Pair(m);
					const dstLo = this.tmpLo;
					const dstHi = this.tmpHi;
					const o = (m.reg & 15) * 2;
					this.doAddPair64(dstLo, dstHi, this.regsU32[o], this.regsU32[o + 1], 0);
					this.regsU32[o] = dstLo;
					this.regsU32[o + 1] = dstHi;
					this.writeRm64Pair(m, this.aluResLo, this.aluResHi);
				} else {
					const dst = this.readRmNum(m, sz, p);
					const src = this.getRegNum(m.reg, sz, p.hasRex);
					const sum = this.doAddNum(dst, src, 0, sz);
					this.setRegNum(m.reg, sz, dst, p.hasRex);
					this.writeRmNum(m, sz, sum, p);
				}
				return;
			}
			case 0xC3: {
				// MOVNTI m32/m64, r32/r64
				const sz = p.rexW ? 8 : 4;
				const m = this.decodeModRm(p);
				if (!m.isMem) throw new X64Fault(VEC_UD);
				this.writeRm(m, sz, this.getReg(m.reg, sz, p.hasRex), p);
				return;
			}
			case 0xC7: {
				// Group 9: CMPXCHG8B (0F C7 /1), CMPXCHG16B (REX.W + 0F C7 /1), RDRAND (/6), RDSEED (/7)
				const m = this.decodeModRm(p);
				const sub = m.reg & 7;
				if (!m.isMem) {
					if (sub === 7 && p.rep === 0xF3) {
						// RDPID r64: TSC_AUX, flags untouched
						this.regs[m.rm] = this.msr.tscAux & 0xFFFFFFFFn;
						return;
					}
					if (sub === 6 || sub === 7) {
						// RDRAND / RDSEED r16/32/64
						const sz = this.opSize(p);
						const hi = BigInt((Math.random() * 0x100000000) >>> 0);
						const lo = BigInt((Math.random() * 0x100000000) >>> 0);
						const rnd = ((hi << 32n) | lo) & sizeMask(sz);
						this.setReg(m.rm, sz, rnd, p.hasRex);
						this.setFlag(FLAG_CF, true);
						this.setFlag(FLAG_OF, false);
						this.setFlag(FLAG_SF, false);
						this.setFlag(FLAG_ZF, false);
						this.setFlag(FLAG_AF, false);
						this.setFlag(FLAG_PF, false);
						return;
					}
					throw new X64Fault(VEC_UD);
				}
				if (sub === 1) {
					const addr = this.resolveAddr(m, p);
					if (p.rexW) {
						// CMPXCHG16B m128: requires 16-byte alignment
						if ((addr & 0xFn) !== 0n) {
							throw new X64Fault(VEC_GP, 0, undefined, 'CMPXCHG16B requires 16-byte alignment');
						}
						const memLo = this.readV64(addr, 'read', this.cpl, m.isStack);
						const memHi = this.readV64((addr + 8n) & MASK64, 'read', this.cpl, m.isStack);
						if (this.regs[REG_RAX] === memLo && this.regs[REG_RDX] === memHi) {
							this.writeV64(addr, this.regs[REG_RBX], this.cpl, m.isStack);
							this.writeV64((addr + 8n) & MASK64, this.regs[REG_RCX], this.cpl, m.isStack);
							this.setFlag(FLAG_ZF, true);
						} else {
							this.regs[REG_RAX] = memLo;
							this.regs[REG_RDX] = memHi;
							this.setFlag(FLAG_ZF, false);
						}
					} else {
						// CMPXCHG8B m64
						const memLo = this.readV32(addr, 'read', this.cpl, m.isStack);
						const memHi = this.readV32((addr + 4n) & MASK64, 'read', this.cpl, m.isStack);
						if (this.getReg32(REG_RAX) === memLo && this.getReg32(REG_RDX) === memHi) {
							this.writeV32(addr, this.getReg32(REG_RBX), this.cpl, m.isStack);
							this.writeV32((addr + 4n) & MASK64, this.getReg32(REG_RCX), this.cpl, m.isStack);
							this.setFlag(FLAG_ZF, true);
						} else {
							this.setReg32(REG_RAX, memLo);
							this.setReg32(REG_RDX, memHi);
							this.setFlag(FLAG_ZF, false);
						}
					}
					return;
				}
				if (sub === 4 || sub === 5) {
					// XSAVEC (0F C7 /4) / XSAVES (0F C7 /5); XSAVES is cpl 0 only, both need 64-byte alignment
					if (p.p66 || p.rep !== 0) throw new X64Fault(VEC_UD);
					if (sub === 5 && this.cpl !== 0) throw new X64Fault(VEC_GP, 0);
					const addr = this.resolveAddr(m, p);
					if ((addr & 63n) !== 0n) throw new X64Fault(VEC_GP, 0);
					this.execXsave(addr, m.isStack, true);
					return;
				}
				if (sub === 3) {
					// XRSTORS (0F C7 /3), cpl 0 only
					if (p.p66 || p.rep !== 0) throw new X64Fault(VEC_UD);
					if (this.cpl !== 0) throw new X64Fault(VEC_GP, 0);
					const addr = this.resolveAddr(m, p);
					if ((addr & 63n) !== 0n) throw new X64Fault(VEC_GP, 0);
					this.execXrstor(addr, m.isStack, true);
					return;
				}
				throw new X64Fault(VEC_UD);
			}
			case 0x38: {
				this.execThreeByte38(p);
				return;
			}
			case 0x3A: {
				this.execThreeByte3A(p);
				return;
			}
			case 0x77: { // EMMS
				return;
			}
			// SSE / SSE2 / SSE3 instructions
			case 0x10:
			case 0x11:
			case 0x12:
			case 0x13:
			case 0x14:
			case 0x15:
			case 0x16:
			case 0x17:
			case 0x28:
			case 0x29:
			case 0x2A:
			case 0x2B:
			case 0x2C:
			case 0x2D:
			case 0x2E:
			case 0x2F:
			case 0x50:
			case 0x51:
			case 0x52:
			case 0x53:
			case 0x54:
			case 0x55:
			case 0x56:
			case 0x57:
			case 0x58:
			case 0x59:
			case 0x5A:
			case 0x5B:
			case 0x5C:
			case 0x5D:
			case 0x5E:
			case 0x5F:
			case 0x60:
			case 0x61:
			case 0x62:
			case 0x63:
			case 0x64:
			case 0x65:
			case 0x66:
			case 0x67:
			case 0x68:
			case 0x69:
			case 0x6A:
			case 0x6B:
			case 0x6C:
			case 0x6D:
			case 0x6E:
			case 0x6F:
			case 0x70:
			case 0x71:
			case 0x72:
			case 0x73:
			case 0x74:
			case 0x75:
			case 0x76:
			case 0x7C:
			case 0x7D:
			case 0x7E:
			case 0x7F:
			case 0xC2:
			case 0xC4:
			case 0xC5:
			case 0xC6:
			case 0xD0:
			case 0xD1:
			case 0xD2:
			case 0xD3:
			case 0xD4:
			case 0xD5:
			case 0xD6:
			case 0xD7:
			case 0xD8:
			case 0xD9:
			case 0xDA:
			case 0xDB:
			case 0xDC:
			case 0xDD:
			case 0xDE:
			case 0xDF:
			case 0xE0:
			case 0xE1:
			case 0xE2:
			case 0xE3:
			case 0xE4:
			case 0xE5:
			case 0xE6:
			case 0xE7:
			case 0xE8:
			case 0xE9:
			case 0xEA:
			case 0xEB:
			case 0xEC:
			case 0xED:
			case 0xEE:
			case 0xEF:
			case 0xF0:
			case 0xF1:
			case 0xF2:
			case 0xF3:
			case 0xF4:
			case 0xF5:
			case 0xF6:
			case 0xF7:
			case 0xF8:
			case 0xF9:
			case 0xFA:
			case 0xFB:
			case 0xFC:
			case 0xFD:
			case 0xFE: {
				this.execSse(op, p);
				return;
			}
			default:
				throw new X64Fault(VEC_UD, undefined, undefined, `Unsupported 0F opcode 0x${op.toString(16)}`);
		}
	}

	private execGroup7(p: DecodedPrefixes): void {
		const m = this.decodeModRm(p);
		if (!m.isMem) {
			const rawModRm = (m.mod << 6) | ((m.reg & 7) << 3) | (m.rm & 7);
			if (rawModRm === 0xCA) {
				// CLAC (SMAP): CPL 0 only, clears RFLAGS.AC (bit 18)
				if (this.cpl !== 0) throw new X64Fault(VEC_UD);
				this.rflags &= ~(1n << 18n);
				return;
			}
			if (rawModRm === 0xCB) {
				// STAC (SMAP): CPL 0 only, sets RFLAGS.AC (bit 18)
				if (this.cpl !== 0) throw new X64Fault(VEC_UD);
				this.rflags |= 1n << 18n;
				return;
			}
			if (rawModRm === 0xD0) {
				// XGETBV
				if ((this.cr4 & CR4_OSXSAVE) === 0n) throw new X64Fault(VEC_UD);
				const xcr = this.getReg32(REG_RCX);
				if (xcr !== 0 && xcr !== 1) throw new X64Fault(VEC_GP, 0);
				const val = xcr === 0 ? this.xcr0 : this.xcr0;
				this.setReg32(REG_RAX, Number(val & 0xFFFFFFFFn));
				this.setReg32(REG_RDX, Number((val >> 32n) & 0xFFFFFFFFn));
				return;
			}
			if (rawModRm === 0xD1) {
				// XSETBV
				if ((this.cr4 & CR4_OSXSAVE) === 0n) throw new X64Fault(VEC_UD);
				if (this.cpl !== 0) throw new X64Fault(VEC_GP, 0);
				if (this.getReg32(REG_RCX) !== 0) throw new X64Fault(VEC_GP, 0);
				const next = (BigInt(this.getReg32(REG_RDX)) << 32n) | BigInt(this.getReg32(REG_RAX));
				if ((next & 1n) === 0n || (next & ~7n) !== 0n || ((next & 4n) !== 0n && (next & 2n) === 0n)) {
					throw new X64Fault(VEC_GP, 0);
				}
				this.xcr0 = next;
				return;
			}
			if (rawModRm === 0xF8) {
				// SWAPGS
				if (this.cpl !== 0) throw new X64Fault(VEC_GP, 0);
				this.msr.swapGs();
				this.onMsrWrite?.(MSR_IA32_GS_BASE, this.msr.gsBase);
				this.onMsrWrite?.(MSR_IA32_KERNEL_GS_BASE, this.msr.kernelGsBase);
				return;
			}
			if (rawModRm === 0xF9) {
				// RDTSCP
				this.setReg32(REG_RAX, Number(this.tsc & 0xFFFFFFFFn));
				this.setReg32(REG_RDX, Number((this.tsc >> 32n) & 0xFFFFFFFFn));
				this.setReg32(REG_RCX, Number(this.msr.tscAux & 0xFFFFFFFFn));
				return;
			}
			if ((m.reg & 7) === 4) {
				// SMSW r16/r32/r64
				const sz = this.opSize(p);
				this.setReg(m.rm, sz, this.cr0 & sizeMask(sz), p.hasRex);
				return;
			}
			if ((m.reg & 7) === 6) {
				this.execLmsw(Number(this.getReg(m.rm, 2, p.hasRex)));
				return;
			}
			throw new X64Fault(VEC_UD);
		}

		const sub = m.reg & 7;
		const addr = this.resolveAddr(m, p);
		switch (sub) {
			case 0: // SGDT
				this.writeV16(addr, this.gdtr.limit, this.cpl, m.isStack);
				this.writeV64((addr + 2n) & MASK64, this.gdtr.base, this.cpl, m.isStack);
				return;
			case 1: // SIDT
				this.writeV16(addr, this.idtr.limit, this.cpl, m.isStack);
				this.writeV64((addr + 2n) & MASK64, this.idtr.base, this.cpl, m.isStack);
				return;
			case 2: // LGDT
				if (this.cpl !== 0) throw new X64Fault(VEC_GP, 0);
				this.gdtr.limit = this.readV16(addr, 'read', this.cpl, m.isStack);
				this.gdtr.base = this.readV64((addr + 2n) & MASK64, 'read', this.cpl, m.isStack);
				return;
			case 3: // LIDT
				if (this.cpl !== 0) throw new X64Fault(VEC_GP, 0);
				this.idtr.limit = this.readV16(addr, 'read', this.cpl, m.isStack);
				this.idtr.base = this.readV64((addr + 2n) & MASK64, 'read', this.cpl, m.isStack);
				return;
			case 4: // SMSW
				this.writeV16(addr, Number(this.cr0 & 0xFFFFn), this.cpl, m.isStack);
				return;
			case 6: // LMSW
				if (this.cpl !== 0) throw new X64Fault(VEC_GP, 0);
				this.execLmsw(this.readV16(addr, 'read', this.cpl, m.isStack));
				return;
			case 7: // INVLPG
				if (this.cpl !== 0) throw new X64Fault(VEC_GP, 0);
				this.mmu.invlpg(addr);
				return;
			default:
				throw new X64Fault(VEC_UD);
		}
	}

	// RDFSBASE / RDGSBASE / WRFSBASE / WRGSBASE (F3 [REX.W] 0F AE /0../3, register form): #UD
	// unless CR4.FSGSBASE is set; a 64-bit write must be canonical
	private execFsGsBase(p: DecodedPrefixes): void {
		const m = this.decodeModRm(p);
		const sub = m.reg & 7;
		if (m.isMem || sub > 3 || (this.cr4 & (1n << 16n)) === 0n) throw new X64Fault(VEC_UD);
		const sz = p.rexW ? 8 : 4;
		const gs = (sub & 1) !== 0;
		if (sub < 2) {
			const base = gs ? this.msr.gsBase : this.msr.fsBase;
			this.setReg(m.rm, sz, base & sizeMask(sz), p.hasRex);
			return;
		}
		const v = this.getReg(m.rm, sz, p.hasRex);
		if (!isCanonicalAddress(v)) throw new X64Fault(VEC_GP, 0);
		if (gs) this.msr.gsBase = v;
		else this.msr.fsBase = v;
		this.onMsrWrite?.(gs ? MSR_IA32_GS_BASE : MSR_IA32_FS_BASE, v);
	}

	// LMSW loads CR0.PE/MP/EM/TS but cannot clear PE
	private execLmsw(v: number): void {
		if (this.cpl !== 0) throw new X64Fault(VEC_GP, 0);
		this.cr0 = (this.cr0 & ~0xEn) | BigInt(v & 0xF);
		this.syncMmu();
	}

	private loadSystemSegment(selector: number, target: SystemSegmentReg): void {
		target.selector = selector;
		const off = selector & 0xFFF8;
		if (off === 0 || this.gdtr.limit < off + 15) {
			target.base = 0n;
			target.limit = 0;
			return;
		}
		const descAddr = (this.gdtr.base + BigInt(off)) & MASK64;
		const low = this.readV64(descAddr, 'read', 0, false);
		const high = this.readV64((descAddr + 8n) & MASK64, 'read', 0, false);
		const limitLow = Number(low & 0xFFFFn);
		const limitHigh = Number((low >> 48n) & 0xFn);
		const baseLow = (low >> 16n) & 0xFFFFFFn;
		const baseMid = (low >> 56n) & 0xFFn;
		const baseHigh = high & 0xFFFFFFFFn;
		target.limit = limitLow | (limitHigh << 16);
		target.base = baseLow | (baseMid << 24n) | (baseHigh << 32n);
	}

	private execBitTest(op: number, m: DecodedModRm, sz: number, bitIdx: bigint, p: DecodedPrefixes): void {
		const bits = BigInt(sz * 8);
		let bitPos: bigint;
		let val: bigint;
		let memAddr = 0n;

		if (!m.isMem) {
			bitPos = ((bitIdx % bits) + bits) % bits;
			val = this.getReg(m.rm, sz, p.hasRex);
		} else {
			let wordOff = bitIdx / bits;
			let rem = bitIdx % bits;
			if (rem < 0n) {
				rem += bits;
				wordOff -= 1n;
			}
			bitPos = rem;
			memAddr = (this.resolveAddr(m, p) + wordOff * BigInt(sz)) & MASK64;
			val = this.readV(memAddr, sz, m.isStack);
		}

		const bitMask = 1n << bitPos;
		this.setFlag(FLAG_CF, (val & bitMask) !== 0n);

		if (op === 0xA3) return; // BT
		let nextVal = val;
		if (op === 0xAB) nextVal = val | bitMask; // BTS
		else if (op === 0xB3) nextVal = val & ~bitMask; // BTR
		else if (op === 0xBB) nextVal = val ^ bitMask; // BTC

		if (!m.isMem) this.setReg(m.rm, sz, nextVal, p.hasRex);
		else this.writeV(memAddr, sz, nextVal, m.isStack);
	}

	private readSse128(m: DecodedModRm, p: DecodedPrefixes): [bigint, bigint] {
		if (!m.isMem) {
			return [this.getXmmU64(m.rm, 0), this.getXmmU64(m.rm, 1)];
		}
		const addr = this.resolveAddr(m, p);
		return [
			this.readV64(addr, 'read', this.cpl, m.isStack),
			this.readV64((addr + 8n) & MASK64, 'read', this.cpl, m.isStack),
		];
	}

	private writeSse128(m: DecodedModRm, p: DecodedPrefixes, lo: bigint, hi: bigint): void {
		if (!m.isMem) {
			this.setXmmU64(m.rm, 0, lo);
			this.setXmmU64(m.rm, 1, hi);
			return;
		}
		const addr = this.resolveAddr(m, p);
		this.writeV64(addr, lo, this.cpl, m.isStack);
		this.writeV64((addr + 8n) & MASK64, hi, this.cpl, m.isStack);
	}

	private readSseF64(m: DecodedModRm, p: DecodedPrefixes): number {
		if (!m.isMem) return this.getXmmF64(m.rm, 0);
		this.resolveAddrPair(m, p);
		this.readV64Pair(this.eaLo, this.eaHi, m.isStack);
		this.sseScratchView.setUint32(0, this.tmpLo, true);
		this.sseScratchView.setUint32(4, this.tmpHi, true);
		return this.sseScratchView.getFloat64(0, true);
	}

	private readSseF32(m: DecodedModRm, p: DecodedPrefixes): number {
		if (!m.isMem) return this.getXmmF32(m.rm, 0);
		this.resolveAddrPair(m, p);
		this.sseScratchView.setUint32(0, this.readV32Num(this.eaLo, this.eaHi, m.isStack), true);
		return this.sseScratchView.getFloat32(0, true);
	}

	private readSse128ToXmm(dstReg: number, m: DecodedModRm, p: DecodedPrefixes): void {
		const dOff = (dstReg & 15) * 16;
		if (!m.isMem) {
			const sOff = (m.rm & 15) * 16;
			this.xmm.copyWithin(dOff, sOff, sOff + 16);
			return;
		}
		this.resolveAddrPair(m, p);
		const aLo = this.eaLo;
		const aHi = this.eaHi;
		if ((aLo & 0xFFF) <= 0xFF0) {
			const phys = this.mmu.translateNum(aLo, aHi, 0, this.cpl, m.isStack);
			if (this.ramView !== null && phys >= 0x100000 && phys + 16 <= this.ramSize) {
				const rv = this.ramView;
				const xv = this.xmmView;
				xv.setUint32(dOff, rv.getUint32(phys, true), true);
				xv.setUint32(dOff + 4, rv.getUint32(phys + 4, true), true);
				xv.setUint32(dOff + 8, rv.getUint32(phys + 8, true), true);
				xv.setUint32(dOff + 12, rv.getUint32(phys + 12, true), true);
				return;
			}
		}
		this.readV64Pair(aLo, aHi, m.isStack);
		this.xmmView.setUint32(dOff, this.tmpLo, true);
		this.xmmView.setUint32(dOff + 4, this.tmpHi, true);
		const nLo = (aLo + 8) >>> 0;
		const nHi = nLo < 8 ? ((aHi + 1) >>> 0) : aHi;
		this.readV64Pair(nLo, nHi, m.isStack);
		this.xmmView.setUint32(dOff + 8, this.tmpLo, true);
		this.xmmView.setUint32(dOff + 12, this.tmpHi, true);
	}

	private writeXmm128ToRm(srcReg: number, m: DecodedModRm, p: DecodedPrefixes): void {
		const sOff = (srcReg & 15) * 16;
		if (!m.isMem) {
			const dOff = (m.rm & 15) * 16;
			this.xmm.copyWithin(dOff, sOff, sOff + 16);
			return;
		}
		this.resolveAddrPair(m, p);
		const aLo = this.eaLo;
		const aHi = this.eaHi;
		if ((aLo & 0xFFF) <= 0xFF0) {
			const phys = this.mmu.translateNum(aLo, aHi, 1, this.cpl, m.isStack);
			const pn = phys <= 0xFFFFFFFF ? (phys >>> 12) : Math.floor(phys / 4096);
			if (pn < 1048576 ? (this.jitCodeBits[pn >>> 5] & (1 << (pn & 31))) !== 0 : this.jit.hasCompiledCode) {
				this.jit.invalidateCodePageNum(pn);
			}
			if (this.ramView !== null && phys >= 0x100000 && phys + 16 <= this.ramSize) {
				const rv = this.ramView;
				const xv = this.xmmView;
				rv.setUint32(phys, xv.getUint32(sOff, true), true);
				rv.setUint32(phys + 4, xv.getUint32(sOff + 4, true), true);
				rv.setUint32(phys + 8, xv.getUint32(sOff + 8, true), true);
				rv.setUint32(phys + 12, xv.getUint32(sOff + 12, true), true);
				return;
			}
		}
		this.writeV64Pair(aLo, aHi, this.xmmView.getUint32(sOff, true), this.xmmView.getUint32(sOff + 4, true), m.isStack);
		const nLo = (aLo + 8) >>> 0;
		const nHi = nLo < 8 ? ((aHi + 1) >>> 0) : aHi;
		this.writeV64Pair(nLo, nHi, this.xmmView.getUint32(sOff + 8, true), this.xmmView.getUint32(sOff + 12, true), m.isStack);
	}

	private execSse(op: number, p: DecodedPrefixes): void {
		// SSE, SSE2 and MMX forms run on the shared executor, which keeps exact MXCSR flags, #XM,
		// 16-byte alignment and the MMX registers; the code below stays for anything it does not claim
		const pfx = p.rep === 0xF3 ? 2 : p.rep === 0xF2 ? 3 : p.p66 ? 1 : 0;
		if (legacyClaims(1, op, pfx)) {
			this.execLegacySse(1, op, p);
			return;
		}
		const m = this.decodeModRm(p);

		// MOVUPS / MOVSS / MOVSD (0F 10 load, 0F 11 store)
		if (op === 0x10) {
			if (p.rep === 0xF3) {
				// MOVSS xmm, xmm/m32
				const v = this.readSseF32(m, p);
				if (m.isMem) {
					this.setXmmU64(m.reg, 0, 0n);
					this.setXmmU64(m.reg, 1, 0n);
				}
				this.setXmmF32(m.reg, 0, v);
			} else if (p.rep === 0xF2) {
				// MOVSD xmm, xmm/m64
				const v = this.readSseF64(m, p);
				if (m.isMem) this.setXmmU64(m.reg, 1, 0n);
				this.setXmmF64(m.reg, 0, v);
			} else {
				// MOVUPS / MOVUPD
				this.readSse128ToXmm(m.reg, m, p);
			}
			return;
		}
		if (op === 0x11) {
			if (p.rep === 0xF3) {
				const v = this.xmmView.getUint32((m.reg & 15) * 16, true);
				if (m.isMem) {
					this.resolveAddrPair(m, p);
					this.writeV32Num(this.eaLo, this.eaHi, v, m.isStack);
				} else {
					this.xmmView.setUint32((m.rm & 15) * 16, v, true);
				}
			} else if (p.rep === 0xF2) {
				const sOff = (m.reg & 15) * 16;
				if (m.isMem) {
					this.resolveAddrPair(m, p);
					this.writeV64Pair(this.eaLo, this.eaHi, this.xmmView.getUint32(sOff, true), this.xmmView.getUint32(sOff + 4, true), m.isStack);
				} else {
					const dOff = (m.rm & 15) * 16;
					this.xmmView.setUint32(dOff, this.xmmView.getUint32(sOff, true), true);
					this.xmmView.setUint32(dOff + 4, this.xmmView.getUint32(sOff + 4, true), true);
				}
			} else {
				this.writeXmm128ToRm(m.reg, m, p);
			}
			return;
		}

		// MOVLPS / MOVHLPS / MOVDDUP / MOVSLDUP (0F 12), MOVLPS store (0F 13)
		if (op === 0x12) {
			if (p.rep === 0xF2) {
				// MOVDDUP xmm1, xmm2/m64
				const v = m.isMem ? this.readV64(this.resolveAddr(m, p), 'read', this.cpl, m.isStack) : this.getXmmU64(m.rm, 0);
				this.setXmmU64(m.reg, 0, v);
				this.setXmmU64(m.reg, 1, v);
			} else if (p.rep === 0xF3) {
				// MOVSLDUP xmm1, xmm2/m128
				const [sLo, sHi] = this.readSse128(m, p);
				const d0 = sLo & 0xFFFFFFFFn;
				const d2 = sHi & 0xFFFFFFFFn;
				this.setXmmU64(m.reg, 0, d0 | (d0 << 32n));
				this.setXmmU64(m.reg, 1, d2 | (d2 << 32n));
			} else if (m.isMem) {
				// MOVLPS / MOVLPD xmm1, m64
				this.setXmmU64(m.reg, 0, this.readV64(this.resolveAddr(m, p), 'read', this.cpl, m.isStack));
			} else {
				// MOVHLPS xmm1, xmm2
				this.setXmmU64(m.reg, 0, this.getXmmU64(m.rm, 1));
			}
			return;
		}
		if (op === 0x13) {
			if (!m.isMem) throw new X64Fault(VEC_UD);
			this.writeV64(this.resolveAddr(m, p), this.getXmmU64(m.reg, 0), this.cpl, m.isStack);
			return;
		}
		// UNPCKLPS / UNPCKLPD (0F 14), UNPCKHPS / UNPCKHPD (0F 15)
		if (op === 0x14 || op === 0x15) {
			const [sLo, sHi] = this.readSse128(m, p);
			const dLo = this.getXmmU64(m.reg, 0);
			const dHi = this.getXmmU64(m.reg, 1);
			if (p.p66) {
				if (op === 0x14) {
					this.setXmmU64(m.reg, 0, dLo);
					this.setXmmU64(m.reg, 1, sLo);
				} else {
					this.setXmmU64(m.reg, 0, dHi);
					this.setXmmU64(m.reg, 1, sHi);
				}
			} else if (op === 0x14) {
				const d0 = dLo & 0xFFFFFFFFn;
				const d1 = (dLo >> 32n) & 0xFFFFFFFFn;
				const s0 = sLo & 0xFFFFFFFFn;
				const s1 = (sLo >> 32n) & 0xFFFFFFFFn;
				this.setXmmU64(m.reg, 0, d0 | (s0 << 32n));
				this.setXmmU64(m.reg, 1, d1 | (s1 << 32n));
			} else {
				const d2 = dHi & 0xFFFFFFFFn;
				const d3 = (dHi >> 32n) & 0xFFFFFFFFn;
				const s2 = sHi & 0xFFFFFFFFn;
				const s3 = (sHi >> 32n) & 0xFFFFFFFFn;
				this.setXmmU64(m.reg, 0, d2 | (s2 << 32n));
				this.setXmmU64(m.reg, 1, d3 | (s3 << 32n));
			}
			return;
		}
		// MOVHPS / MOVLHPS / MOVSHDUP (0F 16), MOVHPS store (0F 17)
		if (op === 0x16) {
			if (p.rep === 0xF3) {
				// MOVSHDUP xmm1, xmm2/m128
				const [sLo, sHi] = this.readSse128(m, p);
				const d1 = (sLo >> 32n) & 0xFFFFFFFFn;
				const d3 = (sHi >> 32n) & 0xFFFFFFFFn;
				this.setXmmU64(m.reg, 0, d1 | (d1 << 32n));
				this.setXmmU64(m.reg, 1, d3 | (d3 << 32n));
			} else if (m.isMem) {
				// MOVHPS / MOVHPD xmm1, m64
				this.setXmmU64(m.reg, 1, this.readV64(this.resolveAddr(m, p), 'read', this.cpl, m.isStack));
			} else {
				// MOVLHPS xmm1, xmm2
				this.setXmmU64(m.reg, 1, this.getXmmU64(m.rm, 0));
			}
			return;
		}
		if (op === 0x17) {
			if (!m.isMem) throw new X64Fault(VEC_UD);
			this.writeV64(this.resolveAddr(m, p), this.getXmmU64(m.reg, 1), this.cpl, m.isStack);
			return;
		}

		// MOVAPS / MOVAPD (0F 28 load, 0F 29 store), MOVNTPS / MOVNTPD (0F 2B), MOVNTDQ (66 0F E7)
		if (op === 0x28) {
			this.readSse128ToXmm(m.reg, m, p);
			return;
		}
		if (op === 0x29 || op === 0x2B || op === 0xE7) {
			this.writeXmm128ToRm(m.reg, m, p);
			return;
		}

		// PUNPCKLQDQ (66 0F 6C) / PUNPCKHQDQ (66 0F 6D)
		if (op === 0x6C || op === 0x6D) {
			const [sLo, sHi] = this.readSse128(m, p);
			if (op === 0x6C) {
				this.setXmmU64(m.reg, 1, sLo);
			} else {
				this.setXmmU64(m.reg, 0, this.getXmmU64(m.reg, 1));
				this.setXmmU64(m.reg, 1, sHi);
			}
			return;
		}

		// PSHUFD (66 0F 70) / PSHUFLW (F2 0F 70) / PSHUFHW (F3 0F 70)
		if (op === 0x70) {
			const [sLo, sHi] = this.readSse128(m, p);
			const imm = this.fetchU8();
			if (p.rep === 0xF2) {
				const w = [
					sLo & 0xFFFFn,
					(sLo >> 16n) & 0xFFFFn,
					(sLo >> 32n) & 0xFFFFn,
					(sLo >> 48n) & 0xFFFFn,
				];
				const lo = w[imm & 3] | (w[(imm >> 2) & 3] << 16n) | (w[(imm >> 4) & 3] << 32n) | (w[(imm >> 6) & 3] << 48n);
				this.setXmmU64(m.reg, 0, lo);
				this.setXmmU64(m.reg, 1, sHi);
			} else if (p.rep === 0xF3) {
				const w = [
					sHi & 0xFFFFn,
					(sHi >> 16n) & 0xFFFFn,
					(sHi >> 32n) & 0xFFFFn,
					(sHi >> 48n) & 0xFFFFn,
				];
				const hi = w[imm & 3] | (w[(imm >> 2) & 3] << 16n) | (w[(imm >> 4) & 3] << 32n) | (w[(imm >> 6) & 3] << 48n);
				this.setXmmU64(m.reg, 0, sLo);
				this.setXmmU64(m.reg, 1, hi);
			} else {
				const d = [
					sLo & 0xFFFFFFFFn,
					(sLo >> 32n) & 0xFFFFFFFFn,
					sHi & 0xFFFFFFFFn,
					(sHi >> 32n) & 0xFFFFFFFFn,
				];
				this.setXmmU64(m.reg, 0, d[imm & 3] | (d[(imm >> 2) & 3] << 32n));
				this.setXmmU64(m.reg, 1, d[(imm >> 4) & 3] | (d[(imm >> 6) & 3] << 32n));
			}
			return;
		}

		// SHUFPS / SHUFPD (0F C6 ib)
		if (op === 0xC6) {
			const [sLo, sHi] = this.readSse128(m, p);
			const dLo = this.getXmmU64(m.reg, 0);
			const dHi = this.getXmmU64(m.reg, 1);
			const imm = this.fetchU8();
			if (p.p66) {
				this.setXmmU64(m.reg, 0, (imm & 1) ? dHi : dLo);
				this.setXmmU64(m.reg, 1, (imm & 2) ? sHi : sLo);
			} else {
				const d = [dLo & 0xFFFFFFFFn, (dLo >> 32n) & 0xFFFFFFFFn, dHi & 0xFFFFFFFFn, (dHi >> 32n) & 0xFFFFFFFFn];
				const s = [sLo & 0xFFFFFFFFn, (sLo >> 32n) & 0xFFFFFFFFn, sHi & 0xFFFFFFFFn, (sHi >> 32n) & 0xFFFFFFFFn];
				this.setXmmU64(m.reg, 0, d[imm & 3] | (d[(imm >> 2) & 3] << 32n));
				this.setXmmU64(m.reg, 1, s[(imm >> 4) & 3] | (s[(imm >> 6) & 3] << 32n));
			}
			return;
		}

		// SSE2 shift immediate groups: 0F 71 (W), 0F 72 (D), 0F 73 (Q / DQ)
		if (op === 0x71 || op === 0x72 || op === 0x73) {
			const imm = this.fetchU8();
			const sub = m.reg & 7;
			const dLo = this.getXmmU64(m.rm, 0);
			const dHi = this.getXmmU64(m.rm, 1);
			if (op === 0x73 && (sub === 3 || sub === 7)) {
				// PSRLDQ (/3) / PSLLDQ (/7) - byte shift across full 128-bit XMM
				const bytes = Math.min(imm, 16);
				const v = dLo | (dHi << 64n);
				const res = sub === 3
					? (v >> BigInt(bytes * 8))
					: ((v << BigInt(bytes * 8)) & ((1n << 128n) - 1n));
				this.setXmmU64(m.rm, 0, res & MASK64);
				this.setXmmU64(m.rm, 1, (res >> 64n) & MASK64);
				return;
			}
			const bits = op === 0x71 ? 16 : op === 0x72 ? 32 : 64;
			const mask = (1n << BigInt(bits)) - 1n;
			const signBit = 1n << BigInt(bits - 1);
			const lanes = 64 / bits;
			const shiftLane = (val: bigint): bigint => {
				if (sub === 2) {
					// Logical right shift
					return imm >= bits ? 0n : (val >> BigInt(imm));
				}
				if (sub === 4 && op !== 0x73) {
					// Arithmetic right shift
					const neg = (val & signBit) !== 0n;
					if (imm >= bits) return neg ? mask : 0n;
					const s = val >> BigInt(imm);
					if (!neg) return s;
					return (s | (mask << BigInt(bits - imm))) & mask;
				}
				if (sub === 6) {
					// Logical left shift
					return imm >= bits ? 0n : ((val << BigInt(imm)) & mask);
				}
				throw new X64Fault(VEC_UD);
			};
			let rLo = 0n;
			let rHi = 0n;
			for (let i = 0; i < lanes; i++) {
				const sh = BigInt(i * bits);
				rLo |= shiftLane((dLo >> sh) & mask) << sh;
				rHi |= shiftLane((dHi >> sh) & mask) << sh;
			}
			this.setXmmU64(m.rm, 0, rLo);
			this.setXmmU64(m.rm, 1, rHi);
			return;
		}

		// PUNPCKL/HBW, WD, DQ (0F 60/61/62/68/69/6A)
		if (op === 0x60 || op === 0x61 || op === 0x62 || op === 0x68 || op === 0x69 || op === 0x6A) {
			const [sLo, sHi] = this.readSse128(m, p);
			const dLo = this.getXmmU64(m.reg, 0);
			const dHi = this.getXmmU64(m.reg, 1);
			const high = op >= 0x68;
			const elemBits = (op & 3) === 0 ? 8 : (op & 3) === 1 ? 16 : 32;
			const elemMask = (1n << BigInt(elemBits)) - 1n;
			const dSrc = high ? dHi : dLo;
			const sSrc = high ? sHi : sLo;
			const count = 64 / elemBits;
			let out = 0n;
			for (let i = 0; i < count; i++) {
				const sh = BigInt(i * elemBits);
				const de = (dSrc >> sh) & elemMask;
				const se = (sSrc >> sh) & elemMask;
				out |= de << BigInt(i * 2 * elemBits);
				out |= se << BigInt((i * 2 + 1) * elemBits);
			}
			this.setXmmU64(m.reg, 0, out & MASK64);
			this.setXmmU64(m.reg, 1, (out >> 64n) & MASK64);
			return;
		}

		// PCMPGTB (64), PCMPGTW (65), PCMPGTD (66)
		if (op === 0x64 || op === 0x65 || op === 0x66) {
			const [sLo, sHi] = this.readSse128(m, p);
			const dLo = this.getXmmU64(m.reg, 0);
			const dHi = this.getXmmU64(m.reg, 1);
			const elemBits = op === 0x64 ? 8 : op === 0x65 ? 16 : 32;
			const elemMask = (1n << BigInt(elemBits)) - 1n;
			const signBit = 1n << BigInt(elemBits - 1);
			const toSigned = (v: bigint): bigint => ((v & signBit) !== 0n ? v - (1n << BigInt(elemBits)) : v);
			const lanes = 64 / elemBits;
			let rLo = 0n;
			let rHi = 0n;
			for (let i = 0; i < lanes; i++) {
				const sh = BigInt(i * elemBits);
				if (toSigned((dLo >> sh) & elemMask) > toSigned((sLo >> sh) & elemMask)) rLo |= elemMask << sh;
				if (toSigned((dHi >> sh) & elemMask) > toSigned((sHi >> sh) & elemMask)) rHi |= elemMask << sh;
			}
			this.setXmmU64(m.reg, 0, rLo);
			this.setXmmU64(m.reg, 1, rHi);
			return;
		}

		// PADD/PSUB packed integer: PADDQ (D4), PSUBB/W/D/Q (F8..FB), PADDB/W/D (FC..FE)
		if (op === 0xD4 || (op >= 0xF8 && op <= 0xFE)) {
			const [sLo, sHi] = this.readSse128(m, p);
			const dLo = this.getXmmU64(m.reg, 0);
			const dHi = this.getXmmU64(m.reg, 1);
			const isSub = op >= 0xF8 && op <= 0xFB;
			const elemBits =
				op === 0xF8 || op === 0xFC ? 8 :
				op === 0xF9 || op === 0xFD ? 16 :
				op === 0xFA || op === 0xFE ? 32 : 64;
			const elemMask = (1n << BigInt(elemBits)) - 1n;
			const lanes = 64 / elemBits;
			let rLo = 0n;
			let rHi = 0n;
			for (let i = 0; i < lanes; i++) {
				const sh = BigInt(i * elemBits);
				const a0 = (dLo >> sh) & elemMask;
				const b0 = (sLo >> sh) & elemMask;
				const a1 = (dHi >> sh) & elemMask;
				const b1 = (sHi >> sh) & elemMask;
				rLo |= ((isSub ? a0 - b0 : a0 + b0) & elemMask) << sh;
				rHi |= ((isSub ? a1 - b1 : a1 + b1) & elemMask) << sh;
			}
			this.setXmmU64(m.reg, 0, rLo);
			this.setXmmU64(m.reg, 1, rHi);
			return;
		}

		// PCMPEQB (74), PCMPEQW (75), PCMPEQD (76)
		if (op === 0x74 || op === 0x75 || op === 0x76) {
			const [sLo, sHi] = this.readSse128(m, p);
			const dLo = this.getXmmU64(m.reg, 0);
			const dHi = this.getXmmU64(m.reg, 1);
			const elemBits = op === 0x74 ? 8 : op === 0x75 ? 16 : 32;
			const elemMask = (1n << BigInt(elemBits)) - 1n;
			const lanes = 64 / elemBits;
			let rLo = 0n;
			let rHi = 0n;
			for (let i = 0; i < lanes; i++) {
				const sh = BigInt(i * elemBits);
				if (((dLo >> sh) & elemMask) === ((sLo >> sh) & elemMask)) rLo |= elemMask << sh;
				if (((dHi >> sh) & elemMask) === ((sHi >> sh) & elemMask)) rHi |= elemMask << sh;
			}
			this.setXmmU64(m.reg, 0, rLo);
			this.setXmmU64(m.reg, 1, rHi);
			return;
		}

		// MOVMSKPS / MOVMSKPD (0F 50), PMOVMSKB (66 0F D7)
		if (op === 0x50) {
			let mask = 0;
			const base = (m.rm & 15) * 16;
			if (p.p66) {
				if ((this.xmm[base + 7] & 0x80) !== 0) mask |= 1;
				if ((this.xmm[base + 15] & 0x80) !== 0) mask |= 2;
			} else {
				for (let i = 0; i < 4; i++) {
					if ((this.xmm[base + i * 4 + 3] & 0x80) !== 0) mask |= 1 << i;
				}
			}
			this.setReg32(m.reg, mask);
			return;
		}
		if (op === 0xD7) {
			let mask = 0;
			const base = (m.rm & 15) * 16;
			for (let i = 0; i < 16; i++) {
				if ((this.xmm[base + i] & 0x80) !== 0) mask |= 1 << i;
			}
			this.setReg32(m.reg, mask);
			return;
		}

		// MOVDQU (F3 0F 6F/7F) / MOVDQA (66 0F 6F/7F)
		if (op === 0x6F) {
			const [lo, hi] = this.readSse128(m, p);
			this.setXmmU64(m.reg, 0, lo);
			this.setXmmU64(m.reg, 1, hi);
			return;
		}
		if (op === 0x7F) {
			this.writeSse128(m, p, this.getXmmU64(m.reg, 0), this.getXmmU64(m.reg, 1));
			return;
		}

		// MOVD / MOVQ (66 0F 6E, 66 0F 7E, F3 0F 7E, 66 0F D6)
		if (op === 0x6E) {
			const sz = p.rexW ? 8 : 4;
			const v = this.readRm(m, sz, p);
			this.setXmmU64(m.reg, 0, v);
			this.setXmmU64(m.reg, 1, 0n);
			return;
		}
		if (op === 0x7E) {
			if (p.rep === 0xF3) {
				// MOVQ xmm, xmm/m64
				const v = m.isMem ? this.readV64(this.resolveAddr(m, p), 'read', this.cpl, m.isStack) : this.getXmmU64(m.rm, 0);
				this.setXmmU64(m.reg, 0, v);
				this.setXmmU64(m.reg, 1, 0n);
			} else {
				// MOVD / MOVQ r/m32/64, xmm
				const sz = p.rexW ? 8 : 4;
				const v = this.getXmmU64(m.reg, 0);
				this.writeRm(m, sz, sz === 4 ? (v & 0xFFFFFFFFn) : v, p);
			}
			return;
		}
		if (op === 0xD6) {
			// MOVQ xmm/m64, xmm
			const v = this.getXmmU64(m.reg, 0);
			if (m.isMem) {
				this.writeV64(this.resolveAddr(m, p), v, this.cpl, m.isStack);
			} else {
				this.setXmmU64(m.rm, 0, v);
				this.setXmmU64(m.rm, 1, 0n);
			}
			return;
		}

		// Bitwise: PXOR (EF), XORPS/PD (57), POR (EB), ORPS/PD (56), PAND (DB), ANDPS/PD (54), PANDN (DF), ANDNPS/PD (55)
		if (op === 0xEF || op === 0x57 || op === 0xEB || op === 0x56 || op === 0xDB || op === 0x54 || op === 0xDF || op === 0x55) {
			const [sLo, sHi] = this.readSse128(m, p);
			const dLo = this.getXmmU64(m.reg, 0);
			const dHi = this.getXmmU64(m.reg, 1);
			if (op === 0xEF || op === 0x57) {
				this.setXmmU64(m.reg, 0, dLo ^ sLo);
				this.setXmmU64(m.reg, 1, dHi ^ sHi);
			} else if (op === 0xEB || op === 0x56) {
				this.setXmmU64(m.reg, 0, dLo | sLo);
				this.setXmmU64(m.reg, 1, dHi | sHi);
			} else if (op === 0xDB || op === 0x54) {
				this.setXmmU64(m.reg, 0, dLo & sLo);
				this.setXmmU64(m.reg, 1, dHi & sHi);
			} else {
				this.setXmmU64(m.reg, 0, (~dLo) & sLo);
				this.setXmmU64(m.reg, 1, (~dHi) & sHi);
			}
			return;
		}

		// Scalar & packed FP arithmetic: ADD(58), MUL(59), SUB(5C), MIN(5D), DIV(5E), MAX(5F), SQRT(51), RSQRT(52), RCP(53)
		if (op === 0x58 || op === 0x59 || op === 0x5C || op === 0x5D || op === 0x5E || op === 0x5F || op === 0x51 || op === 0x52 || op === 0x53) {
			const fn = (a: number, b: number): number => {
				if (op === 0x58) return a + b;
				if (op === 0x59) return a * b;
				if (op === 0x5C) return a - b;
				if (op === 0x5D) return a < b ? a : b;
				if (op === 0x5E) return a / b;
				if (op === 0x5F) return a > b ? a : b;
				if (op === 0x52) return 1.0 / Math.sqrt(b);
				if (op === 0x53) return 1.0 / b;
				return Math.sqrt(b);
			};
			if (p.rep === 0xF3) {
				const a = this.getXmmF32(m.reg, 0);
				const b = this.readSseF32(m, p);
				this.setXmmF32(m.reg, 0, fn(a, b));
			} else if (p.rep === 0xF2) {
				const a = this.getXmmF64(m.reg, 0);
				const b = this.readSseF64(m, p);
				this.setXmmF64(m.reg, 0, fn(a, b));
			} else if (p.p66) {
				const [sLo, sHi] = this.readSse128(m, p);
				const tmp = new DataView(new ArrayBuffer(16));
				tmp.setBigUint64(0, sLo, true);
				tmp.setBigUint64(8, sHi, true);
				this.setXmmF64(m.reg, 0, fn(this.getXmmF64(m.reg, 0), tmp.getFloat64(0, true)));
				this.setXmmF64(m.reg, 1, fn(this.getXmmF64(m.reg, 1), tmp.getFloat64(8, true)));
			} else {
				const [sLo, sHi] = this.readSse128(m, p);
				const tmp = new DataView(new ArrayBuffer(16));
				tmp.setBigUint64(0, sLo, true);
				tmp.setBigUint64(8, sHi, true);
				for (let lane = 0 as 0 | 1 | 2 | 3; lane < 4; lane = (lane + 1) as 0 | 1 | 2 | 3) {
					this.setXmmF32(m.reg, lane, fn(this.getXmmF32(m.reg, lane), tmp.getFloat32(lane * 4, true)));
				}
			}
			return;
		}

		// UCOMISS / UCOMISD / COMISS / COMISD (0F 2E / 0F 2F)
		if (op === 0x2E || op === 0x2F) {
			const a = p.p66 ? this.getXmmF64(m.reg, 0) : this.getXmmF32(m.reg, 0);
			const b = p.p66 ? this.readSseF64(m, p) : this.readSseF32(m, p);
			this.setFlag(FLAG_OF, false);
			this.setFlag(FLAG_SF, false);
			this.setFlag(FLAG_AF, false);
			if (Number.isNaN(a) || Number.isNaN(b)) {
				this.setFlag(FLAG_ZF, true);
				this.setFlag(FLAG_PF, true);
				this.setFlag(FLAG_CF, true);
			} else if (a > b) {
				this.setFlag(FLAG_ZF, false);
				this.setFlag(FLAG_PF, false);
				this.setFlag(FLAG_CF, false);
			} else if (a < b) {
				this.setFlag(FLAG_ZF, false);
				this.setFlag(FLAG_PF, false);
				this.setFlag(FLAG_CF, true);
			} else {
				this.setFlag(FLAG_ZF, true);
				this.setFlag(FLAG_PF, false);
				this.setFlag(FLAG_CF, false);
			}
			return;
		}

		// CVTSI2SS (F3 0F 2A) / CVTSI2SD (F2 0F 2A)
		if (op === 0x2A) {
			const sz = p.rexW ? 8 : 4;
			const iv = Number(signExtend(this.readRm(m, sz, p), sz));
			if (p.rep === 0xF2) this.setXmmF64(m.reg, 0, iv);
			else this.setXmmF32(m.reg, 0, iv);
			return;
		}

		// CVTTSS2SI / CVTTSD2SI (2C) / CVTSS2SI / CVTSD2SI (2D)
		if (op === 0x2C || op === 0x2D) {
			const sz = p.rexW ? 8 : 4;
			const fv = p.rep === 0xF2 ? this.readSseF64(m, p) : this.readSseF32(m, p);
			const iv = op === 0x2C ? Math.trunc(fv) : Math.round(fv);
			const bi = Number.isFinite(iv) ? BigInt(iv) : (sz === 8 ? SIGN64 : 0x80000000n);
			this.setReg(m.reg, sz, bi & sizeMask(sz), p.hasRex);
			return;
		}

		// CVTSS2SD (F3 0F 5A) / CVTSD2SS (F2 0F 5A) / CVTPD2PS (66 0F 5A) / CVTPS2PD (0F 5A)
		if (op === 0x5A) {
			if (p.rep === 0xF3) this.setXmmF64(m.reg, 0, this.readSseF32(m, p));
			else if (p.rep === 0xF2) this.setXmmF32(m.reg, 0, this.readSseF64(m, p));
			else if (p.p66) {
				const [sLo, sHi] = this.readSse128(m, p);
				const tmp = new DataView(new ArrayBuffer(16));
				tmp.setBigUint64(0, sLo, true); tmp.setBigUint64(8, sHi, true);
				this.setXmmF32(m.reg, 0, tmp.getFloat64(0, true));
				this.setXmmF32(m.reg, 1, tmp.getFloat64(8, true));
				this.setXmmU64(m.reg, 1, 0n);
			} else {
				const lo = m.isMem ? this.readV64(this.resolveAddr(m, p), 'read', this.cpl, m.isStack) : this.getXmmU64(m.rm, 0);
				const tmp = new DataView(new ArrayBuffer(8));
				tmp.setBigUint64(0, lo, true);
				this.setXmmF64(m.reg, 0, tmp.getFloat32(0, true));
				this.setXmmF64(m.reg, 1, tmp.getFloat32(4, true));
			}
			return;
		}

		// CVTDQ2PS (0F 5B) / CVTPS2DQ (66 0F 5B) / CVTTPS2DQ (F3 0F 5B)
		if (op === 0x5B) {
			const [sLo, sHi] = this.readSse128(m, p);
			const sDv = new DataView(new ArrayBuffer(16));
			sDv.setBigUint64(0, sLo, true); sDv.setBigUint64(8, sHi, true);
			const dDv = new DataView(new ArrayBuffer(16));
			for (let i = 0; i < 4; i++) {
				if (p.rep === 0xF3) {
					const t = Math.trunc(sDv.getFloat32(i * 4, true));
					dDv.setInt32(i * 4, (!Number.isFinite(t) || t < -2147483648 || t > 2147483647) ? -2147483648 : (t | 0), true);
				} else if (p.p66) {
					const r = Math.round(sDv.getFloat32(i * 4, true));
					dDv.setInt32(i * 4, (!Number.isFinite(r) || r < -2147483648 || r > 2147483647) ? -2147483648 : (r | 0), true);
				} else {
					dDv.setFloat32(i * 4, sDv.getInt32(i * 4, true), true);
				}
			}
			this.setXmmU64(m.reg, 0, dDv.getBigUint64(0, true));
			this.setXmmU64(m.reg, 1, dDv.getBigUint64(8, true));
			return;
		}

		// CVTTPD2DQ (66 0F E6) / CVTDQ2PD (F3 0F E6) / CVTPD2DQ (F2 0F E6)
		if (op === 0xE6) {
			if (p.rep === 0xF3) {
				const lo = m.isMem ? this.readV64(this.resolveAddr(m, p), 'read', this.cpl, m.isStack) : this.getXmmU64(m.rm, 0);
				const tmp = new DataView(new ArrayBuffer(8));
				tmp.setBigUint64(0, lo, true);
				this.setXmmF64(m.reg, 0, tmp.getInt32(0, true));
				this.setXmmF64(m.reg, 1, tmp.getInt32(4, true));
			} else {
				const [sLo, sHi] = this.readSse128(m, p);
				const sDv = new DataView(new ArrayBuffer(16));
				sDv.setBigUint64(0, sLo, true); sDv.setBigUint64(8, sHi, true);
				const dDv = new DataView(new ArrayBuffer(16));
				for (let i = 0; i < 2; i++) {
					const v = sDv.getFloat64(i * 8, true);
					const n = p.rep === 0xF2 ? Math.round(v) : Math.trunc(v);
					dDv.setInt32(i * 4, (!Number.isFinite(n) || n < -2147483648 || n > 2147483647) ? -2147483648 : (n | 0), true);
				}
				this.setXmmU64(m.reg, 0, dDv.getBigUint64(0, true));
				this.setXmmU64(m.reg, 1, 0n);
			}
			return;
		}

		// LDDQU (F2 0F F0)
		if (op === 0xF0) {
			const [sLo, sHi] = this.readSse128(m, p);
			this.setXmmU64(m.reg, 0, sLo);
			this.setXmmU64(m.reg, 1, sHi);
			return;
		}

		// CMPPS / CMPPD / CMPSS / CMPSD (0F C2 imm8)
		if (op === 0xC2) {
			const pred = this.fetchU8() & 7;
			const cmp = (a: number, b: number): boolean => {
				switch (pred) {
					case 0: return a === b;
					case 1: return a < b;
					case 2: return a <= b;
					case 3: return Number.isNaN(a) || Number.isNaN(b);
					case 4: return !(a === b);
					case 5: return !(a < b);
					case 6: return !(a <= b);
					case 7: return !Number.isNaN(a) && !Number.isNaN(b);
					default: return false;
				}
			};
			if (p.rep === 0xF3) {
				const ok = cmp(this.getXmmF32(m.reg, 0), this.readSseF32(m, p));
				const dLo = this.getXmmU64(m.reg, 0);
				this.setXmmU64(m.reg, 0, (dLo & 0xFFFFFFFF00000000n) | (ok ? 0xFFFFFFFFn : 0n));
			} else if (p.rep === 0xF2) {
				const ok = cmp(this.getXmmF64(m.reg, 0), this.readSseF64(m, p));
				this.setXmmU64(m.reg, 0, ok ? MASK64 : 0n);
			} else if (p.p66) {
				const [sLo, sHi] = this.readSse128(m, p);
				const sDv = new DataView(new ArrayBuffer(16));
				sDv.setBigUint64(0, sLo, true); sDv.setBigUint64(8, sHi, true);
				this.setXmmU64(m.reg, 0, cmp(this.getXmmF64(m.reg, 0), sDv.getFloat64(0, true)) ? MASK64 : 0n);
				this.setXmmU64(m.reg, 1, cmp(this.getXmmF64(m.reg, 1), sDv.getFloat64(8, true)) ? MASK64 : 0n);
			} else {
				const [sLo, sHi] = this.readSse128(m, p);
				const sDv = new DataView(new ArrayBuffer(16));
				sDv.setBigUint64(0, sLo, true); sDv.setBigUint64(8, sHi, true);
				const dDv = new DataView(new ArrayBuffer(16));
				for (let i = 0; i < 4; i++) {
					dDv.setUint32(i * 4, cmp(this.getXmmF32(m.reg, i as 0 | 1 | 2 | 3), sDv.getFloat32(i * 4, true)) ? 0xFFFFFFFF : 0, true);
				}
				this.setXmmU64(m.reg, 0, dDv.getBigUint64(0, true));
				this.setXmmU64(m.reg, 1, dDv.getBigUint64(8, true));
			}
			return;
		}

		// PINSRW (66 0F C4) / PEXTRW (66 0F C5)
		if (op === 0xC4) {
			const imm = this.fetchU8() & 7;
			const val = Number(this.readRm(m, 2, p)) & 0xFFFF;
			const dDv = new DataView(new ArrayBuffer(16));
			dDv.setBigUint64(0, this.getXmmU64(m.reg, 0), true);
			dDv.setBigUint64(8, this.getXmmU64(m.reg, 1), true);
			dDv.setUint16(imm * 2, val, true);
			this.setXmmU64(m.reg, 0, dDv.getBigUint64(0, true));
			this.setXmmU64(m.reg, 1, dDv.getBigUint64(8, true));
			return;
		}
		if (op === 0xC5) {
			const imm = this.fetchU8() & 7;
			const sDv = new DataView(new ArrayBuffer(16));
			sDv.setBigUint64(0, this.getXmmU64(m.rm, 0), true);
			sDv.setBigUint64(8, this.getXmmU64(m.rm, 1), true);
			this.setReg(m.reg, 4, BigInt(sDv.getUint16(imm * 2, true)), p.hasRex);
			return;
		}

		// SSE3 HADDPS/HADDPD (7C), HSUBPS/HSUBPD (7D), ADDSUBPS/ADDSUBPD (D0)
		if (op === 0x7C || op === 0x7D || op === 0xD0) {
			const [sLo, sHi] = this.readSse128(m, p);
			const sDv = new DataView(new ArrayBuffer(16));
			sDv.setBigUint64(0, sLo, true); sDv.setBigUint64(8, sHi, true);
			if (p.rep === 0xF2) {
				const a0 = this.getXmmF32(m.reg, 0), a1 = this.getXmmF32(m.reg, 1);
				const a2 = this.getXmmF32(m.reg, 2), a3 = this.getXmmF32(m.reg, 3);
				const b0 = sDv.getFloat32(0, true), b1 = sDv.getFloat32(4, true);
				const b2 = sDv.getFloat32(8, true), b3 = sDv.getFloat32(12, true);
				if (op === 0x7C) {
					this.setXmmF32(m.reg, 0, a0 + a1); this.setXmmF32(m.reg, 1, a2 + a3);
					this.setXmmF32(m.reg, 2, b0 + b1); this.setXmmF32(m.reg, 3, b2 + b3);
				} else if (op === 0x7D) {
					this.setXmmF32(m.reg, 0, a0 - a1); this.setXmmF32(m.reg, 1, a2 - a3);
					this.setXmmF32(m.reg, 2, b0 - b1); this.setXmmF32(m.reg, 3, b2 - b3);
				} else {
					this.setXmmF32(m.reg, 0, a0 - b0); this.setXmmF32(m.reg, 1, a1 + b1);
					this.setXmmF32(m.reg, 2, a2 - b2); this.setXmmF32(m.reg, 3, a3 + b3);
				}
			} else {
				const a0 = this.getXmmF64(m.reg, 0), a1 = this.getXmmF64(m.reg, 1);
				const b0 = sDv.getFloat64(0, true), b1 = sDv.getFloat64(8, true);
				if (op === 0x7C) {
					this.setXmmF64(m.reg, 0, a0 + a1); this.setXmmF64(m.reg, 1, b0 + b1);
				} else if (op === 0x7D) {
					this.setXmmF64(m.reg, 0, a0 - a1); this.setXmmF64(m.reg, 1, b0 - b1);
				} else {
					this.setXmmF64(m.reg, 0, a0 - b0); this.setXmmF64(m.reg, 1, a1 + b1);
				}
			}
			return;
		}

		// MASKMOVDQU (66 0F F7)
		if (op === 0xF7) {
			const sDv = new DataView(new ArrayBuffer(16));
			sDv.setBigUint64(0, this.getXmmU64(m.reg, 0), true);
			sDv.setBigUint64(8, this.getXmmU64(m.reg, 1), true);
			const mDv = new DataView(new ArrayBuffer(16));
			mDv.setBigUint64(0, this.getXmmU64(m.rm, 0), true);
			mDv.setBigUint64(8, this.getXmmU64(m.rm, 1), true);
			const base = this.getReg64(REG_RDI);
			for (let i = 0; i < 16; i++) {
				if ((mDv.getUint8(i) & 0x80) !== 0) this.writeV8(base + BigInt(i), sDv.getUint8(i));
			}
			return;
		}

		// Packed SSE2 integer ops: PACK*(63/67/6B), PMUL*(D5/E4/E5/F4/F5), PSADBW(F6),
		// saturating PADD/PSUB(D8/D9/DC/DD/E8/E9/EC/ED), PMIN/PMAX(DA/DE/EA/EE), PAVG(E0/E3)
		if (
			op === 0x63 || op === 0x67 || op === 0x6B ||
			op === 0xD5 || op === 0xD8 || op === 0xD9 || op === 0xDA || op === 0xDC || op === 0xDD || op === 0xDE ||
			op === 0xE0 || op === 0xE3 || op === 0xE4 || op === 0xE5 || op === 0xE8 || op === 0xE9 || op === 0xEA ||
			op === 0xEC || op === 0xED || op === 0xEE || op === 0xF4 || op === 0xF5 || op === 0xF6
		) {
			const [sLo, sHi] = this.readSse128(m, p);
			const dDv = new DataView(new ArrayBuffer(16));
			dDv.setBigUint64(0, this.getXmmU64(m.reg, 0), true);
			dDv.setBigUint64(8, this.getXmmU64(m.reg, 1), true);
			const sDv = new DataView(new ArrayBuffer(16));
			sDv.setBigUint64(0, sLo, true); sDv.setBigUint64(8, sHi, true);
			const oDv = new DataView(new ArrayBuffer(16));
			const cI8 = (v: number): number => (v < -128 ? -128 : v > 127 ? 127 : v);
			const cU8 = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : v);
			const cI16 = (v: number): number => (v < -32768 ? -32768 : v > 32767 ? 32767 : v);
			const cU16 = (v: number): number => (v < 0 ? 0 : v > 65535 ? 65535 : v);

			if (op === 0x63) {
				for (let i = 0; i < 8; i++) oDv.setInt8(i, cI8(dDv.getInt16(i * 2, true)));
				for (let i = 0; i < 8; i++) oDv.setInt8(8 + i, cI8(sDv.getInt16(i * 2, true)));
			} else if (op === 0x67) {
				for (let i = 0; i < 8; i++) oDv.setUint8(i, cU8(dDv.getInt16(i * 2, true)));
				for (let i = 0; i < 8; i++) oDv.setUint8(8 + i, cU8(sDv.getInt16(i * 2, true)));
			} else if (op === 0x6B) {
				for (let i = 0; i < 4; i++) oDv.setInt16(i * 2, cI16(dDv.getInt32(i * 4, true)), true);
				for (let i = 0; i < 4; i++) oDv.setInt16(8 + i * 2, cI16(sDv.getInt32(i * 4, true)), true);
			} else if (op === 0xD5) {
				for (let i = 0; i < 8; i++) oDv.setUint16(i * 2, (dDv.getInt16(i * 2, true) * sDv.getInt16(i * 2, true)) & 0xFFFF, true);
			} else if (op === 0xE4) {
				for (let i = 0; i < 8; i++) oDv.setUint16(i * 2, ((dDv.getUint16(i * 2, true) * sDv.getUint16(i * 2, true)) >>> 16) & 0xFFFF, true);
			} else if (op === 0xE5) {
				for (let i = 0; i < 8; i++) oDv.setUint16(i * 2, ((dDv.getInt16(i * 2, true) * sDv.getInt16(i * 2, true)) >> 16) & 0xFFFF, true);
			} else if (op === 0xF4) {
				for (let q = 0; q < 2; q++) oDv.setBigUint64(q * 8, BigInt(dDv.getUint32(q * 8, true)) * BigInt(sDv.getUint32(q * 8, true)), true);
			} else if (op === 0xF5) {
				for (let i = 0; i < 4; i++) {
					const p0 = dDv.getInt16(i * 4, true) * sDv.getInt16(i * 4, true);
					const p1 = dDv.getInt16(i * 4 + 2, true) * sDv.getInt16(i * 4 + 2, true);
					oDv.setInt32(i * 4, (p0 + p1) | 0, true);
				}
			} else if (op === 0xF6) {
				let s0 = 0, s1 = 0;
				for (let i = 0; i < 8; i++) s0 += Math.abs(dDv.getUint8(i) - sDv.getUint8(i));
				for (let i = 8; i < 16; i++) s1 += Math.abs(dDv.getUint8(i) - sDv.getUint8(i));
				oDv.setUint16(0, s0 & 0xFFFF, true); oDv.setUint16(8, s1 & 0xFFFF, true);
			} else if (op === 0xD8) { for (let i = 0; i < 16; i++) oDv.setUint8(i, cU8(dDv.getUint8(i) - sDv.getUint8(i))); }
			else if (op === 0xD9) { for (let i = 0; i < 8; i++) oDv.setUint16(i * 2, cU16(dDv.getUint16(i * 2, true) - sDv.getUint16(i * 2, true)), true); }
			else if (op === 0xDC) { for (let i = 0; i < 16; i++) oDv.setUint8(i, cU8(dDv.getUint8(i) + sDv.getUint8(i))); }
			else if (op === 0xDD) { for (let i = 0; i < 8; i++) oDv.setUint16(i * 2, cU16(dDv.getUint16(i * 2, true) + sDv.getUint16(i * 2, true)), true); }
			else if (op === 0xE8) { for (let i = 0; i < 16; i++) oDv.setInt8(i, cI8(dDv.getInt8(i) - sDv.getInt8(i))); }
			else if (op === 0xE9) { for (let i = 0; i < 8; i++) oDv.setInt16(i * 2, cI16(dDv.getInt16(i * 2, true) - sDv.getInt16(i * 2, true)), true); }
			else if (op === 0xEC) { for (let i = 0; i < 16; i++) oDv.setInt8(i, cI8(dDv.getInt8(i) + sDv.getInt8(i))); }
			else if (op === 0xED) { for (let i = 0; i < 8; i++) oDv.setInt16(i * 2, cI16(dDv.getInt16(i * 2, true) + sDv.getInt16(i * 2, true)), true); }
			else if (op === 0xDA) { for (let i = 0; i < 16; i++) oDv.setUint8(i, Math.min(dDv.getUint8(i), sDv.getUint8(i))); }
			else if (op === 0xDE) { for (let i = 0; i < 16; i++) oDv.setUint8(i, Math.max(dDv.getUint8(i), sDv.getUint8(i))); }
			else if (op === 0xEA) { for (let i = 0; i < 8; i++) oDv.setInt16(i * 2, Math.min(dDv.getInt16(i * 2, true), sDv.getInt16(i * 2, true)), true); }
			else if (op === 0xEE) { for (let i = 0; i < 8; i++) oDv.setInt16(i * 2, Math.max(dDv.getInt16(i * 2, true), sDv.getInt16(i * 2, true)), true); }
			else if (op === 0xE0) { for (let i = 0; i < 16; i++) oDv.setUint8(i, (dDv.getUint8(i) + sDv.getUint8(i) + 1) >>> 1); }
			else if (op === 0xE3) { for (let i = 0; i < 8; i++) oDv.setUint16(i * 2, (dDv.getUint16(i * 2, true) + sDv.getUint16(i * 2, true) + 1) >>> 1, true); }
			this.setXmmU64(m.reg, 0, oDv.getBigUint64(0, true));
			this.setXmmU64(m.reg, 1, oDv.getBigUint64(8, true));
			return;
		}

		// PSRLW/D/Q (66 0F D1/D2/D3), PSRAW/D (66 0F E1/E2), PSLLW/D/Q (66 0F F1/F2/F3)
		if (
			op === 0xD1 || op === 0xD2 || op === 0xD3 ||
			op === 0xE1 || op === 0xE2 ||
			op === 0xF1 || op === 0xF2 || op === 0xF3
		) {
			const [sLo] = this.readSse128(m, p);
			const dLo = this.getXmmU64(m.reg, 0);
			const dHi = this.getXmmU64(m.reg, 1);
			const dstBuf = new DataView(new ArrayBuffer(16));
			dstBuf.setBigUint64(0, dLo, true);
			dstBuf.setBigUint64(8, dHi, true);
			if (op === 0xD1 || op === 0xE1 || op === 0xF1) {
				const cnt = sLo >= 16n ? 16 : Number(sLo);
				for (let i = 0; i < 8; i++) {
					if (op === 0xD1) {
						dstBuf.setUint16(i * 2, cnt >= 16 ? 0 : (dstBuf.getUint16(i * 2, true) >>> cnt), true);
					} else if (op === 0xE1) {
						dstBuf.setInt16(i * 2, dstBuf.getInt16(i * 2, true) >> Math.min(cnt, 15), true);
					} else {
						dstBuf.setUint16(i * 2, cnt >= 16 ? 0 : ((dstBuf.getUint16(i * 2, true) << cnt) & 0xFFFF), true);
					}
				}
			} else if (op === 0xD2 || op === 0xE2 || op === 0xF2) {
				const cnt = sLo >= 32n ? 32 : Number(sLo);
				for (let i = 0; i < 4; i++) {
					if (op === 0xD2) {
						dstBuf.setUint32(i * 4, cnt >= 32 ? 0 : (dstBuf.getUint32(i * 4, true) >>> cnt), true);
					} else if (op === 0xE2) {
						dstBuf.setInt32(i * 4, dstBuf.getInt32(i * 4, true) >> Math.min(cnt, 31), true);
					} else {
						dstBuf.setUint32(i * 4, cnt >= 32 ? 0 : ((dstBuf.getUint32(i * 4, true) << cnt) >>> 0), true);
					}
				}
			} else {
				const cnt = sLo >= 64n ? 64n : sLo;
				for (let i = 0; i < 2; i++) {
					const v = dstBuf.getBigUint64(i * 8, true);
					const res = cnt >= 64n ? 0n : (op === 0xD3 ? (v >> cnt) : ((v << cnt) & MASK64));
					dstBuf.setBigUint64(i * 8, res, true);
				}
			}
			this.setXmmU64(m.reg, 0, dstBuf.getBigUint64(0, true));
			this.setXmmU64(m.reg, 1, dstBuf.getBigUint64(8, true));
			return;
		}

		throw new X64Fault(VEC_UD, undefined, undefined, `Unsupported SSE opcode 0F ${op.toString(16)}`);
	}

	// legacy SSE forms whose lanes live in the shared VEX executor (vexExec.ts)
	private execLegacySse(map: number, op: number, p: DecodedPrefixes): void {
		this.syncRipFromFetch();
		this.vexPrefixes = { ...p };
		const pfx = p.rep === 0xF3 ? 2 : p.rep === 0xF2 ? 3 : p.p66 ? 1 : 0;
		const rex = (p.rexW ? 8 : 0) | (p.rexR ? 4 : 0) | (p.rexX ? 2 : 0) | (p.rexB ? 1 : 0);
		legacyExecute(this.vexHost ??= this.makeVexHost(), map, op, pfx, rex);
	}

	private execThreeByte38(p: DecodedPrefixes): void {
		const op3 = this.fetchU8();
		// SSSE3, SSE4.1, SSE4.2 vector forms, SHA and AES-NI (and the MMX forms of SSSE3)
		if (legacyClaims(2, op3, p.rep === 0xF3 ? 2 : p.rep === 0xF2 ? 3 : p.p66 ? 1 : 0)) {
			this.execLegacySse(2, op3, p);
			return;
		}
		if (op3 === 0xF6) {
			this.execAdx(p);
			return;
		}
		if (op3 === 0x82) {
			this.execInvpcid(p);
			return;
		}
		const m = this.decodeModRm(p);
		if (op3 === 0xF0 || op3 === 0xF1) {
			if (p.rep === 0xF2) { // CRC32
				const sz = op3 === 0xF0 ? 1 : (p.rexW ? 8 : p.p66 ? 2 : 4);
				let crc = this.getReg32(m.reg) >>> 0;
				const v = this.readRm(m, sz, p);
				for (let b = 0; b < sz; b++) {
					crc = (crc ^ Number((v >> BigInt(b * 8)) & 0xFFn)) >>> 0;
					for (let k = 0; k < 8; k++) crc = (crc & 1) !== 0 ? ((crc >>> 1) ^ 0x82F63B78) >>> 0 : (crc >>> 1);
				}
				this.setReg(m.reg, p.rexW ? 8 : 4, BigInt(crc), p.hasRex);
				return;
			}
			// MOVBE
			const sz = p.rexW ? 8 : p.p66 ? 2 : 4;
			const swap = (val: bigint, bytes: number): bigint => {
				let out = 0n;
				for (let i = 0; i < bytes; i++) out = (out << 8n) | ((val >> BigInt(i * 8)) & 0xFFn);
				return out;
			};
			if (op3 === 0xF0) this.setReg(m.reg, sz, swap(this.readRm(m, sz, p), sz), p.hasRex);
			else this.writeRm(m, sz, swap(this.getReg(m.reg, sz, p.hasRex), sz), p);
			return;
		}

		const [sLo, sHi] = this.readSse128(m, p);
		const dDv = new DataView(new ArrayBuffer(16));
		dDv.setBigUint64(0, this.getXmmU64(m.reg, 0), true);
		dDv.setBigUint64(8, this.getXmmU64(m.reg, 1), true);
		const sDv = new DataView(new ArrayBuffer(16));
		sDv.setBigUint64(0, sLo, true); sDv.setBigUint64(8, sHi, true);
		const oDv = new DataView(new ArrayBuffer(16));
		const cI16 = (v: number): number => (v < -32768 ? -32768 : v > 32767 ? 32767 : v);
		const cU16 = (v: number): number => (v < 0 ? 0 : v > 65535 ? 65535 : v);

		switch (op3) {
			case 0x00: // PSHUFB
				for (let i = 0; i < 16; i++) { const c = sDv.getUint8(i); oDv.setUint8(i, (c & 0x80) !== 0 ? 0 : dDv.getUint8(c & 0x0F)); }
				break;
			case 0x01: // PHADDW
				for (let i = 0; i < 4; i++) oDv.setUint16(i * 2, (dDv.getInt16(i * 4, true) + dDv.getInt16(i * 4 + 2, true)) & 0xFFFF, true);
				for (let i = 0; i < 4; i++) oDv.setUint16(8 + i * 2, (sDv.getInt16(i * 4, true) + sDv.getInt16(i * 4 + 2, true)) & 0xFFFF, true);
				break;
			case 0x02: // PHADDD
				oDv.setInt32(0, (dDv.getInt32(0, true) + dDv.getInt32(4, true)) | 0, true);
				oDv.setInt32(4, (dDv.getInt32(8, true) + dDv.getInt32(12, true)) | 0, true);
				oDv.setInt32(8, (sDv.getInt32(0, true) + sDv.getInt32(4, true)) | 0, true);
				oDv.setInt32(12, (sDv.getInt32(8, true) + sDv.getInt32(12, true)) | 0, true);
				break;
			case 0x03: // PHADDSW
				for (let i = 0; i < 4; i++) oDv.setInt16(i * 2, cI16(dDv.getInt16(i * 4, true) + dDv.getInt16(i * 4 + 2, true)), true);
				for (let i = 0; i < 4; i++) oDv.setInt16(8 + i * 2, cI16(sDv.getInt16(i * 4, true) + sDv.getInt16(i * 4 + 2, true)), true);
				break;
			case 0x04: // PMADDUBSW
				for (let i = 0; i < 8; i++) oDv.setInt16(i * 2, cI16(dDv.getUint8(i * 2) * sDv.getInt8(i * 2) + dDv.getUint8(i * 2 + 1) * sDv.getInt8(i * 2 + 1)), true);
				break;
			case 0x05: // PHSUBW
				for (let i = 0; i < 4; i++) oDv.setUint16(i * 2, (dDv.getInt16(i * 4, true) - dDv.getInt16(i * 4 + 2, true)) & 0xFFFF, true);
				for (let i = 0; i < 4; i++) oDv.setUint16(8 + i * 2, (sDv.getInt16(i * 4, true) - sDv.getInt16(i * 4 + 2, true)) & 0xFFFF, true);
				break;
			case 0x06: // PHSUBD
				oDv.setInt32(0, (dDv.getInt32(0, true) - dDv.getInt32(4, true)) | 0, true);
				oDv.setInt32(4, (dDv.getInt32(8, true) - dDv.getInt32(12, true)) | 0, true);
				oDv.setInt32(8, (sDv.getInt32(0, true) - sDv.getInt32(4, true)) | 0, true);
				oDv.setInt32(12, (sDv.getInt32(8, true) - sDv.getInt32(12, true)) | 0, true);
				break;
			case 0x07: // PHSUBSW
				for (let i = 0; i < 4; i++) oDv.setInt16(i * 2, cI16(dDv.getInt16(i * 4, true) - dDv.getInt16(i * 4 + 2, true)), true);
				for (let i = 0; i < 4; i++) oDv.setInt16(8 + i * 2, cI16(sDv.getInt16(i * 4, true) - sDv.getInt16(i * 4 + 2, true)), true);
				break;
			case 0x08: // PSIGNB
				for (let i = 0; i < 16; i++) { const s = sDv.getInt8(i); oDv.setInt8(i, s < 0 ? -dDv.getInt8(i) : s === 0 ? 0 : dDv.getInt8(i)); }
				break;
			case 0x09: // PSIGNW
				for (let i = 0; i < 8; i++) { const s = sDv.getInt16(i * 2, true); oDv.setInt16(i * 2, s < 0 ? -dDv.getInt16(i * 2, true) : s === 0 ? 0 : dDv.getInt16(i * 2, true), true); }
				break;
			case 0x0A: // PSIGND
				for (let i = 0; i < 4; i++) { const s = sDv.getInt32(i * 4, true); oDv.setInt32(i * 4, s < 0 ? ((-dDv.getInt32(i * 4, true)) | 0) : s === 0 ? 0 : dDv.getInt32(i * 4, true), true); }
				break;
			case 0x0B: // PMULHRSW
				for (let i = 0; i < 8; i++) oDv.setUint16(i * 2, (((dDv.getInt16(i * 2, true) * sDv.getInt16(i * 2, true)) >> 14) + 1) >> 1, true);
				break;
			case 0x10: { // PBLENDVB
				const mDv = new DataView(new ArrayBuffer(16));
				mDv.setBigUint64(0, this.getXmmU64(0, 0), true); mDv.setBigUint64(8, this.getXmmU64(0, 1), true);
				for (let i = 0; i < 16; i++) oDv.setUint8(i, (mDv.getUint8(i) & 0x80) !== 0 ? sDv.getUint8(i) : dDv.getUint8(i));
				break;
			}
			case 0x14: { // BLENDVPS
				const mDv = new DataView(new ArrayBuffer(16));
				mDv.setBigUint64(0, this.getXmmU64(0, 0), true); mDv.setBigUint64(8, this.getXmmU64(0, 1), true);
				for (let i = 0; i < 4; i++) oDv.setUint32(i * 4, (mDv.getUint32(i * 4, true) & 0x80000000) !== 0 ? sDv.getUint32(i * 4, true) : dDv.getUint32(i * 4, true), true);
				break;
			}
			case 0x15: { // BLENDVPD
				const mLo = this.getXmmU64(0, 0), mHi = this.getXmmU64(0, 1);
				oDv.setBigUint64(0, (mLo & SIGN64) !== 0n ? sLo : dDv.getBigUint64(0, true), true);
				oDv.setBigUint64(8, (mHi & SIGN64) !== 0n ? sHi : dDv.getBigUint64(8, true), true);
				break;
			}
			case 0x17: { // PTEST
				const dLo = this.getXmmU64(m.reg, 0), dHi = this.getXmmU64(m.reg, 1);
				this.setFlag(FLAG_ZF, ((dLo & sLo) | (dHi & sHi)) === 0n);
				this.setFlag(FLAG_CF, (((~dLo) & sLo) | ((~dHi) & sHi)) === 0n);
				this.setFlag(FLAG_OF, false); this.setFlag(FLAG_SF, false); this.setFlag(FLAG_PF, false); this.setFlag(FLAG_AF, false);
				return;
			}
			case 0x1C: for (let i = 0; i < 16; i++) oDv.setUint8(i, Math.abs(sDv.getInt8(i)) & 0xFF); break;
			case 0x1D: for (let i = 0; i < 8; i++) oDv.setUint16(i * 2, Math.abs(sDv.getInt16(i * 2, true)) & 0xFFFF, true); break;
			case 0x1E: for (let i = 0; i < 4; i++) oDv.setUint32(i * 4, Math.abs(sDv.getInt32(i * 4, true)) >>> 0, true); break;
			case 0x20: for (let i = 0; i < 8; i++) oDv.setInt16(i * 2, sDv.getInt8(i), true); break;
			case 0x21: for (let i = 0; i < 4; i++) oDv.setInt32(i * 4, sDv.getInt8(i), true); break;
			case 0x22: for (let i = 0; i < 2; i++) oDv.setBigInt64(i * 8, BigInt(sDv.getInt8(i)), true); break;
			case 0x23: for (let i = 0; i < 4; i++) oDv.setInt32(i * 4, sDv.getInt16(i * 2, true), true); break;
			case 0x24: for (let i = 0; i < 2; i++) oDv.setBigInt64(i * 8, BigInt(sDv.getInt16(i * 2, true)), true); break;
			case 0x25: for (let i = 0; i < 2; i++) oDv.setBigInt64(i * 8, BigInt(sDv.getInt32(i * 4, true)), true); break;
			case 0x28: for (let q = 0; q < 2; q++) oDv.setBigInt64(q * 8, BigInt(dDv.getInt32(q * 8, true)) * BigInt(sDv.getInt32(q * 8, true)), true); break;
			case 0x29:
				oDv.setBigUint64(0, dDv.getBigUint64(0, true) === sLo ? MASK64 : 0n, true);
				oDv.setBigUint64(8, dDv.getBigUint64(8, true) === sHi ? MASK64 : 0n, true);
				break;
			case 0x2A: oDv.setBigUint64(0, sLo, true); oDv.setBigUint64(8, sHi, true); break;
			case 0x2B:
				for (let i = 0; i < 4; i++) oDv.setUint16(i * 2, cU16(dDv.getInt32(i * 4, true)), true);
				for (let i = 0; i < 4; i++) oDv.setUint16(8 + i * 2, cU16(sDv.getInt32(i * 4, true)), true);
				break;
			case 0x30: for (let i = 0; i < 8; i++) oDv.setUint16(i * 2, sDv.getUint8(i), true); break;
			case 0x31: for (let i = 0; i < 4; i++) oDv.setUint32(i * 4, sDv.getUint8(i), true); break;
			case 0x32: for (let i = 0; i < 2; i++) oDv.setBigUint64(i * 8, BigInt(sDv.getUint8(i)), true); break;
			case 0x33: for (let i = 0; i < 4; i++) oDv.setUint32(i * 4, sDv.getUint16(i * 2, true), true); break;
			case 0x34: for (let i = 0; i < 2; i++) oDv.setBigUint64(i * 8, BigInt(sDv.getUint16(i * 2, true)), true); break;
			case 0x35: for (let i = 0; i < 2; i++) oDv.setBigUint64(i * 8, BigInt(sDv.getUint32(i * 4, true)), true); break;
			case 0x37:
				oDv.setBigUint64(0, dDv.getBigInt64(0, true) > sDv.getBigInt64(0, true) ? MASK64 : 0n, true);
				oDv.setBigUint64(8, dDv.getBigInt64(8, true) > sDv.getBigInt64(8, true) ? MASK64 : 0n, true);
				break;
			case 0x38: for (let i = 0; i < 16; i++) oDv.setInt8(i, Math.min(dDv.getInt8(i), sDv.getInt8(i))); break;
			case 0x39: for (let i = 0; i < 4; i++) oDv.setInt32(i * 4, Math.min(dDv.getInt32(i * 4, true), sDv.getInt32(i * 4, true)), true); break;
			case 0x3A: for (let i = 0; i < 8; i++) oDv.setUint16(i * 2, Math.min(dDv.getUint16(i * 2, true), sDv.getUint16(i * 2, true)), true); break;
			case 0x3B: for (let i = 0; i < 4; i++) oDv.setUint32(i * 4, Math.min(dDv.getUint32(i * 4, true), sDv.getUint32(i * 4, true)), true); break;
			case 0x3C: for (let i = 0; i < 16; i++) oDv.setInt8(i, Math.max(dDv.getInt8(i), sDv.getInt8(i))); break;
			case 0x3D: for (let i = 0; i < 4; i++) oDv.setInt32(i * 4, Math.max(dDv.getInt32(i * 4, true), sDv.getInt32(i * 4, true)), true); break;
			case 0x3E: for (let i = 0; i < 8; i++) oDv.setUint16(i * 2, Math.max(dDv.getUint16(i * 2, true), sDv.getUint16(i * 2, true)), true); break;
			case 0x3F: for (let i = 0; i < 4; i++) oDv.setUint32(i * 4, Math.max(dDv.getUint32(i * 4, true), sDv.getUint32(i * 4, true)), true); break;
			case 0x40: for (let i = 0; i < 4; i++) oDv.setInt32(i * 4, Math.imul(dDv.getInt32(i * 4, true), sDv.getInt32(i * 4, true)), true); break;
			case 0x41: {
				let minV = sDv.getUint16(0, true), minI = 0;
				for (let i = 1; i < 8; i++) { const v = sDv.getUint16(i * 2, true); if (v < minV) { minV = v; minI = i; } }
				oDv.setUint16(0, minV, true); oDv.setUint16(2, minI, true);
				break;
			}
			default:
				throw new X64Fault(VEC_UD, undefined, undefined, `Unsupported 0F 38 opcode 0x${op3.toString(16)}`);
		}
		this.setXmmU64(m.reg, 0, oDv.getBigUint64(0, true));
		this.setXmmU64(m.reg, 1, oDv.getBigUint64(8, true));
	}

	// ADCX (66) / ADOX (F3) r32/r64, r/m: only CF or only OF takes part and changes
	private execAdx(p: DecodedPrefixes): void {
		if (p.rep === 0xF2 || (p.rep === 0 && !p.p66)) throw new X64Fault(VEC_UD);
		const sz = p.rexW ? 8 : 4;
		const m = this.decodeModRm(p);
		const flag = p.rep === 0xF3 ? FLAG_OF : FLAG_CF;
		const s = this.getReg(m.reg, sz, p.hasRex) + this.readRm(m, sz, p) + (this.getFlag(flag) ? 1n : 0n);
		this.setReg(m.reg, sz, s & sizeMask(sz), p.hasRex);
		this.setFlag(flag, (s >> BigInt(sz * 8)) !== 0n);
	}

	// INVPCID (66 0F 38 82): CPL 0 only; the type comes from a 64-bit register
	private execInvpcid(p: DecodedPrefixes): void {
		if (!p.p66 || p.rep !== 0) throw new X64Fault(VEC_UD);
		const m = this.decodeModRm(p);
		if (!m.isMem) throw new X64Fault(VEC_UD);
		if (this.cpl !== 0) throw new X64Fault(VEC_GP, 0);
		const type = this.regs[m.reg];
		const addr = this.resolveAddr(m, p);
		const desc = this.readV64(addr, 'read', this.cpl, m.isStack);
		const lin = this.readV64((addr + 8n) & MASK64, 'read', this.cpl, m.isStack);
		const pcidOn = (this.cr4 & (1n << 17n)) !== 0n;
		if (type > 3n || (desc >> 12n) !== 0n) throw new X64Fault(VEC_GP, 0);
		if (type <= 1n && !pcidOn && (desc & 0xFFFn) !== 0n) throw new X64Fault(VEC_GP, 0);
		if (type === 0n && !isCanonicalAddress(lin)) throw new X64Fault(VEC_GP, 0);
		if (type === 0n) this.mmu.invlpg(lin);
		else this.mmu.flushTlb(type === 2n);
		this.jit.flushTlb();
	}

	private execThreeByte3A(p: DecodedPrefixes): void {
		const op3 = this.fetchU8();
		// ROUND*, BLEND*, PALIGNR (MMX too), PEXTR*/PINSR*, INSERTPS, DPPS, MPSADBW, PCLMULQDQ,
		// PCMPxSTRx, SHA1RNDS4, AESKEYGENASSIST
		if (legacyClaims(3, op3, p.rep === 0xF3 ? 2 : p.rep === 0xF2 ? 3 : p.p66 ? 1 : 0)) {
			this.execLegacySse(3, op3, p);
			return;
		}
		const m = this.decodeModRm(p);
		const imm = this.fetchU8();
		const roundVal = (v: number): number => {
			const mode = imm & 3;
			if (mode === 1) return Math.floor(v);
			if (mode === 2) return Math.ceil(v);
			if (mode === 3) return Math.trunc(v);
			return Math.round(v);
		};
		if (op3 === 0x0A) { this.setXmmF32(m.reg, 0, roundVal(this.readSseF32(m, p))); return; }
		if (op3 === 0x0B) { this.setXmmF64(m.reg, 0, roundVal(this.readSseF64(m, p))); return; }
		if (op3 === 0x14 || op3 === 0x15 || op3 === 0x16 || op3 === 0x17) {
			const sDv = new DataView(new ArrayBuffer(16));
			sDv.setBigUint64(0, this.getXmmU64(m.reg, 0), true); sDv.setBigUint64(8, this.getXmmU64(m.reg, 1), true);
			if (op3 === 0x14) { const v = BigInt(sDv.getUint8(imm & 15)); if (m.isMem) this.writeV8(this.resolveAddr(m, p), Number(v), this.cpl, m.isStack); else this.setReg(m.rm, 4, v, p.hasRex); return; }
			if (op3 === 0x15) { const v = BigInt(sDv.getUint16((imm & 7) * 2, true)); if (m.isMem) this.writeV16(this.resolveAddr(m, p), Number(v), this.cpl, m.isStack); else this.setReg(m.rm, 4, v, p.hasRex); return; }
			const sz = op3 === 0x16 && p.rexW ? 8 : 4;
			const v = sz === 8 ? sDv.getBigUint64((imm & 1) * 8, true) : BigInt(sDv.getUint32((imm & 3) * 4, true));
			this.writeRm(m, sz, v, p);
			return;
		}
		if (op3 === 0x20 || op3 === 0x21 || op3 === 0x22) {
			const dDv = new DataView(new ArrayBuffer(16));
			dDv.setBigUint64(0, this.getXmmU64(m.reg, 0), true); dDv.setBigUint64(8, this.getXmmU64(m.reg, 1), true);
			if (op3 === 0x20) dDv.setUint8(imm & 15, Number(this.readRm(m, 1, p)) & 0xFF);
			else if (op3 === 0x21) {
				const sv = m.isMem ? this.readV32(this.resolveAddr(m, p), 'read', this.cpl, m.isStack) : Number((this.getXmmU64(m.rm, ((imm >>> 7) & 1) as 0 | 1) >> BigInt(((imm >>> 6) & 1) * 32)) & 0xFFFFFFFFn);
				dDv.setUint32(((imm >>> 4) & 3) * 4, sv, true);
				for (let i = 0; i < 4; i++) if ((imm & (1 << i)) !== 0) dDv.setUint32(i * 4, 0, true);
			} else if (p.rexW) {
				dDv.setBigUint64((imm & 1) * 8, this.readRm(m, 8, p), true);
			} else {
				dDv.setUint32((imm & 3) * 4, Number(this.readRm(m, 4, p)) >>> 0, true);
			}
			this.setXmmU64(m.reg, 0, dDv.getBigUint64(0, true));
			this.setXmmU64(m.reg, 1, dDv.getBigUint64(8, true));
			return;
		}

		const [sLo, sHi] = this.readSse128(m, p);
		const dDv = new DataView(new ArrayBuffer(16));
		dDv.setBigUint64(0, this.getXmmU64(m.reg, 0), true); dDv.setBigUint64(8, this.getXmmU64(m.reg, 1), true);
		const sDv = new DataView(new ArrayBuffer(16));
		sDv.setBigUint64(0, sLo, true); sDv.setBigUint64(8, sHi, true);
		const oDv = new DataView(new ArrayBuffer(16));
		switch (op3) {
			case 0x08: for (let i = 0; i < 4; i++) oDv.setFloat32(i * 4, roundVal(sDv.getFloat32(i * 4, true)), true); break;
			case 0x09: for (let i = 0; i < 2; i++) oDv.setFloat64(i * 8, roundVal(sDv.getFloat64(i * 8, true)), true); break;
			case 0x0C: for (let i = 0; i < 4; i++) oDv.setUint32(i * 4, (imm & (1 << i)) !== 0 ? sDv.getUint32(i * 4, true) : dDv.getUint32(i * 4, true), true); break;
			case 0x0D:
				oDv.setBigUint64(0, (imm & 1) !== 0 ? sLo : dDv.getBigUint64(0, true), true);
				oDv.setBigUint64(8, (imm & 2) !== 0 ? sHi : dDv.getBigUint64(8, true), true);
				break;
			case 0x0E: for (let i = 0; i < 8; i++) oDv.setUint16(i * 2, (imm & (1 << i)) !== 0 ? sDv.getUint16(i * 2, true) : dDv.getUint16(i * 2, true), true); break;
			case 0x0F:
				for (let i = 0; i < 16; i++) {
					const idx = i + imm;
					oDv.setUint8(i, idx < 16 ? sDv.getUint8(idx) : idx < 32 ? dDv.getUint8(idx - 16) : 0);
				}
				break;
			case 0x40: {
				let sum = 0;
				for (let i = 0; i < 4; i++) if ((imm & (1 << (4 + i))) !== 0) sum += dDv.getFloat32(i * 4, true) * sDv.getFloat32(i * 4, true);
				for (let i = 0; i < 4; i++) oDv.setFloat32(i * 4, (imm & (1 << i)) !== 0 ? sum : 0.0, true);
				break;
			}
			case 0x41: {
				let sum = 0;
				if ((imm & 0x10) !== 0) sum += dDv.getFloat64(0, true) * sDv.getFloat64(0, true);
				if ((imm & 0x20) !== 0) sum += dDv.getFloat64(8, true) * sDv.getFloat64(8, true);
				oDv.setFloat64(0, (imm & 1) !== 0 ? sum : 0.0, true);
				oDv.setFloat64(8, (imm & 2) !== 0 ? sum : 0.0, true);
				break;
			}
			default:
				throw new X64Fault(VEC_UD, undefined, undefined, `Unsupported 0F 3A opcode 0x${op3.toString(16)}`);
		}
		this.setXmmU64(m.reg, 0, oDv.getBigUint64(0, true));
		this.setXmmU64(m.reg, 1, oDv.getBigUint64(8, true));
	}

	private execXsave(addr: bigint, isStack: boolean, compacted: boolean): void {
		const reqMask = (BigInt(this.getReg32(REG_RDX)) << 32n) | BigInt(this.getReg32(REG_RAX));
		const activeMask = reqMask & this.xcr0 & 7n;
		if ((activeMask & 1n) !== 0n) {
			this.writeV16(addr, this.fpuControlWord, this.cpl, isStack);
			this.writeV16(addr + 2n, this.fpuStatusWord, this.cpl, isStack);
		}
		if ((activeMask & 2n) !== 0n) {
			this.writeV32(addr + 24n, this.mxcsr, this.cpl, isStack);
			this.writeV32(addr + 28n, 0xFFFF, this.cpl, isStack);
			for (let i = 0; i < 16; i++) {
				const off = BigInt(160 + i * 16);
				this.writeV64(addr + off, this.xmmView.getBigUint64(i * 16, true), this.cpl, isStack);
				this.writeV64(addr + off + 8n, this.xmmView.getBigUint64(i * 16 + 8, true), this.cpl, isStack);
			}
		}
		if ((activeMask & 4n) !== 0n) {
			// YMM_Hi128 at 576 in both the standard and the compacted format (it follows the legacy area)
			for (let i = 0; i < 256; i++) this.writeV8(addr + 576n + BigInt(i), this.ymmHi[this.ymmHiBase + (i >> 4) * this.ymmHiStride + (i & 15)], this.cpl, isStack);
		}
		this.writeV64(addr + 512n, activeMask, this.cpl, isStack);
		if (compacted) {
			this.writeV64(addr + 520n, (1n << 63n) | activeMask, this.cpl, isStack);
			for (let off = 528n; off < 576n; off += 8n) {
				this.writeV64(addr + off, 0n, this.cpl, isStack);
			}
		} else {
			this.writeV64(addr + 520n, 0n, this.cpl, isStack);
		}
	}

	private execXrstor(addr: bigint, isStack: boolean, requireCompacted = false): void {
		const reqMask = (BigInt(this.getReg32(REG_RDX)) << 32n) | BigInt(this.getReg32(REG_RAX));
		const xstateBv = this.readV64(addr + 512n, 'read', this.cpl, isStack);
		const activeMask = reqMask & this.xcr0 & 7n;
		// XRSTOR handles both standard (XCOMP_BV[63]=0) and compacted (XCOMP_BV[63]=1, written by XSAVEC);
		// XRSTORS requires compacted format. Reserved header bytes 16..63 must be zero in both formats.
		const xcompBv = this.readV64(addr + 520n, 'read', this.cpl, isStack);
		const isCompacted = (xcompBv >> 63n) !== 0n;
		if (requireCompacted && !isCompacted) throw new X64Fault(VEC_GP, 0);
		for (let off = 528n; off < 576n; off += 8n) {
			if (this.readV64(addr + off, 'read', this.cpl, isStack) !== 0n) throw new X64Fault(VEC_GP, 0);
		}
		if (isCompacted) {
			const compComponents = xcompBv & ~(1n << 63n);
			if ((compComponents & ~this.xcr0) !== 0n || (xstateBv & ~compComponents) !== 0n) {
				throw new X64Fault(VEC_GP, 0);
			}
		} else {
			if (xcompBv !== 0n || (xstateBv & ~this.xcr0) !== 0n) throw new X64Fault(VEC_GP, 0);
		}
		if ((activeMask & 6n) !== 0n && (xstateBv & 2n) !== 0n && (this.readV32(addr + 24n, 'read', this.cpl, isStack) & 0xFFFF0000) !== 0) {
			throw new X64Fault(VEC_GP, 0);
		}
		if ((activeMask & 1n) !== 0n) {
			if ((xstateBv & 1n) !== 0n) {
				this.fpuControlWord = this.readV16(addr, 'read', this.cpl, isStack);
				this.fpuStatusWord = this.readV16(addr + 2n, 'read', this.cpl, isStack);
			} else {
				this.fpuControlWord = 0x037F;
				this.fpuStatusWord = 0x0000;
			}
		}
		if ((activeMask & 2n) !== 0n) {
			if ((xstateBv & 2n) !== 0n) {
				this.mxcsr = this.readV32(addr + 24n, 'read', this.cpl, isStack);
				for (let i = 0; i < 16; i++) {
					const off = BigInt(160 + i * 16);
					this.xmmView.setBigUint64(i * 16, this.readV64(addr + off, 'read', this.cpl, isStack), true);
					this.xmmView.setBigUint64(i * 16 + 8, this.readV64(addr + off + 8n, 'read', this.cpl, isStack), true);
				}
			} else {
				this.xmm.fill(0);
			}
		}
		if ((activeMask & 4n) !== 0n) {
			const load = (xstateBv & 4n) !== 0n;
			for (let i = 0; i < 256; i++) {
				this.ymmHi[this.ymmHiBase + (i >> 4) * this.ymmHiStride + (i & 15)] = load ? this.readV8(addr + 576n + BigInt(i), 'read', this.cpl, isStack) : 0;
			}
		}
	}

	private readCr(cr: number): bigint {
		switch (cr) {
			case 0: return this.cr0;
			case 2: return this.cr2;
			case 3: return this.cr3;
			case 4: return this.cr4;
			case 8: return this.cr8;
			default: throw new X64Fault(VEC_UD);
		}
	}

	private writeCr(cr: number, val: bigint): void {
		const v = val & MASK64;
		switch (cr) {
			case 0: {
				const oldPg = (this.cr0 & CR0_PG) !== 0n;
				const oldWp = (this.cr0 & CR0_WP) !== 0n;
				this.cr0 = v;
				const newPg = (this.cr0 & CR0_PG) !== 0n;
				this.msr.updateLma(newPg);
				this.syncMmu();
				if (oldPg !== newPg || oldWp !== ((this.cr0 & CR0_WP) !== 0n)) {
					this.mmu.flushTlb(true);
				}
				return;
			}
			case 2: this.cr2 = v; return;
			case 3:
				this.cr3 = v;
				this.syncMmu();
				this.mmu.flushTlb(false);
				return;
			case 4: {
				const oldPge = (this.cr4 & CR4_PGE) !== 0n;
				this.cr4 = v;
				this.syncMmu();
				if (oldPge !== ((this.cr4 & CR4_PGE) !== 0n)) {
					this.mmu.flushTlb(true);
				}
				return;
			}
			case 8: this.cr8 = v & 0xFn; return;
			default: throw new X64Fault(VEC_UD);
		}
	}

	private getSreg(idx: number): number {
		switch (idx) {
			case 0: return this.es;
			case 1: return this.cs;
			case 2: return this.ss;
			case 3: return this.ds;
			case 4: return this.fs;
			case 5: return this.gs;
			default: return 0;
		}
	}

	// the 8-byte descriptor of a non-null selector, or null when it lies outside its table
	private readDescriptor(sel: number): bigint | null {
		const off = sel & 0xFFF8;
		const ldt = (sel & 4) !== 0;
		const base = ldt ? this.ldtr.base : this.gdtr.base;
		const limit = ldt ? this.ldtr.limit : this.gdtr.limit;
		if (off + 7 > limit) return null;
		return this.readV64((base + BigInt(off)) & MASK64, 'read', 0, false);
	}

	// MOV Sreg runs the protected mode selector checks; FS and GS also take the descriptor's
	// 32-bit base, as a non-null selector load does in 64-bit mode
	private loadDataSreg(idx: number, sel: number): void {
		if (idx === 1 || idx > 5) throw new X64Fault(VEC_UD);
		const err = sel & 0xFFFC;
		const rpl = sel & 3;
		if (err === 0) {
			// a null selector is fine for DS, ES, FS and GS; SS needs cpl < 3 and RPL = CPL
			if (idx === 2 && (this.cpl === 3 || rpl !== this.cpl)) throw new X64Fault(VEC_GP, 0);
			this.setSreg(idx, sel);
			return;
		}
		const d = this.readDescriptor(sel);
		if (d === null) throw new X64Fault(VEC_GP, err);
		const type = Number((d >> 40n) & 0xFn);
		const sys = ((d >> 44n) & 1n) === 0n;
		const dpl = Number((d >> 45n) & 3n);
		const present = ((d >> 47n) & 1n) !== 0n;
		if (idx === 2) {
			if (rpl !== this.cpl || sys || (type & 0xA) !== 2 || dpl !== this.cpl) throw new X64Fault(VEC_GP, err);
			if (!present) throw new X64Fault(VEC_SS, err);
		} else {
			const code = (type & 8) !== 0;
			if (sys || (code && (type & 2) === 0)) throw new X64Fault(VEC_GP, err);
			if (!(code && (type & 4) !== 0) && (rpl > dpl || this.cpl > dpl)) throw new X64Fault(VEC_GP, err);
			if (!present) throw new X64Fault(VEC_NP, err);
		}
		this.setSreg(idx, sel);
		if (idx === 4 || idx === 5) {
			const base = ((d >> 16n) & 0xFFFFFFn) | (((d >> 56n) & 0xFFn) << 24n);
			if (idx === 4) this.msr.fsBase = base;
			else this.msr.gsBase = base;
		}
	}

	// far JMP and CALL in 64-bit mode reach a code segment at the current privilege level; the
	// selector checks run before anything is pushed. Returns the CS value to load.
	private checkFarCodeTarget(sel: number): number {
		const err = sel & 0xFFFC;
		if (err === 0) throw new X64Fault(VEC_GP, 0);
		const d = this.readDescriptor(sel);
		if (d === null) throw new X64Fault(VEC_GP, err);
		const type = Number((d >> 40n) & 0xFn);
		const dpl = Number((d >> 45n) & 3n);
		if (((d >> 44n) & 1n) === 0n || (type & 8) === 0) throw new X64Fault(VEC_GP, err);
		if ((type & 4) !== 0 ? dpl > this.cpl : ((sel & 3) > this.cpl || dpl !== this.cpl)) {
			throw new X64Fault(VEC_GP, err);
		}
		if (((d >> 47n) & 1n) === 0n) throw new X64Fault(VEC_NP, err);
		return err | this.cpl;
	}

	private setSreg(idx: number, val: number): void {
		switch (idx) {
			case 0: this.es = val; return;
			case 2: this.ss = val; return;
			case 3: this.ds = val; return;
			case 4: this.fs = val; return;
			case 5: this.gs = val; return;
			default: throw new X64Fault(VEC_UD);
		}
	}

	// Helper to write a 16-byte 64-bit IDT gate descriptor into memory
	static encodeIdtGate(
		offset: bigint,
		selector: number,
		ist = 0,
		typeAttr = 0x8E
	): [bigint, bigint] {
		const low =
			(offset & 0xFFFFn) |
			(BigInt(selector & 0xFFFF) << 16n) |
			(BigInt(ist & 7) << 32n) |
			(BigInt(typeAttr & 0xFF) << 40n) |
			(((offset >> 16n) & 0xFFFFn) << 48n);
		const high = (offset >> 32n) & 0xFFFFFFFFn;
		return [low, high];
	}

	// Helper to write a 16-byte 64-bit TSS descriptor into GDT
	static encodeTssDescriptor(base: bigint, limit = 0x67, typeAttr = 0x89): [bigint, bigint] {
		const low =
			BigInt(limit & 0xFFFF) |
			((base & 0xFFFFFFn) << 16n) |
			(BigInt(typeAttr & 0xFF) << 40n) |
			(BigInt((limit >> 16) & 0xF) << 48n) |
			(((base >> 24n) & 0xFFn) << 56n);
		const high = (base >> 32n) & 0xFFFFFFFFn;
		return [low, high];
	}
}
